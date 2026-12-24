import { strFromU8, unzipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import readExcelFile from "read-excel-file/node";
import { parseCsv, parseGrid, type Parsed } from "./csv";
import type { Upload } from "./load";
import type { FileKind } from "./storage";
import { parseXml } from "./xml";

// An .xlsx is a zip. A 4 MB upload could unpack to gigabytes (a "zip bomb"), so its unpacked size is capped.
const MAX_UNZIPPED_MB = 100;

// By extension. Old binary .xls isn't supported; Excel can save it as .xlsx.
export function fileKind(name: string): FileKind | null {
  return (/\.(csv|xml|xlsx)$/i.exec(name)?.[1].toLowerCase() as FileKind) ?? null;
}

// Everything uploaded together. Throws like parseFile, naming the file when there are several.
export async function parseUploads(files: { fileName: string; data: Buffer }[]): Promise<Upload[]> {
  const kinds = files.map(({ fileName }) => {
    const kind = fileKind(fileName);
    if (!kind) throw new Error(`${fileName} isn't a CSV, Excel (.xlsx) or XML file.`);
    return kind;
  });
  // One allowance for all of them: five files at the limit would be five times too much.
  const unpacked = files.reduce((n, f, i) => n + (kinds[i] === "xlsx" ? unzippedSize(f.data) : 0), 0);
  if (unpacked > MAX_UNZIPPED_MB * 1024 * 1024) throw new Error(tooBig(files.length));

  const parse = async (i: number, dayFirst: boolean): Promise<Upload> => {
    const { fileName, data } = files[i];
    try {
      return { fileName, parsed: await parseFile(kinds[i], data, dayFirst) };
    } catch (e) {
      const why = e instanceof Error ? e.message : "Couldn't read the file.";
      throw new Error(files.length > 1 ? `${fileName}: ${why}` : why);
    }
  };
  const uploads: Upload[] = [];
  for (const i of files.keys()) uploads.push(await parse(i, false));

  // 03/02/2024 must be the same day in every file. If the clear dates are all day first, read the
  // unclear ones that way too.
  const orders = uploads.flatMap((u) => u.parsed.dates ?? []);
  if (orders.includes("day first") && !orders.includes("month first")) {
    for (const i of files.keys()) if (uploads[i].parsed.dates?.includes("unknown")) uploads[i] = await parse(i, true);
  }
  return uploads;
}

// One parser per format, all ending in the same cleaning (parseGrid). Throws with a message
// that's safe to show: it only describes what's wrong with the file.
// ponytail: assumes UTF-8 text. Excel's Windows-1252 CSVs show � for accents; sniff the encoding if that comes up.
export async function parseFile(kind: FileKind, data: Buffer, dayFirst = false): Promise<Parsed> {
  if (kind === "xlsx") return parseXlsx(data, dayFirst);
  const text = data.toString("utf8").replace(/^﻿/, "");
  return kind === "xml" ? parseXml(text, dayFirst) : parseCsv(text, dayFirst);
}

// The sheet with the most filled cells, so a cover or notes sheet in front doesn't win. Cells come
// back typed (number, boolean, Date) and are turned back into text, so the same type inference
// runs as for CSV. Formulas give the value Excel last calculated.
async function parseXlsx(data: Buffer, dayFirst: boolean): Promise<Parsed> {
  const files = unzip(data);
  let sheets;
  try {
    sheets = await readExcelFile(data);
  } catch {
    throw new Error("This doesn't look like a valid .xlsx file.");
  }
  const filled = (s: (typeof sheets)[number]) => s.data.flat().filter((v) => v !== null && v !== "").length;
  const sheet = sheets.reduce((a, b) => (filled(b) > filled(a) ? b : a));
  if (!filled(sheet)) throw new Error("No data found in any sheet.");

  // Excel stores 15% as 0.15. CSV exports say "15%", which becomes 15, so match that.
  const percent = percentColumns(files, sheet.sheet);
  const grid = sheet.data.map((row) => row.map((v, c) => cellText(typeof v === "number" && percent.has(c) ? v * 100 : v)));
  const parsed = parseGrid(grid, true, dayFirst);

  const notes = [];
  if (sheets.length > 1) notes.push(`Read the sheet "${sheet.sheet}"; ${sheets.length - 1} other sheet${sheets.length > 2 ? "s were" : " was"} skipped`);
  if (percent.size) notes.push("Turned Excel percentages into whole numbers (15% became 15)");
  return { ...parsed, cleaning: [...notes, ...parsed.cleaning] };
}

const tooBig = (n: number) => `${n > 1 ? "These files unpack" : "This file unpacks"} to over ${MAX_UNZIPPED_MB} MB, which is too big.`;

// The size the zip declares, without unpacking anything. A broken zip is reported when it's parsed.
function unzippedSize(data: Buffer) {
  let total = 0;
  try {
    unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        return false;
      },
    });
  } catch {}
  return total;
}

// Unpacks only the parts needed for number formats, after checking the sizes the zip declares.
function unzip(data: Buffer): Record<string, string> {
  let total = 0;
  try {
    const out = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        if (total > MAX_UNZIPPED_MB * 1024 * 1024) throw new Error("too big");
        return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|worksheets\/[^/]+\.xml)$/.test(f.name);
      },
    });
    return Object.fromEntries(Object.entries(out).map(([name, bytes]) => [name, strFromU8(bytes)]));
  } catch (e) {
    if (e instanceof Error && e.message === "too big") throw new Error(tooBig(1));
    throw new Error("This doesn't look like a valid .xlsx file.");
  }
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  isArray: (name) => ["sheet", "Relationship", "numFmt", "xf", "row", "c"].includes(name),
});

// Columns (0 = A) where most numeric cells use a percent number format. Built-in formats 9 and 10
// are 0% and 0.00%; custom ones are percent if their format code has a % outside quotes.
// Anything missing or odd gives no percent columns: the values then load as Excel stores them.
function percentColumns(files: Record<string, string>, sheetName: string): Set<number> {
  try {
    const wb = xml.parse(files["xl/workbook.xml"]).workbook;
    const rId = wb.sheets.sheet.find((s: { name: string }) => s.name === sheetName)?.["r:id"];
    const rel = xml.parse(files["xl/_rels/workbook.xml.rels"]).Relationships.Relationship.find((r: { Id: string }) => r.Id === rId);
    const path = rel.Target.startsWith("/") ? rel.Target.slice(1) : `xl/${rel.Target}`;

    const styles = xml.parse(files["xl/styles.xml"]).styleSheet;
    const custom = new Map<string, string>((styles.numFmts?.numFmt ?? []).map((f: { numFmtId: string; formatCode: string }) => [f.numFmtId, f.formatCode]));
    const isPercent = (id: string) => id === "9" || id === "10" || /%/.test((custom.get(id) ?? "").replace(/"[^"]*"/g, ""));
    const percentStyle = (styles.cellXfs?.xf ?? []).map((x: { numFmtId?: string }) => isPercent(x.numFmtId ?? "0"));

    const votes = new Map<number, number>();
    for (const row of xml.parse(files[path]).worksheet.sheetData?.row ?? []) {
      for (const c of row.c ?? []) {
        if (c.t && c.t !== "n") continue; // text, boolean, error
        const col = [...String(c.r).replace(/\d+$/, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        votes.set(col, (votes.get(col) ?? 0) + (percentStyle[Number(c.s ?? 0)] ? 1 : -1));
      }
    }
    return new Set([...votes].filter(([, v]) => v > 0).map(([c]) => c));
  } catch {
    return new Set();
  }
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  // Excel dates have no time zone; the library reads them as UTC. A time of day is kept, as text.
  // Excel stores them as fractional days, so 14:30 can come back as 14:29:59.999: round to the second.
  if (v instanceof Date) {
    const iso = new Date(Math.round(v.getTime() / 1000) * 1000).toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
  }
  // Plain digits, never "1e+21": the number parser doesn't read exponents. 15 significant digits
  // also hides float noise like 0.15 * 100 = 15.000000000000002.
  if (typeof v === "number") return Number(v.toPrecision(15)).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
  return String(v);
}
