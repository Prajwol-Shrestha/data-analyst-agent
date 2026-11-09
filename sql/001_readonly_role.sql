-- The role the agent's SQL runs as. Safe to re-run.
-- Password is set separately (never committed): alter role analyst_ro password '...';

do $$
begin
  if not exists (select from pg_roles where rolname = 'analyst_ro') then
    create role analyst_ro login noinherit nosuperuser nocreatedb nocreaterole nobypassrls connection limit 5;
  end if;
end $$;

-- Defaults for every session. A query could still SET these, so the server also wraps
-- each query in BEGIN READ ONLY with SET LOCAL statement_timeout, and the guard blocks SET.
alter role analyst_ro set statement_timeout = '5s';
alter role analyst_ro set default_transaction_read_only = on;
alter role analyst_ro set idle_in_transaction_session_timeout = '10s';
alter role analyst_ro set search_path = pg_catalog;

-- Every role inherits PUBLIC's grants. Supabase's own roles have explicit grants,
-- so removing PUBLIC's only affects roles like this one.
revoke usage on schema public from public;

-- Read-only transactions can still write temp tables.
revoke temporary on database postgres from public;
grant temporary on database postgres to anon, authenticated, service_role;
