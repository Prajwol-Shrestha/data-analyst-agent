// pnpm tsx --env-file=.env.local scripts/load.mts samples/messy_sales.csv
// pnpm tsx --env-file=.env.local scripts/load.mts eval/data/orders.csv eval/data/customers.csv   one dataset, two tables
// pnpm tsx --env-file=.env.local scripts/load.mts --delete <id>
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { Client } from "pg";
import { parseUploads } from "../lib/files";
import { names } from "../lib/db";
import { deleteDataset, loadDataset } from "../lib/load";

const args = process.argv.slice(2);
const [arg, id] = args;
if (!arg) throw new Error("usage: scripts/load.mts <file.csv|.xlsx|.xml>... | --delete <id>");

if (arg === "--delete") {
  await deleteDataset(id);
  console.log("deleted", id);
} else {
  const uploads = await parseUploads(args.map((f) => ({ fileName: basename(f), data: readFileSync(f) })));
  const ds = await loadDataset(uploads, "dev");
  console.log(`id ${ds.id}`);

  // Read it back to check the row counts and how the types landed.
  const db = new Client({ connectionString: process.env.DATABASE_URL_ADMIN });
  await db.connect();
  for (const t of ds.tables) {
    const { rows } = await db.query(`select count(*)::int as n from ${names(ds.id).schema}.${t.name}`);
    const sample = await db.query(`select * from ${names(ds.id).schema}.${t.name} limit 3`);
    console.log(`${t.name}: parsed ${t.rowCount} rows, table has ${rows[0].n}`);
    console.table(sample.rows);
  }
  await db.end();
  if (ds.links.length) console.table(ds.links);
}
