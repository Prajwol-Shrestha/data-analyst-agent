import { randomUUID } from "node:crypto";
import { ID, names, withDb } from "./db";
import type { Parsed } from "./csv";
import { removeOriginal } from "./storage";
import type { Column, Dataset, Row } from "./types";

const PG_TYPE: Record<Column["type"], string> = {
  integer: "bigint",
  numeric: "numeric",
  date: "date",
  boolean: "boolean",
  text: "text",
};
// A problem with the uploaded file itself; its message is safe to show the user.
export class BadFile extends Error {}

// Postgres caps one query at 65,535 parameters.
const MAX_PARAMS = 65535;
// Admin connection: the only path that writes. Every name is quoted, every value is a parameter.
export async function loadDataset({ columns, rows, cleaning }: Parsed, fileName: string, ownerToken: string) {
  if (!rows.length || !columns.length) throw new BadFile("No data rows found in the file.");
  if (columns.length > 1600) throw new BadFile("Too many columns (Postgres allows 1600).");

  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  const { schema, role } = names(id);

  return withDb("admin", async (db) => {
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
  return withDb("admin", async (db) => {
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
  await withDb("admin", async (db) => {
    // Schema first: cascade removes the table and the grants that would block dropping the role.
    await db.query(`drop schema if exists ${db.escapeIdentifier(schema)} cascade`);
    await db.query(`drop role if exists ${db.escapeIdentifier(role)}`);
    await db.query("delete from public.datasets where id = $1", [id]);
  });
  await removeOriginal(id).catch((e) => console.error("removing the original file failed", id, e));
}
