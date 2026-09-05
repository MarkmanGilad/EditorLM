-- READ ONLY. For the old EditorLM schema confirmed by the first inventory.
-- Replace the SQL Editor contents with this WHOLE file and run it.
-- No user emails, credentials, project content or signed payloads are returned.
-- This does not authorize deletion or prove that signup/dispatch has stopped.
with row_counts (name, total) as (
  select 'auth.users', count(*) from auth.users
  union all select 'editorlm_accounts', count(*) from public.editorlm_accounts
  union all select 'editorlm_invites', count(*) from public.editorlm_invites
  union all select 'embedding_entitlements', count(*) from public.embedding_entitlements
  union all select 'embedding_requests', count(*) from public.embedding_requests
  union all select 'embedding_rate_limits', count(*) from public.embedding_rate_limits
  union all select 'embedding_service_config', count(*) from public.embedding_service_config
  union all select 'skill_entitlements', count(*) from public.skill_entitlements
  union all select 'skill_rate_limits', count(*) from public.skill_rate_limits
  union all select 'account_capability_entitlements', count(*) from public.account_capability_entitlements
  union all select 'capability_catalog', count(*) from public.capability_catalog
  union all select 'capability_releases', count(*) from public.capability_releases
)
select 'row_count' as kind, name || ': ' || total::text as item from row_counts
union all
select 'embedding_state', state::text || ': ' || count(*)::text
from public.embedding_requests group by state
union all
select 'reserved_tokens', coalesce(sum(reserved_tokens), 0)::text
from public.embedding_entitlements
union all
select 'embedding_config', jsonb_build_object(
  'model', model, 'pricing_version', pricing_version,
  'input_microusd_per_million_tokens', input_microusd_per_million_tokens
)::text from public.embedding_service_config
union all
select 'catalog', jsonb_build_object(
  'id', capability_id, 'category', category, 'active', active
)::text from public.capability_catalog
union all
select 'signed_release', jsonb_build_object(
  'id', capability_id, 'version', version, 'status', status,
  'published_at', published_at, 'revoked_at', revoked_at,
  -- PostgreSQL's JSONB representation, NOT the package payload SHA-256.
  -- Compare with the same expression on the verified local baseline.
  'envelope_jsonb_sha256', encode(sha256(convert_to(signed_envelope::text, 'UTF8')), 'hex')
)::text from public.capability_releases
union all
select 'public_type', t.typname::text || ' [' || t.typtype::text || ']'
from pg_type t join pg_namespace n on n.oid = t.typnamespace
where n.nspname = 'public' and t.typtype in ('e', 'd')
  and not exists (
    select 1 from pg_depend d
    where d.classid = 'pg_type'::regclass and d.objid = t.oid and d.deptype = 'e'
  )
union all
select 'editorlm_role', jsonb_build_object(
  'name', rolname, 'login', rolcanlogin, 'superuser', rolsuper,
  'createdb', rolcreatedb, 'createrole', rolcreaterole,
  'replication', rolreplication, 'bypassrls', rolbypassrls
)::text from pg_roles where rolname like 'editorlm%'
union all
select 'editorlm_role_membership', member_role.rolname::text || ' -> ' || granted_role.rolname::text
from pg_auth_members m
join pg_roles member_role on member_role.oid = m.member
join pg_roles granted_role on granted_role.oid = m.roleid
where member_role.rolname like 'editorlm%' or granted_role.rolname like 'editorlm%'
order by 1, 2;
