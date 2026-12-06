// Checks lib/grounding.ts, the "is every number from a tool result" rule. No DB needed.
// pnpm tsx scripts/grounding-check.mts
import assert from "node:assert/strict";
import { stepNumbers, ungrounded } from "../lib/grounding";

const texts = (answer: string, known: number[]) => ungrounded(answer, known).map((n) => n.text);

assert.deepEqual(texts("Total revenue is **$5,759.75**.", [5759.75]), []);
assert.deepEqual(texts("About 1,851 in total.", [1850.75]), [], "rounding is fine");
assert.deepEqual(texts("About 1,800 in total.", [1850.75]), ["1,800"], "rounding to the wrong place is not");
assert.deepEqual(texts("A loss of -120.", [120]), ["-120"], "sign must match");
assert.deepEqual(texts("In 2024, sales on March 2, 2024 were 410.", [410]), [], "years and dates aren't claims");
assert.deepEqual(texts("Kathmandu is 920.49 ahead.", [1330.49, 410]), ["920.49"], "math the model did itself");
assert.deepEqual(texts("1. Widget: $3,340\n2. Gadget: $1,009\n3) Gizmo: $410", [3340, 1009, 410]), [], "list markers aren't claims");
assert.deepEqual(texts("Refunded -$120.", [-120]), [], "-$120 is negative");
assert.deepEqual(texts("60% of orders shipped.", [0.6]), [], "percent of a ratio");
assert.deepEqual(texts("60% of orders shipped.", [60]), [], "percent already x100");
assert.deepEqual(texts("Sales peaked in Q1-Q2, the 3rd best stretch, 2-3 weeks long.", [2, 3]), [], "labels and ranges");
assert.deepEqual(texts("In 2024, from 2023 to 2024, and in March 2024, units were 2050.", [7]), ["2050"], "years as times only");
const step = { tool: "run_sql" as const, reason: "", sql: "", rows: [{ city: "Kathmandu" }, { city: "Pokhara" }] };
assert.deepEqual(texts("2 cities had shipped orders.", stepNumbers(step)), [], "row count of a result");
console.log("grounding-check ok");
