import { Client, types } from "pg";

// Read values back as Cells. pg's defaults: bigint/numeric → string, date → Date at local
// midnight (shifts the day in other timezones), boolean → true/false.
const num = (v: string) => (Number.isSafeInteger(Number(v)) || v.includes(".") ? Number(v) : v);
types.setTypeParser(types.builtins.INT8, num);
types.setTypeParser(types.builtins.NUMERIC, num);
types.setTypeParser(types.builtins.DATE, (v) => v);
// date_trunc('month', d) returns a timestamp. As text it can't shift into the previous month;
// midnight is dropped so it reads as a date. runSql sets the session to UTC.
const stamp = (v: string) => v.replace(/\+00$/, "").replace(/ 00:00:00$/, "");
types.setTypeParser(types.builtins.TIMESTAMP, stamp);
types.setTypeParser(types.builtins.TIMESTAMPTZ, stamp);
types.setTypeParser(types.builtins.BOOL, (v) => (v === "t" ? "true" : "false"));

export const ID = /^[a-z0-9]{12}$/;
export const names = (id: string) => ({ schema: `ds_${id}`, role: `ds_${id}_ro` });

// One short-lived client per call (serverless + pooler), one transaction: all of it lands or none.
// The read-only runner passes "begin read only"; nothing it does is kept.
export async function withDb<T>(url: "admin" | "readonly", fn: (db: Client) => Promise<T>) {
  const connectionString = url === "admin" ? process.env.DATABASE_URL_ADMIN : process.env.DATABASE_URL_READONLY;
  const db = new Client({ connectionString });
  await db.connect();
  try {
    await db.query(url === "admin" ? "begin" : "begin read only");
    const out = await fn(db);
    await db.query(url === "admin" ? "commit" : "rollback");
    return out;
  } catch (e) {
    await db.query("rollback").catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}
