-- Fresh-only website activation after complete addon settlement/reconciliation.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.subscription_addon_upgrades') is null
    then raise exception 'addon_website_requires_fresh_installation'; end if;
end $$;

create or replace function editorlm_web.addon_change(p_target jsonb,p_owner uuid,p_id uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare binding jsonb; keys_ text[];
begin
  binding:=editorlm_private.require_payment_environment(p_target->>'environment');
  if p_target is distinct from binding then raise exception 'purchase_environment_mismatch'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=p_owner and a.auth_user_id=p_owner and u.email_confirmed_at is not null and a.status<>'deleted' for update of a;
  if not found then raise exception 'request_not_allowed'; end if;
  if not exists(select 1 from editorlm_private.subscription_addon_preparations where id=p_id
    and account_id=p_owner and environment=p_target->>'environment') then raise exception 'addon_change_not_found'; end if;
  if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'addon_change_invalid'; end if;
  select coalesce(array_agg(key order by key),array[]::text[]) into keys_ from jsonb_object_keys(p_data) key;
  if p_action='context' and p_data='{}'::jsonb then return editorlm_private.addon_context(p_owner,p_id);
  elsif p_action='offer' and keys_=array['evidence_sha256','projection'] then
    return editorlm_private.record_addon_quote(p_owner,p_id,p_data->'projection',p_data->>'evidence_sha256');
  elsif p_action='authorize' and keys_=array['dispatch_id','evidence_sha256','projection','worker_id'] then
    return editorlm_private.authorize_addon_send(p_owner,p_id,(p_data->>'worker_id')::uuid,
      (p_data->>'dispatch_id')::uuid,p_data->'projection',p_data->>'evidence_sha256');
  elsif p_action='record' and keys_=array['dispatch_id','evidence_sha256','outcome','worker_id'] then
    return editorlm_private.record_addon_send(p_owner,p_id,(p_data->>'worker_id')::uuid,
      (p_data->>'dispatch_id')::uuid,p_data->>'outcome',p_data->>'evidence_sha256');
  end if;
  raise exception 'addon_change_invalid';
end $$;

-- CREATE OR REPLACE preserves the existing website-only execute grant.
