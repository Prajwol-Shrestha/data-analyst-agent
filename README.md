# Data Analyst Agent

Upload CSV, Excel or XML files, ask questions about them in plain English, get answers backed by real SQL.

I built this because LLMs are bad at arithmetic but good at writing SQL. So the model never
does the math here. It writes a query, the database runs it, and the model explains what came
back. Every query shows up in the chat, so you can check its work instead of trusting it.

It's meant for messy files: title rows above the header, `$1,240.50` and `(120.00)` as numbers,
`N/A` and `-` as blanks, a "Total" row at the bottom. The parser cleans those up before anything
gets loaded.

Excel (`.xlsx`) and XML work too. For Excel it reads the first sheet that has data, with the
same cleaning, so a title row on top or a Total row at the bottom gets handled the same way.
Formulas give the value Excel last calculated.

XML is a tree and a table is flat, so the most repeated element (say every
`<order>`) becomes a row, and its children and attributes become columns. Nested ones get joined
names like `customer_city`. After that it goes through the same cleaning as a CSV.

You can upload up to five files together and ask questions that need more than one of them, like
"which customer segment spent the most?" with `orders.csv` and `customers.csv`.

## How it works

![Architecture diagram](docs/architecture.webp)

1. You upload one or more files. They get parsed and cleaned, and the app looks for columns that
   connect them. Then they're loaded into Postgres in their own schema (`ds_<id>`, one table per
   file) with its own read-only role. A row in `public.datasets` records which browser cookie owns
   it. The original files are kept in a private Supabase Storage bucket.
2. You ask a question. The server checks that your cookie owns the dataset and that you're under
   the rate limit (30 questions an hour).
3. The agent sends the model the question, the columns, up to 5 sample rows per file, how the files
   connect, earlier Q&A and a list of tools. The model either calls a tool or answers.
4. If it calls a tool, the app runs it and adds the rows (or the error) to the conversation, then
   asks the model again. This repeats until the model answers, or 6 rounds, whichever comes first.
5. Each step and the final answer stream to the browser as they happen (SSE).

The model has four tools: `run_sql`, `column_stats` (profile one column), `find_values` (look up
how a value is actually written, so "headphones" finds "Wireless Headphones") and `show_chart`.

After each answer a second, quick model call suggests three follow-up questions, and an empty chat
starts with three suggested first questions. Any result table can be downloaded as a CSV.

After each answer the server also checks that every number in it appears in a tool result (rounding
allowed). If the model did some math in its head, the chat shows those numbers with a warning.

## Questions across files

Joins are where an agent can be wrong without anyone noticing: the query runs, and the total is just
too high or too low. So the model doesn't guess how files connect.

![How two files get joined](docs/joins.webp)

- **Finding the join**: on upload, the app compares the actual values in the columns of different
  files. If at least half of the different values in `orders.customer` also appear in
  `customers.customer_id`, and that column has no repeats, it's a likely join. The model gets that
  list and writes the `JOIN`. You see the list too, with how many values match.
- **Matches by accident**: a quantity of 2 and customer number 2 are the same value but have nothing
  to do with each other. So whole-number columns also need the same word in their names:
  `orders.customer_id` connects to `customers.id`, but `orders.qty` doesn't, even if every value
  matches. A column that's just called `id` goes by its file's name.
- **Repeated rows**: joining on a column with repeats counts some rows twice. Those pairs aren't
  suggested, and the model is told to add up each table before joining.
- **Missing rows**: a plain join drops orders whose customer isn't in the list. The model is told to
  keep them and say so when it matters.

It only finds exact matches on a single column, so `c145` and `C145` won't connect. The name check
is plain word matching, so a numeric `buyer_id` won't connect to `customers.id` either. For those, the
model is told to check with a query that the values match before joining.

## Running model-written SQL safely

This was the part I spent the most time on. The model writes SQL and I run it, so I don't
trust it at all. There are several layers, and each one holds even if another fails:

- **Guard**: the SQL goes through `libpg-query`, which is Postgres's own parser. It must be
  exactly one `SELECT`, with no schema prefix on any table and no functions like
  `pg_*` or `set_config`. A regex can be fooled; the real parser can't.
- **Read-only connection**: queries run as `analyst_ro`, a role that can't write anything,
  inside `BEGIN READ ONLY`.
- **One dataset only**: inside the transaction it switches to `ds_<id>_ro`, which can read that
  one schema and nothing else. It can't see `public` or anyone else's upload. `scripts/db-check.mts`
  proves this.
- **Limits**: 5 second timeout, 1,000 rows max, then rollback.
- **Uploads**: column names come from the user's file, so they're normalized and quoted before
  they go into `CREATE TABLE`. Loading uses a separate admin connection. XML files with a
  `DOCTYPE` are rejected, since that's how entity-expansion attacks ("billion laughs") get in.

Database and storage keys stay on the server. The browser and the model never see them.

## Tech

Next.js 16, Supabase Postgres, Groq (`openai/gpt-oss-120b` through the `openai` client),
libpg-query, PapaParse, read-excel-file, fast-xml-parser, Recharts.

## Running it locally

You need a Supabase project and a Groq API key.

1. Install:

   ```bash
   pnpm install
   ```

2. Copy `.env.example` to `.env.local` and fill it in. Use the Supabase **transaction pooler**
   connection strings (port 6543), plus the project URL and a secret key for Storage.

3. Run the files in `sql/` in order in the Supabase SQL editor, then set a password for the
   read-only role (`004` creates the storage bucket):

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
pnpm tsx scripts/xml-check.mts                           # XML flattening, no DB needed
pnpm tsx scripts/grounding-check.mts                     # number check, no DB needed
pnpm tsx scripts/tables-check.mts                        # table names and join detection, no DB needed
pnpm tsx --env-file=.env.local scripts/db-check.mts      # role can't write or see other datasets
pnpm tsx --env-file=.env.local eval/run.mts              # ask the agent 46 questions, score them
```

The eval loads three messy files and one pair of files, asks 46 questions and compares the answers with reference
SQL. 44 of 46 pass so far. The last full run scored 41: four questions hit the model's
rate limit and one exposed a timezone bug, now fixed. Three of those five pass on a re-run; the other
two are still waiting on the rate limit. There are smaller scripts in `scripts/` for running each piece on
its own (parse a file, load it, run a query, ask one question).

## Why not PDF?

A PDF has no table inside it, just text placed at positions on a page. Getting rows back means
guessing where columns start, and scanned PDFs need OCR, which misreads digits. The whole point
of this project is that every number comes from your data, so I left PDF out rather than guess.

## What's next

- Delete old guest datasets automatically (schema, role, row and stored file)
- Let people download their original file
- XML files with more than one kind of record
