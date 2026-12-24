import { ID, names, withDb } from "./db";
import { checkSql } from "./guard";
import type { Row } from "./types";

const MAX_ROWS = 1000;

export type SqlResult =
  | { columns: string[]; rows: Row[]; truncated: boolean; ms: number }
  | { error: string };

// Runs the model's SQL as the dataset's read-only role. The caller must already have checked
// that the dataset belongs to the user. Errors come back as values so the model can fix its query.
export async function runSql(datasetId: string, sql: string): Promise<SqlResult> {
  if (!ID.test(datasetId)) return { error: "Unknown dataset." };
  const checked = await checkSql(sql);
  if ("error" in checked) return checked;
  const { schema, role } = names(datasetId);

  try {
    return await withDb("readonly", async (db) => {
      // One round trip for all four. SET LOCAL ends with the transaction.
      await db.query(
        `set local role ${db.escapeIdentifier(role)}; set local statement_timeout = '5s'; set local timezone = 'UTC'; set local search_path = ${db.escapeIdentifier(schema)}`,
      );
      const t = Date.now();
      // The newline keeps a trailing "-- comment" from swallowing the ")".
      // ponytail: Postgres doesn't promise an inner ORDER BY survives the wrapper; it does in practice for this shape.
      const res = await db.query<unknown[]>({
        text: `select * from (\n${checked.sql}\n) as q limit ${MAX_ROWS + 1}`,
        rowMode: "array",
      });
      const ms = Date.now() - t;

      // Array rows keep duplicate column names (select a.x, b.x); give the repeats a suffix.
      const used = new Set<string>();
      const columns = res.fields.map(({ name }) => {
        let n = name;
        for (let i = 2; used.has(n); i++) n = `${name}_${i}`;
        used.add(n);
        return n;
      });
      const rows = res.rows.slice(0, MAX_ROWS).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])) as Row);
      return { columns, rows, truncated: res.rows.length > MAX_ROWS, ms };
    });
  } catch (e) {
    const err = e as Error & { code?: string; severity?: string };
    if (err.code === "57014") return { error: "The query took longer than 5 seconds. Aggregate or filter more." };
    // Postgres errors (bad column, bad cast...) help the model; connection errors don't, and may hold details.
    if (err.severity) return { error: err.message };
    console.error("runSql failed", e);
    return { error: "The database is unavailable right now." };
  }
}
