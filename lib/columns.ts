import { yearsIn } from "./grounding";
import type { Column, Dataset, Table } from "./types";

// Looking up a dataset's columns. Apart from tables.ts because the browser uses this too, and
// tables.ts pulls in the SQL parser.

export type ColumnRef = { table: Table; column: Column; label: string };

// Every column with the name the model uses for it: "city" with one table, "customers.city" with several.
export function columnRefs(ds: Dataset): ColumnRef[] {
  return ds.tables.flatMap((table) =>
    table.columns.map((column) => ({ table, column, label: ds.tables.length > 1 ? `${table.name}.${column.name}` : column.name })),
  );
}

// Accepts a bare name too, when only one table has it.
export function findColumn(ds: Dataset, name: unknown): ColumnRef | undefined {
  const refs = columnRefs(ds);
  const exact = refs.find((r) => r.label === name);
  if (exact) return exact;
  const bare = refs.filter((r) => r.column.name === name);
  return bare.length === 1 ? bare[0] : undefined;
}

// Sizes the prompt states and years in its sample rows, so an answer may repeat them without a query.
export const datasetNumbers = (ds: Dataset) => [
  ds.tables.length,
  ...ds.tables.flatMap((t) => [t.rowCount, t.columns.length]),
  ...ds.links.map((l) => l.match),
  ...yearsIn(ds.tables.map((t) => t.sample)),
];
