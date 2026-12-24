import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { runSql } from "./run";
import { columnRefs, findColumn } from "./columns";
import type { Cell, ChartSpec, Dataset, Row, Step } from "./types";

// What the model sees from a result. The UI gets every row the query returned (up to 1,000),
// so the CSV download is complete; the table itself shows the first 100.
const MODEL_ROWS = 30;
const MODEL_CELL = 200;
// A chart with more points than this is unreadable anyway.
const CHART_ROWS = 100;
// The chart has three series colors; more lines or bars than that stop being readable.
const MAX_SERIES = 3;

// Past this many columns, the tool definitions stop listing them.
const MAX_ENUM = 60;

export type ToolCtx = { ds: Dataset; lastRows?: Row[] };
// step: shown in the UI (none for calls too broken to show). forModel: sent back to the model.
export type ToolResult = { step?: Step; forModel: string };

export function toolDefs(ds: Dataset): ChatCompletionTool[] {
  const reason = { type: "string", description: "One short sentence: why you are doing this." };
  // The names are in the prompt already. Listing them here helps the model, but twice more is a lot
  // for wide files; findColumn checks the name either way.
  const labels = columnRefs(ds).map((r) => r.label);
  const column = labels.length <= MAX_ENUM
    ? { type: "string", enum: labels }
    : { type: "string", description: ds.tables.length > 1 ? "A column, as table.column" : "A column name" };
  const tables = ds.tables.map((t) => t.name).join(", ");
  return [
    {
      type: "function",
      function: {
        name: "run_sql",
        description: `Run one read-only Postgres SELECT on ${ds.tables.length > 1 ? `the tables ${tables}` : `the table ${tables}`}. Returns up to ${MODEL_ROWS} rows.`,
        parameters: {
          type: "object",
          properties: { reason, sql: { type: "string" } },
          required: ["reason", "sql"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "column_stats",
        description: "Profile one column: empty values, distinct values, min/max/average or the most common values.",
        parameters: {
          type: "object",
          properties: { reason, column },
          required: ["reason", "column"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "find_values",
        description:
          "Find how a value is actually written in one column: returns the stored values containing the search text (any case), with counts.",
        parameters: {
          type: "object",
          properties: { reason, column, search: { type: "string" } },
          required: ["reason", "column", "search"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "show_chart",
        description: `Chart the result of your last run_sql. x is a column of that result; y are up to ${MAX_SERIES} numeric columns of it.`,
        parameters: {
          type: "object",
          properties: {
            reason,
            type: { type: "string", enum: ["bar", "line"] },
            title: { type: "string" },
            x: { type: "string" },
            y: { type: "array", items: { type: "string" } },
          },
          required: ["reason", "type", "title", "x", "y"],
        },
      },
    },
  ];
}

// Never throws: every problem goes back to the model as text so it can try again.
export async function runTool(name: string, rawArgs: string, ctx: ToolCtx): Promise<ToolResult> {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(rawArgs || "{}");
  } catch {
    return { forModel: `Your arguments for ${name} weren't valid JSON. Try again.` };
  }
  const reason = typeof args.reason === "string" ? args.reason : "";

  if (name === "run_sql") return runSqlTool(reason, args.sql, ctx);
  if (name === "column_stats") return columnStats(reason, args.column, ctx);
  if (name === "find_values") return findValues(reason, args.column, args.search, ctx);
  if (name === "show_chart") return showChart(reason, args, ctx);
  return { forModel: `There is no tool named ${name}.` };
}

async function runSqlTool(reason: string, sql: unknown, ctx: ToolCtx): Promise<ToolResult> {
  if (typeof sql !== "string") return { forModel: "run_sql needs a sql string." };
  const r = await runSql(ctx.ds.id, sql);
  if ("error" in r) return { step: { tool: "run_sql", reason, sql, error: r.error }, forModel: `Error: ${r.error}` };

  ctx.lastRows = r.rows;
  return {
    step: { tool: "run_sql", reason, sql, rows: r.rows, rowCount: r.rows.length, truncated: r.truncated, ms: r.ms },
    forModel: forModel(r.columns, r.rows, r.truncated),
  };
}

async function columnStats(reason: string, column: unknown, ctx: ToolCtx): Promise<ToolResult> {
  // The enum in the tool definition isn't enforced by the API; check against the real columns.
  const ref = findColumn(ctx.ds, column);
  if (!ref) return { forModel: `No column named ${column}. Columns: ${columnRefs(ctx.ds).slice(0, MAX_ENUM).map((r) => r.label).join(", ")}` };
  const { table, column: col, label } = ref;

  // Names are [a-z0-9_] from the parser, so quoting is enough. Still runs through the guard.
  const c = `"${col.name}"`;
  const top = `(select string_agg(v || ' (' || n || ')', ', ') from
    (select ${c}::text as v, count(*) as n from "${table.name}" where ${c} is not null group by 1 order by 2 desc limit 5) t) as top_values`;
  const byType = {
    integer: `min(${c}) as min, max(${c}) as max, round(avg(${c}), 2) as avg`,
    numeric: `min(${c}) as min, max(${c}) as max, round(avg(${c}), 2) as avg`,
    date: `min(${c}) as min, max(${c}) as max`,
    boolean: top,
    text: top,
  };
  const sql = `select count(*) as total, count(*) - count(${c}) as empty, count(distinct ${c}) as distinct_values, ${byType[col.type]} from "${table.name}"`;

  const r = await runSql(ctx.ds.id, sql);
  if ("error" in r) return { forModel: `Error: ${r.error}` };
  return {
    step: { tool: "column_stats", reason, column: label, stats: r.rows[0] },
    forModel: JSON.stringify({ column: label, type: col.type, ...r.rows[0] }),
  };
}

async function findValues(reason: string, column: unknown, search: unknown, ctx: ToolCtx): Promise<ToolResult> {
  const ref = findColumn(ctx.ds, column);
  if (!ref) return { forModel: `No column named ${column}. Columns: ${columnRefs(ctx.ds).slice(0, MAX_ENUM).map((r) => r.label).join(", ")}` };
  const { table, column: col, label } = ref;
  if (typeof search !== "string" || !search.trim()) return { forModel: "find_values needs some search text." };

  // runSql takes no parameters, so the text goes in as a quoted literal: '' escapes a quote, and
  // \ escapes LIKE's own wildcards (% and _) so they match literally. It still runs through the guard.
  const like = search.trim().replace(/[\\%_]/g, "\\$&").replace(/'/g, "''");
  const c = `"${col.name}"`;
  const values = `select ${c}::text as value, count(*) as count from "${table.name}" where ${c} is not null`;
  const r = await runSql(ctx.ds.id, `${values} and ${c}::text ilike '%${like}%' group by 1 order by 2 desc limit 20`);
  if ("error" in r) return { forModel: `Error: ${r.error}` };

  const step: Step = { tool: "find_values", reason, column: label, search, values: r.rows };
  if (r.rows.length) return { step, forModel: forModel(r.columns, r.rows, false) };
  // Nothing contains it: show what is there, so the model can pick the right value or say it's missing.
  const top = await runSql(ctx.ds.id, `${values} group by 1 order by 2 desc limit 20`);
  const seen = "error" in top ? "" : `\nMost common values instead:\n${forModel(top.columns, top.rows, false)}`;
  return { step, forModel: `No value in ${label} contains "${search}".${seen}` };
}

function showChart(reason: string, args: Record<string, unknown>, ctx: ToolCtx): ToolResult {
  const rows = ctx.lastRows;
  if (!rows?.length) return { forModel: "There is no query result to chart. Call run_sql first." };

  const { x, y, title, type } = args;
  if (typeof x !== "string" || !Array.isArray(y) || !y.length) return { forModel: "show_chart needs x and a list of y columns." };
  if (y.length > MAX_SERIES) return { forModel: `At most ${MAX_SERIES} y columns fit in one chart. Pick the ones that matter.` };
  const keys = Object.keys(rows[0]);
  const missing = [x, ...y].filter((k) => !keys.includes(k));
  if (missing.length) return { forModel: `Not in the last result: ${missing.join(", ")}. It has: ${keys.join(", ")}` };
  const notNumber = y.filter((k) => rows.some((r) => r[k] !== null && typeof r[k] !== "number"));
  if (notNumber.length) return { forModel: `y must be numeric; these aren't: ${notNumber.join(", ")}` };

  const chart: ChartSpec = {
    type: type === "line" ? "line" : "bar",
    title: typeof title === "string" ? title : "",
    x,
    y,
    rows: rows.slice(0, CHART_ROWS),
  };
  return { step: { tool: "show_chart", reason, chart }, forModel: "The chart is shown to the user." };
}

function forModel(columns: string[], rows: Row[], truncated: boolean) {
  if (!rows.length) return "0 rows.";
  const cut = (v: Cell) => (typeof v === "string" && v.length > MODEL_CELL ? v.slice(0, MODEL_CELL) + "…" : v);
  const lines = rows.slice(0, MODEL_ROWS).map((r) => JSON.stringify(columns.map((c) => cut(r[c]))));
  const total = truncated ? `over ${rows.length}` : String(rows.length);
  const more = rows.length > MODEL_ROWS || truncated ? `\n(showing ${MODEL_ROWS} of ${total} rows)` : "";
  return `${JSON.stringify(columns)}\n${lines.join("\n")}${more}`;
}
