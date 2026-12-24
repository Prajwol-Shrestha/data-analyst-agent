import Papa from "papaparse";
import type { Cell, Column, Row } from "./types";

const NULLS = new Set(["", "na", "n/a", "null", "none", "nan", "-", "#n/a"]);
// A column gets a type only if this share of its non-empty values parse.
const MIN_PARSE = 0.95;

export type Parsed = { columns: Column[]; rows: Row[]; cleaning: string[]; dates?: DateOrder[] };
// How a column of dates like 03/02/2024 was read. "unknown": no value in it had a day over 12.
export type DateOrder = "day first" | "month first" | "unknown";

export function parseCsv(text: string, dayFirst = false): Parsed {
  const { data } = Papa.parse<string[]>(text.replace(/^﻿/, ""), { skipEmptyLines: "greedy" });
  return parseGrid(data, true, dayFirst);
}

// Rows of raw strings, header somewhere near the top. Shared by CSV and XML.
// spreadsheet: look for title rows above the header and a Total row at the end. XML has neither,
// so there those rules would only drop real records.
// dayFirst: how to read a column of dates like 03/02/2024 that could go either way.
export function parseGrid(data: string[][], spreadsheet = true, dayFirst = false): Parsed {
  const cleaning: string[] = [];
  const dates: DateOrder[] = [];
  const grid = data.map((r) => r.map((v) => (NULLS.has(v.trim().toLowerCase()) ? null : v.trim())));
  const filled = (r: (string | null)[]) => r.filter((v) => v !== null).length;

  // Title rows ("Sales Report 2024") have far fewer filled cells than the header.
  const widest = Math.max(...grid.slice(0, 20).map(filled));
  const start = spreadsheet ? grid.findIndex((r) => filled(r) >= widest * 0.8) : 0;
  if (start > 0) cleaning.push(`Skipped ${start} row${start > 1 ? "s" : ""} above the header`);
  let body = grid.slice(start + 1).filter((r) => filled(r) > 0);
  const total = body.at(-1)?.find((v) => v !== null);
  if (spreadsheet && total && /^(grand )?totals?\b/i.test(total)) {
    body = body.slice(0, -1);
    cleaning.push("Removed the Total row at the end");
  }

  // A trailing comma on the header line makes an unnamed last column; stray cells under it are
  // overflow. An unnamed column that is mostly filled is real data and stays (as column_N).
  const header = [...(grid[start] ?? [])];
  const mostlyEmpty = (i: number) => body.filter((r) => (r[i] ?? null) !== null).length < body.length / 2;
  while (header.length && header.at(-1) === null && mostlyEmpty(header.length - 1)) header.pop();
  const long = body.filter((r) => r.slice(header.length).some((v) => v !== null)).length;
  if (long) cleaning.push(`${long} row${long > 1 ? "s had" : " had"} extra cells past the last column; dropped them`);

  const columns: Column[] = [];
  const rows: Row[] = body.map(() => ({}));
  const used = new Set<string>();
  let dropped = 0;

  header.forEach((original, i) => {
    const values = body.map((r) => r[i] ?? null);
    if (original === null && values.every((v) => v === null)) {
      dropped++;
      return;
    }

    const name = uniqueName(original ?? "", i, used);
    const { type, convert, note, dates: order } = inferType(values.filter((v) => v !== null), dayFirst);
    if (order) dates.push(order);
    const col: Column = { name, original: original ?? "", type, ...(note && { note }) };
    let failed = 0;
    let stripped = false;
    values.forEach((v, r) => {
      const out = v === null ? null : convert(v);
      if (v !== null && out === null) failed++;
      if (typeof out === "number" && /[$€£,%()]/.test(v!)) stripped = true;
      rows[r][name] = out;
    });

    if (order === "unknown") cleaning.push(`${name}: dates like 03/02/2024 could be read two ways; took the ${dayFirst ? "day" : "month"} first`);
    if (failed) cleaning.push(`${name}: ${failed} value${failed > 1 ? "s" : ""} didn't fit ${type}; left empty`);
    if (stripped) cleaning.push(`${name}: removed currency signs, % and thousand separators`);
    columns.push(col);
  });
  if (dropped) cleaning.push(`Dropped ${dropped} empty column${dropped > 1 ? "s" : ""}`);

  return { columns, rows, cleaning, dates };
}

// Normalized for readability. CREATE TABLE must still quote it (%I): this is not the safety.
function uniqueName(original: string, i: number, used: Set<string>) {
  let base = original
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    // Postgres cuts names at 63 bytes; leave room for a _2 suffix.
    .slice(0, 55);
  if (!base) base = `column_${i + 1}`;
  if (/^\d/.test(base)) base = `c_${base}`;
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
  used.add(name);
  return name;
}

type Inferred = { type: Column["type"]; convert: (v: string) => Cell; note?: string; dates?: DateOrder };

function inferType(values: string[], dayFirstDefault: boolean): Inferred {
  const share = (ok: (v: string) => boolean) => (values.length ? values.filter(ok).length / values.length : 0);
  const text: Inferred = { type: "text", convert: (v) => v };
  // Leading zeros (ZIP codes, IDs) mean text on purpose; numbers would lose them.
  if (!values.length || values.some((v) => /^0\d+$/.test(v))) return text;

  const bool = share((v) => toBool(v) !== null);
  if (bool >= MIN_PARSE) return { type: "boolean", convert: toBool };

  const num = share((v) => toNumber(v) !== null);
  if (num >= MIN_PARSE) {
    const ints = values.every((v) => toNumber(v) === null || /^[^.]*$/.test(v));
    if (!ints) return { type: "numeric", convert: toNumber };
    // Past 2^53 a JS number loses digits; keep the digits as a string for Postgres to cast.
    // Past bigint's range (about 9.2e18) the column has to be numeric, which has no limit.
    const huge = values.some((v) => Math.abs(toNumber(v) ?? 0) >= 2 ** 63);
    return {
      type: huge ? "numeric" : "integer",
      convert: (v) => {
        const n = toNumber(v);
        if (n === null || Number.isSafeInteger(n)) return n;
        // Digits only, then put the sign back: "(123…)" is negative too.
        return (n < 0 ? "-" : "") + v.replace(/\D/g, "");
      },
    };
  }

  const parts = values.map((v) => DMY.exec(v)).filter((m) => m !== null);
  let dates: DateOrder | undefined;
  if (values.some((v) => /^\d{1,2}\.\d/.test(v)) || parts.some((m) => Number(m[1]) > 12)) dates = "day first";
  else if (parts.some((m) => Number(m[2]) > 12)) dates = "month first";
  else if (parts.length) dates = "unknown";
  const dayFirst = dates === "day first" || (dates === "unknown" && dayFirstDefault);
  const date = share((v) => toDate(v, dayFirst) !== null);
  if (date >= MIN_PARSE) return { type: "date", convert: (v) => toDate(v, dayFirst), dates };

  // Mostly one type but under the bar: say so, since the agent will need to cast.
  if (Math.max(num, date) >= 0.5) {
    const [kind, rate]: [string, number] = num >= date ? ["numeric", num] : ["a date", date];
    return { ...text, note: `${Math.round((1 - rate) * 100)}% not ${kind}` };
  }
  return text;
}

function toBool(v: string) {
  const s = v.toLowerCase();
  return s === "true" || s === "yes" ? "true" : s === "false" || s === "no" ? "false" : null;
}

const NUMBER = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/;

function toNumber(v: string) {
  let s = v.replace(/[$€£\s]/g, "");
  const negative = /^\(.+\)$/.test(s);
  if (negative) s = s.slice(1, -1);
  if (s.endsWith("%")) s = s.slice(0, -1);
  if (!/\d/.test(s) || !NUMBER.test(s)) return null;
  const n = Number(s.replace(/,/g, ""));
  return negative ? -n : n;
}

const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/;

// ponytail: dates only. Values with a time part stay text; add a timestamp type when a dataset needs it.
function toDate(v: string, dayFirst: boolean) {
  let y: number, m: number, d: number;
  const iso = ISO.exec(v);
  const dmy = DMY.exec(v);
  if (iso) [y, m, d] = [+iso[1], +iso[2], +iso[3]];
  else if (dmy) {
    const [a, b] = [+dmy[1], +dmy[2]];
    [d, m] = dayFirst ? [a, b] : [b, a];
    y = +dmy[3] + (dmy[3].length === 2 ? (+dmy[3] < 70 ? 2000 : 1900) : 0);
  } else return null;
  // Date.UTC rolls 2024-02-30 over to March; comparing back catches that.
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}
