-- Fresh-only authenticated resource completion. Never apply to legacy data.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.record_credit_closure_resources(uuid,uuid,uuid,uuid,text,jsonb,timestamptz,text)') is null
    then raise exception 'closure_delivery_requires_fresh_installation'; end if;
end $$;

create function editorlm_web.record_credit_closure_resources(p_proof text,p_signature text,p_results_text text)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' as $$
declare claims jsonb:=editorlm_private.verify_provisioning_proof(p_proof,p_signature,'closure-resources');
  intent jsonb:=claims->'request'; fields text[]; result jsonb; results_ jsonb;
  account_ uuid:=(claims->>'account_id')::uuid; controller_ uuid:=(claims->>'controller_id')::uuid;
begin
  select array_agg(k order by k) into fields from jsonb_object_keys(intent) k;
  if fields is distinct from array['action_id','evidence_sha256','inventory_id','manifest_sha256','observed_at','results_transport_sha256']
    or jsonb_typeof(intent->'action_id') is distinct from 'string'
    or (intent->>'action_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true
    or jsonb_typeof(intent->'inventory_id') is distinct from 'string'
    or (intent->>'inventory_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true
    or jsonb_typeof(intent->'observed_at') is distinct from 'string'
    or (intent->>'observed_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$') is not true
    or jsonb_typeof(intent->'evidence_sha256') is distinct from 'string'
    or (intent->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or jsonb_typeof(intent->'manifest_sha256') is distinct from 'string'
    or (intent->>'manifest_sha256' ~ '^[a-f0-9]{64}$') is not true
    or jsonb_typeof(intent->'results_transport_sha256') is distinct from 'string'
    or (intent->>'results_transport_sha256' ~ '^[a-f0-9]{64}$') is not true
    or p_results_text is null or octet_length(p_results_text)>32768
    then raise exception 'closure_resource_receipt_invalid'; end if;
  if encode(sha256(convert_to(p_results_text,'UTF8')),'hex') is distinct from intent->>'results_transport_sha256'
    then raise exception 'closure_resource_receipt_invalid'; end if;
  results_:=p_results_text::jsonb;
  -- Closing accounts may finish; deleted accounts can recover the same receipt.
  -- The private journal remains responsible for exact replay and consent scope.
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=account_ and a.auth_user_id=account_ and u.email_confirmed_at is not null
      and a.status in ('closing','deleted') for update of a;
  if not found then raise exception 'closure_not_pending'; end if;
  result:=editorlm_private.record_credit_closure_resources(account_,(intent->>'action_id')::uuid,
    (intent->>'inventory_id')::uuid,controller_,intent->>'manifest_sha256',results_,
    (intent->>'observed_at')::timestamptz,intent->>'evidence_sha256');
  return result||jsonb_build_object('account_id',account_,'controller_id',controller_);
end $$;
revoke all on function editorlm_web.record_credit_closure_resources(text,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.record_credit_closure_resources(text,text,text) to editorlm_account_web;
