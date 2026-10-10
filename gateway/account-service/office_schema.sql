-- NEW feature storage only. Operator-reviewed provisioning, never run at startup.
-- No change to existing users, schemas, records, billing or service roles.
-- Provision a LOGIN password separately through the protected operator channel.
begin;
create role editorlm_office_app nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
create schema editorlm_office;
revoke all on schema editorlm_office from public;
create table editorlm_office.records (
  purpose text not null check (purpose in ('office_connection','office_flow','office_copy','office_latest')),
  id text not null check (id ~ '^[a-f0-9]{64}$'),
  sealed text not null,
  expires_at timestamptz,
  account_id uuid not null,
  primary key(purpose,id)
);
create index office_records_expiry on editorlm_office.records(expires_at) where expires_at is not null;
create index office_records_account on editorlm_office.records(account_id);
revoke all on editorlm_office.records from public;
grant usage on schema editorlm_office to editorlm_office_app;
grant select,insert,update,delete on editorlm_office.records to editorlm_office_app;
commit;
