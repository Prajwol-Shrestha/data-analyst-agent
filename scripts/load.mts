// pnpm tsx --env-file=.env.local scripts/load.mts samples/messy_sales.csv
// pnpm tsx --env-file=.env.local scripts/load.mts --delete <id>
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { Client } from "pg";
import { fileKind, parseFile } from "../lib/files";
import { names } from "../lib/db";
import { deleteDataset, loadDataset } from "../lib/load";

const [arg, id] = process.argv.slice(2);
if (!arg) throw new Error("usage: scripts/load.mts <file.csv|.xlsx|.xml> | --delete <id>");

if (arg === "--delete") {
  await deleteDataset(id);
  console.log("deleted", id);
} else {
  const parsed = await parseFile(fileKind(arg) ?? "csv", readFileSync(arg));
  const newId = await loadDataset(parsed, basename(arg), "dev");

  // Read it back to check the row count and how the types landed.
  const db = new Client({ connectionString: process.env.DATABASE_URL_ADMIN });
  await db.connect();
  const { rows } = await db.query(`select count(*)::int as n from ${names(newId).schema}.data`);
  const sample = await db.query(`select * from ${names(newId).schema}.data limit 3`);
  await db.end();

  console.log(`id ${newId}: parsed ${parsed.rows.length} rows, table has ${rows[0].n}`);
  console.table(sample.rows);
}
