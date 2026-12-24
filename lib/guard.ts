import { parse } from "libpg-query";

// Functions that run a SQL string (hiding a query from this check), switch roles, sleep,
// read files, or touch other sessions. Matched on the last part of the name, lowercased.
const BANNED = /^(pg_|lo_|dblink|set_config$|ts_stat$|ts_rewrite$|.*_to_xml|.*xmlschema)/;

type Node = Record<string, unknown>;

// Postgres's own parser (WASM), so this reads the SQL exactly the way the database will.
// Returns the statement to run (trailing ; and comments after it removed), or an error for the model.
export async function checkSql(sql: string): Promise<{ sql: string } | { error: string }> {
  let tree: { stmts: { stmt: Node; stmt_location?: number; stmt_len?: number }[] };
  try {
    tree = await parse(sql);
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (tree.stmts.length !== 1) return { error: "Send exactly one SELECT query." };
  const [{ stmt, stmt_location = 0, stmt_len }] = tree.stmts;
  if (!stmt.SelectStmt) return { error: "Only SELECT queries are allowed." };

  const error = walk(stmt);
  if (error) return { error };
  return { sql: sql.slice(stmt_location, stmt_len ? stmt_location + stmt_len : undefined) };
}

// Visits every node, so subqueries, CTEs and UNIONs are covered without special cases.
function walk(node: unknown): string | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const e = walk(n);
      if (e) return e;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  const n = node as Node;

  if (n.intoClause) return "SELECT INTO isn't allowed; just SELECT.";
  if (n.lockingClause) return "FOR UPDATE / FOR SHARE isn't allowed.";
  if (n.CommonTableExpr && !((n.CommonTableExpr as Node).ctequery as Node).SelectStmt) {
    return "Every WITH part must be a SELECT.";
  }

  // Tables: no schema prefix (the runner points search_path at this dataset), and nothing from
  // pg_catalog, which is always searched first and whose tables and views all start with pg_.
  // Any other name is one of the dataset's tables or a CTE; a wrong name just fails to resolve.
  const rv = n.RangeVar as Node | undefined;
  if (rv?.schemaname) return `Use the table ${rv.relname} without a schema prefix.`;
  if (rv && String(rv.relname).toLowerCase().startsWith("pg_")) return `Table ${rv.relname} isn't available.`;

  const fc = n.FuncCall as Node | undefined;
  if (fc) {
    const parts = fc.funcname as { String: { sval: string } }[];
    const name = parts.at(-1)!.String.sval.toLowerCase();
    // Functions in other schemas (extensions, net, vault...) are off limits. The parser itself writes
    // pg_catalog.extract, pg_catalog.trim etc. for SQL-standard syntax, so that prefix is allowed.
    if (parts.length > 1 && parts[0].String.sval !== "pg_catalog") return `Call ${name}() without a schema prefix.`;
    if (BANNED.test(name)) return `Function ${name}() isn't allowed.`;
  }

  for (const v of Object.values(n)) {
    const e = walk(v);
    if (e) return e;
  }
  return null;
}
