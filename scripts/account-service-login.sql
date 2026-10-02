-- Operator-only: run the WHOLE generated script in the EditorLM Supabase project.
-- Creates one new restricted login. No reset, data deletion or password rotation.
-- Contains a SCRAM verifier, never the plaintext password. Do not publish it.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
select pg_advisory_xact_lock(hashtextextended('editorlm-account-web-login-v1', 0));
do $preflight$
begin
  if current_user <> session_user or current_user not in ('postgres', 'supabase_admin') then
    raise exception 'account_setup_operator_required';
  end if;
  if not exists(select 1 from editorlm_private.baseline_installation
                where source_sha256 = '__BASELINE_SHA256__') then
    raise exception 'account_setup_baseline_mismatch';
  end if;
  if exists(select 1 from pg_roles where rolname = 'editorlm_account_web_login') then
    raise exception 'account_setup_login_already_exists_no_change';
  end if;
  if not exists(select 1 from pg_roles where rolname = 'editorlm_account_web'
      and not rolcanlogin and not rolsuper and not rolcreaterole and not rolcreatedb
      and not rolreplication and not rolbypassrls) then
    raise exception 'account_setup_group_invalid';
  end if;
end $preflight$;
create role editorlm_account_web_login login inherit nosuperuser nocreatedb
  nocreaterole noreplication nobypassrls connection limit 10
  password '__SCRAM_VERIFIER__' in role editorlm_account_web;
do $postflight$
declare principal name := 'editorlm_account_web_login';
begin
  if not pg_has_role(principal, 'editorlm_account_web', 'USAGE')
    or not has_database_privilege(principal, current_database(), 'CONNECT')
    or has_database_privilege(principal, current_database(), 'CREATE')
    or exists(select 1 from pg_roles where rolname not in (principal, 'editorlm_account_web')
              and pg_has_role(principal, oid, 'MEMBER'))
    or exists(select 1 from pg_namespace where nspname in ('public', 'auth', 'editorlm_private', 'editorlm_web')
              and has_schema_privilege(principal, oid, 'CREATE'))
    or has_schema_privilege(principal, 'editorlm_private', 'USAGE')
    or exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('auth', 'public') and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')
      and has_table_privilege(principal, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
    or exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and not exists(select 1 from pg_depend d
        where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
      and has_function_privilege(principal, p.oid, 'EXECUTE'))
    or not has_schema_privilege(principal, 'editorlm_web', 'USAGE')
    or exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='editorlm_web' and has_function_privilege(principal,p.oid,'EXECUTE')
        and p.oid::regprocedure::text not in ('editorlm_web.preview_trial(uuid,text,text,boolean)',
          'editorlm_web.signin_policy(text)',
          'editorlm_web.report_trial_identity_failure(text)',
          'editorlm_web.transfer_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamp with time zone)',
          'editorlm_web.activate_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamp with time zone,jsonb,text)'))
    or exists(select 1 from (values ('editorlm_web.records'), ('editorlm_web.rate_limits')) as t(name)
      cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as rights(privilege)
      where not has_table_privilege(principal, t.name, rights.privilege)) then
    raise exception 'account_setup_permissions_unsafe_rolled_back';
  end if;
end $postflight$;
commit;
select 'restricted_login_created' as status, 'editorlm_account_web_login' as role;
