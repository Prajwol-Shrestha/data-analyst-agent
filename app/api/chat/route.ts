import { runAgent, type ChatTurn } from "@/lib/agent";
import { guestToken } from "@/lib/guest";
import { overLimit, QUESTIONS_PER_HOUR } from "@/lib/limit";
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
  const events = runAgent(ds, turns);
  const encoder = new TextEncoder();
  const send = (c: ReadableStreamDefaultController, ev: unknown) => c.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await events.next();
        if (done) return controller.close();
        send(controller, value);
      } catch (e) {
        console.error("chat: agent crashed", e);
        send(controller, { type: "error", message: "Something went wrong. Try again." });
        controller.close();
      }
    },
    // The user closed the tab or navigated away: stop the loop instead of finishing for no one.
    async cancel() {
      await events.return(undefined);
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" },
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
