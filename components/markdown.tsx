import type { ReactNode } from "react";

// Just what the agent's short answers use: paragraphs, bullet/numbered lists, **bold**, `code`.
// Builds React elements, never HTML strings, so model output can't inject markup.
// ponytail: no tables, headings or links; swap in react-markdown if answers start needing them.
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-3 leading-7">{blocks(text).map((b, i) => render(b, i))}</div>;
}

type Block = { kind: "p" | "ul" | "ol"; lines: string[] };
const BULLET = /^\s*[-*]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;

// Consecutive lines of the same kind form one block, so "Top regions:\n- North\n- South" is a
// paragraph followed by a list even without a blank line between them.
function blocks(text: string): Block[] {
  const out: Block[] = [];
  let prevBlank = true;
  // The model sometimes puts narrow no-break spaces (U+202F) between words, which squeezes them together.
  for (const line of text.replace(/ /g, " ").trim().split("\n")) {
    if (!line.trim()) {
      prevBlank = true;
      continue;
    }
    const kind = BULLET.test(line) ? "ul" : NUMBER.test(line) ? "ol" : "p";
    const last = out.at(-1);
    // An indented plain line right under a list item is that item wrapping, not a new paragraph.
    if (kind === "p" && last && last.kind !== "p" && !prevBlank && /^\s+\S/.test(line)) {
      last.lines[last.lines.length - 1] += ` ${line.trim()}`;
      continue;
    }
    // A blank line always ends a paragraph; a list keeps going across one.
    if (last && last.kind === kind && !(kind === "p" && prevBlank)) last.lines.push(line);
    else out.push({ kind, lines: [line] });
    prevBlank = false;
  }
  return out;
}

function render({ kind, lines }: Block, key: number) {
  if (kind === "p") {
    return (
      <p key={key} className="whitespace-pre-wrap">
        {inline(lines.join("\n"))}
      </p>
    );
  }
  const items = lines.map((l, j) => <li key={j}>{inline(l.replace(kind === "ul" ? BULLET : NUMBER, ""))}</li>);
  return kind === "ol" ? (
    <ol key={key} className="list-decimal space-y-1 pl-5">{items}</ol>
  ) : (
    <ul key={key} className="list-disc space-y-1 pl-5">{items}</ul>
  );
}

function inline(text: string): ReactNode[] {
  // Odd parts are the matches: **bold** or `code`.
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("**")) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    return (
      <code key={i} className="rounded bg-line/60 px-1 py-0.5 font-mono text-[0.9em]">
        {part.slice(1, -1)}
      </code>
    );
  });
}
