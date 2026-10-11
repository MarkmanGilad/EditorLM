-- Fresh-only journal of every owned, validated adjustment read, including
-- competing projections with the same provider timestamp. Canonical facts and
-- prior credit decisions remain immutable until an explicit reviewed action.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'adjustment_evidence_requires_fresh_installation'; end if;
end $$;
create table editorlm_private.adjustment_read_evidence (
  id uuid primary key default gen_random_uuid(),
  environment text not null,event_id text not null,lease_token uuid not null,
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  adjustment_id text not null check(adjustment_id ~ '^adj_[a-z0-9]{26}$'),
  provider_updated_at timestamptz not null check(isfinite(provider_updated_at)),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  projection_sha256 text not null check(projection_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb not null check(jsonb_typeof(result)='object'),
  recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token)
    references editorlm_private.payment_adjustment_receipts(environment,event_id,lease_token)
);
create index adjustment_read_order on editorlm_private.adjustment_read_evidence(environment,adjustment_id,recorded_at desc,id desc);
alter table editorlm_private.adjustment_reviewed_observations add foreign key(read_id)
  references editorlm_private.adjustment_read_evidence(id);
create trigger adjustment_read_immutable before update or delete or truncate on editorlm_private.adjustment_read_evidence
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.adjustment_read_evidence
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.journal_adjustment_read(p_environment text,p_event text,p_token uuid,p_worker uuid,
  p_projection jsonb,p_evidence text,p_result jsonb) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
  -- Invoked only after record_adjustment has validated the complete closed
  -- projection, ownership and event lease and persisted its result receipt.
  if p_result->>'error_code' in ('payment_adjustment_owner_mismatch','payment_purchase_not_ready') then return; end if;
  insert into editorlm_private.adjustment_read_evidence(environment,event_id,lease_token,purchase_id,adjustment_id,
    provider_updated_at,projection,projection_sha256,evidence_sha256,result)
    select p_environment,p_event,p_token,p.id,p_projection->>'id',(p_projection->>'updated_at')::timestamptz,
      p_projection,encode(sha256(convert_to(p_projection::text,'UTF8')),'hex'),p_evidence,p_result
    from editorlm_private.payment_adjustment_receipts r
    join editorlm_private.settled_purchases p on p.environment=r.environment and p.transaction_id=p_projection->>'transaction_id'
    where (r.environment,r.event_id,r.lease_token,r.worker_id)=(p_environment,p_event,p_token,p_worker)
      and r.result=p_result and r.request_sha256=encode(sha256(convert_to(jsonb_build_array(p_projection,p_evidence)::text,'UTF8')),'hex');
  if not found then raise exception 'adjustment_evidence_receipt_missing'; end if;
end $$;
revoke all on function editorlm_private.journal_adjustment_read(text,text,uuid,uuid,jsonb,text,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function public.admin_get_editorlm_adjustment_evidence(p_environment text,p_adjustment text,p_offset integer default 0,p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare rows_ jsonb; count_ integer;
begin
  perform editorlm_private.require_admin();
  if (p_environment in ('sandbox','live') and p_adjustment ~ '^adj_[a-z0-9]{26}$'
    and p_offset between 0 and 1000000 and p_limit between 1 and 30) is not true
    then raise exception 'refund_review_invalid'; end if;
  select count(*) into count_ from editorlm_private.adjustment_read_evidence
    where environment=p_environment and adjustment_id=p_adjustment;
  select coalesce(jsonb_agg(row_ order by recorded_at desc,id desc),'[]'::jsonb) into rows_ from (
    select e.id,e.recorded_at,jsonb_build_object('id',e.id,'purchase_id',e.purchase_id,'account_id',p.account_id,
      'recorded_at',e.recorded_at,'provider_updated_at',e.provider_updated_at,'projection_sha256',e.projection_sha256,
      'projection',e.projection,'conflict',coalesce(e.result->>'error_code'='payment_adjustment_observation_conflict',false),
      'accepted',exists(select 1 from editorlm_private.adjustment_reviewed_observations r where r.read_id=e.id),
      'canonical',exists(select 1 from editorlm_private.payment_adjustment_observations o where
        (o.environment,o.adjustment_id,o.provider_updated_at,o.projection_sha256)=
        (e.environment,e.adjustment_id,e.provider_updated_at,e.projection_sha256))) row_
      from editorlm_private.adjustment_read_evidence e join editorlm_private.settled_purchases p on p.id=e.purchase_id
      where e.environment=p_environment and e.adjustment_id=p_adjustment order by e.recorded_at desc,e.id desc offset p_offset limit p_limit
  ) q;
  return jsonb_build_object('environment',p_environment,'adjustment_id',p_adjustment,'offset',p_offset,'limit',p_limit,'total',count_,'rows',rows_);
end $$;
revoke all on function public.admin_get_editorlm_adjustment_evidence(text,text,integer,integer)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_adjustment_evidence(text,text,integer,integer) to authenticated;

-- Operator-requested freshness is distinct from inventory deduplication. Each
-- committed request creates one new read job; an exact retry returns its receipt.
create table editorlm_private.adjustment_recheck_requests (
  action_id uuid primary key, environment text not null,event_id text not null,
  adjustment_id text not null,account_id uuid not null references public.editorlm_accounts(id),
  actor_id uuid not null,reason text not null,preview jsonb not null,
  requested_at timestamptz not null default clock_timestamp(),
  unique(environment,event_id),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id)
);
create trigger adjustment_recheck_immutable before update or delete or truncate on editorlm_private.adjustment_recheck_requests
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.adjustment_recheck_requests
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.adjustment_recheck_preview(p_environment text,p_adjustment text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare latest_ editorlm_private.adjustment_read_evidence; owner_ uuid; result_ jsonb;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  if (p_adjustment ~ '^adj_[a-z0-9]{26}$') is not true then raise exception 'refund_review_invalid'; end if;
  select * into latest_ from editorlm_private.adjustment_read_evidence
    where environment=p_environment and adjustment_id=p_adjustment order by recorded_at desc,id desc limit 1;
  if not found then raise exception 'adjustment_evidence_required'; end if;
  if exists(select 1 from editorlm_private.adjustment_recheck_requests r
    join editorlm_private.payment_events e using(environment,event_id)
    where r.environment=p_environment and r.adjustment_id=p_adjustment and e.state in ('queued','processing'))
    then raise exception 'adjustment_recheck_pending'; end if;
  select account_id into strict owner_ from editorlm_private.settled_purchases where id=latest_.purchase_id;
  result_:=jsonb_build_object('environment',p_environment,'adjustment_id',p_adjustment,'account_id',owner_,
    'read_id',latest_.id,'recorded_at',latest_.recorded_at,'projection_sha256',latest_.projection_sha256);
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create function public.admin_preview_editorlm_adjustment_recheck(p_environment text,p_adjustment text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.adjustment_recheck_preview(p_environment,p_adjustment);
end $$;

create function public.admin_request_editorlm_adjustment_recheck(p_environment text,p_adjustment text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior_ text; preview_ jsonb; result_ jsonb;
  action_ text:=editorlm_private.billing_action('adjustment_recheck',jsonb_build_array(p_environment,p_adjustment,p_preview_sha256));
  event_ text:='adjustment_recheck_'||p_action_id::text;
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if prior_ is not null then return prior_::jsonb; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||p_adjustment));
  preview_:=editorlm_private.adjustment_recheck_preview(p_environment,p_adjustment);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'refund_preview_changed'; end if;
  perform editorlm_private.receive_payment_event(p_environment,event_,
    encode(sha256(convert_to(jsonb_build_array(p_action_id,preview_)::text,'UTF8')),'hex'),
    'adjustment.recheck','adjustment',p_adjustment,clock_timestamp());
  insert into editorlm_private.adjustment_recheck_requests(action_id,environment,event_id,adjustment_id,account_id,actor_id,reason,preview)
    values(p_action_id,p_environment,event_,p_adjustment,(preview_->>'account_id')::uuid,actor_,btrim(p_reason),preview_);
  result_:=jsonb_build_object('action_id',p_action_id,'environment',p_environment,'adjustment_id',p_adjustment,
    'account_id',preview_->>'account_id','preview_sha256',p_preview_sha256,'event_id',event_,'state','queued');
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_adjustment_recheck_operation(p_environment text,p_adjustment text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); prior_ text;
  action_ text:=editorlm_private.billing_action('adjustment_recheck',jsonb_build_array(p_environment,p_adjustment,p_preview_sha256));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when prior_ is null then jsonb_build_object('state','not_confirmed')
    else jsonb_build_object('state','committed','result',prior_::jsonb) end;
end $$;
revoke all on function editorlm_private.adjustment_recheck_preview(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_adjustment_recheck(text,text),
  public.admin_request_editorlm_adjustment_recheck(text,text,text,uuid,text),
  public.admin_get_editorlm_adjustment_recheck_operation(text,text,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_adjustment_recheck(text,text),
  public.admin_request_editorlm_adjustment_recheck(text,text,text,uuid,text),
  public.admin_get_editorlm_adjustment_recheck_operation(text,text,text,uuid,text) to authenticated;

create trigger adjustment_reviewed_dispute after insert on editorlm_private.adjustment_reviewed_observations
  for each row execute function editorlm_private.observe_payment_dispute('review_only');

create function editorlm_private.adjustment_review_preview(p_environment text,p_adjustment text,p_read uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare read_ editorlm_private.adjustment_read_evidence; prior_ editorlm_private.payment_adjustment_observations;
  request_ uuid; result_ jsonb; owner_ uuid;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  if p_read is null or (p_adjustment ~ '^adj_[a-z0-9]{26}$') is not true then raise exception 'refund_review_invalid'; end if;
  select * into read_ from editorlm_private.adjustment_read_evidence
    where environment=p_environment and adjustment_id=p_adjustment order by recorded_at desc,id desc limit 1;
  if not found or read_.id<>p_read then raise exception 'adjustment_review_stale'; end if;
  if read_.recorded_at>clock_timestamp() or read_.recorded_at<=clock_timestamp()-interval '5 minutes'
    then raise exception 'adjustment_review_stale'; end if;
  select action_id into request_ from editorlm_private.adjustment_recheck_requests
    where (environment,event_id)=(read_.environment,read_.event_id) and requested_at<=read_.recorded_at;
  if not found then raise exception 'adjustment_fresh_read_required'; end if;
  if exists(select 1 from editorlm_private.payment_events where environment=p_environment and resource_kind='adjustment'
      and resource_id=p_adjustment and state in ('queued','processing')) then raise exception 'adjustment_recheck_pending'; end if;
  if exists(select 1 from editorlm_private.adjustment_reviewed_observations where read_id=p_read)
    then raise exception 'adjustment_review_already_recorded'; end if;
  select * into prior_ from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_adjustment order by provider_updated_at desc limit 1;
  if not found or prior_.purchase_id<>read_.purchase_id or prior_.provider_updated_at>read_.provider_updated_at
    then raise exception 'adjustment_review_stale'; end if;
  -- Accepted facts may differ, but a review cannot transfer an adjustment to
  -- another settled purchase, customer or subscription.
  if prior_.projection->>'transaction_id' is distinct from read_.projection->>'transaction_id'
    or prior_.projection->>'customer_id' is distinct from read_.projection->>'customer_id'
    or prior_.projection->>'subscription_id' is distinct from read_.projection->>'subscription_id'
    then raise exception 'adjustment_review_stale'; end if;
  if not exists(select 1 from public.editorlm_incidents where operation_key='payment-adjustment:'||p_environment||':'||p_adjustment
      and code='payment_adjustment_observation_conflict' and resolved_at is null)
    then raise exception 'adjustment_review_not_needed'; end if;
  select account_id into strict owner_ from editorlm_private.settled_purchases where id=read_.purchase_id;
  result_:=jsonb_build_object('environment',p_environment,'adjustment_id',p_adjustment,'read_id',p_read,
    'request_id',request_,'account_id',owner_,'purchase_id',read_.purchase_id,'recorded_at',read_.recorded_at,
    'previous_projection',prior_.projection,'previous_sha256',prior_.projection_sha256,
    'projection',read_.projection,'projection_sha256',read_.projection_sha256,
    'refund_basis',editorlm_private.refund_basis(read_.purchase_id),
    'has_credit_decision',exists(select 1 from editorlm_private.refund_credit_decisions where purchase_id=read_.purchase_id));
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create function public.admin_preview_editorlm_adjustment_review(p_environment text,p_adjustment text,p_read uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.adjustment_review_preview(p_environment,p_adjustment,p_read);
end $$;

create function public.admin_accept_editorlm_adjustment_evidence(p_environment text,p_adjustment text,p_read uuid,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior_ text; preview_ jsonb; result_ jsonb;
  read_ editorlm_private.adjustment_read_evidence; owner_ uuid; needs_review_ boolean;
  action_ text:=editorlm_private.billing_action('adjustment_evidence_review',jsonb_build_array(p_environment,p_adjustment,p_read,p_preview_sha256));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if prior_ is not null then return prior_::jsonb; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||p_adjustment));
  select * into read_ from editorlm_private.adjustment_read_evidence where id=p_read;
  if not found then raise exception 'adjustment_fresh_read_required'; end if;
  select account_id into strict owner_ from editorlm_private.settled_purchases where id=read_.purchase_id;
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  preview_:=editorlm_private.adjustment_review_preview(p_environment,p_adjustment,p_read);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'refund_preview_changed'; end if;
  insert into editorlm_private.adjustment_reviewed_observations(action_id,read_id,environment,adjustment_id,provider_updated_at,
      purchase_id,projection,projection_sha256,evidence_sha256,recorded_at)
    values(p_action_id,p_read,p_environment,p_adjustment,read_.provider_updated_at,read_.purchase_id,
      read_.projection,read_.projection_sha256,read_.evidence_sha256,read_.recorded_at);
  update public.editorlm_incidents set resolved_at=clock_timestamp()
    where operation_key='payment-adjustment:'||p_environment||':'||p_adjustment
      and code='payment_adjustment_observation_conflict' and resolved_at is null;
  update public.editorlm_incidents i set resolved_at=clock_timestamp()
    where i.code='payment_adjustment_observation_conflict' and i.resolved_at is null
      and exists(select 1 from editorlm_private.adjustment_read_evidence e where e.environment=p_environment
        and e.adjustment_id=p_adjustment and e.purchase_id=read_.purchase_id and e.recorded_at<=read_.recorded_at
        and i.operation_key='payment-event:'||e.environment||':'||e.event_id);
  select exists(select 1 from editorlm_private.refund_credit_decisions d where d.purchase_id=read_.purchase_id
    and not editorlm_private.refund_decision_current(d.environment,d.adjustment_id))
    or (read_.projection->>'action' in ('refund','chargeback') and read_.projection->>'status'='approved'
      and not exists(select 1 from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_adjustment))
    or (read_.projection->>'action'='chargeback_reverse' and read_.projection->>'status'='approved'
      and not exists(select 1 from editorlm_private.refund_credit_reversals where environment=p_environment and adjustment_id=p_adjustment))
    into needs_review_;
  if exists(select 1 from editorlm_private.refund_credit_decisions where purchase_id=read_.purchase_id) then
    insert into editorlm_private.refund_credit_work(purchase_id,state) values(read_.purchase_id,case when needs_review_ then 'attention' else 'queued' end)
      on conflict(purchase_id) do update set state=excluded.state,requested_at=clock_timestamp();
  end if;
  if needs_review_ then
    insert into public.editorlm_incidents(operation_key,account_id,code) values('paid-refund:'||read_.purchase_id::text,owner_,'refund_credit_review_required')
      on conflict(operation_key) do update set code=excluded.code,resolved_at=null;
  end if;
  result_:=jsonb_build_object('action_id',p_action_id,'environment',p_environment,'adjustment_id',p_adjustment,'read_id',p_read,
    'account_id',owner_,'preview_sha256',p_preview_sha256,'financial_review_required',needs_review_,
    'account_status',(select status from public.editorlm_accounts where id=owner_));
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_adjustment_review_operation(p_environment text,p_adjustment text,p_read uuid,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); prior_ text;
  action_ text:=editorlm_private.billing_action('adjustment_evidence_review',jsonb_build_array(p_environment,p_adjustment,p_read,p_preview_sha256));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when prior_ is null then jsonb_build_object('state','not_confirmed')
    else jsonb_build_object('state','committed','result',prior_::jsonb) end;
end $$;
revoke all on function editorlm_private.adjustment_review_preview(text,text,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_adjustment_review(text,text,uuid),
  public.admin_accept_editorlm_adjustment_evidence(text,text,uuid,text,uuid,text),
  public.admin_get_editorlm_adjustment_review_operation(text,text,uuid,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_adjustment_review(text,text,uuid),
  public.admin_accept_editorlm_adjustment_evidence(text,text,uuid,text,uuid,text),
  public.admin_get_editorlm_adjustment_review_operation(text,text,uuid,text,uuid,text) to authenticated;

-- Historical attention events remain immutable. Only a reviewed, owned read
-- and a completed financial decision can satisfy this part of closure.
create function editorlm_private.adjustment_conflict_reviewed(p_environment text,p_event text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.adjustment_read_evidence e
    join editorlm_private.adjustment_reviewed_observations r on r.environment=e.environment
      and r.adjustment_id=e.adjustment_id and r.purchase_id=e.purchase_id and r.recorded_at>=e.recorded_at
    where e.environment=p_environment and e.event_id=p_event
      and e.result->>'error_code'='payment_adjustment_observation_conflict'
      and editorlm_private.refund_decision_resolved(e.environment,e.adjustment_id))
$$;
revoke all on function editorlm_private.adjustment_conflict_reviewed(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
