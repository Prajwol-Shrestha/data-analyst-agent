import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { groq, MODEL } from "./llm";
import { runTool, toolDefs, type ToolCtx } from "./tools";
import type { Dataset, Step, Table } from "./types";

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

// The model has a token limit per request, so several wide files share these (4 characters are about
// one token). A normal file fits whole.
const COLUMN_CHARS = 8000;
const SAMPLE_CHARS = 4000;

// As many lines as fit; at least one.
function fit(lines: string[], max: number) {
  let used = 0;
  const n = lines.findIndex((l) => (used += l.length + 1) > max);
  return n < 0 ? lines : lines.slice(0, Math.max(n, 1));
}

function columnList(t: Table, share: number) {
  const all = t.columns.map((c) => `- ${c.name} (${c.type})${c.original && c.original !== c.name ? `, header "${c.original}"` : ""}${c.note ? `: ${c.note}` : ""}`);
  const shown = fit(all, COLUMN_CHARS / share);
  const more = all.length - shown.length;
  return shown.join("\n") + (more ? `\n- and ${more} more, not listed here; "select * from ${t.name} limit 1" shows them` : "");
}

function sampleRows(t: Table, share: number) {
  const cut = (v: unknown) => (typeof v === "string" && v.length > 50 ? v.slice(0, 50) + "…" : v);
  const rows = t.sample.map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cut(v)]))));
  const max = SAMPLE_CHARS / share;
  return fit(rows, max).map((r) => (r.length > max ? r.slice(0, max) + "…" : r)).join("\n");
}

const linkList = (ds: Dataset) =>
  ds.links.map((l) => `- ${l.from} = ${l.to}: ${l.match}% of the distinct values on the left have a match; the right side is unique${l.cast ? "; one is integer and one is text, so join on ::text of both" : ""}`).join("\n");

function describe(ds: Dataset) {
  if (ds.tables.length === 1) {
    const [t] = ds.tables;
    return `The user uploaded "${t.fileName}" (${t.rowCount} rows). It is one Postgres table named ${t.name}.

Columns:
${columnList(t, 1)}

Sample rows:
${sampleRows(t, 1)}`;
  }
  const tables = ds.tables.map(
    (t) => `Table ${t.name}, from "${t.fileName}" (${t.rowCount} rows)
Columns:
${columnList(t, ds.tables.length)}
Sample rows:
${sampleRows(t, ds.tables.length)}`,
  );
  return `The user uploaded ${ds.tables.length} files. Each is its own Postgres table.

${tables.join("\n\n")}

Likely joins, found by comparing the values:
${linkList(ds) || "- none found"}`;
}

const JOIN_RULES = `
- Use one table when it holds everything the question needs. Join only when it doesn't.
- Join on the likely joins above. If none fits, check with a query that the values really match before relying on a join; if they don't, say the files can't be connected that way.
- A join can repeat rows and inflate sums and counts. If the side you join to isn't unique on the join column, total each table in its own WITH part first, then join the totals.
- A plain JOIN silently drops rows without a match. For totals and counts use LEFT JOIN from the table being counted, and tell the user if unmatched rows affect the answer.`;

export function buildPrompt(ds: Dataset) {
  const several = ds.tables.length > 1;
  const tables = ds.tables.map((t) => t.name).join(", ");

  return `You are a careful data analyst. ${describe(ds)}

Rules:
- Write Postgres SQL against the ${several ? `tables ${tables}` : `table ${tables}`} only, with no schema prefix. One SELECT per run_sql call.
- Every number in your answer must come from a tool result in this conversation. Do arithmetic in SQL, not in your head.
- Before filtering on a text value the user mentioned (a product, place, category...), check how it's written with find_values. Never conclude something doesn't exist from a filter you guessed.
- A text column with a note ("% not numeric", "% not a date") holds mixed values. Check it with column_stats, then filter or cast in SQL.${several ? JOIN_RULES : ""}
- When a comparison or trend is easier to see as a chart, call show_chart after the query that produced the numbers.
- If the question needs something the columns don't hold (costs, profit, people's attributes, the future), say the data can't answer it. Don't swap in a different measure.
- If the question could be measured in more than one way (revenue before or after discount), say in the answer which one you used.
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
    : "Suggest 3 good first questions to ask about this data: one overview, one comparison, one trend or ranking." +
      (ds.links.length ? " The comparison must combine columns from two of the files." : "");
  try {
    const res = await groq().chat.completions.create(
      {
        model: MODEL,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `You suggest questions for someone exploring data with a data analyst.

${ds.tables.map((t) => `"${t.fileName}" (${t.rowCount} rows). Columns:\n${columnList(t, ds.tables.length)}`).join("\n\n")}
${ds.links.length ? `\nThe files connect on:\n${linkList(ds)}\n` : ""}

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
