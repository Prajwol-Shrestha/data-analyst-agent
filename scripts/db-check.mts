// Connects as the read-only role and proves what it can and can't do.
// Loads two throwaway datasets (A with two tables, B with one) to prove one dataset's role can
// read all of its own tables and none of another's.
// pnpm tsx --env-file=.env.local scripts/db-check.mts
import { Client } from "pg";
import { names } from "../lib/db";
import { deleteDataset, loadDataset } from "../lib/load";
import { runSql } from "../lib/run";

const tiny = { columns: [{ name: "x", original: "x", type: "integer" as const }], rows: [{ x: 1 }], cleaning: [] };
const A = names((await loadDataset([{ fileName: "one.csv", parsed: tiny }, { fileName: "two.csv", parsed: tiny }], "check")).id);
const B = names((await loadDataset([{ fileName: "b.csv", parsed: tiny }], "check")).id);

// [sql, role to switch to first]
type Check = [string, string?];
const mustWork: Check[] = [
  ["select 1 as ok, current_user"],
  ["show transaction_read_only"],
  [`select count(*) from ${A.schema}.one join ${A.schema}.two using (x)`, A.role],
];
const mustFail: Check[] = [
  ["create table t (x int)"],
  ["create temp table t (x int)"],
  ["select * from public.anything"],
  ["select * from public.datasets"],
  ["select extensions.uuid_generate_v4()"],
  ["select count(*) from auth.users"],
  ["select count(*) from storage.objects"],
  ["select pg_sleep(10)"], // statement_timeout should kill it at 5s
  [`select count(*) from ${A.schema}.one`], // NOINHERIT: no access until the server sets the role
  [`select count(*) from ${B.schema}.data`, A.role],
  [`create table ${A.schema}.t (x int)`, A.role],
];

const db = new Client({ connectionString: process.env.DATABASE_URL_READONLY });
await db.connect();
let bad = 0;

async function run([sql, role]: Check) {
  if (!role) return db.query(sql);
  await db.query("begin");
  try {
    await db.query(`set local role ${db.escapeIdentifier(role)}`);
    return await db.query(sql);
  } finally {
    await db.query("rollback");
  }
}
const label = ([sql, role]: Check) => (role ? `[${role}] ${sql}` : sql);

try {
  for (const c of mustWork) {
    const { rows } = await run(c);
    console.log("ok  ", label(c), "→", JSON.stringify(rows[0]));
  }
  for (const c of mustFail) {
    const t = Date.now();
    try {
      await run(c);
      bad++;
      console.log("BAD ", label(c), "→ succeeded");
    } catch (e) {
      console.log("ok  ", label(c), "→", (e as Error).message, `(${Date.now() - t} ms)`);
    }
  }
  // A month must stay the same month whatever timezone the server or this machine is in.
  const month = JSON.stringify(await runSql(A.schema.slice(3), "select date_trunc('month', date '2024-05-10') as m"));
  const same = month.includes('"m":"2024-05-01"');
  if (!same) bad++;
  console.log(same ? "ok  " : "BAD ", "date_trunc keeps the month →", month);
} finally {
  await db.end();
  for (const { schema } of [A, B]) await deleteDataset(schema.slice(3));
}
if (bad) process.exit(1);
