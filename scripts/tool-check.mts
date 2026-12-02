// Calls each tool by hand, no model needed.
// pnpm tsx --env-file=.env.local scripts/tool-check.mts <dataset id>
import { buildPrompt } from "../lib/agent";
import { getDataset } from "../lib/load";
import { runTool, type ToolCtx } from "../lib/tools";

const ds = await getDataset(process.argv[2], "dev");
if (!ds) throw new Error("usage: scripts/tool-check.mts <dataset id owned by dev>");
console.log(buildPrompt(ds), "\n");

const ctx: ToolCtx = { ds };
const calls: [string, string][] = [
  ["show_chart", `{"reason":"too early","type":"bar","title":"t","x":"region","y":["revenue"]}`],
  ["run_sql", `{"reason":"revenue by region","sql":"select region, sum(revenue) as revenue from data group by 1 order by 2 desc"}`],
  ["run_sql", `{"reason":"typo","sql":"select revnue from data"}`],
  ["show_chart", `{"reason":"compare regions","type":"bar","title":"Revenue by region","x":"region","y":["revenue"]}`],
  ["show_chart", `{"reason":"bad y","type":"bar","title":"t","x":"revenue","y":["region"]}`],
  ["column_stats", `{"reason":"check revenue","column":"revenue"}`],
  ["column_stats", `{"reason":"check dates","column":"order_date"}`],
  ["column_stats", `{"reason":"check paid","column":"paid"}`],
  ["column_stats", `{"reason":"made up","column":"profit"}`],
  ["run_sql", `{"reason":"broken json"`],
  ["drop_table", `{}`],
];
for (const [name, args] of calls) {
  const { step, forModel } = await runTool(name, args, ctx);
  console.log(`${name} ${args.slice(0, 60)}\n  step: ${step ? step.tool : "none"}\n  model: ${forModel.replace(/\n/g, "\n         ")}\n`);
}
