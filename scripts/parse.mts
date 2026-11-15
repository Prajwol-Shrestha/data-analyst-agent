// pnpm tsx scripts/parse.mts samples/messy_sales.csv
import { readFileSync } from "node:fs";
import { parseCsv } from "../lib/csv";

const file = process.argv[2];
if (!file) throw new Error("usage: pnpm tsx scripts/parse.mts <file.csv>");

const { columns, rows, cleaning } = parseCsv(readFileSync(file, "utf8"));
console.log(`${rows.length} rows\n`);
console.table(columns);
console.log("\ncleaning:", cleaning);
console.table(rows.slice(0, 5));
