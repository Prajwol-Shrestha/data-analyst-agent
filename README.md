# Data Analyst Agent

Upload a CSV, ask questions about it in plain English, get answers backed by real SQL.

I built this because LLMs are bad at arithmetic but good at writing SQL. So the model never
does the math here. It writes a query, the database runs it, and the model explains what came
back. Every query shows up in the chat, so you can check its work instead of trusting it.

It's meant for messy files: title rows above the header, `$1,240.50` and `(120.00)` as numbers,
`N/A` and `-` as blanks, a "Total" row at the bottom. The parser cleans those up before anything
gets loaded.

## How it works

![Architecture diagram](docs/architecture.webp)

1. You upload a CSV. It gets parsed and cleaned, then loaded into Postgres in its own schema
   (`ds_<id>`, one table called `data`) with its own read-only role. A row in `public.datasets`
   records which browser cookie owns it.
2. You ask a question. The server checks that your cookie owns the dataset and that you're under
   the rate limit (30 questions an hour).
3. The agent sends the model the question, the columns, 5 sample rows, earlier Q&A and a list of
   tools. The model either calls a tool or answers.
4. If it calls a tool, the app runs it and adds the rows (or the error) to the conversation, then
   asks the model again. This repeats until the model answers, or 6 rounds, whichever comes first.
5. Each step and the final answer stream to the browser as they happen (SSE).

The model has three tools: `run_sql`, `column_stats` (profile one column) and `show_chart`.

More detail, including the round-by-round flow, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Running model-written SQL safely

This was the part I spent the most time on. The model writes SQL and I run it, so I don't
trust it at all. There are several layers, and each one holds even if another fails:

- **Guard**: the SQL goes through `libpg-query`, which is Postgres's own parser. It must be
  exactly one `SELECT`, only on the table `data`, with no schema prefix and no functions like
  `pg_*` or `set_config`. A regex can be fooled; the real parser can't.
- **Read-only connection**: queries run as `analyst_ro`, a role that can't write anything,
  inside `BEGIN READ ONLY`.
- **One dataset only**: inside the transaction it switches to `ds_<id>_ro`, which can read that
  one schema and nothing else. It can't see `public` or anyone else's upload. `scripts/db-check.mts`
  proves this.
- **Limits**: 5 second timeout, 1,000 rows max, then rollback.
- **Uploads**: column names come from the user's file, so they're normalized and quoted before
  they go into `CREATE TABLE`. Loading uses a separate admin connection.

Database credentials stay on the server. The browser and the model never see them.

## Tech

Next.js 16, Supabase Postgres, Groq (`openai/gpt-oss-120b` through the `openai` client),
libpg-query, PapaParse, Recharts.

## Running it locally

You need a Supabase project and a Groq API key.

1. Install:

   ```bash
   pnpm install
   ```

2. Copy `.env.example` to `.env.local` and fill it in. Use the Supabase **transaction pooler**
   connection strings (port 6543).

3. Run the files in `sql/` in order in the Supabase SQL editor, then set a password for the
   read-only role:

   ```sql
   alter role analyst_ro password '...';
   ```

4. Start it:

   ```bash
   pnpm dev
   ```

   Open http://localhost:3000 and try one of the files in `samples/`.

## Checking that it works

```bash
pnpm tsx scripts/guard-check.mts                         # guard verdicts, no DB needed
pnpm tsx --env-file=.env.local scripts/db-check.mts      # role can't write or see other datasets
pnpm tsx --env-file=.env.local eval/run.mts              # ask the agent 34 questions, score them
```

The eval loads three messy datasets, asks 34 questions and compares the answers with reference
SQL. It currently scores 34/34. There are smaller scripts in `scripts/` for running each piece on
its own (parse a file, load it, run a query, ask one question).

## What's next

- Keep the original uploaded files in storage
- XML support
- Delete old guest datasets automatically
- Render markdown in answers
