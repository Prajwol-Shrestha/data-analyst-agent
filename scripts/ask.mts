// Asks the agent one question in the terminal and prints every step.
// pnpm tsx --env-file=.env.local scripts/ask.mts <dataset id> "Which region made the most money?"
// The dataset must have been loaded with scripts/load.mts (owner "dev").
import { runAgent } from "../lib/agent";
import { getDataset } from "../lib/load";

const [id, question] = process.argv.slice(2);
if (!id || !question) throw new Error('usage: scripts/ask.mts <dataset id> "<question>"');
const ds = await getDataset(id, "dev");
if (!ds) throw new Error(`No dataset ${id} owned by "dev". Load one with scripts/load.mts.`);

for await (const ev of runAgent(ds, [{ role: "user", content: question }])) {
  if (ev.type === "text") process.stdout.write(ev.delta);
  else if (ev.type === "discard") console.log("   [discarded]");
  else if (ev.type === "done") console.log("\n[done]");
  else if (ev.type === "error") console.log(`\n[error] ${ev.message}`);
  else {
    const s = ev.step;
    console.log(`\n→ ${s.tool}: ${s.reason}`);
    if (s.tool === "run_sql") console.log(`  ${s.sql.replace(/\n/g, "\n  ")}\n  ${s.error ? `error: ${s.error}` : `${s.rowCount} rows in ${s.ms} ms`}`);
    if (s.tool === "column_stats") console.log(" ", s.stats);
    if (s.tool === "show_chart") console.log(`  ${s.chart.type} chart of ${s.chart.y.join(", ")} by ${s.chart.x}, ${s.chart.rows.length} points`);
  }
}
