// pnpm tsx scripts/parse.mts samples/messy_sales.csv
import { readFileSync } from "node:fs";
import { fileKind, parseFile } from "../lib/files";

const file = process.argv[2];
if (!file) throw new Error("usage: pnpm tsx scripts/parse.mts <file.csv|.xlsx|.xml>");

const { columns, rows, cleaning } = await parseFile(fileKind(file) ?? "csv", readFileSync(file));
console.log(`${rows.length} rows\n`);
console.table(columns);
console.log("\ncleaning:", cleaning);
console.table(rows.slice(0, 5));
