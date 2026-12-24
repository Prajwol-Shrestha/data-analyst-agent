// Files uploaded together: table names, which columns are seen as joins, dates, prompt size. No DB needed.
// pnpm tsx scripts/tables-check.mts
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { buildPrompt } from "../lib/agent";
import { parseCsv } from "../lib/csv";
import { parseUploads } from "../lib/files";
import { findLinks, tableNames } from "../lib/tables";
import { toolDefs } from "../lib/tools";

assert.deepEqual(await tableNames(["Any Name.csv"]), ["data"]);
assert.deepEqual(await tableNames(["Q1 Orders.csv", "Clientes México.xlsx"]), ["q1_orders", "clientes_mexico"]);
assert.deepEqual(await tableNames(["orders.csv", "Orders.xml"]), ["orders", "orders_2"]);
assert.deepEqual(await tableNames(["order.csv", "2024.csv", "pg_stats.csv", "数据.csv"]), ["t_order", "t_2024", "t_pg_stats", "t_file"]);

const links = (a: string, b: string) => findLinks([{ name: "orders", parsed: parseCsv(a) }, { name: "customers", parsed: parseCsv(b) }]);

// By value and name; qty also overlaps with id but has an unrelated name.
const customers = "id,name\n1,Ann\n2,Bo\n3,Cy\n4,Di";
assert.deepEqual(links("order_id,customer_id,qty\n901,1,2\n902,1,3\n903,2,1\n904,9,4", customers), [
  { from: "orders.customer_id", to: "customers.id", match: 66 },
]);
// Text keys match on values alone, whatever they're called.
assert.deepEqual(links("order_id,buyer\n901,Ann\n902,Ann\n903,Cy", customers), [{ from: "orders.buyer", to: "customers.name", match: 100 }]);
// Repeated on both sides: joining would multiply rows, so it isn't offered.
assert.deepEqual(links("order_id,city\n901,Oslo\n902,Oslo\n903,Rome", "name,city\nAnn,Oslo\nBo,Oslo\nCy,Rome"), []);
// Sharing a word isn't enough: a 1-5 rating always "matches" ids 1-5.
assert.deepEqual(links("order_id,customer_id,customer_rating\n901,1,2\n902,99,3\n903,2,1\n904,2,4", customers), [
  { from: "orders.customer_id", to: "customers.id", match: 66 },
]);
assert.deepEqual(links("order_id,num_customers\n901,1\n902,2\n903,2", customers), []);
assert.equal(links("order_id,buyer_customer_no\n901,1\n902,2\n903,2", customers).length, 1);
// Short forms don't count.
assert.deepEqual(links("order_id,cust_id\n901,1\n902,2\n903,2", customers), []);
// One stray text ID doesn't hide the link; the join needs a cast.
assert.deepEqual(links("order_id,customer_id\n901,1\n902,2\n903,guest\n904,2", customers), [
  { from: "orders.customer_id", to: "customers.id", match: 66, cast: true },
]);

// Hundreds of identical columns can't keep the server busy.
const wide = [Array.from({ length: 800 }, (_, i) => `c${i}`), Array(800).fill("x"), Array(800).fill("y")].join("\n");
const start = Date.now();
links(wide, wide);
assert.ok(Date.now() - start < 5000, `findLinks took ${Date.now() - start} ms`);

// The same written date is the same day in every file.
const days = async (...csvs: string[]) =>
  (await parseUploads(csvs.map((c, i) => ({ fileName: `${i}.csv`, data: Buffer.from(c) })))).map((u) => u.parsed.rows.at(-1)!.day);
assert.deepEqual(await days("day,v\n13/01/2024,1\n03/02/2024,2", "day,v\n03/02/2024,2"), ["2024-02-03", "2024-02-03"]);
assert.deepEqual(await days("day,v\n01/13/2024,1\n03/02/2024,2", "day,v\n03/02/2024,2"), ["2024-03-02", "2024-03-02"]);

// The unpacked limit covers the whole upload: 60 MB is fine alone, two of them aren't.
const bomb = Buffer.from(zipSync({ "xl/a.bin": new Uint8Array(60 * 1024 * 1024) }));
await assert.rejects(parseUploads([{ fileName: "a.xlsx", data: bomb }]), /valid/);
await assert.rejects(parseUploads([{ fileName: "a.xlsx", data: bomb }, { fileName: "b.xlsx", data: bomb }]), /unpack to over 100 MB/);

// Five wide files still fit in one request to the model.
const parsed = parseCsv(["a", "b", "c"].map((v, r) => Array.from({ length: 200 }, (_, i) => (r ? v.repeat(40) : `Long column name ${i}`)).join(",")).join("\n"));
const tables = [1, 2, 3, 4, 5].map((n) => ({ name: `t${n}`, fileName: `${n}.csv`, rowCount: 2, columns: parsed.columns, cleaning: [], sample: parsed.rows }));
const ds = { id: "x", name: "x", tables, links: [] };
const size = buildPrompt(ds).length + JSON.stringify(toolDefs(ds)).length;
assert.ok(size < 20_000, `prompt and tools are ${size} characters`);
console.log("tables-check ok");
