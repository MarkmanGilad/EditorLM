-- Fresh installations only. Corrections record a reviewed net financial
-- position; they never overwrite the original refund choice or reversal audit.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'refund_corrections_require_fresh_installation'; end if;
end $$;

create table editorlm_private.refund_credit_corrections (
  action_id uuid primary key,original_action uuid not null references editorlm_private.refund_credit_decisions(action_id),
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  actor_id uuid not null,reason text not null check(length(btrim(reason)) between 1 and 300),
  net_refund_minor bigint not null check(net_refund_minor between 0 and 999999999999),
  reversal_actions uuid[] not null,preview jsonb not null check(jsonb_typeof(preview)='object'),
  recorded_at timestamptz not null default clock_timestamp()
);
create index refund_correction_original on editorlm_private.refund_credit_corrections(original_action,recorded_at desc,action_id desc);
create table editorlm_private.refund_correction_evidence (
  correction_id uuid not null references editorlm_private.refund_credit_corrections(action_id),
  read_id uuid not null references editorlm_private.adjustment_read_evidence(id),
  primary key(correction_id,read_id)
);
create trigger refund_corrections_immutable before update or delete or truncate on editorlm_private.refund_credit_corrections
  for each statement execute function editorlm_private.guard_payment_event();
create trigger refund_correction_evidence_immutable before update or delete or truncate on editorlm_private.refund_correction_evidence
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.refund_credit_corrections,editorlm_private.refund_correction_evidence
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create or replace function editorlm_private.refund_effective_minor(p_action uuid) returns bigint
language sql stable security definer set search_path=pg_catalog as $$
  select coalesce(c.net_refund_minor,d.refund_minor)-coalesce((select sum(r.reversal_minor)
      from editorlm_private.refund_credit_reversals r where r.original_action=d.action_id
        and not (r.action_id=any(coalesce(c.reversal_actions,array[]::uuid[])))),0)::bigint
    from editorlm_private.refund_credit_decisions d left join lateral (
      select * from editorlm_private.refund_credit_corrections where original_action=d.action_id order by recorded_at desc,action_id desc limit 1
    ) c on true where d.action_id=p_action
$$;
create or replace function editorlm_private.refund_basis(p_purchase uuid) returns text
language sql stable security definer set search_path=pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_agg(action_id order by action_id) from editorlm_private.refund_credit_decisions where purchase_id=p_purchase),
    (select jsonb_agg(action_id order by action_id) from editorlm_private.refund_credit_reversals where purchase_id=p_purchase),
    (select jsonb_agg(action_id order by action_id) from editorlm_private.refund_credit_corrections where purchase_id=p_purchase))::text,'UTF8')),'hex')
$$;

create function editorlm_private.refund_original_observation(p_action uuid)
returns editorlm_private.payment_adjustment_observations
language plpgsql stable security definer set search_path=pg_catalog as $$
declare d editorlm_private.refund_credit_decisions; c editorlm_private.refund_credit_corrections;
  result_ editorlm_private.payment_adjustment_observations; proof_ jsonb;
begin
  select * into d from editorlm_private.refund_credit_decisions where action_id=p_action;
  if not found then return null; end if;
  select * into c from editorlm_private.refund_credit_corrections where original_action=p_action order by recorded_at desc,action_id desc limit 1;
  if found then
    select value into proof_ from jsonb_array_elements(c.preview->'evidence') where value->>'adjustment_id'=d.adjustment_id;
    select * into result_ from editorlm_private.adjustment_observation_versions
      where (environment,adjustment_id,provider_updated_at,projection_sha256)=
        (d.environment,d.adjustment_id,(proof_->>'provider_updated_at')::timestamptz,proof_->>'projection_sha256');
  else
    select * into result_ from editorlm_private.adjustment_observation_versions
      where (environment,adjustment_id,provider_updated_at,projection_sha256)=(d.environment,d.adjustment_id,d.observed_at,d.observation_sha256);
  end if;
  return result_;
end $$;

create or replace function editorlm_private.refund_decision_current(p_environment text,p_adjustment text) returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
declare d editorlm_private.refund_credit_decisions; c editorlm_private.refund_credit_corrections;
  proof_ jsonb; latest_ jsonb; r editorlm_private.refund_credit_reversals; saved_ jsonb;
begin
  select * into d from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_adjustment;
  if not found then return false; end if;
  select * into c from editorlm_private.refund_credit_corrections where original_action=d.action_id order by recorded_at desc,action_id desc limit 1;
  if not found then return editorlm_private.refund_decision_original_current(p_environment,p_adjustment); end if;
  for proof_ in select value from jsonb_array_elements(c.preview->'evidence') loop
    if exists(select 1 from public.editorlm_incidents where operation_key='payment-adjustment:'||p_environment||':'||(proof_->>'adjustment_id')
      and code='payment_adjustment_observation_conflict' and resolved_at is null) then return false; end if;
    select projection into latest_ from editorlm_private.effective_adjustment_observations
      where environment=p_environment and adjustment_id=proof_->>'adjustment_id' order by provider_updated_at desc limit 1;
    if latest_ is null then return false; end if;
    if latest_-'updated_at'<>(proof_->'projection')-'updated_at' then
      -- A later, independently verified full reversal of the original ID is
      -- valid without rewriting the earlier correction's approved facts.
      if proof_->>'adjustment_id'<>p_adjustment or not exists(
        select 1 from editorlm_private.refund_credit_reversals x
        join editorlm_private.adjustment_observation_versions o on (o.environment,o.adjustment_id,o.provider_updated_at,o.projection_sha256)=
          (x.environment,x.adjustment_id,x.observed_at,x.observation_sha256)
        where x.original_action=d.action_id and x.adjustment_id=p_adjustment and not (x.action_id=any(c.reversal_actions))
          and o.projection-'updated_at'=latest_-'updated_at') then return false; end if;
    end if;
  end loop;
  for r in select * from editorlm_private.refund_credit_reversals where original_action=d.action_id and not(action_id=any(c.reversal_actions)) loop
    if exists(select 1 from public.editorlm_incidents where operation_key='payment-adjustment:'||r.environment||':'||r.adjustment_id
      and code='payment_adjustment_observation_conflict' and resolved_at is null) then return false; end if;
    select projection into saved_ from editorlm_private.adjustment_observation_versions
      where (environment,adjustment_id,provider_updated_at,projection_sha256)=(r.environment,r.adjustment_id,r.observed_at,r.observation_sha256);
    select projection into latest_ from editorlm_private.effective_adjustment_observations
      where environment=r.environment and adjustment_id=r.adjustment_id order by provider_updated_at desc limit 1;
    if saved_ is null or latest_ is null or saved_-'updated_at'<>latest_-'updated_at' then return false; end if;
  end loop;
  return true;
end $$;

create function editorlm_private.fresh_adjustment_proof(p_environment text,p_adjustment text,p_purchase uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare e editorlm_private.adjustment_read_evidence; o editorlm_private.payment_adjustment_observations;
  now_ timestamptz:=clock_timestamp();
begin
  select * into e from editorlm_private.adjustment_read_evidence where environment=p_environment and adjustment_id=p_adjustment
    order by recorded_at desc,id desc limit 1;
  if not found or e.purchase_id<>p_purchase or e.recorded_at>now_ or e.recorded_at<=now_-interval '5 minutes'
    or not exists(select 1 from editorlm_private.adjustment_recheck_requests r where (r.environment,r.event_id)=(e.environment,e.event_id)
      and r.requested_at<=e.recorded_at) then raise exception 'adjustment_fresh_read_required'; end if;
  if exists(select 1 from editorlm_private.payment_events where environment=p_environment and resource_kind='adjustment'
    and resource_id=p_adjustment and state in ('queued','processing')) then raise exception 'adjustment_recheck_pending'; end if;
  if exists(select 1 from public.editorlm_incidents where operation_key='payment-adjustment:'||p_environment||':'||p_adjustment
    and code='payment_adjustment_observation_conflict' and resolved_at is null) then raise exception 'refund_evidence_conflict'; end if;
  select * into o from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_adjustment order by provider_updated_at desc limit 1;
  if not found or o.purchase_id<>p_purchase or o.projection_sha256<>e.projection_sha256
    then raise exception 'adjustment_review_stale'; end if;
  return jsonb_build_object('read_id',e.id,'adjustment_id',p_adjustment,'provider_updated_at',e.provider_updated_at,
    'projection_sha256',e.projection_sha256,'projection',e.projection,'recorded_at',e.recorded_at);
end $$;

create function editorlm_private.refund_correction_preview(p_environment text,p_original text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare d editorlm_private.refund_credit_decisions; p editorlm_private.settled_purchases; r editorlm_private.refund_credit_reversals;
  root_ jsonb; reverse_ jsonb; proofs_ jsonb; reversals_ uuid[]; gross_ bigint; reversed_ bigint:=0; amount_ bigint; net_ bigint;
  others_ bigint; cancel_ bigint; allocations_ jsonb; result_ jsonb;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  if (p_original ~ '^adj_[a-z0-9]{26}$') is not true then raise exception 'refund_review_invalid'; end if;
  select * into d from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_original;
  if not found then raise exception 'refund_original_decision_required'; end if;
  select * into p from editorlm_private.settled_purchases where id=d.purchase_id;
  root_:=editorlm_private.fresh_adjustment_proof(p_environment,p_original,p.id);
  if root_->'projection'->>'action'<>(case d.source when 'provider_chargeback' then 'chargeback' else 'refund' end)
    or root_->'projection'->>'status' not in ('approved','reversed','rejected')
    then raise exception 'refund_correction_evidence_required'; end if;
  select coalesce(sum((value->>'total_minor')::bigint),0) into gross_
    from jsonb_array_elements(root_->'projection'->'items') where value->>'line_id'=p.line_id;
  proofs_:=jsonb_build_array(root_);reversals_:=array[]::uuid[];
  for r in select * from editorlm_private.refund_credit_reversals where original_action=d.action_id order by adjustment_id loop
    reversals_:=array_append(reversals_,r.action_id);
    if r.adjustment_id=p_original then continue; end if;
    reverse_:=editorlm_private.fresh_adjustment_proof(p_environment,r.adjustment_id,p.id);
    if root_->'projection'->>'action'<>'chargeback' or reverse_->'projection'->>'action'<>'chargeback_reverse'
      or reverse_->'projection'->>'status' not in ('approved','reversed','rejected')
      or (reverse_->'projection'->>'created_at')::timestamptz<(root_->'projection'->>'created_at')::timestamptz
      then raise exception 'refund_correction_evidence_required'; end if;
    select coalesce(sum((value->>'total_minor')::bigint),0) into amount_
      from jsonb_array_elements(reverse_->'projection'->'items') where value->>'line_id'=p.line_id;
    if reverse_->'projection'->>'status'='approved' then reversed_:=reversed_+amount_; end if;
    proofs_:=proofs_||jsonb_build_array(reverse_);
  end loop;
  if gross_>d.denominator_minor or reversed_>gross_
    or (root_->'projection'->>'status'='rejected' and reversed_>0) then raise exception 'refund_reversal_amount_invalid'; end if;
  net_:=case when root_->'projection'->>'status'='approved' then gross_-reversed_ else 0 end;
  select coalesce(sum(editorlm_private.refund_effective_minor(action_id)),0),
    coalesce(sum(editorlm_private.refund_effective_minor(action_id)) filter(where choice='cancel_unused'),0)
    into others_,cancel_ from editorlm_private.refund_credit_decisions where purchase_id=p.id and action_id<>d.action_id;
  if others_+net_>d.denominator_minor then raise exception 'refund_amount_review_required'; end if;
  cancel_:=cancel_+case when d.choice='cancel_unused' then net_ else 0 end;
  if editorlm_private.refund_decision_current(p_environment,p_original)
    and editorlm_private.refund_effective_minor(d.action_id)=net_ then raise exception 'refund_correction_not_needed'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'expires_at',a.expires_at,'credit_units',a.credit_units::text,
    'used_units',a.used_units::text,'reserved_units',a.reserved_units::text,'cancelled_units',a.cancelled_units::text,
    'refunded_units',coalesce((select sum(e.cancelled_units-e.restored_units-e.forfeited_units)
      from editorlm_private.refund_credit_effects e where e.allocation_id=a.id),0)::text,
    'target_units',floor(a.credit_units::numeric*cancel_/d.denominator_minor)::bigint::text) order by a.id),'[]'::jsonb)
    into allocations_ from editorlm_private.paid_credit_allocations a where a.account_id=p.account_id
      and a.environment=p.environment and a.transaction_id=p.transaction_id and a.line_id=p.line_id;
  result_:=jsonb_build_object('environment',p_environment,'original_adjustment',p_original,'original_action',d.action_id,
    'purchase_id',p.id,'account_id',p.account_id,'choice',d.choice,'previous_refund_minor',editorlm_private.refund_effective_minor(d.action_id)::text,
    'net_refund_minor',net_::text,'denominator_minor',d.denominator_minor::text,'cumulative_cancel_minor',cancel_::text,
    'reversal_actions',to_jsonb(reversals_),'evidence',proofs_,'allocations',allocations_,
    'refund_basis',editorlm_private.refund_basis(p.id),'account_status',(select status from public.editorlm_accounts where id=p.account_id));
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create function public.admin_preview_editorlm_refund_correction(p_environment text,p_original text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.refund_correction_preview(p_environment,p_original);
end $$;

create function public.admin_correct_editorlm_refund(p_environment text,p_original text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior_ text; preview_ jsonb; result_ jsonb;
  action_ text:=editorlm_private.billing_action('refund_correction',jsonb_build_array(p_environment,p_original,p_preview_sha256));
  d editorlm_private.refund_credit_decisions; adjustment_ text; applied_ jsonb; restored_ bigint; forfeited_ bigint;
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if prior_ is not null then return prior_::jsonb; end if;
  select * into d from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_original;
  if not found then raise exception 'refund_original_decision_required'; end if;
  for adjustment_ in select p_original union select adjustment_id from editorlm_private.refund_credit_reversals where original_action=d.action_id order by 1 loop
    perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||adjustment_));
  end loop;
  perform 1 from public.editorlm_accounts where id=(select account_id from editorlm_private.settled_purchases where id=d.purchase_id) for update;
  preview_:=editorlm_private.refund_correction_preview(p_environment,p_original);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'refund_preview_changed'; end if;
  insert into editorlm_private.refund_credit_corrections(action_id,original_action,purchase_id,actor_id,reason,net_refund_minor,reversal_actions,preview)
    values(p_action_id,d.action_id,d.purchase_id,actor_,btrim(p_reason),(preview_->>'net_refund_minor')::bigint,
      array(select value::uuid from jsonb_array_elements_text(preview_->'reversal_actions')),preview_);
  insert into editorlm_private.refund_correction_evidence(correction_id,read_id)
    select p_action_id,(value->>'read_id')::uuid from jsonb_array_elements(preview_->'evidence');
  insert into editorlm_private.refund_credit_work(purchase_id,state) values(d.purchase_id,'queued')
    on conflict(purchase_id) do update set state='queued',requested_at=clock_timestamp();
  applied_:=editorlm_private.apply_purchase_refunds(d.purchase_id);
  select coalesce(sum(restored_units),0),coalesce(sum(forfeited_units),0) into restored_,forfeited_
    from editorlm_private.refund_credit_effects where purchase_id=d.purchase_id and basis_sha256=editorlm_private.refund_basis(d.purchase_id);
  result_:=jsonb_build_object('action_id',p_action_id,'environment',p_environment,'original_adjustment',p_original,
    'purchase_id',d.purchase_id,'preview_sha256',p_preview_sha256,'net_refund_minor',preview_->>'net_refund_minor',
    'result',applied_||jsonb_build_object('restored_units',restored_::text,'forfeited_units',forfeited_::text));
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_refund_correction_operation(p_environment text,p_original text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); prior_ text;
  action_ text:=editorlm_private.billing_action('refund_correction',jsonb_build_array(p_environment,p_original,p_preview_sha256));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when prior_ is null then jsonb_build_object('state','not_confirmed')
    else jsonb_build_object('state','committed','result',prior_::jsonb) end;
end $$;
revoke all on function editorlm_private.refund_original_observation(uuid),editorlm_private.fresh_adjustment_proof(text,text,uuid),
  editorlm_private.refund_correction_preview(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_refund_correction(text,text),public.admin_correct_editorlm_refund(text,text,text,uuid,text),
  public.admin_get_editorlm_refund_correction_operation(text,text,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_refund_correction(text,text),public.admin_correct_editorlm_refund(text,text,text,uuid,text),
  public.admin_get_editorlm_refund_correction_operation(text,text,text,uuid,text) to authenticated;

-- The durable operation receipt survives audit-log retention. Its result is
-- the outcome at confirmation, not the purchase's current processing state.
create function public.admin_get_editorlm_refund_correction_history(p_environment text,p_original text,
  p_offset integer default 0,p_limit integer default 30) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare d editorlm_private.refund_credit_decisions; rows_ jsonb; count_ integer;
begin
  perform editorlm_private.require_admin();
  if (p_environment in ('sandbox','live') and p_original ~ '^adj_[a-z0-9]{26}$'
    and p_offset between 0 and 1000000 and p_limit between 1 and 30) is not true
    then raise exception 'refund_review_invalid'; end if;
  select * into d from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_original;
  if not found then raise exception 'refund_original_decision_required'; end if;
  select count(*) into count_ from editorlm_private.refund_credit_corrections where original_action=d.action_id;
  select coalesce(jsonb_agg(row_ order by recorded_at desc,action_id desc),'[]'::jsonb) into rows_ from (
    select c.action_id,c.recorded_at,jsonb_build_object('action_id',c.action_id,'actor_id',c.actor_id,'reason',c.reason,
      'recorded_at',c.recorded_at,'previous_refund_minor',c.preview->>'previous_refund_minor',
      'net_refund_minor',c.net_refund_minor::text,'preview_sha256',c.preview->>'preview_sha256',
      'confirmed_result',r.result::jsonb->'result','evidence',
        (select jsonb_agg(jsonb_build_object('read_id',value->>'read_id','adjustment_id',value->>'adjustment_id',
          'provider_updated_at',value->>'provider_updated_at','projection_sha256',value->>'projection_sha256') order by n)
          from jsonb_array_elements(c.preview->'evidence') with ordinality proof(value,n))) row_
    from editorlm_private.refund_credit_corrections c
    left join editorlm_private.admin_operation_receipts r on r.operation_key='billing:'||c.action_id::text
    where c.original_action=d.action_id order by c.recorded_at desc,c.action_id desc offset p_offset limit p_limit
  ) q;
  return jsonb_build_object('environment',p_environment,'original_adjustment',p_original,'original_action',d.action_id,
    'account_id',(select account_id from editorlm_private.settled_purchases where id=d.purchase_id),'purchase_id',d.purchase_id,
    'choice',d.choice,'original_refund_minor',d.refund_minor::text,
    'effective_refund_minor',editorlm_private.refund_effective_minor(d.action_id)::text,'denominator_minor',d.denominator_minor::text,
    'decision_current',editorlm_private.refund_decision_current(p_environment,p_original),
    'work_state',(select state from editorlm_private.refund_credit_work where purchase_id=d.purchase_id),
    'offset',p_offset,'limit',p_limit,'total',count_,'rows',rows_);
end $$;
revoke all on function public.admin_get_editorlm_refund_correction_history(text,text,integer,integer)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_refund_correction_history(text,text,integer,integer) to authenticated;
