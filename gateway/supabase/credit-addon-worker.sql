-- Fresh-only, lease-bound add-on payment settlement. Provider sending remains
-- a separate authority; these functions can only verify and receive payment.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.base_provider_subscription_terms(uuid)') is null
    then raise exception 'addon_worker_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.addon_event_receipts (
  environment text not null,
  event_id text not null,
  lease_token uuid not null,
  worker_id uuid not null,
  preparation_id uuid not null references editorlm_private.subscription_addon_settlements(preparation_id),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb not null check(jsonb_typeof(result)='object'),
  primary key(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.payment_event_results(environment,event_id,lease_token)
);
revoke all on editorlm_private.addon_event_receipts
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_event_receipt_immutable before update or delete or truncate on editorlm_private.addon_event_receipts
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_payments.addon_context(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_identity jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; item editorlm_private.subscription_addon_preparations;
  permit editorlm_private.subscription_addon_sends; settled editorlm_private.subscription_addon_settlements;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  if event.resource_kind<>'transaction' then raise exception 'payment_resource_invalid'; end if;
  if (jsonb_typeof(p_identity)='object' and p_identity-array['status','origin','customer_id','subscription_id','custom_data']='{}'::jsonb
    and p_identity->>'status'='completed' and p_identity->>'origin'='subscription_update'
    and p_identity#>>'{custom_data,editorlm_addon_id}' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true then return null; end if;
  select * into item from editorlm_private.subscription_addon_preparations where id=(p_identity#>>'{custom_data,editorlm_addon_id}')::uuid
    and environment=event.environment and subscription_id=p_identity->>'subscription_id';
  if not found or item.state not in ('dispatching','uncertain','observed','applied') then return null; end if;
  select * into permit from editorlm_private.subscription_addon_sends where preparation_id=item.id;
  if not found or permit.request->'custom_data' is distinct from p_identity->'custom_data'
    or permit.context#>>'{intent,customer_id}' is distinct from p_identity->>'customer_id' then return null; end if;
  -- Even a not-yet-settled financial receipt fixes the transaction identity.
  if exists(select 1 from editorlm_private.subscription_addon_payments p
    where p.preparation_id=item.id and p.transaction_id<>event.resource_id) then return null; end if;
  select * into settled from editorlm_private.subscription_addon_settlements where preparation_id=item.id;
  return jsonb_build_object('preparation_id',item.id,'settled',settled.preparation_id is not null,
    'permission',to_jsonb(permit)||jsonb_build_object('state',item.state,'should_send',false));
end $$;

create function editorlm_payments.settle_addon(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_action uuid,p_projection jsonb,p_evidence jsonb,p_identity jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; previous editorlm_private.addon_event_receipts;
  settled editorlm_private.subscription_addon_settlements; event editorlm_private.payment_events;
  context_ jsonb; result_ jsonb; request_ text;
begin
  perform editorlm_payments.contract(p_target);
  perform 1 from public.embedding_service_config where singleton for share;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_action and environment=p_target->>'environment';
  if not found then raise exception 'addon_change_not_found'; end if;
  perform 1 from public.editorlm_accounts where id=item.account_id for update;
  select * into event from editorlm_private.payment_events where environment=item.environment and event_id=p_event for update;
  request_:=encode(sha256(convert_to(jsonb_build_array(p_action,p_projection,p_evidence,p_identity)::text,'UTF8')),'hex');
  select * into previous from editorlm_private.addon_event_receipts
    where environment=item.environment and event_id=p_event and lease_token=p_token;
  if found then
    if previous.worker_id is distinct from p_worker or previous.request_sha256 is distinct from request_
      then raise exception 'payment_settlement_conflict'; end if;
    return previous.result;
  end if;
  context_:=editorlm_payments.addon_context(p_target,p_worker,p_event,p_token,p_identity);
  if context_ is null or context_->>'preparation_id' is distinct from p_action::text then raise exception 'addon_payment_scope_invalid'; end if;
  select * into settled from editorlm_private.subscription_addon_settlements where preparation_id=p_action;
  if found and p_projection is null then
    if (jsonb_typeof(p_evidence)='object' and p_evidence-'transaction_identity_sha256'='{}'::jsonb
      and jsonb_typeof(p_evidence->'transaction_identity_sha256')='string'
      and p_evidence->>'transaction_identity_sha256' ~ '^[a-f0-9]{64}$') is not true
      then raise exception 'addon_duplicate_evidence_invalid'; end if;
    result_:=settled.result;
  else
    if (jsonb_typeof(p_evidence)='object' and p_evidence-'responses_sha256'='{}'::jsonb
      and jsonb_typeof(p_evidence->'responses_sha256')='array'
      and p_projection->>'transaction_id'=event.resource_id) is not true then raise exception 'addon_payment_invalid'; end if;
    perform editorlm_private.record_addon_payment(item.account_id,p_action,p_projection,p_evidence->'responses_sha256');
    result_:=editorlm_private.settle_addon_payment(item.account_id,p_action);
  end if;
  -- Any failure, including lease expiry or receipt insertion, rolls back the
  -- financial proof, entitlement, preparation state and event completion.
  update public.editorlm_incidents i set resolved_at=clock_timestamp()
    where i.resolved_at is null and (
      i.operation_key='payment-addon:'||item.environment||':'||p_action::text
      or exists(select 1 from editorlm_private.addon_scan_receipts r
        where r.preparation_id=p_action and r.environment=item.environment and r.transaction_id=event.resource_id
          and not (r.progress->>'conflict')::boolean
          and i.operation_key='payment-event:'||r.environment||':addon_found_'||r.event_id));
  perform editorlm_private.complete_payment_event(item.environment,p_event,p_worker,p_token,'processed',null,null);
  insert into editorlm_private.addon_event_receipts
    values(item.environment,p_event,p_token,p_worker,p_action,request_,result_);
  return result_;
end $$;
revoke all on function editorlm_payments.addon_context(jsonb,uuid,text,uuid,jsonb),
  editorlm_payments.settle_addon(jsonb,uuid,text,uuid,uuid,jsonb,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_payments.addon_context(jsonb,uuid,text,uuid,jsonb),
  editorlm_payments.settle_addon(jsonb,uuid,text,uuid,uuid,jsonb,jsonb,jsonb) to editorlm_payment_worker;

alter table editorlm_private.payment_rechecks drop constraint payment_rechecks_kind_check;
alter table editorlm_private.payment_rechecks add constraint payment_rechecks_kind_check
  check(kind in ('checkout','transaction','subscription','upgrade','addon'));

create function editorlm_payments.pending_addon(p_target jsonb,p_worker uuid,p_event text,p_token uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; check_ editorlm_private.payment_rechecks;
  preparation editorlm_private.subscription_addon_preparations;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.event_type<>'addon.recheck' or event.resource_kind<>'subscription' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into check_ from editorlm_private.payment_rechecks where environment=event.environment and kind='addon' and event_id=p_event;
  if not found then raise exception 'payment_recheck_missing'; end if;
  select * into preparation from editorlm_private.subscription_addon_preparations
    where id=check_.resource_id::uuid and environment=event.environment and subscription_id=event.resource_id;
  if not found then raise exception 'payment_recheck_scope_invalid'; end if;
  if preparation.state not in ('dispatching','uncertain','observed') or exists(select 1 from editorlm_private.subscription_addon_settlements where preparation_id=preparation.id) then return null; end if;
  return jsonb_build_object('preparation_id',preparation.id,'progress',check_.progress,
    'permission',editorlm_private.addon_send_context(preparation.account_id,preparation.id));
end $$;

-- Saving a scan can queue a fresh authoritative financial read, never settle,
-- release funding, or infer that an empty provider list permits another send.
create table editorlm_private.addon_scan_receipts (
  environment text not null,event_id text not null,lease_token uuid not null,worker_id uuid not null,
  preparation_id uuid not null references editorlm_private.subscription_addon_preparations(id),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  provider_evidence_sha256 text check(provider_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  progress jsonb not null,transaction_id text,transaction_status text,result jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.payment_event_results(environment,event_id,lease_token)
);
revoke all on editorlm_private.addon_scan_receipts
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_scan_receipt_immutable before update or delete or truncate on editorlm_private.addon_scan_receipts
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_payments.save_addon_scan(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_progress jsonb,p_identity jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare check_ editorlm_private.payment_rechecks; preparation editorlm_private.subscription_addon_preparations;
  permission editorlm_private.subscription_addon_sends; event editorlm_private.payment_events;
  outcome_ text; error_ text; found_event text; result_ jsonb; request_hash text;
  previous editorlm_private.addon_scan_receipts;
begin
  perform editorlm_payments.contract(p_target);
  request_hash:=encode(sha256(convert_to(jsonb_build_array(p_progress,p_identity,p_evidence)::text,'UTF8')),'hex');
  select * into previous from editorlm_private.addon_scan_receipts
    where environment=p_target->>'environment' and event_id=p_event and lease_token=p_token;
  if found then
    if previous.worker_id is distinct from p_worker or previous.request_sha256<>request_hash
      then raise exception 'addon_scan_receipt_conflict'; end if;
    return previous.result;
  end if;
  if jsonb_typeof(p_progress) is distinct from 'object' or octet_length(p_progress::text)>2048
    or (select array_agg(key order by key) from jsonb_object_keys(p_progress) key)
      is distinct from array['after','candidate_id','complete','conflict','evidence_sha256']::text[]
    or jsonb_typeof(p_progress->'complete') is distinct from 'boolean'
    or jsonb_typeof(p_progress->'conflict') is distinct from 'boolean'
    or jsonb_typeof(p_progress->'evidence_sha256') is distinct from 'string'
    or (p_progress->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or not (p_progress->'after'='null'::jsonb or (p_progress->>'after' ~ '^txn_[a-z0-9]{26}$') is true)
    or not (p_progress->'candidate_id'='null'::jsonb or (p_progress->>'candidate_id' ~ '^txn_[a-z0-9]{26}$') is true)
    or ((p_progress->>'complete')::boolean is distinct from (p_progress->>'after' is null))
    or (p_identity is null and p_evidence is not null)
    then raise exception 'payment_recheck_progress_invalid'; end if;
  select * into check_ from editorlm_private.payment_rechecks where environment=p_target->>'environment' and kind='addon' and event_id=p_event;
  if not found then raise exception 'payment_recheck_missing'; end if;
  select * into preparation from editorlm_private.subscription_addon_preparations where id=check_.resource_id::uuid;
  if not found then raise exception 'payment_recheck_scope_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  select * into event from editorlm_private.payment_events where environment=check_.environment and event_id=p_event for update;
  if not found or event.event_type<>'addon.recheck' or event.resource_kind<>'subscription' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into preparation from editorlm_private.subscription_addon_preparations where id=preparation.id for update;
  if preparation.environment<>event.environment or preparation.subscription_id<>event.resource_id
    then raise exception 'payment_recheck_scope_invalid'; end if;
  if preparation.state not in ('dispatching','uncertain','observed') or exists(select 1 from editorlm_private.subscription_addon_settlements where preparation_id=preparation.id) then
    return editorlm_payments.finish(p_target,p_worker,p_event,p_token,'processed',null);
  end if;
  select * into permission from editorlm_private.subscription_addon_sends where preparation_id=preparation.id;
  if not found then raise exception 'addon_send_not_authorized'; end if;
  if p_identity is not null then
    if (jsonb_typeof(p_identity)='object' and p_identity-array['id','status','origin','customer_id','subscription_id','custom_data']='{}'::jsonb
      and p_identity ?& array['id','status','origin','customer_id','subscription_id','custom_data']
      and p_identity->>'id'=p_progress->>'candidate_id' and p_identity->>'id' ~ '^txn_[a-z0-9]{26}$'
      and p_identity->>'origin'='subscription_update' and p_identity->>'status' in ('draft','ready','billed','paid','completed','past_due','canceled')
      and p_identity->>'customer_id'=permission.context#>>'{intent,customer_id}'
      and p_identity->>'subscription_id'=preparation.subscription_id
      and p_identity->'custom_data'=permission.request->'custom_data'
      and (p_progress->>'complete')::boolean and not (p_progress->>'conflict')::boolean
      and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'addon_scan_identity_invalid'; end if;
  end if;
  if (p_progress->>'conflict')::boolean then
    outcome_:='attention'; error_:='addon_reconciliation_conflict';
  elsif p_identity->>'status'='completed' then
    found_event:='addon_found_'||p_event;
    perform editorlm_private.receive_payment_event(preparation.environment,found_event,
      encode(sha256(convert_to(found_event,'UTF8')),'hex'),'transaction.recheck','transaction',p_identity->>'id',permission.authorized_at);
    outcome_:='processed';
  elsif p_identity->>'status'='canceled' then
    outcome_:='attention'; error_:='addon_canceled_review';
  else
    outcome_:='retry'; error_:=case when not (p_progress->>'complete')::boolean then 'addon_scan_incomplete'
      when p_identity is not null then 'addon_payment_pending' else 'addon_not_found' end;
    if (p_progress->>'complete')::boolean and p_identity is null then
      insert into public.editorlm_incidents(operation_key,account_id,code,metrics)
        values('payment-addon:'||preparation.environment||':'||preparation.id::text,preparation.account_id,'addon_outcome_unknown',
          jsonb_build_object('environment',preparation.environment,'preparation_id',preparation.id))
        on conflict(operation_key) do update set resolved_at=null;
    end if;
  end if;
  update editorlm_private.payment_rechecks set progress=p_progress
    where environment=check_.environment and kind=check_.kind and resource_id=check_.resource_id;
  result_:=editorlm_payments.finish(p_target,p_worker,p_event,p_token,outcome_,error_);
  insert into editorlm_private.addon_scan_receipts(environment,event_id,lease_token,worker_id,preparation_id,request_sha256,
    provider_evidence_sha256,progress,transaction_id,transaction_status,result)
    values(p_target->>'environment',p_event,p_token,p_worker,preparation.id,request_hash,p_evidence,p_progress,p_identity->>'id',p_identity->>'status',result_);
  return result_;
end $$;
revoke all on function editorlm_payments.pending_addon(jsonb,uuid,text,uuid),
  editorlm_payments.save_addon_scan(jsonb,uuid,text,uuid,jsonb,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.pending_addon(jsonb,uuid,text,uuid),
  editorlm_payments.save_addon_scan(jsonb,uuid,text,uuid,jsonb,jsonb,text) to editorlm_payment_worker;
