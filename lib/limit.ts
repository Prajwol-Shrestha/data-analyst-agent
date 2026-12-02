import { withDb } from "./db";

// Every question costs model calls on one shared Groq key; one client shouldn't be able to use it all.
export const QUESTIONS_PER_HOUR = 30;

// Records this request and says whether the key already used up its hour. One statement:
// prune old rows, add this one, count the earlier ones (a CTE's insert isn't visible to the count).
export async function overLimit(key: string, perHour = QUESTIONS_PER_HOUR) {
  return withDb("admin", async (db) => {
    const { rows } = await db.query<{ n: number }>(
      `with pruned as (delete from public.chat_usage where at < now() - interval '1 day'),
            added as (insert into public.chat_usage (key) values ($1))
       select count(*)::int as n from public.chat_usage where key = $1 and at > now() - interval '1 hour'`,
      [key],
    );
    return rows[0].n >= perHour;
  });
}
