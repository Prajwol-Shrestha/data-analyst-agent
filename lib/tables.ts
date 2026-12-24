import { checkSql } from "./guard";
import type { Parsed } from "./csv";
import type { Cell, Link } from "./types";

// Naming a dataset's tables and finding which columns connect them, when files are uploaded.

// One file is always `data`. Several are named after their files: "Q1 Orders.csv" → q1_orders.
export async function tableNames(fileNames: string[]): Promise<string[]> {
  if (fileNames.length === 1) return ["data"];
  const used = new Set<string>();
  const out: string[] = [];
  for (const file of fileNames) {
    let base = file
      .replace(/\.\w+$/, "")
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40);
    // The parser and guard decide what works unquoted: not "order", "2024_sales" or "pg_stats".
    if (!base || "error" in (await checkSql(`select * from ${base}`))) base = `t_${base || "file"}`;
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    out.push(name);
  }
  return out;
}

const MIN_MATCH = 50;
// Stops the search on very wide files, about a second in. Every value looked up counts, and each
// pair of columns costs PAIR on top, so many tiny columns can't get around it.
// ponytail: links past the budget are missed; index the values by column if real files hit it.
const BUDGET = 10_000_000;
const PAIR = 50;

// Pairs of columns that look like a join, found by comparing the actual values. One side must be
// unique, like a customer list: joining to it can't repeat rows. Small whole numbers overlap by
// chance (a quantity of 5 and customer 5), so integer columns must also have related names.
// One stray "guest" makes an ID column text, so integer and text are compared too, as text.
// ponytail: exact matches on single columns only; no composite keys, no "c145" = "C145".
export function findLinks(tables: { name: string; parsed: Parsed }[]): Link[] {
  const keys = tables.flatMap(({ name, parsed }) =>
    parsed.columns
      .filter((c) => c.type === "text" || c.type === "integer" || c.type === "date")
      .map((c) => {
        const values = parsed.rows.map((r) => r[c.name]).filter((v): v is NonNullable<Cell> => v !== null);
        const distinct = new Set(values.map(String));
        const label = `${name}.${c.name}`;
        return { table: name, label, type: c.type, ...nameWords(name, c.name), distinct, unique: distinct.size === values.length && distinct.size > 1 };
      }),
  );

  const links = new Map<string, Link>();
  let work = 0;
  search: for (const to of keys.filter((k) => k.unique)) {
    for (const from of keys) {
      if (++work > BUDGET) break search;
      if (from.table === to.table || !from.distinct.size) continue;
      const cast = from.type !== to.type;
      if (cast && (from.type === "date" || to.type === "date")) continue;
      work += PAIR;
      if ((from.type === "integer" || to.type === "integer") && !related(from, to)) continue;
      // Two unique columns match both ways; keep one.
      if (links.has(`${to.label} ${from.label}`)) continue;
      work += from.distinct.size;
      let hits = 0;
      for (const v of from.distinct) if (to.distinct.has(v)) hits++;
      // Rounded down, so 100 always means every value.
      const match = Math.floor((100 * hits) / from.distinct.size);
      if (match >= MIN_MATCH) links.set(`${from.label} ${to.label}`, { from: from.label, to: to.label, match, ...(cast && { cast }) });
    }
  }
  return [...links.values()].sort((a, b) => b.match - a.match).slice(0, 8);
}

const ID_WORDS = new Set(["id", "no", "nr", "code", "key"]);
type Words = { words: string[]; isId: boolean };

// customer_id → customer. A plain "id" goes by its table's name. "customer_number" is an ID too,
// but "number_of_customers" is a count.
function nameWords(table: string, column: string): Words {
  const split = (s: string) => s.replace(/(^|_)num(ber)?$/, "$1id").split("_");
  const own = split(column);
  const clean = (ws: string[]) => ws.filter((w) => w.length > 1 && !ID_WORDS.has(w)).map((w) => w.replace(/s$/, ""));
  return { words: clean(own).length ? clean(own) : clean(split(table)), isId: own.some((w) => ID_WORDS.has(w)) };
}

// customer_id ~ customers.id, and buyer_customer_id ~ customers.id: two IDs may differ in the words
// before. Anything else must have the same name, so customer_rating isn't taken for a customer.
// Words must be equal, no short forms: "cust" ~ "customer" would also allow "car" ~ "cart".
function related(a: Words, b: Words) {
  const n = Math.min(a.words.length, b.words.length);
  if (!n || (a.words.length !== b.words.length && !(a.isId && b.isId))) return false;
  return a.words.slice(-n).every((w, i) => w === b.words.slice(-n)[i]);
}
