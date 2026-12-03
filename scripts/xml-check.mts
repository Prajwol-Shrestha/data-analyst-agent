// pnpm tsx scripts/xml-check.mts   (no DB needed)
import assert from "node:assert";
import { parseXml } from "../lib/xml";
const one = (xml: string) => { const p = parseXml(xml); return { cols: p.columns.map((c) => c.name), rows: p.rows, note: p.cleaning[0] }; };

let r = one(`<?xml version="1.0"?><orders><order id="7"><customer><name>Ann</name><city>Oslo</city></customer><total>12.5</total></order></orders>`);
assert.deepStrictEqual(r.cols, ["customer_name", "customer_city", "total", "id"]);
assert.strictEqual(r.rows.length, 1);
assert.strictEqual(r.note, "Used each <order> element as a row");

// An element with attributes is never skipped as a wrapper, so its attributes aren't lost.
r = one(`<orders><order id="7"><customer><name>Ann</name></customer></order></orders>`);
assert.deepStrictEqual(r.cols, ["customer_name", "id"]);
r = one(`<orders count="1"><order><id>7</id><total>3</total></order></orders>`);
assert.deepStrictEqual(r.cols, ["order_id", "order_total", "count"]);

r = one(`<report><title>Q1</title><total>99</total></report>`);
assert.deepStrictEqual(r.cols, ["title", "total"]);

// Repeated records still win.
r = one(`<o><r><a>1</a></r><r><a>2</a></r></o>`);
assert.strictEqual(r.rows.length, 2);

assert.throws(() => parseXml(`<a>just text</a>`), /repeated records/);
console.log("ok");
