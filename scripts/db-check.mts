// Connects as the read-only role and proves what it can and can't do.
// pnpm tsx --env-file=.env.local scripts/db-check.mts
import { Client } from "pg";

const mustWork = ["select 1 as ok, current_user", "show transaction_read_only"];
const mustFail = [
  "create table t (x int)",
  "create temp table t (x int)",
  "select * from public.anything",
  "select extensions.uuid_generate_v4()",
  "select count(*) from auth.users",
  "select count(*) from storage.objects",
  "select pg_sleep(10)", // statement_timeout should kill it at 5s
];

const db = new Client({ connectionString: process.env.DATABASE_URL_READONLY });
await db.connect();
let bad = 0;

for (const sql of mustWork) {
  const { rows } = await db.query(sql);
  console.log("ok  ", sql, "→", JSON.stringify(rows[0]));
}
for (const sql of mustFail) {
  const t = Date.now();
  try {
    await db.query(sql);
    bad++;
    console.log("BAD ", sql, "→ succeeded");
  } catch (e) {
    console.log("ok  ", sql, "→", (e as Error).message, `(${Date.now() - t} ms)`);
  }
}

await db.end();
if (bad) process.exit(1);
