-- Fresh-only addon nonpayment evidence and audited resolution. A canceled
-- transaction or an empty scan alone never permits another provider mutation.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.payment_requires_refund_review(uuid)') is null
    then raise exception 'addon_nonpayment_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.addon_nonpayment_reads (
  id uuid primary key default gen_random_uuid(),environment text not null,event_id text not null,lease_token uuid not null,
  worker_id uuid not null,preparation_id uuid not null references editorlm_private.subscription_addon_preparations(id),
  request_sha256 text not null,projection jsonb not null,responses_sha256 jsonb not null,result jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.addon_scan_receipts(environment,event_id,lease_token)
);
create index addon_nonpayment_order on editorlm_private.addon_nonpayment_reads(preparation_id,recorded_at desc,id desc);
create trigger addon_nonpayment_immutable before update or delete or truncate on editorlm_private.addon_nonpayment_reads
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.addon_nonpayment_reads
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_payments.save_addon_nonpayment(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_progress jsonb,p_identity jsonb,p_evidence text,p_projection jsonb,p_hashes jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare saved_ editorlm_private.addon_nonpayment_reads; scan_ editorlm_private.addon_scan_receipts;
  permission editorlm_private.subscription_addon_sends; old_transaction_ text; hash_ text; result_ jsonb; sampled_ timestamptz:=clock_timestamp();
begin
  perform editorlm_payments.contract(p_target);
  hash_:=encode(sha256(convert_to(jsonb_build_array(p_progress,p_identity,p_evidence,p_projection,p_hashes)::text,'UTF8')),'hex');
  select * into saved_ from editorlm_private.addon_nonpayment_reads
    where (environment,event_id,lease_token)=(p_target->>'environment',p_event,p_token);
  if found then
    if saved_.worker_id is distinct from p_worker or saved_.request_sha256<>hash_ then raise exception 'addon_nonpayment_conflict'; end if;
    return saved_.result;
  end if;
  result_:=editorlm_payments.save_addon_scan(p_target,p_worker,p_event,p_token,p_progress,p_identity,p_evidence);
  select * into scan_ from editorlm_private.addon_scan_receipts
    where (environment,event_id,lease_token,worker_id)=(p_target->>'environment',p_event,p_token,p_worker);
  if not found or scan_.transaction_status<>'canceled' or not (scan_.progress->>'complete')::boolean
    or (scan_.progress->>'conflict')::boolean then raise exception 'addon_nonpayment_invalid'; end if;
  select * into permission from editorlm_private.subscription_addon_sends where preparation_id=scan_.preparation_id;
  select p.transaction_id into old_transaction_ from editorlm_private.subscription_addon_preparations a
    join editorlm_private.settled_purchases p on p.id=a.paid_purchase_id
    where a.id=scan_.preparation_id and p.account_id=a.account_id and p.environment=a.environment and p.kind='base';
  if (jsonb_typeof(p_projection)='object' and p_projection ?& array['preparation_id','dispatch_id','quote_sha256','transaction_id',
      'subscription_id','customer_id','old_transaction_id','old_price_id','old_product_id','old_paid_start','old_paid_end','transaction_created_at',
      'transaction_updated_at','subscription_updated_at','failed_payment_attempts','outcome']
    and p_projection-array['preparation_id','dispatch_id','quote_sha256','transaction_id','subscription_id','customer_id',
      'old_transaction_id','old_price_id','old_product_id','old_paid_start','old_paid_end','transaction_created_at','transaction_updated_at',
      'subscription_updated_at','failed_payment_attempts','outcome']='{}'::jsonb
    and p_projection->>'outcome'='canceled_unpaid'
    and p_projection->>'preparation_id'=permission.preparation_id::text and p_projection->>'dispatch_id'=permission.dispatch_id::text
    and p_projection->>'quote_sha256'=permission.quote_sha256 and p_projection->>'transaction_id'=scan_.transaction_id
    and p_projection->>'subscription_id'=permission.context#>>'{intent,subscription_id}'
    and p_projection->>'customer_id'=permission.context#>>'{intent,customer_id}'
    and p_projection->>'old_transaction_id'=old_transaction_
    and p_projection->>'transaction_id'<>old_transaction_
    and p_projection->>'old_price_id'=permission.context#>>'{intent,offer,provider_price_id}'
    and p_projection->>'old_product_id'=permission.context#>>'{intent,offer,product_id}'
    and (p_projection->>'old_paid_start')::timestamptz=(permission.context#>>'{old_billing_period,starts_at}')::timestamptz
    and (p_projection->>'old_paid_end')::timestamptz=(permission.context#>>'{old_billing_period,ends_at}')::timestamptz
    and (p_projection->>'transaction_created_at')::timestamptz>=permission.authorized_at
    and (p_projection->>'transaction_created_at')::timestamptz<permission.send_before+interval '60 seconds'
    and (p_projection->>'transaction_updated_at')::timestamptz>=(p_projection->>'transaction_created_at')::timestamptz
    and (p_projection->>'transaction_updated_at')::timestamptz<=sampled_
    and isfinite((p_projection->>'subscription_updated_at')::timestamptz)
    and (p_projection->>'subscription_updated_at')::timestamptz<=sampled_
    and jsonb_typeof(p_projection->'failed_payment_attempts')='number'
    and p_projection->>'failed_payment_attempts' ~ '^(0|[1-9][0-9]?|100)$'
    and jsonb_typeof(p_hashes)='array' and jsonb_array_length(p_hashes)=4
    and not exists(select 1 from jsonb_array_elements(p_hashes) v where jsonb_typeof(v)<>'string' or v#>>'{}' !~ '^[a-f0-9]{64}$')) is not true
    then raise exception 'addon_nonpayment_invalid'; end if;
  insert into editorlm_private.addon_nonpayment_reads(environment,event_id,lease_token,worker_id,preparation_id,request_sha256,projection,responses_sha256,result)
    values(p_target->>'environment',p_event,p_token,p_worker,scan_.preparation_id,hash_,p_projection,p_hashes,result_);
  return result_;
end $$;
revoke all on function editorlm_payments.save_addon_nonpayment(jsonb,uuid,text,uuid,jsonb,jsonb,text,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.save_addon_nonpayment(jsonb,uuid,text,uuid,jsonb,jsonb,text,jsonb,jsonb) to editorlm_payment_worker;

create table editorlm_private.addon_nonpayment_resolutions (
  action_id uuid primary key,preparation_id uuid not null unique references editorlm_private.subscription_addon_preparations(id),
  read_id uuid not null unique references editorlm_private.addon_nonpayment_reads(id),actor_id uuid not null,
  reason text not null,preview jsonb not null,recorded_at timestamptz not null default clock_timestamp()
);
create trigger addon_nonpayment_resolution_immutable before update or delete or truncate on editorlm_private.addon_nonpayment_resolutions
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.addon_nonpayment_resolutions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.addon_nonpayment_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_addon_preparations; evidence editorlm_private.addon_nonpayment_reads;
  permission editorlm_private.subscription_addon_sends; subscription editorlm_private.payment_subscriptions;
  latest_scan editorlm_private.addon_scan_receipts;
  check_ editorlm_private.payment_rechecks; event_ editorlm_private.payment_events; result_ jsonb; now_ timestamptz:=clock_timestamp();
begin
  select * into preparation from editorlm_private.subscription_addon_preparations where id=p_id;
  if not found then raise exception 'addon_not_found'; end if;
  perform editorlm_private.require_payment_environment(preparation.environment);
  select * into evidence from editorlm_private.addon_nonpayment_reads where preparation_id=p_id order by recorded_at desc,id desc limit 1;
  if not found or evidence.recorded_at>now_ or evidence.recorded_at<=now_-interval '5 minutes'
    then raise exception 'addon_nonpayment_fresh_read_required'; end if;
  select * into permission from editorlm_private.subscription_addon_sends where preparation_id=p_id;
  select * into subscription from editorlm_private.payment_subscriptions
    where environment=preparation.environment and subscription_id=preparation.subscription_id;
  select * into check_ from editorlm_private.payment_rechecks
    where environment=preparation.environment and kind='addon' and resource_id=p_id::text;
  select * into event_ from editorlm_private.payment_events where environment=evidence.environment and event_id=evidence.event_id;
  select * into latest_scan from editorlm_private.addon_scan_receipts where preparation_id=p_id
    order by recorded_at desc,event_id desc,lease_token desc limit 1;
  if preparation.state not in ('dispatching','uncertain','observed') or permission.send_before+interval '60 seconds'>evidence.recorded_at
    or (latest_scan.event_id,latest_scan.lease_token) is distinct from (evidence.event_id,evidence.lease_token)
    or check_.event_id is distinct from evidence.event_id or event_.state is distinct from 'attention'
    or subscription.account_id is distinct from preparation.account_id or subscription.lifecycle_revision is distinct from preparation.subscription_revision
    or subscription.state<>'active' or subscription.cancel_at is not null or subscription.ended_at is not null
    or editorlm_private.sales_price_snapshot(subscription.base_price_id,subscription.base_revision)->>'provider_price_id'
      is distinct from evidence.projection->>'old_price_id'
    or editorlm_private.provider_subscription_terms((permission.context#>>'{intent,id}')::uuid) is distinct from preparation.current_terms
    or not editorlm_private.purchase_rights_allowed(preparation.paid_purchase_id)
    or exists(select 1 from editorlm_private.subscription_addon_payments where preparation_id=p_id)
    or exists(select 1 from editorlm_private.subscription_addon_settlements where preparation_id=p_id)
    or exists(select 1 from editorlm_private.addon_scan_receipts where preparation_id=p_id and (
      (progress->>'conflict')::boolean or transaction_status in ('paid','completed')
      or transaction_id is not null and transaction_id<>evidence.projection->>'transaction_id'))
    or exists(select 1 from editorlm_private.payment_events where environment=preparation.environment
      and (state in ('queued','processing') or last_received_at>evidence.recorded_at)
      and event_id<>evidence.event_id
      and (resource_kind='subscription' and resource_id=preparation.subscription_id
        or resource_kind='transaction' and resource_id=evidence.projection->>'transaction_id'))
    then raise exception 'addon_nonpayment_review_required'; end if;
  result_:=jsonb_build_object('preparation_id',p_id,'read_id',evidence.id,'account_id',preparation.account_id,
    'environment',preparation.environment,'transaction_id',evidence.projection->>'transaction_id',
    'subscription_id',preparation.subscription_id,'recorded_at',evidence.recorded_at,'old_price_id',evidence.projection->>'old_price_id',
    'old_paid_end',evidence.projection->>'old_paid_end','state',preparation.state,'event_id',evidence.event_id,
    'subscription_revision',subscription.lifecycle_revision,'evidence_sha256',evidence.request_sha256);
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;
create function public.admin_preview_editorlm_addon_nonpayment(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.addon_nonpayment_preview(p_id);
end $$;
create function public.admin_resolve_editorlm_addon_nonpayment(p_id uuid,p_preview_sha256 text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); saved_ text; preview_ jsonb; result_ jsonb;
  preparation editorlm_private.subscription_addon_preparations;
  action_ text:=editorlm_private.billing_action('addon_nonpayment',jsonb_build_array(p_id,p_preview_sha256));
begin
  saved_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if saved_ is not null then return saved_::jsonb; end if;
  select * into preparation from editorlm_private.subscription_addon_preparations where id=p_id;
  if not found then raise exception 'addon_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:payment-rechecks:'||preparation.environment));
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  preview_:=editorlm_private.addon_nonpayment_preview(p_id);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'addon_review_stale'; end if;
  insert into editorlm_private.addon_nonpayment_resolutions(action_id,preparation_id,read_id,actor_id,reason,preview)
    values(p_action_id,p_id,(preview_->>'read_id')::uuid,actor_,btrim(p_reason),preview_);
  update editorlm_private.subscription_addon_preparations set state='rejected' where id=p_id;
  update public.editorlm_incidents i set resolved_at=clock_timestamp() where i.resolved_at is null and (
    i.operation_key='payment-addon:'||preparation.environment||':'||p_id::text and i.code='addon_outcome_unknown'
    or exists(select 1 from editorlm_private.addon_scan_receipts r where r.preparation_id=p_id
      and r.transaction_id=preview_->>'transaction_id' and r.transaction_status='canceled'
      and i.operation_key='payment-event:'||r.environment||':'||r.event_id and i.code='addon_canceled_review'));
  result_:=jsonb_build_object('action_id',p_action_id,'preparation_id',p_id,'read_id',preview_->>'read_id',
    'preview_sha256',p_preview_sha256,'state','rejected');
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;
create function public.admin_get_editorlm_addon_nonpayment_operation(p_id uuid,p_preview_sha256 text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); saved_ text;
  action_ text:=editorlm_private.billing_action('addon_nonpayment',jsonb_build_array(p_id,p_preview_sha256));
begin
  saved_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when saved_ is null then jsonb_build_object('state','not_confirmed') else jsonb_build_object('state','committed','result',saved_::jsonb) end;
end $$;
revoke all on function editorlm_private.addon_nonpayment_preview(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_addon_nonpayment(uuid),
  public.admin_resolve_editorlm_addon_nonpayment(uuid,text,uuid,text),public.admin_get_editorlm_addon_nonpayment_operation(uuid,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_addon_nonpayment(uuid),
  public.admin_resolve_editorlm_addon_nonpayment(uuid,text,uuid,text),public.admin_get_editorlm_addon_nonpayment_operation(uuid,text,uuid,text) to authenticated;

create or replace function editorlm_private.guard_addon_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'state') is distinct from (to_jsonb(old)-'state')
    or (new.state<>old.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('cancelled','expired','dispatching'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected','applied'))
      or (old.state in ('uncertain','observed') and new.state='rejected' and exists(
        select 1 from editorlm_private.addon_nonpayment_resolutions where preparation_id=old.id))
      or (old.state in ('uncertain','observed') and new.state='applied')))
    then raise exception 'addon_preparation_immutable'; end if;
  return new;
end $$;

create or replace function editorlm_payments.pending_addon(p_target jsonb,p_worker uuid,p_event text,p_token uuid) returns jsonb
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
    'old_transaction_id',(select transaction_id from editorlm_private.settled_purchases where id=preparation.paid_purchase_id),
    'permission',editorlm_private.addon_send_context(preparation.account_id,preparation.id));
end $$;


create table editorlm_private.subscription_addon_reviews (
  action_id uuid primary key,preparation_id uuid not null references editorlm_private.subscription_addon_preparations(id),
  actor_id uuid not null,previous_event_id text,event_id text,
  outcome text not null check(outcome in ('queued','already_scheduled','no_longer_pending')),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  recorded_at timestamptz not null default clock_timestamp()
);
create index addon_reviews_preparation on editorlm_private.subscription_addon_reviews(preparation_id,recorded_at desc);
revoke all on editorlm_private.subscription_addon_reviews
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_review_immutable before update or delete or truncate on editorlm_private.subscription_addon_reviews
  for each statement execute function editorlm_private.guard_payment_event();

create function public.admin_get_editorlm_addon_queue(p_environment text,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); total_ bigint; rows_ jsonb;
begin
  if (p_environment in ('sandbox','live') and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'addon_review_invalid'; end if;
  select count(*) into total_ from editorlm_private.subscription_addon_preparations p
    join editorlm_private.subscription_addon_sends s on s.preparation_id=p.id
    where p.environment=p_environment and not exists(select 1 from editorlm_private.subscription_addon_settlements paid where paid.preparation_id=p.id) and (p.state in ('uncertain','observed') or p.state='dispatching' and s.send_before<=statement_timestamp());
  select coalesce(jsonb_agg(x.item order by x.id),'[]'::jsonb) into rows_ from (
    select p.id,jsonb_build_object('id',p.id,'account_id',p.account_id,'environment',p.environment,'state',p.state,
      'authorized_at',s.authorized_at,'send_before',s.send_before,'event_id',r.event_id,'event_state',e.state,
      'error_code',e.error_code,'available_at',e.available_at,'candidate_id',r.progress->>'candidate_id',
      'review',(select to_jsonb(v) from editorlm_private.subscription_addon_reviews v where v.preparation_id=p.id
        order by v.recorded_at desc,v.action_id desc limit 1)) item
    from editorlm_private.subscription_addon_preparations p join editorlm_private.subscription_addon_sends s on s.preparation_id=p.id
    left join editorlm_private.payment_rechecks r on r.environment=p.environment and r.kind='addon' and r.resource_id=p.id::text
    left join editorlm_private.payment_events e on e.environment=r.environment and e.event_id=r.event_id
    where p.environment=p_environment and not exists(select 1 from editorlm_private.subscription_addon_settlements paid where paid.preparation_id=p.id) and (p.state in ('uncertain','observed') or p.state='dispatching' and s.send_before<=statement_timestamp())
    order by p.id offset p_offset limit p_limit
  ) x;
  return jsonb_build_object('rows',rows_,'total',total_,'offset',p_offset,'limit',p_limit);
end $$;

create function public.admin_recheck_editorlm_addon(p_id uuid,p_expected_event text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; result_ jsonb;
  action_ text:=editorlm_private.billing_action('recheck_addon',jsonb_build_array(p_id,p_expected_event));
  preparation editorlm_private.subscription_addon_preparations; check_ editorlm_private.payment_rechecks;
  event editorlm_private.payment_events; target_ jsonb; outcome_ text; next_event text;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or (p_expected_event is not null and p_expected_event !~ '^[A-Za-z0-9_-]{1,128}$')
    then raise exception 'addon_review_invalid'; end if;
  select * into preparation from editorlm_private.subscription_addon_preparations where id=p_id;
  if not found then raise exception 'addon_not_found'; end if;
  target_:=editorlm_private.require_payment_environment(preparation.environment);
  perform pg_advisory_xact_lock(hashtext('editorlm:payment-rechecks:'||preparation.environment));
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  select * into preparation from editorlm_private.subscription_addon_preparations where id=p_id for update;
  select * into check_ from editorlm_private.payment_rechecks
    where environment=preparation.environment and kind='addon' and resource_id=p_id::text for update;
  if check_.event_id is distinct from p_expected_event then raise exception 'addon_review_stale'; end if;
  next_event:=check_.event_id;
  if preparation.state not in ('dispatching','uncertain','observed')
    or exists(select 1 from editorlm_private.subscription_addon_settlements where preparation_id=p_id) then
    outcome_:='no_longer_pending';
  else
    if preparation.state='dispatching' and exists(select 1 from editorlm_private.subscription_addon_sends
      where preparation_id=p_id and send_before>clock_timestamp()) then raise exception 'addon_send_active'; end if;
    select * into event from editorlm_private.payment_events where environment=preparation.environment and event_id=check_.event_id for update;
    if found and event.state in ('queued','processing') then
      outcome_:='already_scheduled';
    else
      next_event:='addon_admin_'||p_action_id::text;
      perform editorlm_private.receive_payment_event(preparation.environment,next_event,
        encode(sha256(convert_to(next_event,'UTF8')),'hex'),'addon.recheck','subscription',preparation.subscription_id,clock_timestamp());
      insert into editorlm_private.payment_rechecks(environment,kind,resource_id,event_id,next_due,progress)
        values(preparation.environment,'addon',p_id::text,next_event,clock_timestamp()+interval '5 minutes',null)
        on conflict(environment,kind,resource_id) do update set event_id=excluded.event_id,next_due=excluded.next_due,progress=null;
      outcome_:='queued';
    end if;
  end if;
  insert into editorlm_private.subscription_addon_reviews(action_id,preparation_id,actor_id,previous_event_id,event_id,outcome,reason)
    values(p_action_id,p_id,actor,p_expected_event,next_event,outcome_,btrim(p_reason)) returning to_jsonb(subscription_addon_reviews.*) into result_;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_addon_review_operation(p_id uuid,p_expected_event text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action_ text:=editorlm_private.billing_action('recheck_addon',jsonb_build_array(p_id,p_expected_event));
begin
  if p_id is null or p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or (p_expected_event is not null and p_expected_event !~ '^[A-Za-z0-9_-]{1,128}$') then raise exception 'addon_review_invalid'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;
revoke all on function public.admin_get_editorlm_addon_queue(text,integer,integer),
  public.admin_recheck_editorlm_addon(uuid,text,uuid,text),public.admin_get_editorlm_addon_review_operation(uuid,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_addon_queue(text,integer,integer),
  public.admin_recheck_editorlm_addon(uuid,text,uuid,text),public.admin_get_editorlm_addon_review_operation(uuid,text,uuid,text) to authenticated;
