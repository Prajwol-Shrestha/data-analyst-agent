// pnpm tsx --env-file=.env.local scripts/hi.mts
import { groq, MODEL } from "../lib/llm";

const res = await groq().chat.completions.create({
  model: MODEL,
  messages: [{ role: "user", content: "Say hi in five words." }],
});
console.log(res.choices[0].message.content);