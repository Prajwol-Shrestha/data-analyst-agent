-- One row per uploaded file. The data itself lives in schema ds_<id>, table data.
-- analyst_ro can't read this (public was revoked from PUBLIC in 001), so the model never sees owners.

create table if not exists public.datasets (
  id text primary key,
  owner_token text not null,
  file_name text not null,
  row_count int not null,
  columns jsonb not null,
  cleaning jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists datasets_owner_token_idx on public.datasets (owner_token);

-- Supabase grants anon/authenticated access to new public tables through its REST API.
-- RLS with no policies shuts that out; the server connects as the owner and isn't affected.
alter table public.datasets enable row level security;
