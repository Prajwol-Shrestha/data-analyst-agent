import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { groq, MODEL } from "./llm";
import { runTool, toolDefs, type ToolCtx } from "./tools";
import type { Dataset, Step } from "./types";

const MAX_ROUNDS = 6;

// Earlier turns: only the user's questions and the final answers, not old tool calls and rows.
export type ChatTurn = { role: "user" | "assistant"; content: string };

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "discard" } // the text streamed this round was thinking out loud before a tool call; clear it
  | { type: "step"; step: Step }
  | { type: "done" }
  | { type: "error"; message: string };

// What the browser receives: the agent's events plus follow-up questions (added by the chat route).
// unverified: numbers in the answer that match no tool result, the question or earlier turns.
export type ChatEvent = AgentEvent | { type: "unverified"; numbers: string[] } | { type: "suggestions"; questions: string[] };

const columnList = (ds: Dataset) =>
  ds.columns
    .map((c) => `- ${c.name} (${c.type})${c.original && c.original !== c.name ? `, header "${c.original}"` : ""}${c.note ? `: ${c.note}` : ""}`)
    .join("\n");

export function buildPrompt(ds: Dataset) {
  const cut = (v: unknown) => (typeof v === "string" && v.length > 50 ? v.slice(0, 50) + "…" : v);
  const columns = columnList(ds);
  const sample = ds.sample
    .map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cut(v)]))))
    .join("\n");

  return `You are a careful data analyst. The user uploaded "${ds.fileName}" (${ds.rowCount} rows). It is one Postgres table named data.

Columns:
${columns}

Sample rows:
${sample}

Rules:
- Write Postgres SQL against the table data only, with no schema prefix. One SELECT per run_sql call.
- Every number in your answer must come from a tool result in this conversation. Do arithmetic in SQL, not in your head.
- Before filtering on a text value the user mentioned (a product, place, category...), check how it's written with find_values. Never conclude something doesn't exist from a filter you guessed.
- A text column with a note ("% not numeric", "% not a date") holds mixed values. Check it with column_stats, then filter or cast in SQL.
- When a comparison or trend is easier to see as a chart, call show_chart after the query that produced the numbers.
- If the question needs something the columns don't hold (costs, profit, people's attributes, the future), say the data can't answer it. Don't swap in a different measure.
- Don't state facts about the data (date ranges, totals, counts) you haven't seen above or in a tool result.
- Final answer: one to three plain sentences for a non-technical reader. No SQL in the answer.`;
}

export async function* runAgent(ds: Dataset, history: ChatTurn[]): AsyncGenerator<AgentEvent> {
  const messages: ChatCompletionMessageParam[] = [{ role: "system", content: buildPrompt(ds) }, ...history];
  const tools = toolDefs(ds);
  const ctx: ToolCtx = { ds };
  let nudged = false;
  let empty = false;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let text = "";
    // Tool calls arrive in pieces: the first chunk for an index has id and name, later ones add argument text.
    const calls: { id: string; name: string; args: string }[] = [];

    try {
      const stream = await groq().chat.completions.create({
        model: MODEL,
        messages,
        tools,
        tool_choice: "auto",
        stream: true,
      });
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta;
        if (delta?.content) {
          text += delta.content;
          yield { type: "text", delta: delta.content };
        }
        for (const tc of delta?.tool_calls ?? []) {
          const call = (calls[tc.index] ??= { id: "", name: "", args: "" });
          if (tc.id) call.id = tc.id;
          if (tc.function?.name) call.name = tc.function.name;
          if (tc.function?.arguments) call.args += tc.function.arguments;
        }
      }
    } catch (e) {
      if (e instanceof OpenAI.APIError && e.status === 429) {
        yield { type: "error", message: "The model is busy right now. Try again in a moment." };
      } else {
        console.error("agent: model call failed", e);
        yield { type: "error", message: "Something went wrong talking to the model. Try again." };
      }
      return;
    }

    const toolCalls = calls.filter(Boolean);
    if (!toolCalls.length) {
      if (text.trim()) {
        yield { type: "done" };
        return;
      }
      // An empty reply happens now and then; ask once more, then give up.
      if (nudged) {
        empty = true;
        break;
      }
      nudged = true;
      messages.push({ role: "user", content: "Answer my question using the results above." });
      continue;
    }

    if (text) yield { type: "discard" };
    messages.push({
      role: "assistant",
      content: text || null,
      tool_calls: toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })),
    });
    for (const c of toolCalls) {
      const { step, forModel } = await runTool(c.name, c.args, ctx);
      if (step) yield { type: "step", step };
      // Every tool call needs a reply with its id, or the next request is rejected.
      messages.push({ role: "tool", tool_call_id: c.id, content: forModel });
    }
  }

  yield { type: "error", message: empty ? "The model gave an empty answer. Try asking again." : `I couldn't finish within ${MAX_ROUNDS} steps. Try a narrower question.` };
}

// Three short questions to ask next, shown as buttons: first questions when there's no
// conversation yet, follow-ups after an answer. Best effort: any failure gives none.
export async function suggestQuestions(ds: Dataset, turns: ChatTurn[]): Promise<string[]> {
  // The conversation goes in as quoted text, not as chat turns: as turns, the model answers the
  // user's last request ("run this query...") instead of suggesting questions.
  const conversation = turns.map((t) => `${t.role === "user" ? "User" : "Analyst"}: ${t.content}`).join("\n\n");
  const task = turns.length
    ? `Here is the conversation so far:\n\n${conversation}\n\nSuggest 3 follow-up questions the user might ask next. Don't repeat questions already asked.`
    : "Suggest 3 good first questions to ask about this data: one overview, one comparison, one trend or ranking.";
  try {
    const res = await groq().chat.completions.create(
      {
        model: MODEL,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `You suggest questions for someone exploring "${ds.fileName}" (${ds.rowCount} rows) with a data analyst. Columns:
${columnList(ds)}

Each question must be answerable from these columns alone, under 12 words, phrased the way a person would ask (no column names in snake_case). Reply with JSON only: {"questions": ["...", "...", "..."]}`,
          },
          { role: "user", content: task },
        ],
      },
      // Nice to have, so don't keep anyone waiting on it.
      { timeout: 8000 },
    );
    const questions = JSON.parse(res.choices[0]?.message.content ?? "{}").questions;
    if (!Array.isArray(questions)) throw new Error(`unexpected reply: ${res.choices[0]?.message.content}`);
    const ok = questions.filter((q): q is string => typeof q === "string" && q.length > 0 && q.length <= 120);
    return [...new Set(ok)].slice(0, 3);
  } catch (e) {
    console.error("agent: suggestions failed", e);
    return [];
  }
}
