-- EditorLM: read-only pre-deployment inventory.
-- Run the WHOLE file in the EditorLM project's Supabase SQL Editor.
-- Returns counts and schema identifiers only, not credentials or user records.
-- This does not reset, activate, install, or change anything.
select 'auth_user_count' as kind, count(*)::text as item
from auth.users
union all
select 'schema', nspname::text
from pg_namespace where nspname like 'editorlm%'
union all
select 'public_relation', c.relname::text || ' [' || c.relkind::text || ']'
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and not exists (
    select 1 from pg_depend d
    where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e'
  )
union all
select 'public_function', p.proname::text || '(' || pg_get_function_identity_arguments(p.oid) || ')'
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and not exists (
    select 1 from pg_depend d
    where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
  )
union all
select 'auth_trigger', t.tgname::text || ' -> ' || t.tgfoid::regprocedure::text
from pg_trigger t
where t.tgrelid = 'auth.users'::regclass and not t.tgisinternal
union all
select 'migration_tracking',
       coalesce(to_regclass('supabase_migrations.schema_migrations')::text, 'not_present')
order by 1, 2;
