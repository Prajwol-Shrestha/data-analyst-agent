import { randomUUID } from "node:crypto";
import { Client, types } from "pg";
import type { Parsed } from "./csv";
import type { Column, Dataset, Row } from "./types";

// Read values back as Cells. pg's defaults: bigint/numeric → string, date → Date at local
// midnight (shifts the day in other timezones), boolean → true/false.
const num = (v: string) => (Number.isSafeInteger(Number(v)) || v.includes(".") ? Number(v) : v);
types.setTypeParser(types.builtins.INT8, num);
types.setTypeParser(types.builtins.NUMERIC, num);
types.setTypeParser(types.builtins.DATE, (v) => v);
types.setTypeParser(types.builtins.BOOL, (v) => (v === "t" ? "true" : "false"));

const PG_TYPE: Record<Column["type"], string> = {
  integer: "bigint",
  numeric: "numeric",
  date: "date",
  boolean: "boolean",
  text: "text",
};
// Postgres caps one query at 65,535 parameters.
const MAX_PARAMS = 65535;
const ID = /^[a-z0-9]{12}$/;

export const names = (id: string) => ({ schema: `ds_${id}`, role: `ds_${id}_ro` });

// Admin connection: the only path that writes. Every name is quoted, every value is a parameter.
export async function loadDataset({ columns, rows, cleaning }: Parsed, fileName: string, ownerToken: string) {
  if (!rows.length || !columns.length) throw new Error("No data rows found");
  if (columns.length > 1600) throw new Error("Too many columns (Postgres allows 1600)");

  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  const { schema, role } = names(id);

  return withAdmin(async (db) => {
    const q = (s: string) => db.escapeIdentifier(s);
    const table = `${q(schema)}.data`;

    await db.query(`create schema ${q(schema)}`);
    await db.query(`create table ${table} (${columns.map((c) => `${q(c.name)} ${PG_TYPE[c.type]}`).join(", ")})`);

    const cols = columns.map((c) => q(c.name)).join(", ");
    // Each batch is a round trip to the DB, so make them as big as the parameter cap allows.
    const batch = Math.floor(MAX_PARAMS / columns.length);
    for (let i = 0; i < rows.length; i += batch) {
      const chunk = rows.slice(i, i + batch);
      const groups = chunk.map((_, r) => `(${columns.map((_, c) => `$${r * columns.length + c + 1}`).join(", ")})`);
      const values = chunk.flatMap((row) => columns.map((c) => row[c.name] ?? null));
      await db.query(`insert into ${table} (${cols}) values ${groups.join(", ")}`, values);
    }

    await db.query(`create role ${q(role)} nologin`);
    await db.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
    await db.query(`grant select on ${table} to ${q(role)}`);
    await db.query(`grant ${q(role)} to analyst_ro`);

    await db.query(
      "insert into public.datasets (id, owner_token, file_name, row_count, columns, cleaning) values ($1, $2, $3, $4, $5, $6)",
      [id, ownerToken, fileName, rows.length, JSON.stringify(columns), JSON.stringify(cleaning)],
    );
    return id;
  });
}

// Returns null both for "no such dataset" and "not yours", so ids can't be probed.
export async function getDataset(id: string, ownerToken: string): Promise<Dataset | null> {
  if (!ID.test(id)) return null;
  return withAdmin(async (db) => {
    const { rows } = await db.query(
      "select file_name, row_count, columns, cleaning from public.datasets where id = $1 and owner_token = $2",
      [id, ownerToken],
    );
    if (!rows[0]) return null;
    const sample = await db.query<Row>(`select * from ${db.escapeIdentifier(names(id).schema)}.data limit 5`);
    const { file_name, row_count, columns, cleaning } = rows[0];
    return { id, fileName: file_name, rowCount: row_count, columns, cleaning, sample: sample.rows };
  });
}

export function toDataset(id: string, fileName: string, { columns, rows, cleaning }: Parsed): Dataset {
  return { id, fileName, rowCount: rows.length, columns, cleaning, sample: rows.slice(0, 5) };
}

export async function deleteDataset(id: string) {
  // The id will come from a URL; never put an unchecked one into DDL.
  if (!ID.test(id)) throw new Error("Bad dataset id");
  const { schema, role } = names(id);
  await withAdmin(async (db) => {
    // Schema first: cascade removes the table and the grants that would block dropping the role.
    await db.query(`drop schema if exists ${db.escapeIdentifier(schema)} cascade`);
    await db.query(`drop role if exists ${db.escapeIdentifier(role)}`);
    await db.query("delete from public.datasets where id = $1", [id]);
  });
}

// One short-lived client per call (serverless + pooler), one transaction: all of it lands or none.
async function withAdmin<T>(fn: (db: Client) => Promise<T>) {
  const db = new Client({ connectionString: process.env.DATABASE_URL_ADMIN });
  await db.connect();
  try {
    await db.query("begin");
    const out = await fn(db);
    await db.query("commit");
    return out;
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally {
    await db.end();
  }
}
