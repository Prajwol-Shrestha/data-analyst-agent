// Runs one query against a dataset the way the agent will.
// pnpm tsx --env-file=.env.local scripts/sql.mts <dataset id> "select * from data"
import { runSql } from "../lib/run";

const [id, sql] = process.argv.slice(2);
if (!id || !sql) throw new Error('usage: scripts/sql.mts <dataset id> "<sql>"');

const r = await runSql(id, sql);
if ("error" in r) {
  console.log("error:", r.error);
} else {
  console.log(`${r.rows.length} rows${r.truncated ? " (truncated)" : ""} in ${r.ms} ms`);
  console.table(r.rows.slice(0, 10));
}
