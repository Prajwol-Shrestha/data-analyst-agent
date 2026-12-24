import { XMLParser, XMLValidator } from "fast-xml-parser";
import { parseGrid, type Parsed } from "./csv";

type Node = string | Node[] | { [k: string]: Node };

// XML is a tree and a table is flat. The most repeated element becomes the rows; its children
// and attributes become the columns (nested ones as parent_child). Then the CSV cleaning runs.
export function parseXml(text: string, dayFirst = false): Parsed {
  // A DOCTYPE can define entities that expand into gigabytes ("billion laughs"). Data files don't need one.
  if (/<!DOCTYPE/i.test(text)) throw new Error("XML files with a DOCTYPE aren't supported.");

  // The parser accepts broken XML without complaint; the validator doesn't.
  const valid = XMLValidator.validate(text);
  if (valid !== true) throw new Error(`This XML file is broken (line ${valid.err.line}): ${valid.err.msg}`);

  const tree: Node = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    ignoreDeclaration: true,
    ignorePiTags: true,
    // Keep everything as text; the CSV type inference decides what's a number or date.
    parseTagValue: false,
    parseAttributeValue: false,
    textNodeName: "value",
  }).parse(text);

  const records = findRecords(tree);
  if (!records) throw new Error("Couldn't find repeated records in this XML file.");

  let skipped = 0;
  const rows = records.items.map((item) => {
    const row: Record<string, string> = {};
    const flatten = (node: Node, prefix: string) => {
      if (typeof node === "string") row[prefix] = node;
      else if (Array.isArray(node)) {
        if (node.every((n) => typeof n === "string")) row[prefix] = node.join(", ");
        else skipped++;
      } else {
        for (const [k, v] of Object.entries(node)) {
          // An attribute named like a child element (<o id="1"><id>9</id></o>) gets an _attr suffix.
          const name = k.startsWith("@_") ? (Object.hasOwn(node, k.slice(2)) ? `${k.slice(2)}_attr` : k.slice(2)) : k;
          // <amount currency="USD">12</amount> gives amount and amount_currency.
          flatten(v, name === "value" && prefix ? prefix : prefix ? `${prefix}_${name}` : name);
        }
      }
    };
    flatten(item, typeof item === "string" ? records.tag : "");
    return row;
  });

  const header = [...new Set(rows.flatMap(Object.keys))];
  const parsed = parseGrid([header, ...rows.map((r) => header.map((h) => r[h] ?? ""))], false, dayFirst);
  const notes = [`Used each <${records.tag}> element as a row`];
  if (skipped) notes.push(`Skipped ${skipped} nested list${skipped > 1 ? "s" : ""} that didn't fit in one row`);
  return { ...parsed, cleaning: [...notes, ...parsed.cleaning] };
}

// The longest repeated element that isn't inside another repeated element: <record> wins over a
// short <author> list next to it, and <order> wins over the <item> lists inside each order.
// With nothing repeated, the file is one record: <orders><order>...</order></orders> gives that <order>.
function findRecords(tree: Node): { tag: string; items: Node[] } | null {
  let best: { tag: string; items: Node[] } | null = null;
  const visit = (node: Node, tag: string) => {
    if (typeof node === "string") return;
    if (Array.isArray(node)) {
      if (node.length > (best?.items.length ?? 0)) best = { tag, items: node };
      return;
    }
    for (const [k, v] of Object.entries(node)) visit(v, k);
  };
  visit(tree, "");
  return best ?? singleRecord(tree);
}

// Walks down wrapper elements (exactly one child element, no attributes or text) to the record.
// Stopping at anything with attributes means none get dropped: <order id="7"><customer>..</customer>
// </order> is the record, with id and customer_* columns.
function singleRecord(tree: Node): { tag: string; items: Node[] } | null {
  let tag = "";
  let node = tree;
  for (;;) {
    if (typeof node !== "object" || Array.isArray(node)) return null;
    const keys = Object.keys(node);
    const child = keys.length === 1 && !keys[0].startsWith("@_") && keys[0] !== "value" ? node[keys[0]] : undefined;
    if (typeof child !== "object" || Array.isArray(child)) break;
    tag = keys[0];
    node = child;
  }
  return tag ? { tag, items: [node] } : null;
}
