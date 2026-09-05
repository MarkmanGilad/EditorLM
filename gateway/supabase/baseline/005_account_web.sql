-- The account web service receives only this private, encrypted state store.
-- A separately provisioned LOGIN role inherits editorlm_account_web. It must
-- not be postgres, service_role, a Supabase Auth owner, or an accounting writer.
do $$ begin
  if not exists(select 1 from pg_roles where rolname = 'editorlm_account_web') then
    create role editorlm_account_web nologin;
  end if;
end $$;
create schema editorlm_web;
revoke all on schema editorlm_web from public, anon, authenticated, service_role;
create table editorlm_web.records (
  purpose text not null check (purpose in ('email_signin', 'email_view', 'desktop_handoff', 'browser_flow', 'browser_candidate', 'browser_session', 'mfa_setup')),
  id text not null check (id ~ '^[a-f0-9]{64}$'),
  sealed text not null check (length(sealed) <= 90000),
  account_id uuid,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (purpose, id),
  check (expires_at is not null or purpose = 'browser_session')
);
create index account_web_expiry on editorlm_web.records(expires_at) where expires_at is not null;
create index account_web_owner on editorlm_web.records(account_id) where account_id is not null;
create table editorlm_web.rate_limits (
  id text primary key check (id ~ '^[a-f0-9]{64}$'),
  attempts integer not null check (attempts > 0),
  expires_at timestamptz not null
);
revoke all on all tables in schema editorlm_web from public, anon, authenticated, service_role;
grant usage on schema editorlm_web to editorlm_account_web;
grant select, insert, update, delete on all tables in schema editorlm_web to editorlm_account_web;
-- No EXECUTE grants, business tables, Auth tables, or role-management rights.
