-- New, empty credit installations only. Provider money and operator credit
-- decisions remain separate; every debit uses the existing credit ledger.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'refunds_require_fresh_installation'; end if;
end $$;

create table editorlm_private.refund_credit_decisions (
  action_id uuid primary key,environment text not null,adjustment_id text not null,
  observed_at timestamptz not null,observation_sha256 text not null,
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  actor_id uuid,choice text not null check(choice in ('keep','cancel_unused')),
  source text not null default 'administrator' check(source in ('administrator','provider_chargeback')),
  refund_minor bigint not null check(refund_minor between 0 and 999999999999),
  denominator_minor bigint not null check(denominator_minor between 1 and 999999999999),
  preview_sha256 text not null check(preview_sha256 ~ '^[a-f0-9]{64}$'),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,adjustment_id),
  check((source='administrator' and actor_id is not null) or
    (source='provider_chargeback' and actor_id is null and choice='cancel_unused')),
  foreign key(environment,adjustment_id,observed_at) references editorlm_private.payment_adjustment_observations(environment,adjustment_id,provider_updated_at)
);
create index refund_decision_purchase on editorlm_private.refund_credit_decisions(purchase_id);
create table editorlm_private.refund_credit_reversals (
  action_id uuid primary key,original_action uuid not null references editorlm_private.refund_credit_decisions(action_id),
  environment text not null,adjustment_id text not null,observed_at timestamptz not null,
  observation_sha256 text not null, purchase_id uuid not null references editorlm_private.settled_purchases(id),
  reversal_minor bigint not null check(reversal_minor between 0 and 999999999999),actor_id uuid not null,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  preview_sha256 text not null check(preview_sha256 ~ '^[a-f0-9]{64}$'),recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,adjustment_id),
  foreign key(environment,adjustment_id,observed_at)
    references editorlm_private.payment_adjustment_observations(environment,adjustment_id,provider_updated_at)
);
create table editorlm_private.refund_credit_work (
  purchase_id uuid primary key references editorlm_private.settled_purchases(id),
  state text not null check(state in ('queued','waiting_for_holds','waiting_for_upgrade','attention','done')),
  requested_at timestamptz not null default clock_timestamp(),last_attempt_at timestamptz
);
create table editorlm_private.refund_credit_effects (
  allocation_id uuid not null references editorlm_private.paid_credit_allocations(id),
  cumulative_refund_minor bigint not null check(cumulative_refund_minor>=0),
  basis_sha256 text not null check(basis_sha256 ~ '^[a-f0-9]{64}$'),
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  target_cancelled_units bigint not null check(target_cancelled_units>=0),
  cancelled_units bigint not null check(cancelled_units>=0),unavailable_units bigint not null check(unavailable_units>=0),
  restored_units bigint not null default 0 check(restored_units>=0),
  forfeited_units bigint not null default 0 check(forfeited_units>=0),
  ledger_entry_id bigint unique references public.credit_ledger(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(allocation_id,basis_sha256),
  check(cancelled_units=0 or restored_units=0),
  check((cancelled_units+restored_units=0)=(ledger_entry_id is null))
);
revoke all on editorlm_private.refund_credit_decisions,editorlm_private.refund_credit_reversals,editorlm_private.refund_credit_work,editorlm_private.refund_credit_effects
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger refund_decisions_immutable before update or delete or truncate on editorlm_private.refund_credit_decisions
  for each statement execute function editorlm_private.guard_payment_event();
create trigger refund_effects_immutable before update or delete or truncate on editorlm_private.refund_credit_effects
  for each statement execute function editorlm_private.guard_payment_event();
create trigger refund_reversals_immutable before update or delete or truncate on editorlm_private.refund_credit_reversals
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.refund_effective_minor(p_action uuid) returns bigint
language sql stable security definer set search_path=pg_catalog as $$
  select d.refund_minor-coalesce((select sum(r.reversal_minor) from editorlm_private.refund_credit_reversals r where r.original_action=d.action_id),0)::bigint
    from editorlm_private.refund_credit_decisions d where d.action_id=p_action
$$;
create function editorlm_private.refund_basis(p_purchase uuid) returns text
language sql stable security definer set search_path=pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_agg(action_id order by action_id) from editorlm_private.refund_credit_decisions where purchase_id=p_purchase),
    (select jsonb_agg(action_id order by action_id) from editorlm_private.refund_credit_reversals where purchase_id=p_purchase))::text,'UTF8')),'hex')
$$;

create function editorlm_private.refund_decision_original_current(p_environment text,p_adjustment text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.refund_credit_decisions d
    join editorlm_private.adjustment_observation_versions original on original.environment=d.environment
      and original.adjustment_id=d.adjustment_id and original.provider_updated_at=d.observed_at and original.projection_sha256=d.observation_sha256
    cross join lateral (select o.projection from editorlm_private.effective_adjustment_observations o
      where o.environment=d.environment and o.adjustment_id=d.adjustment_id order by provider_updated_at desc limit 1) latest
    where d.environment=p_environment and d.adjustment_id=p_adjustment
      and not exists(select 1 from public.editorlm_incidents i
        where i.operation_key='payment-adjustment:'||d.environment||':'||d.adjustment_id
          and i.code='payment_adjustment_observation_conflict' and i.resolved_at is null)
      and (latest.projection-'updated_at'=original.projection-'updated_at' or exists(
        select 1 from editorlm_private.refund_credit_reversals r
        join editorlm_private.adjustment_observation_versions reversed_ on (reversed_.environment,reversed_.adjustment_id,reversed_.provider_updated_at)=(r.environment,r.adjustment_id,r.observed_at) and reversed_.projection_sha256=r.observation_sha256
        where r.original_action=d.action_id and r.environment=d.environment and r.adjustment_id=d.adjustment_id
          and latest.projection-'updated_at'=reversed_.projection-'updated_at'))
      and not exists(select 1 from editorlm_private.refund_credit_reversals r
        join editorlm_private.adjustment_observation_versions saved on (saved.environment,saved.adjustment_id,saved.provider_updated_at)=(r.environment,r.adjustment_id,r.observed_at) and saved.projection_sha256=r.observation_sha256
        cross join lateral (select projection from editorlm_private.effective_adjustment_observations o
          where o.environment=r.environment and o.adjustment_id=r.adjustment_id order by provider_updated_at desc limit 1) current_
        where r.original_action=d.action_id and (current_.projection-'updated_at'<>saved.projection-'updated_at'
          or exists(select 1 from public.editorlm_incidents i where i.operation_key='payment-adjustment:'||r.environment||':'||r.adjustment_id
            and i.code='payment_adjustment_observation_conflict' and i.resolved_at is null))))
$$;

create function editorlm_private.refund_decision_current(p_environment text,p_adjustment text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select editorlm_private.refund_decision_original_current(p_environment,p_adjustment)
$$;

create function editorlm_private.refund_decision_resolved(p_environment text,p_adjustment text) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select editorlm_private.refund_decision_current(p_environment,p_adjustment) and exists(
    select 1 from editorlm_private.refund_credit_decisions d left join editorlm_private.refund_credit_work w on w.purchase_id=d.purchase_id
    where d.environment=p_environment and d.adjustment_id=p_adjustment and (d.choice='keep' or w.state='done'))
$$;

create function editorlm_private.refund_credit_preview(p_environment text,p_adjustment text,p_choice text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare observation editorlm_private.payment_adjustment_observations; purchase editorlm_private.settled_purchases;
  denominator_ bigint; refund_ bigint; prior_ bigint; all_prior_ bigint; cumulative_ bigint; allocations_ jsonb; result_ jsonb;
begin
  if (p_environment in ('sandbox','live') and p_adjustment ~ '^adj_[a-z0-9]{26}$' and p_choice in ('keep','cancel_unused')) is not true
    then raise exception 'refund_review_invalid'; end if;
  select * into observation from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_adjustment order by provider_updated_at desc limit 1;
  if not found or observation.projection->>'action' not in ('refund','chargeback') or observation.projection->>'status'<>'approved'
    then raise exception 'refund_approved_evidence_required'; end if;
  if exists(select 1 from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_adjustment)
    then raise exception 'refund_already_decided'; end if;
  if exists(select 1 from public.editorlm_incidents where operation_key='payment-adjustment:'||p_environment||':'||p_adjustment
    and resolved_at is null and code='payment_adjustment_observation_conflict') then raise exception 'refund_evidence_conflict'; end if;
  select * into purchase from editorlm_private.settled_purchases where id=observation.purchase_id;
  denominator_:=case when purchase.charge_kind='upgrade' then (purchase.facts->>'new_cycle_amount_minor')::bigint
                    else (purchase.facts->>'amount_minor')::bigint end;
  select coalesce(sum((item->>'total_minor')::bigint),0) into refund_ from jsonb_array_elements(observation.projection->'items') item
    where item->>'line_id'=purchase.line_id;
  select coalesce(sum(editorlm_private.refund_effective_minor(action_id)) filter(where choice='cancel_unused'),0),coalesce(sum(editorlm_private.refund_effective_minor(action_id)),0)
    into prior_,all_prior_ from editorlm_private.refund_credit_decisions where purchase_id=purchase.id;
  if denominator_ is null or denominator_<=0 or refund_>denominator_ or all_prior_+refund_>denominator_
    then raise exception 'refund_amount_review_required'; end if;
  cumulative_:=prior_+case p_choice when 'cancel_unused' then refund_ else 0 end;
  select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'credit_units',a.credit_units::text,'used_units',a.used_units::text,
    'reserved_units',a.reserved_units::text,'cancelled_units',a.cancelled_units::text,
    'refunded_units',coalesce((select sum(e.cancelled_units-e.restored_units-e.forfeited_units) from editorlm_private.refund_credit_effects e where e.allocation_id=a.id),0)::text,
    'target_units',floor(a.credit_units::numeric*cumulative_/denominator_)::bigint::text) order by a.id),'[]'::jsonb)
    into allocations_ from editorlm_private.paid_credit_allocations a
    where a.account_id=purchase.account_id and a.environment=purchase.environment and a.transaction_id=purchase.transaction_id and a.line_id=purchase.line_id;
  result_:=jsonb_build_object('environment',p_environment,'adjustment_id',p_adjustment,'account_id',purchase.account_id,'purchase_id',purchase.id,
    'observation_sha256',observation.projection_sha256,'choice',p_choice,'refund_minor',refund_::text,'denominator_minor',denominator_::text,
    'previous_cancel_minor',prior_::text,'cumulative_cancel_minor',cumulative_::text,'allocations',allocations_,
    'monthly_credit_units',purchase.offer->>'credit_units','paid_end',purchase.paid_end,
    'account_status',(select status from public.editorlm_accounts where id=purchase.account_id));
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create function editorlm_private.apply_purchase_refunds(p_purchase uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare purchase editorlm_private.settled_purchases; work_ editorlm_private.refund_credit_work;
  lot editorlm_private.paid_credit_allocations; numerator_ bigint; denominator_ bigint; target_ bigint; already_ bigint;
  amount_ bigint; entry_ bigint; total_ bigint:=0; decision record; basis_ text; restored_ bigint; forfeited_ bigint; status_ text;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  select * into purchase from editorlm_private.settled_purchases where id=p_purchase;
  if not found then raise exception 'refund_purchase_missing'; end if;
  select status into status_ from public.editorlm_accounts where id=purchase.account_id for update;
  perform 1 from public.embedding_entitlements where account_id=purchase.account_id for update;
  select * into work_ from editorlm_private.refund_credit_work where purchase_id=p_purchase for update;
  if not found then return jsonb_build_object('state','none','cancelled_units','0'); end if;
  update editorlm_private.refund_credit_work set last_attempt_at=clock_timestamp() where purchase_id=p_purchase;
  if exists(select 1 from editorlm_private.refund_credit_decisions d where d.purchase_id=p_purchase
    and (not editorlm_private.refund_decision_current(d.environment,d.adjustment_id)
      or exists(select 1 from public.editorlm_incidents i where i.operation_key='payment-adjustment:'||d.environment||':'||d.adjustment_id
        and i.resolved_at is null and i.code='payment_adjustment_observation_conflict'))) then
    update editorlm_private.refund_credit_work set state='attention' where purchase_id=p_purchase;
    insert into public.editorlm_incidents(operation_key,account_id,code)
      values('paid-refund:'||p_purchase::text,purchase.account_id,'refund_credit_review_required')
      on conflict(operation_key) do update set resolved_at=null,code=excluded.code;
    return jsonb_build_object('state','attention','cancelled_units','0');
  end if;
  select coalesce(sum(editorlm_private.refund_effective_minor(action_id)) filter(where choice='cancel_unused'),0),min(denominator_minor) into numerator_,denominator_
    from editorlm_private.refund_credit_decisions where purchase_id=p_purchase;
  basis_:=editorlm_private.refund_basis(p_purchase);
  if denominator_ is not null then
    if exists(select 1 from editorlm_private.paid_credit_allocations a where a.account_id=purchase.account_id
      and a.environment=purchase.environment and a.transaction_id=purchase.transaction_id and a.line_id=purchase.line_id and a.reserved_units>0) then
      update editorlm_private.refund_credit_work set state='waiting_for_holds' where purchase_id=p_purchase;
      return jsonb_build_object('state','waiting_for_holds','cancelled_units','0');
    end if;
    if exists(select 1 from editorlm_private.subscription_upgrade_preparations u where u.account_id=purchase.account_id
      and u.environment=purchase.environment and u.subscription_id=purchase.subscription_id
      and (u.state in ('dispatching','uncertain','observed') or u.state in ('waiting','quoted','accepted') and u.expires_at>clock_timestamp())) then
      update editorlm_private.refund_credit_work set state='waiting_for_upgrade' where purchase_id=p_purchase;
      return jsonb_build_object('state','waiting_for_upgrade','cancelled_units','0');
    end if;
    for lot in select * from editorlm_private.paid_credit_allocations a where a.account_id=purchase.account_id
      and a.environment=purchase.environment and a.transaction_id=purchase.transaction_id and a.line_id=purchase.line_id order by a.id for update loop
      if exists(select 1 from editorlm_private.refund_credit_effects where allocation_id=lot.id and basis_sha256=basis_) then continue; end if;
      target_:=floor(lot.credit_units::numeric*numerator_/denominator_)::bigint;
      select coalesce(sum(cancelled_units-restored_units-forfeited_units),0) into already_
        from editorlm_private.refund_credit_effects where allocation_id=lot.id;
      amount_:=least(greatest(0,target_-already_),lot.credit_units-lot.used_units-lot.reserved_units-lot.cancelled_units);
      entry_:=null; restored_:=0; forfeited_:=0;
      if already_>target_ then
        if status_ not in ('closing','deleted') and (lot.expires_at is null or lot.expires_at>clock_timestamp()) then
          restored_:=already_-target_;
          update editorlm_private.paid_credit_allocations set cancelled_units=cancelled_units-restored_ where id=lot.id;
          entry_:=editorlm_private.post_credit(purchase.account_id,'adjustment',restored_,
            'paid-refund:'||lot.id::text||':'||basis_,'Credits restored after verified reversal',null,lot.grant_entry_id);
        else
          forfeited_:=already_-target_;
        end if;
      end if;
      if amount_>0 then
        update editorlm_private.paid_credit_allocations set cancelled_units=cancelled_units+amount_ where id=lot.id;
        entry_:=editorlm_private.post_credit(purchase.account_id,'adjustment',-amount_,
          'paid-refund:'||lot.id::text||':'||basis_,'Unused credits removed after approved refund',null,lot.grant_entry_id);
      end if;
      insert into editorlm_private.refund_credit_effects(allocation_id,basis_sha256,cumulative_refund_minor,purchase_id,target_cancelled_units,
        cancelled_units,restored_units,forfeited_units,unavailable_units,ledger_entry_id)
        values(lot.id,basis_,numerator_,p_purchase,target_,amount_,restored_,forfeited_,greatest(0,target_-already_-amount_),entry_);
      total_:=total_+amount_;
    end loop;
  end if;
  update editorlm_private.refund_credit_work set state='done' where purchase_id=p_purchase;
  update public.editorlm_incidents set resolved_at=clock_timestamp()
    where operation_key='paid-refund:'||p_purchase::text and code in ('refund_credit_apply_failed','refund_credit_review_required') and resolved_at is null;
  for decision in select * from editorlm_private.refund_credit_decisions where purchase_id=p_purchase loop
    update public.editorlm_incidents i set resolved_at=clock_timestamp() where i.resolved_at is null and (
      (i.operation_key='payment-adjustment:'||decision.environment||':'||decision.adjustment_id and i.code='payment_adjustment_review_required')
      or exists(select 1 from editorlm_private.payment_events e where e.environment=decision.environment and e.resource_kind='adjustment'
        and e.resource_id=decision.adjustment_id and e.error_code='payment_adjustment_review_required'
        and i.operation_key='payment-event:'||e.environment||':'||e.event_id));
  end loop;
  perform editorlm_private.sync_plan_capabilities(purchase.account_id);
  perform editorlm_private.assert_credit_funding(purchase.account_id);
  return jsonb_build_object('state','done','cancelled_units',total_::text);
end $$;

create function editorlm_private.apply_due_refunds(p_limit integer) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare candidate record;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'refund_limit_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  for candidate in select w.purchase_id,p.account_id from editorlm_private.refund_credit_work w
    join editorlm_private.settled_purchases p on p.id=w.purchase_id join public.editorlm_accounts a on a.id=p.account_id
    where w.state in ('queued','waiting_for_holds','waiting_for_upgrade')
    order by w.last_attempt_at nulls first,w.purchase_id limit p_limit for update of a skip locked loop
    update editorlm_private.refund_credit_work set last_attempt_at=clock_timestamp() where purchase_id=candidate.purchase_id;
    begin
      perform editorlm_private.apply_purchase_refunds(candidate.purchase_id);
    exception when others then
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('paid-refund:'||candidate.purchase_id::text,candidate.account_id,'refund_credit_apply_failed')
        on conflict(operation_key) do update set resolved_at=null;
    end;
  end loop;
end $$;

create function public.admin_preview_editorlm_refund(p_environment text,p_adjustment text,p_choice text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  if (select projection->>'action' from editorlm_private.effective_adjustment_observations
      where environment=p_environment and adjustment_id=p_adjustment order by provider_updated_at desc limit 1) is distinct from 'refund'
    then raise exception 'refund_approved_evidence_required'; end if;
  return editorlm_private.refund_credit_preview(p_environment,p_adjustment,p_choice);
end $$;

create function public.admin_decide_editorlm_refund(p_environment text,p_adjustment text,p_choice text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior_ text; preview_ jsonb; result_ jsonb;
  action_ text:=editorlm_private.billing_action('refund_credit',jsonb_build_array(p_environment,p_adjustment,p_choice,p_preview_sha256));
  purchase_ uuid; observation editorlm_private.payment_adjustment_observations; applied_ jsonb;
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if prior_ is not null then return prior_::jsonb; end if;
  perform editorlm_private.require_payment_environment(p_environment);
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||p_adjustment));
  select * into observation from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_adjustment order by provider_updated_at desc limit 1;
  if not found or observation.projection->>'action'<>'refund' then raise exception 'refund_approved_evidence_required'; end if;
  purchase_:=observation.purchase_id;
  perform 1 from public.editorlm_accounts where id=(select account_id from editorlm_private.settled_purchases where id=purchase_) for update;
  preview_:=editorlm_private.refund_credit_preview(p_environment,p_adjustment,p_choice);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'refund_preview_changed'; end if;
  insert into editorlm_private.refund_credit_decisions(action_id,environment,adjustment_id,observed_at,observation_sha256,purchase_id,
    actor_id,choice,refund_minor,denominator_minor,preview_sha256,reason)
    values(p_action_id,p_environment,p_adjustment,observation.provider_updated_at,observation.projection_sha256,purchase_,actor_,p_choice,
      (preview_->>'refund_minor')::bigint,(preview_->>'denominator_minor')::bigint,p_preview_sha256,btrim(p_reason));
  insert into editorlm_private.refund_credit_work(purchase_id,state) values(purchase_,'queued')
    on conflict(purchase_id) do update set state='queued',requested_at=clock_timestamp();
  applied_:=editorlm_private.apply_purchase_refunds(purchase_);
  result_:=jsonb_build_object('action_id',p_action_id,'environment',p_environment,'adjustment_id',p_adjustment,
    'purchase_id',purchase_,'choice',p_choice,'preview_sha256',p_preview_sha256,'result',applied_);
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_refund_operation(p_environment text,p_adjustment text,p_choice text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); prior_ text;
  action_ text:=editorlm_private.billing_action('refund_credit',jsonb_build_array(p_environment,p_adjustment,p_choice,p_preview_sha256));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when prior_ is null then jsonb_build_object('state','not_confirmed')
    else jsonb_build_object('state','committed','result',prior_::jsonb) end;
end $$;
-- Only minimized latest provider evidence and audited operator decisions are
-- exposed. No raw provider response, customer identity or payment secrets.
create function public.admin_get_editorlm_refund_queue(p_environment text,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb;
begin
  perform editorlm_private.require_admin();
  if (p_environment in ('sandbox','live') and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'refund_review_invalid'; end if;
  with latest as materialized (
    select distinct on (o.adjustment_id) o.* from editorlm_private.effective_adjustment_observations o
    where o.environment=p_environment order by o.adjustment_id,o.provider_updated_at desc
  ), selected as (
    select * from latest order by adjustment_id limit p_limit offset p_offset
  ), rows_ as (
    select o.adjustment_id,jsonb_build_object('environment',o.environment,'adjustment_id',o.adjustment_id,
      'purchase_id',p.id,'account_id',p.account_id,'transaction_id',p.transaction_id,
      'action',o.projection->>'action','status',o.projection->>'status','total_minor',o.projection->>'total_minor',
      'updated_at',o.provider_updated_at,'work_state',w.state,
      'dispute_hold_open',exists(select 1 from editorlm_private.payment_dispute_holds h
        where h.environment=o.environment and h.adjustment_id=o.adjustment_id and h.resolved_at is null),
      'dispute_resolution',(select jsonb_build_object('actor_id',x.actor_id,'reason',x.reason,'recorded_at',x.recorded_at)
        from editorlm_private.payment_dispute_resolutions x where x.environment=o.environment and x.original_adjustment=o.adjustment_id
        order by x.recorded_at desc,x.action_id desc limit 1),
      'decision_current',editorlm_private.refund_decision_current(o.environment,o.adjustment_id),
      'evidence_conflict',exists(select 1 from public.editorlm_incidents i
        where i.operation_key='payment-adjustment:'||o.environment||':'||o.adjustment_id
          and i.resolved_at is null and i.code='payment_adjustment_observation_conflict'),
      'cancelled_units',(select coalesce(sum(e.cancelled_units-e.restored_units),0)::text from editorlm_private.refund_credit_effects e where e.purchase_id=p.id),
      'restored_units',(select coalesce(sum(e.restored_units),0)::text from editorlm_private.refund_credit_effects e where e.purchase_id=p.id),
      'reversal',case when r.action_id is null then null else jsonb_build_object('original_adjustment',rd.adjustment_id,
        'actor_id',r.actor_id,'reason',r.reason,'recorded_at',r.recorded_at) end,
      'decision',case when d.action_id is null then null else jsonb_build_object('choice',d.choice,'reason',d.reason,'source',d.source,
          'actor_id',d.actor_id,'recorded_at',d.recorded_at) end) as row_
    from selected o join editorlm_private.settled_purchases p on p.id=o.purchase_id
    left join editorlm_private.refund_credit_decisions d on d.environment=o.environment and d.adjustment_id=o.adjustment_id
    left join editorlm_private.refund_credit_reversals r on r.environment=o.environment and r.adjustment_id=o.adjustment_id
    left join editorlm_private.refund_credit_decisions rd on rd.action_id=r.original_action
    left join editorlm_private.refund_credit_work w on w.purchase_id=p.id
  ) select jsonb_build_object('rows',coalesce((select jsonb_agg(row_ order by adjustment_id) from rows_),'[]'::jsonb),
      'total',(select count(*) from latest),'offset',p_offset,'limit',p_limit) into result_;
  return result_;
end $$;
revoke all on function public.admin_get_editorlm_refund_queue(text,integer,integer)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_refund_queue(text,integer,integer) to authenticated;
revoke all on function editorlm_private.refund_decision_original_current(text,text),editorlm_private.refund_decision_current(text,text),editorlm_private.refund_decision_resolved(text,text),editorlm_private.refund_credit_preview(text,text,text),
  editorlm_private.apply_purchase_refunds(uuid),editorlm_private.apply_due_refunds(integer),editorlm_private.refund_effective_minor(uuid),editorlm_private.refund_basis(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_refund(text,text,text),
  public.admin_decide_editorlm_refund(text,text,text,text,uuid,text),public.admin_get_editorlm_refund_operation(text,text,text,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_refund(text,text,text),
  public.admin_decide_editorlm_refund(text,text,text,text,uuid,text),public.admin_get_editorlm_refund_operation(text,text,text,text,uuid,text) to authenticated;

-- Same ledger writer in the fresh credit contract; permit only refund debits
-- during closing. Deleted accounts remain closed and no new grants are allowed.
create or replace function editorlm_private.post_credit(
  p_account_id uuid, p_kind public.editorlm_credit_kind, p_delta bigint,
  p_operation_key text, p_reason text, p_actor_id uuid default null,
  p_related_entry_id bigint default null
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  account_row public.editorlm_accounts%rowtype;
  entitlement public.embedding_entitlements%rowtype;
  existing public.credit_ledger%rowtype;
  entry_id bigint;
begin
  if p_account_id is null or p_kind is null or p_delta is null or p_delta = 0
     or p_operation_key is null or length(p_operation_key) not between 3 and 200
     or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then
    raise exception 'invalid_credit_operation';
  end if;
  select * into account_row from public.editorlm_accounts where id = p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into entitlement from public.embedding_entitlements where account_id = p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  select * into existing from public.credit_ledger where operation_key = p_operation_key;
  if found then
    if existing.account_id <> p_account_id or existing.kind <> p_kind or existing.delta_tokens <> p_delta
      or existing.related_entry_id is distinct from p_related_entry_id
      or (p_actor_id is not null and (existing.actor_id is distinct from p_actor_id or existing.reason <> btrim(p_reason))) then
      raise exception 'credit_operation_conflict';
    end if;
    return existing.id;
  end if;
  if account_row.status = 'deleted' then raise exception 'account_closed'; end if;
  if account_row.status = 'closing' and p_kind not in ('embedding_usage','machine_usage','ocr_usage','transcription_usage')
    and p_operation_key <> 'account-closure:' || p_account_id::text
    and not (p_kind='adjustment' and p_delta<0 and p_operation_key like 'paid-refund:%')
    then raise exception 'account_closing'; end if;
  if p_kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage') then
    if p_delta >= 0 or entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens < -p_delta then
      raise exception 'insufficient_available_credit';
    end if;
    update public.embedding_entitlements set used_tokens = used_tokens - p_delta, updated_at = now() where account_id = p_account_id;
  else
    if entitlement.allowance_tokens + p_delta < entitlement.used_tokens + entitlement.reserved_tokens then
      raise exception 'insufficient_available_credit';
    end if;
    update public.embedding_entitlements set allowance_tokens = allowance_tokens + p_delta, updated_at = now() where account_id = p_account_id;
  end if;
  insert into public.credit_ledger(account_id, kind, delta_tokens, operation_key, reason, actor_id, related_entry_id)
    values (p_account_id, p_kind, p_delta, p_operation_key, btrim(p_reason), p_actor_id, p_related_entry_id)
    returning id into entry_id;
  return entry_id;
exception when unique_violation then
  -- A globally reused operation key may race across different account locks.
  -- The subtransaction rolls back the cache update before returning the conflict.
  raise exception 'credit_operation_conflict';
end;
$$;

