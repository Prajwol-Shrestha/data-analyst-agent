-- One row per question asked, used to rate-limit the chat route. Rows older than a day are deleted
-- as new ones arrive. Kept in Postgres because serverless instances don't share memory.

create table if not exists public.chat_usage (
  key text not null,
  at timestamptz not null default now()
);

create index if not exists chat_usage_key_at_idx on public.chat_usage (key, at);

-- Same as datasets: block Supabase's public REST API from this table.
alter table public.chat_usage enable row level security;
