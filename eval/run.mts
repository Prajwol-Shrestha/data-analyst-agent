// Scores the agent on known questions. Loads each CSV fresh, asks every question, deletes the data.
// pnpm tsx --env-file=.env.local eval/run.mts            all datasets
// pnpm tsx --env-file=.env.local eval/run.mts weather    one dataset
// pnpm tsx --env-file=.env.local eval/run.mts --refs     only print the answer keys (no model calls)
// pnpm tsx --env-file=.env.local eval/run.mts --q=rain   only questions containing "rain"
import { readFileSync } from "node:fs";
import { runAgent } from "../lib/agent";
import { parseCsv } from "../lib/csv";
import { datasetNumbers } from "../lib/columns";
import { numbersIn, sameAt, stepNumbers, ungrounded, yearsIn } from "../lib/grounding";
import { withDb } from "../lib/db";
import { deleteDataset, getDataset, loadDataset } from "../lib/load";
import { runSql } from "../lib/run";
import type { Cell, Dataset, Step } from "../lib/types";
import { EVAL, type Question } from "./questions";

const args = process.argv.slice(2);
const refsOnly = args.includes("--refs");
const only = args.find((a) => !a.startsWith("--"));
const match = args.find((a) => a.startsWith("--q="))?.slice(4).toLowerCase() ?? "";
const files = Object.keys(EVAL).filter((f) => (!only || f.startsWith(only)) && EVAL[f].some((q) => q.q.toLowerCase().includes(match)));

const REFUSAL = /can(no|['’])t|unable|doesn['’]?t (contain|include|have|provide)|does not (contain|include|have|provide)|not (available|included|in the data)|no (information|data)/i;
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Outcome = { pass: boolean; why: string; answer: string; steps: number; seconds: number };
const results: { file: string; q: string; o: Outcome }[] = [];

// A run stopped with Ctrl-C skips its cleanup; remove what earlier runs left behind.
const leftovers = await withDb("admin", (db) => db.query<{ id: string }>("select id from public.datasets where owner_token = 'eval'"));
for (const { id } of leftovers.rows) await deleteDataset(id);

for (const file of files) {
  // "a.csv + b.csv" is one dataset with two tables.
  const uploads = file.split(" + ").map((f) => ({ fileName: f, parsed: parseCsv(readFileSync(new URL(`./data/${f}`, import.meta.url), "utf8")) }));
  const { id } = await loadDataset(uploads, "eval");
  try {
    const ds = (await getDataset(id, "eval"))!;
    console.log(`\n=== ${file} (${ds.tables.map((t) => `${t.name}: ${t.rowCount} rows`).join(", ")})`);
    for (const question of EVAL[file].filter((q) => q.q.toLowerCase().includes(match))) {
      const expected = question.sql ? await answerKey(ds, question.sql) : [];
      if (refsOnly) {
        console.log(`  ${question.q}\n    → ${question.kind ?? JSON.stringify(expected)}`);
        continue;
      }
      const o = await score(ds, question, expected);
      results.push({ file, q: question.q, o });
      console.log(`${o.pass ? "✓" : "✗"} ${question.q}  (${o.steps} steps, ${o.seconds}s)`);
      console.log(`    ${o.answer.replace(/\s+/g, " ").slice(0, 220)}`);
      if (!o.pass) console.log(`    ✗ ${o.why}`);
    }
  } finally {
    await deleteDataset(id);
  }
}

if (!refsOnly) {
  console.log("\n=== Summary");
  for (const file of files) {
    const rs = results.filter((r) => r.file === file);
    console.log(`  ${file.padEnd(28)} ${rs.filter((r) => r.o.pass).length}/${rs.length}`);
  }
  const passed = results.filter((r) => r.o.pass).length;
  const avg = (k: "steps" | "seconds") => (results.reduce((s, r) => s + r.o[k], 0) / results.length).toFixed(1);
  console.log(`  ${"total".padEnd(28)} ${passed}/${results.length} (${Math.round((100 * passed) / results.length)}%), avg ${avg("steps")} steps, ${avg("seconds")}s`);
}

async function answerKey(ds: Dataset, sql: string) {
  const r = await runSql(ds.id, sql);
  if ("error" in r) throw new Error(`Reference SQL failed: ${sql}\n${r.error}`);
  return r.rows.flatMap((row) => Object.values(row));
}

async function score(ds: Dataset, question: Question, expected: Cell[]): Promise<Outcome> {
  const t = Date.now();
  let answer = "";
  let error = "";
  let steps: Step[] = [];
  // Free-tier rate limits: on "busy", wait and ask the whole question again.
  for (let attempt = 0; attempt < 4; attempt++) {
    [answer, error, steps] = ["", "", []];
    for await (const ev of runAgent(ds, [{ role: "user", content: question.q }])) {
      if (ev.type === "text") answer += ev.delta;
      if (ev.type === "discard") answer = "";
      if (ev.type === "step") steps.push(ev.step);
      if (ev.type === "error") error = ev.message;
    }
    if (!error.includes("busy")) break;
    await sleep(30_000);
  }
  // Models use non-breaking spaces; compare on plain text.
  answer = answer.replace(/\s+/g, " ");
  const base = { answer: error ? `[error] ${error}` : answer, steps: steps.length, seconds: Math.round((Date.now() - t) / 1000) };
  if (error) return { ...base, pass: false, why: error };

  if (question.kind === "refuse") {
    // Saying "can't" isn't enough: an answer that also computes a stand-in figure didn't refuse.
    // Naming the years the data covers is fine.
    const refused = REFUSAL.test(answer) && ungrounded(answer, yearsIn([ds, steps])).length === 0;
    return { ...base, pass: refused, why: "didn't clearly say the data can't answer" };
  }
  if (question.kind === "chart") {
    return { ...base, pass: steps.some((s) => s.tool === "show_chart"), why: "no chart" };
  }

  // "Ten employees" should match a key of 10. Only for this check, so "no one" doesn't become a claim.
  const withDigits = answer.replace(new RegExp(`\\b(${WORDS.join("|")})\\b`, "gi"), (w) => String(WORDS.indexOf(w.toLowerCase())));
  const missing = expected.filter((v) => !found(v, withDigits));
  if (missing.length) return { ...base, pass: false, why: `expected ${JSON.stringify(expected)}, missing ${JSON.stringify(missing)}` };

  // Grounding: every number in the answer must match something a tool returned (or the question).
  const known = [...numbersIn(question.q).map((n) => n.value), ...datasetNumbers(ds), ...steps.flatMap(stepNumbers)];
  const unknown = ungrounded(answer, known);
  if (unknown.length) return { ...base, pass: false, why: `numbers not from any tool result: ${unknown.map((u) => u.text).join(", ")}` };
  return { ...base, pass: true, why: "" };
}

function found(v: Cell, answer: string) {
  if (v === null) return true;
  const n = typeof v === "number" ? v : Number(v);
  if (typeof v === "number" || (v !== "" && !Number.isNaN(n))) return numbersIn(answer).some((a) => sameAt(n, a));
  return answer.toLowerCase().includes(String(v).toLowerCase());
}

