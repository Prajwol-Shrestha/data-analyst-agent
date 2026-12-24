# Data Analyst Agent

Upload CSV, Excel or XML files, ask questions about them in plain English, get answers backed by real SQL.

LLMs are bad at arithmetic but good at writing SQL. So the model never does the math here: it writes a
query, Postgres runs it, and the model explains the result. Every query shows up in the chat, so you
can check it.

- Cleans up messy files: title rows, `$1,240.50`, `N/A`, a "Total" row at the bottom
- Answers questions across up to five files, like "which customer segment spent the most?"
- Draws charts, suggests follow-up questions, exports results as CSV
- Warns you when a number in an answer didn't come from the data

## How it works

![Architecture diagram](docs/architecture.webp)

Each upload gets its own Postgres schema, with one table per file and its own read-only role. When you
ask a question, the model gets the columns, a few sample rows and a set of tools. It calls tools until
it can answer, up to 6 rounds, and every step streams to the browser.

### Joining files

![How two files get joined](docs/joins.webp)

On upload, the app compares the values in the columns of different files. If at least half of them
match and one side has no repeats, it suggests that join to the model. Number columns also need the
same word in their names, because a quantity of 2 and customer number 2 match by accident.

### Running model-written SQL safely

- Queries are checked with Postgres's own parser (`libpg-query`): one `SELECT`, nothing else
- They run in a read-only transaction, as a role that can only see that one upload
- 5 second timeout, 1,000 rows max
- Column names from uploaded files are normalized and quoted before `CREATE TABLE`

## Tech

Next.js 16, TypeScript, Supabase (Postgres and Storage), Groq (`gpt-oss-120b`), Recharts

## Running it locally

You need a Supabase project and a Groq API key.

1. Run `pnpm install`.
2. Copy `.env.example` to `.env.local` and fill it in. Use Supabase's **transaction pooler**
   connection strings (port 6543).
3. Run the files in `sql/` in order in the Supabase SQL editor, then set a password for the read-only
   role: `alter role analyst_ro password '...';`
4. Run `pnpm dev`, open http://localhost:3000 and try a file from `samples/`.

## Tests

```bash
pnpm tsx scripts/guard-check.mts                       # SQL guard
pnpm tsx scripts/tables-check.mts                      # join detection
pnpm tsx --env-file=.env.local scripts/db-check.mts    # an upload can't see other uploads
pnpm tsx --env-file=.env.local eval/run.mts            # asks the agent 46 questions, checks the answers
```
