"use client";

import { useState } from "react";
import { Chart } from "@/components/chart";
import { ColumnList, DataGrid, toCsv } from "@/components/data-grid";
import { CheckIcon, CopyIcon, DownloadIcon } from "@/components/icons";
import { Links, TablePicker } from "@/components/tables";
import type { Dataset, Row, Step } from "@/lib/types";
import { TOOL } from "./answer";

export type Tab = "dataset" | "result" | "sql" | "chart";

// The tab a step opens on: a chart step shows its chart, every other step its result.
export const tabFor = (s: Step): Tab => (s.tool === "show_chart" ? "chart" : "result");

// The right-hand pane (a full-screen sheet on phones). It shows one answer's steps: `step` is the
// selected one. Tabs belong to the answer, not the step: Result/SQL show the selected query (or,
// on the chart step, the query the chart was built from) and Chart shows the answer's chart.
export function Workbench({
  ds,
  steps,
  step,
  tab,
  open,
  onTab,
  onStep,
  onClose,
}: {
  ds: Dataset;
  steps: Step[];
  step: number | null;
  tab: Tab;
  open: boolean;
  onTab: (tab: Tab) => void;
  onStep: (step: number) => void;
  onClose: () => void;
}) {
  const chartIdx = steps.findIndex((s) => s.tool === "show_chart");
  const chartStep = steps[chartIdx];
  const chart = chartStep?.tool === "show_chart" ? chartStep.chart : undefined;
  const dataIdx =
    step !== null && steps[step]?.tool === "show_chart"
      ? steps.findLastIndex((s, i) => i < step && s.tool === "run_sql" && !s.error)
      : (step ?? -1);
  const dataStep = steps[dataIdx];

  const tabs: [Tab, string][] = [["dataset", "Dataset"]];
  if (dataStep) tabs.push(["result", "Result"]);
  if (dataStep?.tool === "run_sql") tabs.push(["sql", "SQL"]);
  if (chart) tabs.push(["chart", "Chart"]);
  // Names the CSV downloads: "orders", or "orders-customers".
  const file = ds.tables.map((t) => t.fileName.replace(/\.\w+$/, "")).join("-");
  const active = tabs.some(([k]) => k === tab) ? tab : "dataset";

  function openTab(key: Tab) {
    onTab(key);
    // Keep the highlighted step in the timeline in sync with what the pane shows.
    if (step === null) return;
    if (key === "chart") onStep(chartIdx);
    if (key === "result" || key === "sql") onStep(dataIdx);
  }

  return (
    <section className={`min-w-0 flex-1 flex-col bg-surface ${open ? "fixed inset-0 z-30 flex" : "hidden lg:flex"}`}>
      <nav className="flex h-12 shrink-0 items-end gap-6 border-b border-line px-6" aria-label="Workbench">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            onClick={() => openTab(key)}
            aria-current={active === key ? "page" : undefined}
            className={`-mb-px border-b-2 pb-3 text-sm font-medium transition-colors ${
              active === key ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
        <button onClick={onClose} className="mb-2.5 ml-auto rounded-lg border border-line px-3 py-1 text-sm lg:hidden">
          Close
        </button>
      </nav>

      <div className="flex min-h-0 flex-1 flex-col">
        {active === "chart" && chartStep && chart ? (
          <>
            <StepHeader n={chartIdx + 1} step={chartStep} file={file} />
            <Chart chart={chart} />
          </>
        ) : active !== "dataset" && dataStep ? (
          <>
            <StepHeader n={dataIdx + 1} step={dataStep} file={file} />
            <Bench tab={active} step={dataStep} />
          </>
        ) : (
          <DatasetView ds={ds} />
        )}
      </div>
    </section>
  );
}

function StepHeader({ n, step, file }: { n: number; step: Step; file: string }) {
  const failed = step.tool === "run_sql" && !!step.error;
  const rows = stepRows(step);
  return (
    <div className="flex shrink-0 items-start gap-4 border-b border-line px-6 py-4">
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted">
          Step {n} · {TOOL[step.tool].label}
          {failed && <span className="text-danger"> · failed</span>}
        </p>
        <p className="mt-1 text-[15px]">{step.reason}</p>
      </div>
      {rows?.length ? (
        <button
          onClick={() => download(rows, `${file}-step-${n}.csv`)}
          title={step.tool === "run_sql" && step.truncated ? "The query stopped at 1,000 rows, so the file has those." : undefined}
          className="ml-auto flex shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[13px] font-medium hover:border-accent hover:text-accent"
        >
          <DownloadIcon className="size-3.5" />
          CSV
        </button>
      ) : null}
    </div>
  );
}

function stepRows(step: Step): Row[] | undefined {
  if (step.tool === "run_sql") return step.rows;
  if (step.tool === "find_values") return step.values;
  if (step.tool === "show_chart") return step.chart.rows;
}

function download(rows: Row[], name: string) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  // Safari can still be reading the blob right after click().
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Bench({ tab, step }: { tab: Tab; step: Step }) {
  if (tab === "sql" && step.tool === "run_sql") return <SqlView sql={step.sql} />;

  if (step.tool === "run_sql") {
    return step.error ? (
      <div className="px-6 py-5">
        <p className="rounded-lg bg-danger-soft px-4 py-3 font-mono text-[13px] text-danger">{step.error}</p>
        <p className="mt-3 max-w-prose text-sm text-muted">
          This error went back to the model as the tool result, so it could fix the query. The next step shows the
          retry.
        </p>
      </div>
    ) : (
      <DataGrid rows={step.rows ?? []} bars truncated={step.truncated} />
    );
  }

  if (step.tool === "find_values") {
    return step.values.length ? (
      <DataGrid rows={step.values} bars />
    ) : (
      <p className="px-6 py-5 text-sm text-muted">
        No value in <span className="font-mono">{step.column}</span> contains “{step.search}”.
      </p>
    );
  }

  if (step.tool === "column_stats") {
    return (
      <div className="px-6 py-5">
        <p className="mb-3 font-mono text-sm">{step.column}</p>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {Object.entries(step.stats).map(([k, v]) => (
            <div key={k} className="rounded-xl border border-line px-4 py-3">
              <dt className="text-xs text-muted">{k.replace(/_/g, " ")}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{typeof v === "number" ? v.toLocaleString() : v}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  return null;
}

function DatasetView({ ds }: { ds: Dataset }) {
  const [picked, setPicked] = useState(0);
  const table = ds.tables[picked];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {ds.tables.length > 1 && (
        <>
          <section className="border-b border-line px-6 pt-5 pb-6">
            <h3 className="mb-3 font-semibold">How the files connect</h3>
            <Links links={ds.links} />
          </section>
          <div className="px-6 pt-5">
            <TablePicker ds={ds} value={picked} onChange={setPicked} />
          </div>
        </>
      )}
      <section className="px-6 pt-5 pb-6">
        <h3 className="mb-1 font-semibold">Columns</h3>
        <p className="mb-3 text-sm text-muted">What the agent sees, including types inferred from your file.</p>
        <div className="max-w-2xl">
          <ColumnList columns={table.columns} />
        </div>
      </section>
      {table.cleaning.length > 0 && (
        <section className="border-t border-line px-6 pt-5 pb-6">
          <h3 className="mb-3 font-semibold">What we cleaned</h3>
          <ul className="max-w-2xl space-y-2 text-sm">
            {table.cleaning.map((c) => (
              <li key={c} className="flex gap-2.5">
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-accent" />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="border-t border-line pt-5">
        <h3 className="mb-3 px-6 font-semibold">Sample rows</h3>
        <DataGrid rows={table.sample} />
        <p className="px-6 py-3 text-xs text-muted">
          First {table.sample.length} of {table.rowCount.toLocaleString()} rows
        </p>
      </section>
    </div>
  );
}

const KEYWORDS =
  /\b(select|from|where|group by|order by|having|limit|with|as|and|or|not|in|is|null|join|left|inner|on|desc|asc|case|when|then|else|end|distinct)\b/i;

function SqlView({ sql }: { sql: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
      <div className="relative rounded-xl bg-subtle">
        <button
          onClick={async () => {
            await navigator.clipboard.writeText(sql);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="absolute top-2.5 right-2.5 flex items-center gap-1.5 rounded-md bg-surface px-2 py-1 text-xs font-medium shadow-xs hover:text-accent"
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
        <pre className="overflow-x-auto py-4 pr-20 font-mono text-[13px] leading-6">
          {sql.split("\n").map((line, i) => (
            <div key={i} className="flex">
              <span className="w-10 shrink-0 pr-4 text-right text-muted select-none">{i + 1}</span>
              <code>
                {/* split() with a capture group keeps the keywords at odd indexes. */}
                {line.split(new RegExp(KEYWORDS.source, "gi")).map((p, j) =>
                  j % 2 ? (
                    <span key={j} className="font-medium text-accent">
                      {p}
                    </span>
                  ) : (
                    p
                  ),
                )}
              </code>
            </div>
          ))}
        </pre>
      </div>
    </div>
  );
}
