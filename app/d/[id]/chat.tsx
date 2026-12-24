"use client";

import Link from "next/link";
import { Suspense, use, useEffect, useRef, useState } from "react";
import { AlertIcon, FileIcon, SendIcon, SparkIcon, StopIcon, TableIcon, UploadIcon } from "@/components/icons";
import { summary } from "@/components/tables";
import type { ChatEvent } from "@/lib/agent";
import { columnRefs } from "@/lib/columns";
import type { Dataset, Message, Step } from "@/lib/types";
import { Answer, type Assistant, Suggestions } from "./answer";
import { type Tab, tabFor, Workbench } from "./workbench";

// Which step of which answer the workbench shows.
type Sel = { msg: number; step: number };

export function Chat({ ds, starters }: { ds: Dataset; starters: Promise<string[]> }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sel, setSel] = useState<Sel | null>(null);
  const [tab, setTab] = useState<Tab>("dataset");
  const [sheetOpen, setSheetOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const inFlight = useRef<AbortController | null>(null);
  const last = messages.at(-1);
  const busy = last?.role === "assistant" && !!last.pending;

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  // Leaving the page cancels the request, which stops the agent on the server too.
  useEffect(() => () => inFlight.current?.abort(), []);

  function select(msg: number, step: number, s: Step, to?: Tab) {
    setSel({ msg, step });
    setTab((t) => to ?? (t === "sql" && s.tool === "run_sql" ? "sql" : tabFor(s)));
    // On narrow screens the workbench is a sheet, so open it.
    if (window.matchMedia("(max-width: 1023px)").matches) setSheetOpen(true);
  }

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setInput("");

    // Earlier turns go back as plain text; failed or empty answers add nothing useful.
    const history = messages
      .filter((m) => m.role === "user" || (m.content && !m.error && !m.stopped))
      .map((m) => ({ role: m.role, content: m.content, ...(m.role === "assistant" && { unverified: m.unverified }) }));
    const msg = messages.length + 1;
    let stepCount = 0;
    setMessages((ms) => [...ms, { role: "user", content: q }, { role: "assistant", content: "", steps: [], pending: true }]);
    // By index, not "the last message": suggestions can arrive after the next question was sent.
    const patch = (fn: (m: Assistant) => Assistant) =>
      setMessages((ms) => ms.map((m, i) => (i === msg ? fn(m as Assistant) : m)));

    // A stream that closes without "done" or "error" was cut off (timeout, dropped connection).
    let finished = false;
    function handle(ev: ChatEvent) {
      // Done means the answer is complete; follow-up suggestions may still come after it.
      if (ev.type === "done") {
        finished = true;
        patch((m) => ({ ...m, pending: false }));
      }
      if (ev.type === "text") patch((m) => ({ ...m, content: m.content + ev.delta }));
      if (ev.type === "discard") patch((m) => ({ ...m, content: "" }));
      if (ev.type === "unverified") patch((m) => ({ ...m, unverified: ev.numbers }));
      if (ev.type === "suggestions") patch((m) => ({ ...m, suggestions: ev.questions }));
      if (ev.type === "error") {
        finished = true;
        patch((m) => ({ ...m, error: ev.message }));
      }
      if (ev.type === "step") {
        patch((m) => ({ ...m, steps: [...m.steps, ev.step] }));
        // Follow along in the workbench, without popping the sheet open on phones.
        setSel({ msg, step: stepCount++ });
        setTab(tabFor(ev.step));
      }
    }

    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ datasetId: ds.id, messages: [...history, { role: "user", content: q }] }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        return patch((m) => ({ ...m, error: data.error ?? "Something went wrong. Try again." }));
      }
      await readEvents(res.body, handle);
      if (!finished) patch((m) => ({ ...m, error: "The answer was cut off. Try again." }));
    } catch {
      // After "done" only the suggestions were still coming; the answer itself is fine.
      // Aborted: the Stop button, or the page going away (then nobody sees this).
      if (!finished) patch((m) => (controller.signal.aborted ? { ...m, stopped: true } : { ...m, error: "Lost the connection. Try again." }));
    } finally {
      patch((m) => ({ ...m, pending: false }));
    }
  }

  const steps = (sel && (messages[sel.msg] as Assistant | undefined)?.steps) || [];

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-5">
        <Link href="/" className="flex items-center gap-2.5 font-semibold">
          <span className="grid size-7 place-items-center rounded-lg bg-accent font-mono text-sm text-surface">∑</span>
          <span className="hidden sm:inline">Analyst</span>
        </Link>
        <span className="text-line">/</span>
        <h1 className="truncate font-medium">{ds.name}</h1>
        <span className="hidden shrink-0 rounded-full bg-subtle px-2.5 py-0.5 text-xs text-muted sm:inline">
          {summary(ds)}
        </span>
        <button
          onClick={() => {
            setSel(null);
            setTab("dataset");
            setSheetOpen(true);
          }}
          aria-label="Show columns"
          className="ml-auto grid size-9 shrink-0 place-items-center rounded-lg border border-line hover:bg-subtle lg:hidden"
        >
          <TableIcon className="size-4" />
        </button>
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm font-medium hover:bg-subtle"
        >
          <UploadIcon className="size-4" />
          <span className="hidden sm:inline">New dataset</span>
        </Link>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Conversation */}
        <section className="flex w-full min-w-0 flex-col bg-bg lg:w-[27rem] lg:shrink-0 lg:border-r lg:border-line">
          <div className="flex-1 overflow-y-auto px-5 py-6">
            {messages.length === 0 ? (
              <Welcome ds={ds} starters={starters} onAsk={ask} />
            ) : (
              <div className="space-y-4">
                {messages.map((m, i) =>
                  m.role === "user" ? (
                    <div key={i} className="flex justify-end pt-6 first:pt-0">
                      <p className="max-w-[85%] rounded-2xl rounded-br-md bg-surface px-4 py-2.5 shadow-xs ring-1 ring-line">
                        {m.content}
                      </p>
                    </div>
                  ) : (
                    <Answer
                      key={i}
                      m={m}
                      selected={sel?.msg === i ? sel.step : null}
                      onSelect={(j, to) => select(i, j, m.steps[j], to)}
                      onAsk={i === messages.length - 1 ? ask : undefined}
                    />
                  ),
                )}
              </div>
            )}
            <div ref={bottom} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask(input);
            }}
            className="shrink-0 px-5 pb-4"
          >
            <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2 shadow-sm focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/15">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    ask(input);
                  }
                }}
                rows={1}
                maxLength={4000}
                placeholder="Ask a question about this data"
                aria-label="Question"
                className="field-sizing-content max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 outline-none placeholder:text-muted"
              />
              {busy ? (
                <button
                  type="button"
                  onClick={() => inFlight.current?.abort()}
                  aria-label="Stop"
                  className="grid size-9 shrink-0 place-items-center rounded-lg bg-fg text-surface hover:opacity-90"
                >
                  <StopIcon className="size-3.5" />
                </button>
              ) : (
                <button
                  disabled={!input.trim()}
                  aria-label="Send"
                  className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-surface transition-opacity hover:opacity-90 disabled:bg-subtle disabled:text-muted"
                >
                  <SendIcon className="size-4" />
                </button>
              )}
            </div>
            <p className="mt-2 hidden text-center text-xs text-muted sm:block">Enter to send · Shift + Enter for a new line</p>
          </form>
        </section>

        <Workbench
          ds={ds}
          steps={steps}
          step={sel?.step ?? null}
          tab={tab}
          open={sheetOpen}
          onTab={setTab}
          onStep={(step) => sel && setSel({ msg: sel.msg, step })}
          onClose={() => setSheetOpen(false)}
        />
      </div>
    </div>
  );
}

function Welcome({ ds, starters, onAsk }: { ds: Dataset; starters: Promise<string[]>; onAsk: (q: string) => void }) {
  const flagged = columnRefs(ds).filter((r) => r.column.note);
  return (
    <div>
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-xl bg-accent-soft text-accent">
          <FileIcon className="size-5" />
        </span>
        <div>
          <p className="font-semibold">{ds.name}</p>
          <p className="text-sm text-muted">{summary(ds)}</p>
        </div>
      </div>

      {flagged.length > 0 && (
        <div className="mt-4 flex gap-2.5 rounded-lg bg-warn-soft px-3 py-2.5 text-sm text-warn">
          <AlertIcon className="mt-0.5 size-4 shrink-0" />
          <p>
            {flagged.map(({ label, column }) => (
              <span key={label}>
                <span className="font-mono font-medium">{label}</span> is stored as text ({column.note}).{" "}
              </span>
            ))}
            The agent will cast it when needed.
          </p>
        </div>
      )}

      <p className="mt-8 flex items-center gap-1.5 text-[13px] font-medium text-muted">
        <SparkIcon className="size-3.5" />
        Try asking
      </p>
      <Suspense
        fallback={
          <div className="mt-2 space-y-2" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-subtle" />
            ))}
          </div>
        }
      >
        <Starters starters={starters} onAsk={onAsk} />
      </Suspense>
    </div>
  );
}

function Starters({ starters, onAsk }: { starters: Promise<string[]>; onAsk: (q: string) => void }) {
  const questions = use(starters);
  if (!questions.length) return <p className="mt-2 text-sm text-muted">Ask anything about this data.</p>;
  return <Suggestions questions={questions} onAsk={onAsk} />;
}

// Server-Sent Events arrive as "data: {json}\n\n". A network chunk can end mid-event, so the
// unfinished tail waits in the buffer for the next chunk.
async function readEvents(body: NonNullable<Response["body"]>, onEvent: (ev: ChatEvent) => void) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split("\n\n");
    buffer = parts.pop()!;
    for (const p of parts) if (p.startsWith("data: ")) onEvent(JSON.parse(p.slice(6)));
  }
}
