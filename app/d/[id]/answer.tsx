"use client";

import { useState } from "react";
import { Markdown } from "@/components/markdown";
import { AlertIcon, ArrowIcon, ChartIcon, ChevronIcon, CodeIcon, QueryIcon, SearchIcon, StatsIcon, TableIcon } from "@/components/icons";
import type { Message, Step } from "@/lib/types";
import type { Tab } from "./workbench";

export type Assistant = Extract<Message, { role: "assistant" }>;

// Label and icon per tool, used by the timeline here and the workbench header.
export const TOOL = {
  run_sql: { label: "Query", Icon: QueryIcon },
  column_stats: { label: "Column check", Icon: StatsIcon },
  find_values: { label: "Value lookup", Icon: SearchIcon },
  show_chart: { label: "Chart", Icon: ChartIcon },
} as const;

// One assistant turn: the steps it took (open while working, folded after), the answer, and
// shortcuts that open the chart, result or SQL in the workbench.
export function Answer({
  m,
  selected,
  onSelect,
  onAsk,
}: {
  m: Assistant;
  selected: number | null;
  onSelect: (step: number, tab?: Tab) => void;
  // Only the latest answer offers follow-ups.
  onAsk?: (question: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const showSteps = m.pending || open;
  const retries = m.steps.filter((s) => s.tool === "run_sql" && s.error).length;
  const chartStep = m.steps.findIndex((s) => s.tool === "show_chart");
  const lastQuery = m.steps.findLastIndex((s) => s.tool === "run_sql" && !s.error);

  return (
    <div className="space-y-4">
      {m.steps.length > 0 && (
        <div>
          {!m.pending && (
            <button
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className="flex items-center gap-1.5 text-[13px] text-muted hover:text-fg"
            >
              <ChevronIcon className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} />
              How I got this · {m.steps.length} {m.steps.length === 1 ? "step" : "steps"}
              {retries > 0 && ` · ${retries} ${retries === 1 ? "retry" : "retries"}`}
            </button>
          )}
          {showSteps && (
            <ol className={m.pending ? "" : "mt-3"}>
              {m.steps.map((s, j) => {
                const failed = s.tool === "run_sql" && !!s.error;
                const { label, Icon } = TOOL[s.tool];
                return (
                  <li key={j} className="relative pb-4 pl-8">
                    {(j < m.steps.length - 1 || m.pending) && <span className="absolute top-6 bottom-0 left-[11px] w-px bg-line" />}
                    <span
                      className={`absolute top-0 left-0 grid size-6 place-items-center rounded-md ${
                        failed ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent"
                      }`}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <button
                      onClick={() => onSelect(j)}
                      aria-pressed={selected === j}
                      className="group block w-full text-left text-[13px] leading-snug"
                    >
                      <span className="flex items-baseline gap-2">
                        <span className={`font-medium group-hover:underline ${selected === j ? "text-accent" : ""}`}>{label}</span>
                        <span className={failed ? "text-danger" : "text-muted"}>{meta(s)}</span>
                      </span>
                      <span className="mt-0.5 block text-muted">{s.reason}</span>
                    </button>
                  </li>
                );
              })}
              {m.pending && !m.content && (
                <li className="relative flex h-6 items-center pl-8 text-[13px] text-muted">
                  <span className="absolute left-[5px] size-3.5 animate-spin rounded-full border-2 border-line border-t-accent" />
                  Working…
                </li>
              )}
            </ol>
          )}
        </div>
      )}

      {m.pending && !m.content && m.steps.length === 0 && (
        <p className="flex items-center gap-2.5 text-[13px] text-muted">
          <span className="size-3.5 animate-spin rounded-full border-2 border-line border-t-accent" />
          Reading the schema…
        </p>
      )}

      {m.content && (
        <div>
          <Markdown text={m.content} />
          {!m.pending && (chartStep >= 0 || lastQuery >= 0) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {chartStep >= 0 && <ViewLink icon={<ChartIcon className="size-3.5" />} label="Chart" onClick={() => onSelect(chartStep, "chart")} />}
              {lastQuery >= 0 && <ViewLink icon={<TableIcon className="size-3.5" />} label="Result" onClick={() => onSelect(lastQuery, "result")} />}
              {lastQuery >= 0 && <ViewLink icon={<CodeIcon className="size-3.5" />} label="SQL" onClick={() => onSelect(lastQuery, "sql")} />}
            </div>
          )}
        </div>
      )}

      {!m.pending && m.unverified?.length ? (
        <p className="flex gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
          <AlertIcon className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Couldn’t find {m.unverified.join(", ")} in any query result. Check {m.unverified.length > 1 ? "these" : "it"} before relying on {m.unverified.length > 1 ? "them" : "it"}.
          </span>
        </p>
      ) : null}

      {onAsk && !m.pending && m.suggestions?.length ? <Suggestions questions={m.suggestions} onAsk={onAsk} /> : null}

      {m.stopped && <p className="text-[13px] text-muted">Stopped.</p>}

      {m.error && (
        <p role="alert" className="flex gap-2.5 rounded-xl bg-danger-soft px-4 py-3 text-danger">
          <AlertIcon className="mt-1 size-4 shrink-0" />
          {m.error}
        </p>
      )}
    </div>
  );
}

export function Suggestions({ questions, onAsk }: { questions: string[]; onAsk: (q: string) => void }) {
  return (
    <ul className="mt-2 space-y-2">
      {questions.map((q) => (
        <li key={q}>
          <button
            onClick={() => onAsk(q)}
            className="group flex w-full items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-left text-sm hover:border-accent"
          >
            <span className="flex-1">{q}</span>
            <ArrowIcon className="size-3.5 shrink-0 text-muted group-hover:text-accent" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function ViewLink({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-[13px] font-medium hover:border-accent hover:text-accent"
    >
      {icon}
      {label}
    </button>
  );
}

function meta(s: Step) {
  if (s.tool === "run_sql") return s.error ? "Failed" : `${s.rowCount?.toLocaleString()}${s.truncated ? "+" : ""} rows · ${s.ms} ms`;
  if (s.tool === "column_stats") return s.column;
  if (s.tool === "find_values") return `"${s.search}" in ${s.column} · ${s.values.length} found`;
  return s.chart.type === "bar" ? "Bar" : "Line";
}
