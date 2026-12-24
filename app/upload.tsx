"use client";

import Link from "next/link";
import { useState } from "react";
import { ColumnList, DataGrid } from "@/components/data-grid";
import { AlertIcon, ArrowIcon, CheckIcon, FileIcon, UploadIcon } from "@/components/icons";
import { Links, summary, TablePicker } from "@/components/tables";
import { MAX_FILES, type Dataset } from "@/lib/types";

type State =
  | { status: "idle" }
  | { status: "loading"; name: string }
  | { status: "ready"; ds: Dataset }
  | { status: "error"; message: string };

export function Upload() {
  const [state, setState] = useState<State>({ status: "idle" });
  const [dragging, setDragging] = useState(false);

  async function pick(files: File[]) {
    if (!files.length) return;
    if (files.length > MAX_FILES) {
      setState({ status: "error", message: `That's ${files.length} files. The limit is ${MAX_FILES} at a time.` });
      return;
    }
    const odd = files.find((f) => !/\.(csv|xlsx|xml)$/i.test(f.name));
    if (odd) {
      setState({ status: "error", message: `${odd.name} isn't a CSV, Excel (.xlsx) or XML file. Save it as one of those and try again.` });
      return;
    }
    setState({ status: "loading", name: files.length > 1 ? `${files.length} files` : files[0].name });
    const body = new FormData();
    for (const f of files) body.append("file", f);
    try {
      const res = await fetch("/api/upload", { method: "POST", body });
      const data = await res.json().catch(() => ({ error: "Upload failed. Try again." }));
      setState(res.ok ? { status: "ready", ds: data } : { status: "error", message: data.error });
    } catch {
      setState({ status: "error", message: "Couldn't reach the server. Check your connection and try again." });
    }
  }

  if (state.status === "ready") return <Preview ds={state.ds} onReset={() => setState({ status: "idle" })} />;

  return (
    <div className="mx-auto max-w-xl">
      <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Ask questions about your data</h1>
      <p className="mt-2 text-muted">
        Upload CSV, Excel or XML files and ask in plain language. You get an answer, plus the SQL and results behind it.
      </p>

      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick([...e.dataTransfer.files]);
        }}
        className={`mt-8 flex cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors has-focus-visible:border-accent has-focus-visible:ring-4 has-focus-visible:ring-accent/15 ${
          dragging ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-accent/50"
        }`}
      >
        <input type="file" multiple accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xml,text/xml,application/xml" className="sr-only" onChange={(e) => pick([...(e.target.files ?? [])])} />
        <span className="grid size-12 place-items-center rounded-xl bg-accent-soft text-accent">
          {state.status === "loading" ? (
            <span className="size-5 animate-spin rounded-full border-2 border-accent/30 border-t-accent" />
          ) : (
            <UploadIcon className="size-5" />
          )}
        </span>
        {state.status === "loading" ? (
          <span className="mt-4 font-medium">Reading {state.name}…</span>
        ) : (
          <>
            <span className="mt-4 font-medium">
              Drop CSV, Excel or XML files here, or <span className="text-accent">browse</span>
            </span>
            <span className="mt-1 text-sm text-muted">Pick up to {MAX_FILES} together to ask questions across them</span>
          </>
        )}
      </label>

      {state.status === "error" && (
        <p role="alert" className="mt-3 flex gap-2.5 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
          <AlertIcon className="mt-0.5 size-4 shrink-0" />
          {state.message}
        </p>
      )}

      <div className="mt-10 grid gap-6 text-sm sm:grid-cols-2">
        <div>
          <p className="font-medium">Cleaned up for you</p>
          <p className="mt-1 text-muted">Title rows, $ and % signs, thousand separators, and blanks like N/A.</p>
        </div>
        <div>
          <p className="font-medium">Not supported yet</p>
          <p className="mt-1 text-muted">Old .xls files, PDFs, merged cells, multi-row headers, or several tables in one sheet.</p>
        </div>
      </div>
    </div>
  );
}

function Preview({ ds, onReset }: { ds: Dataset; onReset: () => void }) {
  const [picked, setPicked] = useState(0);
  const table = ds.tables[picked];
  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-center gap-4">
        <span className="grid size-11 place-items-center rounded-xl bg-accent-soft text-accent">
          <FileIcon className="size-5" />
        </span>
        <div className="mr-auto">
          <h1 className="text-xl font-semibold tracking-tight">{ds.name}</h1>
          <p className="text-sm text-muted">
            {summary(ds)} · ready to query
          </p>
        </div>
        <button onClick={onReset} className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium hover:bg-subtle">
          {ds.tables.length > 1 ? "Use different files" : "Use a different file"}
        </button>
        <Link
          href={`/d/${ds.id}`}
          className="flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-surface hover:opacity-90"
        >
          Start asking
          <ArrowIcon className="size-4" />
        </Link>
      </div>

      {ds.tables.length > 1 && (
        <section className="mt-8 rounded-2xl border border-line bg-surface px-5 py-4">
          <h2 className="mb-3 font-semibold">How the files connect</h2>
          <Links links={ds.links} />
        </section>
      )}

      <div className="mt-8 space-y-5">
        <TablePicker ds={ds} value={picked} onChange={setPicked} />
        <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
        <section className="rounded-2xl border border-line bg-surface px-5 py-4">
          <h2 className="font-semibold">Columns</h2>
          <p className="mb-2 text-sm text-muted">Names are cleaned up for SQL; your original header is in quotes.</p>
          <ColumnList columns={table.columns} />
        </section>

        <section className="rounded-2xl border border-line bg-surface px-5 py-4">
          <h2 className="mb-3 font-semibold">What we cleaned</h2>
          <ul className="space-y-3 text-sm">
            {table.cleaning.map((c) => (
              <li key={c} className="flex gap-2.5">
                <CheckIcon className="mt-0.5 size-4 shrink-0 text-accent" />
                <span>{c}</span>
              </li>
            ))}
            {table.cleaning.length === 0 && <li className="text-muted">Nothing needed fixing.</li>}
          </ul>
        </section>
        </div>
      </div>

      <section className="mt-5 overflow-hidden rounded-2xl border border-line bg-surface">
        <h2 className="px-6 pt-4 pb-3 font-semibold">Sample rows</h2>
        <DataGrid rows={table.sample} />
        <p className="px-6 py-3 text-xs text-muted">
          First {table.sample.length} of {table.rowCount.toLocaleString()} rows
        </p>
      </section>
    </div>
  );
}
