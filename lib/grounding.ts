import type { Cell, Row, Step } from "./types";

// Every number in an answer should come from a tool result. Shared by the eval and the chat route,
// which flags numbers it can't trace so the reader knows to check them.

export type Num = { value: number; decimals: number; text: string; percent: boolean };

// Written-out dates: "October 13, 2024", "Oct 13 2024", "13 October 2024". Without this, the
// space-separated thousands rule reads "13 2024" as 13,202 and 4.
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const WRITTEN_DATE = new RegExp(`\\b(?:${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH},?\\s+\\d{4})\\b`, "gi");
// A year used as a time ("in 2024", "March 2024", "2023 to 2024"), not as an amount.
const YEAR = new RegExp(`\\b(in|of|since|during|from|to|until|through|by|before|after|between|and|cover|covers|year|fy|${MONTH})\\s+(?:19|20)\\d{2}\\b`, "gi");
const LIST_MARKER = /^\s*\d+[.)]\s+/gm;

// Numbers as written: "1,850.75", "65 000", "$-120", "-$120", "12.5%". Dates are removed first.
// A number glued to letters ("Q1", "3rd", "ds_12") is a label, not an amount, so it's skipped.
// The "-" in "2-3" is a range, not a minus sign.
export function numbersIn(text: string): Num[] {
  // Non-breaking hyphen, en dash and minus sign all mean "-" before a number.
  const clean = text
    .replace(/[‑–−]/g, "-")
    .replace(/-\s?\$/g, "$-")
    .replace(/\d{4}-\d{2}(-\d{2})?/g, " ")
    .replace(WRITTEN_DATE, " ");
  return [...clean.matchAll(/(?<![\w.])(-?\d{1,3}(?:[, ]\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(?![A-Za-z_\d])(\s?%)?/g)].map(([, m, pct]) => ({
    value: Number(m.replace(/[, ]/g, "")),
    decimals: m.split(".")[1]?.length ?? 0,
    text: m,
    percent: !!pct,
  }));
}

// The numbers an answer claims: list markers ("1. North") and years used as times don't count.
export function claimsIn(answer: string) {
  return numbersIn(answer.replace(LIST_MARKER, "").replace(YEAR, "$1").replace(/\s+/g, " "));
}

// The answer may round: 1850.75 matches "1,850.75", "1,850.8" and "1,851", but not "1,800".
// The sign must match: -120 is not "120". "60%" also matches a ratio of 0.6.
// ponytail: a whole-number claim can match some cell of a wide result by chance; a real fix
// would need to know which result the sentence talks about.
export function sameAt(v: number | Num, a: Num) {
  const n = typeof v === "number" ? v : v.value;
  const r = (x: number) => Math.round(x * 10 ** a.decimals) / 10 ** a.decimals;
  return r(n) === r(a.value) || (a.percent && r(n * 100) === r(a.value));
}

// Cell values, plus how many rows each result had ("3 cities had sales").
export function stepNumbers(s: Step): number[] {
  const rows: Row[] =
    s.tool === "run_sql" ? (s.rows ?? []) : s.tool === "find_values" ? s.values : s.tool === "show_chart" ? s.chart.rows : [];
  const cells: Cell[] = s.tool === "column_stats" ? Object.values(s.stats) : rows.flatMap(Object.values);
  const fromCells = cells.flatMap((c) => (typeof c === "number" ? [c] : typeof c === "string" ? numbersIn(c).map((n) => n.value) : []));
  if (s.tool === "column_stats") return fromCells;
  return [rows.length, ...fromCells];
}

// Numbers in the answer that match nothing in `known` (tool results, the question, row count...).
export function ungrounded(answer: string, known: number[]) {
  return claimsIn(answer).filter((a) => !known.some((k) => sameAt(k, a)));
}
