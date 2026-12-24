import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { ID, names, withDb } from "./db";
import type { Parsed } from "./csv";
import { removeOriginals } from "./storage";
import { findLinks, tableNames } from "./tables";
import type { Column, Dataset, Link, Row, Table } from "./types";

type Stored = { tables: Omit<Table, "sample">[]; links: Link[] };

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
export type Upload = { fileName: string; parsed: Parsed };

// Admin connection: the only path that writes. Every name is quoted, every value is a parameter.
// All files land in one schema, so one read-only role covers them and nothing else.
export async function loadDataset(files: Upload[], ownerToken: string): Promise<Dataset> {
  for (const { fileName, parsed } of files) {
    if (!parsed.rows.length || !parsed.columns.length) throw new BadFile(`No data rows found in ${fileName}.`);
    if (parsed.columns.length > 1600) throw new BadFile(`${fileName} has too many columns (Postgres allows 1600).`);
  }

  const id = randomUUID().replace(/-/g, "").slice(0, 12);
  const { schema, role } = names(id);
  const tableName = await tableNames(files.map((f) => f.fileName));
  const tables: Table[] = files.map(({ fileName, parsed: { columns, rows, cleaning } }, i) => ({
    name: tableName[i],
    fileName,
    rowCount: rows.length,
    columns,
    cleaning,
    sample: rows.slice(0, 5),
  }));
  const links = findLinks(files.map((f, i) => ({ name: tableName[i], parsed: f.parsed })));
  const ds: Dataset = { id, name: files.map((f) => f.fileName).join(" + "), tables, links };

  await withDb("admin", async (db) => {
    const q = (s: string) => db.escapeIdentifier(s);
    await db.query(`create schema ${q(schema)}`);
    await db.query(`create role ${q(role)} nologin`);
    await db.query(`grant usage on schema ${q(schema)} to ${q(role)}`);
    for (const [i, { parsed }] of files.entries()) {
      const table = `${q(schema)}.${q(tableName[i])}`;
      await createTable(db, table, parsed);
      await db.query(`grant select on ${table} to ${q(role)}`);
    }
    await db.query(`grant ${q(role)} to analyst_ro`);

    // The columns field holds everything but the samples, which are read from the tables.
    const stored: Stored = { tables: tables.map((t) => ({ ...t, sample: undefined })), links };
    await db.query(
      "insert into public.datasets (id, owner_token, file_name, row_count, columns, cleaning) values ($1, $2, $3, $4, $5, $6)",
      [id, ownerToken, ds.name, tables.reduce((n, t) => n + t.rowCount, 0), JSON.stringify(stored), "[]"],
    );
  });
  return ds;
}

async function createTable(db: Client, table: string, { columns, rows }: Parsed) {
  const q = (s: string) => db.escapeIdentifier(s);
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
    const { file_name, row_count, columns, cleaning } = rows[0];
    // Datasets from before several files were allowed: columns is a plain list, for one table.
    const { tables, links }: Stored = Array.isArray(columns)
      ? { tables: [{ name: "data", fileName: file_name, rowCount: row_count, columns, cleaning }], links: [] }
      : columns;

    const withSamples: Table[] = [];
    for (const t of tables) {
      const sample = await db.query<Row>(`select * from ${db.escapeIdentifier(names(id).schema)}.${db.escapeIdentifier(t.name)} limit 5`);
      withSamples.push({ ...t, sample: sample.rows });
    }
    return { id, name: file_name, tables: withSamples, links };
  });
}

export async function deleteDataset(id: string) {
  // The id will come from a URL; never put an unchecked one into DDL.
  if (!ID.test(id)) throw new Error("Bad dataset id");
  const { schema, role } = names(id);
  await withDb("admin", async (db) => {
    // Schema first: cascade removes the tables and the grants that would block dropping the role.
    await db.query(`drop schema if exists ${db.escapeIdentifier(schema)} cascade`);
    await db.query(`drop role if exists ${db.escapeIdentifier(role)}`);
    await db.query("delete from public.datasets where id = $1", [id]);
  });
  await removeOriginals(id).catch((e) => console.error("removing the original files failed", id, e));
}
