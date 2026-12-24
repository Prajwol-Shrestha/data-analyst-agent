import { runAgent, suggestQuestions, type ChatEvent, type ChatTurn } from "@/lib/agent";
import { claimsIn, numbersIn, stepNumbers, ungrounded } from "@/lib/grounding";
import type { Dataset, Step } from "@/lib/types";
import { guestToken } from "@/lib/guest";
import { overLimit, QUESTIONS_PER_HOUR } from "@/lib/limit";
import { datasetNumbers } from "@/lib/columns";
import { getDataset } from "@/lib/load";

// The browser sends the whole conversation each time. Cap each message and the total, so a long
// chat stays under the model's per-request token limit; the oldest turns go first.
const MAX_CHARS = 4000;
const MAX_TOTAL_CHARS = 12000;

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const turns = parseTurns(body?.messages);
  if (typeof body?.datasetId !== "string" || !turns) return Response.json({ error: "Bad request." }, { status: 400 });
  if (turns.at(-1)!.content.length > MAX_CHARS) {
    return Response.json({ error: `Questions can be up to ${MAX_CHARS.toLocaleString()} characters.` }, { status: 400 });
  }

  // Ownership first: nothing reaches the model or the database for a dataset that isn't yours.
  const token = await guestToken();
  const ds = token ? await getDataset(body.datasetId, token) : null;
  if (!ds) return Response.json({ error: "Dataset not found." }, { status: 404 });

  // By IP, since a new guest cookie is one upload away. Vercel sets x-forwarded-for.
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (await overLimit(`ip:${ip}`)) {
    return Response.json({ error: `You've asked ${QUESTIONS_PER_HOUR} questions in the last hour. Try again later.` }, { status: 429 });
  }

  // Server-Sent Events: one "data: {json}\n\n" line per agent event, sent as soon as it happens.
  const events = withSuggestions(ds, turns, checkedNumbers(body.messages));
  const encoder = new TextEncoder();
  const send = (c: ReadableStreamDefaultController, ev: unknown) => c.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));

  // Set on cancel. An event that was already on its way then has nowhere to go.
  let cancelled = false;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await events.next();
        if (cancelled) return;
        if (done) return controller.close();
        send(controller, value);
      } catch (e) {
        if (cancelled) return;
        console.error("chat: agent crashed", e);
        send(controller, { type: "error", message: "Something went wrong. Try again." });
        controller.close();
      }
    },
    // Stop was pressed, or the tab closed: stop the loop instead of finishing for no one.
    async cancel() {
      cancelled = true;
      await events.return(undefined);
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" },
  });
}

// The agent's events, then after "done": numbers it couldn't trace, and follow-up questions.
// Both come after, so the answer counts as finished without waiting for them.
async function* withSuggestions(ds: Dataset, turns: ChatTurn[], checked: number[]): AsyncGenerator<ChatEvent> {
  let answer = "";
  const steps: Step[] = [];
  for await (const ev of runAgent(ds, turns)) {
    if (ev.type === "text") answer += ev.delta;
    if (ev.type === "discard") answer = "";
    if (ev.type === "step") steps.push(ev.step);
    yield ev;
    if (ev.type === "done") {
      // The user's own numbers count as known, and so do earlier answers' numbers that weren't flagged.
      // Sign is ignored here: "a refund of $120" is a fine way to describe -120.
      const userNumbers = turns.flatMap((t) => (t.role === "user" ? numbersIn(t.content).map((n) => n.value) : []));
      const known = [...datasetNumbers(ds), ...userNumbers, ...checked, ...steps.flatMap(stepNumbers)].flatMap((n) => [n, -n]);
      const numbers = [...new Set(ungrounded(answer, known).map((n) => n.text))];
      if (numbers.length) {
        console.warn("chat: numbers not from any tool result", ds.id, numbers);
        yield { type: "unverified", numbers };
      }
      const questions = await suggestQuestions(ds, [...turns, { role: "assistant", content: answer }]);
      if (questions.length) yield { type: "suggestions", questions };
    }
  }
}

// Numbers from earlier answers, minus the ones flagged then. The browser sends the flags back; faking
// them only hides a warning from the person who faked them.
function checkedNumbers(messages: { role: string; content: string; unverified?: unknown }[]) {
  return messages.flatMap((m) => {
    if (m.role !== "assistant") return [];
    const flagged = Array.isArray(m.unverified) ? m.unverified : [];
    return claimsIn(m.content).filter((n) => !flagged.includes(n.text)).map((n) => n.value);
  });
}

function parseTurns(value: unknown): ChatTurn[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  const ok = value.every((t) => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string");
  if (!ok || value.at(-1).role !== "user") return null;

  // Earlier turns are cut rather than rejected, so one long message can't block every later question.
  const turns: ChatTurn[] = value.map((t, i) => ({
    role: t.role,
    content: i === value.length - 1 ? t.content : t.content.slice(0, MAX_CHARS),
  }));
  let total = turns.reduce((n, t) => n + t.content.length, 0);
  while (total > MAX_TOTAL_CHARS && turns.length > 1) total -= turns.shift()!.content.length;
  return turns;
}
