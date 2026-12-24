import type { Dataset, Link } from "@/lib/types";

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

// "200 rows · 8 columns", or "2 tables · 260 rows".
export function summary({ tables }: Dataset) {
  const rows = plural(tables.reduce((n, t) => n + t.rowCount, 0), "row");
  return tables.length > 1 ? `${plural(tables.length, "table")} · ${rows}` : `${rows} · ${plural(tables[0].columns.length, "column")}`;
}

// Switches between a dataset's tables. Nothing to pick with one.
export function TablePicker({ ds, value, onChange }: { ds: Dataset; value: number; onChange: (i: number) => void }) {
  if (ds.tables.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Tables">
      {ds.tables.map((t, i) => (
        <button
          key={t.name}
          onClick={() => onChange(i)}
          aria-pressed={i === value}
          title={t.fileName}
          className={`rounded-lg border px-3 py-1.5 font-mono text-[13px] ${
            i === value ? "border-accent bg-accent-soft text-accent" : "border-line hover:bg-subtle"
          }`}
        >
          {t.name}
        </button>
      ))}
    </div>
  );
}

export function Links({ links }: { links: Link[] }) {
  if (!links.length) return <p className="text-sm text-muted">No matching columns found. You can still ask about each file.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {links.map((l) => (
        <li key={l.from + l.to} className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-[13px]">
            {l.from} <span className="text-muted">=</span> {l.to}
          </span>
          <span className="text-xs text-muted">{l.match}% of values match</span>
        </li>
      ))}
    </ul>
  );
}
