import type { Cell, Row, Step } from "./types";

// Every number in an answer should come from a tool result. Shared by the eval and the chat route,
// which flags numbers it can't trace so the reader knows to check them.

// value has the scale applied: "1.2 million" is 1200000, with scale 1000000.
export type Num = { value: number; decimals: number; scale: number; text: string; percent: boolean };

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?(?:\\s?-\\s?\\d{1,2}(?:st|nd|rd|th)?)?\\b";
const DATES = [
  // "October 13, 2024", "Oct 13 2024", "13 October 2024". Without this, the space-separated
  // thousands rule reads "13 2024" as 13,202 and 4.
  new RegExp(`\\b(?:${MONTH}\\s+${DAY},?\\s+\\d{4}|${DAY}\\s+${MONTH},?\\s+\\d{4})\\b`, "gi"),
  // "March 14", "March 14-16", "14 March". Not "in March 14 orders...", where 14 is a count.
  new RegExp(`(?<!\\bin\\s+)\\b${MONTH}\\s+${DAY}|\\b${DAY}\\s+${MONTH}`, "gi"),
  /\b\d{4}-\d{2}(-\d{2})?/g,
  /\b\d{1,2}\/\d{1,2}\/(\d{4}|\d{2})\b/g,
];
// A year after a word that only fits a time ("in 2024", "March 2024"). After "by", "from" or "to" it
// could be an amount ("grew by 2000"), so those are checked like any number; yearsIn has the real ones.
const YEAR = new RegExp(`\\b(in|since|during|until|through|before|after|year|fy|${MONTH})\\s+(?:19|20)\\d{2}\\b`, "gi");
const LIST_MARKER = /^\s*\d+[.)]\s+/gm;

const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, trillion: 1e12 };
const NUMBER =
  /(?<![\w.])(-?\d{1,3}(?:[, ]\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(\s?(?:thousand|million|billion|trillion|mn|bn)|[kKMB])?(?![A-Za-z_\d])(\s?%)?/g;

// Numbers as written: "1,850.75", "65 000", "$-120", "-$120", "12.5%", "$1.2 million", "52.6k".
// Dates are removed first. A number glued to other letters ("Q1", "3rd", "ds_12") is a label, not an
// amount, so it's skipped. The "-" in "2-3" is a range, not a minus sign.
export function numbersIn(text: string): Num[] {
  // Non-breaking hyphen, en dash and minus sign all mean "-" before a number.
  let clean = text.replace(/[‑–−]/g, "-").replace(/-\s?\$/g, "$-");
  for (const date of DATES) clean = clean.replace(date, " ");
  return [...clean.matchAll(NUMBER)].map(([, m, word = "", pct]) => {
    const scale = SCALE[word.trim().toLowerCase()] ?? 1;
    return {
      value: Number(m.replace(/[, ]/g, "")) * scale,
      // Below zero for scaled numbers: "1.2 million" is rounded to the nearest 100,000.
      decimals: (m.split(".")[1]?.length ?? 0) - Math.round(Math.log10(scale)),
      scale,
      text: m + word,
      percent: !!pct,
    };
  });
}

// The numbers an answer claims: list markers ("1. North") and years used as times don't count.
export function claimsIn(answer: string) {
  return numbersIn(answer.replace(LIST_MARKER, "").replace(YEAR, "$1").replace(/\s+/g, " "));
}

// Years of the dates in some data, which an answer may mention ("from 2023 to 2024").
export function yearsIn(data: unknown): number[] {
  return [...JSON.stringify(data).matchAll(/\b((?:19|20)\d{2})-\d{2}|\/((?:19|20)\d{2})\b/g)].map((m) => Number(m[1] ?? m[2]));
}

// The answer may round: 1850.75 matches "1,850.75", "1,850.8" and "1,851", but not "1,800".
// The sign must match: -120 is not "120". "60%" also matches a ratio of 0.6, and "1.2 million" a
// result that is already in millions.
// ponytail: a whole-number claim can match some cell of a wide result by chance; a real fix
// would need to know which result the sentence talks about.
export function sameAt(v: number | Num, a: Num) {
  const n = typeof v === "number" ? v : v.value;
  // Halves round away from zero, as in Postgres. Math.round alone turns -120.5 into -120.
  const r = (x: number) => (Math.sign(x) * Math.round(Math.abs(x) * 10 ** a.decimals)) / 10 ** a.decimals;
  return r(n) === r(a.value) || (a.percent && r(n * 100) === r(a.value)) || (a.scale > 1 && r(n * a.scale) === r(a.value));
}

// Cell values and the years of dates, plus how many rows each result had ("3 cities had sales").
export function stepNumbers(s: Step): number[] {
  const rows: Row[] =
    s.tool === "run_sql" ? (s.rows ?? []) : s.tool === "find_values" ? s.values : s.tool === "show_chart" ? s.chart.rows : [];
  const cells: Cell[] = s.tool === "column_stats" ? Object.values(s.stats) : rows.flatMap(Object.values);
  const fromCells = cells.flatMap((c) => (typeof c === "number" ? [c] : typeof c === "string" ? numbersIn(c).map((n) => n.value) : []));
  if (s.tool === "column_stats") return [...fromCells, ...yearsIn(cells)];
  return [rows.length, ...fromCells, ...yearsIn(cells)];
}

// Numbers in the answer that match nothing in `known` (tool results, the question, row count...).
export function ungrounded(answer: string, known: number[]) {
  return claimsIn(answer).filter((a) => !known.some((k) => sameAt(k, a)));
}
