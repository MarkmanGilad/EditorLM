-- Fresh-only normalized payment settlement. This is NOT a Paddle API contract,
-- signature verifier or public webhook. Only a future verified adapter may
-- supply these financial facts. No runtime role is granted execution here.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'payment_settlement_requires_fresh_installation'; end if;
end $$;

alter table public.editorlm_plan_assignments drop constraint editorlm_plan_assignments_source_check;
alter table public.editorlm_plan_assignments add constraint editorlm_plan_assignments_source_check
  check(source in ('admin','signup','invitation','payment'));

create table editorlm_private.settled_purchases (
  id uuid primary key,
  intent_id uuid not null references editorlm_private.purchase_intents(id),
  charge_kind text not null check(charge_kind in ('initial','renewal','upgrade')),
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  first_period_deduction_units bigint not null default 0 check(first_period_deduction_units between 0 and 1000000000000),
  account_id uuid not null references public.editorlm_accounts(id),
  environment text not null check(environment in ('sandbox','live')),
  transaction_id text not null,
  line_id text not null,
  invoice_id text not null,
  kind text not null check(kind in ('base','topup','service')),
  subscription_id text,
  facts jsonb not null check(jsonb_typeof(facts)='object'),
  facts_sha256 text not null check(facts_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  assignment_id uuid references public.editorlm_plan_assignments(id),
  paid_at timestamptz not null check(isfinite(paid_at)),
  anchor timestamptz,
  paid_start timestamptz,
  paid_end timestamptz,
  disposition text not null check(disposition in ('settled','account_review','subscription_review')),
  renewal_terms_review boolean not null default false,
  recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,transaction_id), unique(environment,transaction_id,line_id),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  constraint settled_purchase_period_shape check((kind='base' and anchor is not null and paid_start>=anchor and paid_end>paid_start
    and isfinite(anchor) and isfinite(paid_end))
    or (kind<>'base' and anchor is null and paid_start is null and paid_end is null)),
  check((kind='service')=(subscription_id is null)),
  check(kind='base' or assignment_id is null),
  constraint settled_purchase_charge_kind_shape check(charge_kind='initial' or kind='base'),
  check(not renewal_terms_review or (charge_kind='renewal' and disposition in ('account_review','subscription_review')
    and assignment_id is null and facts ? 'renewal_change_id')),
  -- A paid renewal following a deferred cadence change starts a new anchor.
  -- The settlement RPC verifies its known term and effective date.
  check(kind<>'base' or charge_kind<>'initial' or paid_start=anchor),
  check(charge_kind='upgrade' or first_period_deduction_units=0),
  check(first_period_deduction_units<=coalesce((offer->>'credit_units')::bigint,0))
);
create unique index settled_initial_intent on editorlm_private.settled_purchases(intent_id) where charge_kind='initial';
create unique index settled_subscription_window on editorlm_private.settled_purchases(environment,subscription_id,paid_start)
  where kind='base' and not renewal_terms_review;
create table editorlm_private.paid_period_receipts (
  id uuid primary key,
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  account_id uuid not null references public.editorlm_accounts(id),
  environment text not null,
  subscription_id text not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  credit_units bigint not null check(credit_units between 0 and 1000000000000),
  grant_entry_id bigint unique references public.credit_ledger(id),
  allocation_id uuid unique references editorlm_private.paid_credit_allocations(id),
  recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,subscription_id,period_start),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  check(isfinite(period_start) and isfinite(period_end) and period_end>period_start),
  check((credit_units=0 and grant_entry_id is null and allocation_id is null)
    or (credit_units>0 and grant_entry_id is not null and allocation_id is not null))
);
create table editorlm_private.payment_settlement_receipts (
  environment text not null,
  event_id text not null,
  lease_token uuid not null,
  worker_id uuid not null,
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb not null,
  primary key(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.payment_event_results(environment,event_id,lease_token)
);
-- Immutable supersession preserves the original financial window while
-- preventing its remaining annual months from creating further allocations.
create table editorlm_private.paid_purchase_replacements (
  old_purchase_id uuid primary key references editorlm_private.settled_purchases(id),
  new_purchase_id uuid not null unique references editorlm_private.settled_purchases(id),
  effective_at timestamptz not null check(isfinite(effective_at)),
  check(old_purchase_id<>new_purchase_id)
);
create table editorlm_private.upgrade_period_deductions (
  period_id uuid primary key references editorlm_private.paid_period_receipts(id),
  nominal_units bigint not null check(nominal_units between 0 and 1000000000000),
  deducted_units bigint not null check(deducted_units between 0 and nominal_units)
);
revoke all on editorlm_private.paid_purchase_replacements,editorlm_private.upgrade_period_deductions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger paid_replacement_immutable before update or delete or truncate on editorlm_private.paid_purchase_replacements
  for each statement execute function editorlm_private.guard_payment_event();
create trigger upgrade_deduction_immutable before update or delete or truncate on editorlm_private.upgrade_period_deductions
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.settled_purchases,editorlm_private.paid_period_receipts,editorlm_private.payment_settlement_receipts
  from public,anon,authenticated,service_role,editorlm_account_web;
create trigger settled_purchase_immutable before update or delete on editorlm_private.settled_purchases
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger settled_purchase_no_truncate before truncate on editorlm_private.settled_purchases
  for each statement execute function editorlm_private.guard_purchase_evidence();
create trigger paid_period_immutable before update or delete on editorlm_private.paid_period_receipts
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger paid_period_no_truncate before truncate on editorlm_private.paid_period_receipts
  for each statement execute function editorlm_private.guard_purchase_evidence();
create trigger payment_settlement_immutable before update or delete on editorlm_private.payment_settlement_receipts
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger payment_settlement_no_truncate before truncate on editorlm_private.payment_settlement_receipts
  for each statement execute function editorlm_private.guard_purchase_evidence();

-- Keep the existing capability synchronizer, but sample the actual time after
-- account locking. A transaction begun before a paid start may wait past it;
-- permanently caching the old transaction time would omit newly paid rights.
create or replace function editorlm_private.sync_plan_capabilities(p_account_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare sampled_at timestamptz:=clock_timestamp();
begin
  update public.account_capability_entitlements e set eligible=false,expires_at=sampled_at
    from public.capability_catalog c where c.capability_id=e.capability_id and c.category='expertise'
      and e.account_id=p_account_id and not editorlm_private.legacy_plan_access(p_account_id);
  insert into public.account_capability_entitlements(account_id,capability_id,eligible,expires_at)
    select p_account_id,rights.capability_id,true,max(rights.ends_at) from (
      select c.capability_id,a.ends_at from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
        on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
      join public.capability_catalog c on c.capability_id=any(v.capability_ids) and c.category='expertise'
      where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=sampled_at and a.ends_at>sampled_at
      union all select g.capability_id,g.ends_at from public.editorlm_capability_grants g
        where g.account_id=p_account_id and g.revoked_at is null and g.starts_at<=sampled_at and g.ends_at>sampled_at
    ) rights group by rights.capability_id
    on conflict(account_id,capability_id) do update set eligible=true,expires_at=case
      when editorlm_private.legacy_plan_access(p_account_id) and public.account_capability_entitlements.eligible
        and public.account_capability_entitlements.expires_at is null then null else excluded.expires_at end;
end $$;

-- Later fresh-only refund tables supply immutable money decisions. These
-- PL/pgSQL bodies are first invoked after the complete baseline is installed.
create function editorlm_private.purchase_refund_coverage(p_purchase uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare refunded_ bigint; denominator_ bigint; disposition_ text; purchase_ editorlm_private.settled_purchases;
begin
  select * into purchase_ from editorlm_private.settled_purchases where id=p_purchase;
  if not found then raise exception 'paid_period_purchase_invalid'; end if;
  select coalesce(sum(editorlm_private.refund_effective_minor(d.action_id)),0),min(d.denominator_minor)
    into refunded_,denominator_ from editorlm_private.refund_credit_decisions d where d.purchase_id=p_purchase;
  denominator_:=coalesce(denominator_,case when purchase_.charge_kind='upgrade'
    then (purchase_.facts->>'new_cycle_amount_minor')::bigint else (purchase_.facts->>'amount_minor')::bigint end);
  disposition_:=case when refunded_=0 then 'existing_rights_unchanged'
    when refunded_<denominator_ then 'retained_partial_payment'
    when refunded_=denominator_ then 'withdrawn_full_payment' else 'review_required' end;
  if exists(select 1 from editorlm_private.refund_credit_decisions d where d.purchase_id=p_purchase
      and (not editorlm_private.refund_decision_current(d.environment,d.adjustment_id)
        or exists(select 1 from public.editorlm_incidents i
          where i.operation_key='payment-adjustment:'||d.environment||':'||d.adjustment_id
            and i.code='payment_adjustment_observation_conflict' and i.resolved_at is null)))
    then disposition_:='review_required'; end if;
  return jsonb_build_object('refunded_minor',refunded_::text,'denominator_minor',denominator_::text,'disposition',disposition_);
end $$;
create function editorlm_private.purchase_rights_allowed(p_purchase uuid) returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  return editorlm_private.purchase_refund_coverage(p_purchase)->>'disposition'
    in ('existing_rights_unchanged','retained_partial_payment');
end $$;
create function editorlm_private.assignment_payment_allowed(p_assignment uuid) returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  return not exists(select 1 from editorlm_private.settled_purchases p where p.assignment_id=p_assignment
    and not editorlm_private.purchase_rights_allowed(p.id));
end $$;
create function editorlm_private.subscription_paid_access_allowed(p_environment text,p_subscription text,p_owner uuid) returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  return exists(select 1 from editorlm_private.settled_purchases p where p.environment=p_environment
    and p.subscription_id=p_subscription and p.account_id=p_owner and p.kind='base' and p.disposition='settled'
    and editorlm_private.assignment_access_allowed(p.assignment_id));
end $$;
revoke all on function editorlm_private.purchase_refund_coverage(uuid),editorlm_private.purchase_rights_allowed(uuid),
  editorlm_private.assignment_payment_allowed(uuid),editorlm_private.subscription_paid_access_allowed(text,text,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web;

-- Resolve immutable commercial terms by their effective credit anchor. Renewals
-- never rewrite a checkout intent, and late old events retain their own terms.
-- Upgrade tables are installed by the later fresh-install changes module.
create function editorlm_private.subscription_terms(p_intent uuid,p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare intent editorlm_private.purchase_intents; original editorlm_private.settled_purchases;
  selected editorlm_private.settled_purchases; custom_ jsonb; target_ jsonb; price_ uuid; revision_ integer;
  until_ timestamptz;
begin
  if p_at is null or not isfinite(p_at) then raise exception 'subscription_terms_invalid'; end if;
  select * into intent from editorlm_private.purchase_intents where id=p_intent and kind='base';
  if not found then raise exception 'subscription_terms_missing'; end if;
  select * into original from editorlm_private.settled_purchases where intent_id=p_intent and charge_kind='initial';
  if not found then return null; end if;
  select * into selected from editorlm_private.settled_purchases where intent_id=p_intent and kind='base'
    and charge_kind in ('initial','upgrade') and anchor<=p_at order by anchor desc limit 1;
  if not found then selected:=original; end if; -- A future first paid window still has known provider terms.
  select min(anchor) into until_ from editorlm_private.settled_purchases where intent_id=p_intent and charge_kind='upgrade'
    and anchor>selected.anchor;
  target_:=editorlm_private.require_payment_environment(intent.environment);
  custom_:=jsonb_build_object('editorlm_account_id',intent.account_id,'editorlm_environment',intent.environment,
    'editorlm_project_ref',target_->>'project_ref','editorlm_intent_id',intent.id,'editorlm_dispatch_id',intent.dispatch_id);
  price_:=intent.price_id; revision_:=intent.price_revision;
  if selected.charge_kind='upgrade' then
    select s.request->'custom_data',p.price_id,p.price_revision into custom_,price_,revision_
      from editorlm_private.subscription_upgrade_settlements r
      join editorlm_private.subscription_upgrade_preparations p on p.id=r.preparation_id
      join editorlm_private.subscription_upgrade_sends s on s.preparation_id=p.id where r.purchase_id=selected.id;
    if not found then raise exception 'subscription_terms_missing'; end if;
  end if;
  return jsonb_build_object('purchase_id',selected.id,'offer',selected.offer,'price_id',price_,'price_revision',revision_,
    'anchor',selected.anchor,'provider_anchor',original.anchor,'initial_paid_end',selected.paid_end,
    'ends_at',until_,'provider_custom_data',custom_);
end $$;
revoke all on function editorlm_private.subscription_terms(uuid,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Allocate only the CURRENT monthly window of an already recorded payment.
-- No caller-supplied clock, units, account, expiry or provider evidence.
create function editorlm_private.allocate_paid_purchase_period(p_purchase uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare payment editorlm_private.settled_purchases;
  owner uuid; account_status text; subscription editorlm_private.payment_subscriptions; period record;
  previous editorlm_private.paid_period_receipts; receipt uuid:=gen_random_uuid(); units bigint; entry bigint; sampled_at timestamptz;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  select account_id into owner from editorlm_private.settled_purchases where id=p_purchase;
  select status into account_status from public.editorlm_accounts where id=owner for update;
  perform 1 from public.embedding_entitlements where account_id=owner for update;
  select * into payment from editorlm_private.settled_purchases where id=p_purchase;
  if not found or payment.kind<>'base' then raise exception 'paid_period_purchase_invalid'; end if;
  perform editorlm_private.require_payment_environment(payment.environment);
  if exists(select 1 from editorlm_private.paid_purchase_replacements where old_purchase_id=payment.id)
    then return jsonb_build_object('allocated',false,'reason','purchase_replaced'); end if;
  select * into subscription from editorlm_private.payment_subscriptions where environment=payment.environment and subscription_id=payment.subscription_id;
  if payment.disposition<>'settled' or account_status in ('closing','deleted') or subscription.state='ended'
    then return jsonb_build_object('allocated',false,'reason','access_ended'); end if;
  if not editorlm_private.purchase_rights_allowed(p_purchase)
    then return jsonb_build_object('allocated',false,'reason','payment_refunded_or_under_review'); end if;
  sampled_at:=clock_timestamp();
  select * into period from editorlm_private.current_subscription_credit_period(payment.anchor,
    case when payment.charge_kind='upgrade' then payment.anchor else payment.paid_start end,payment.paid_end,
    payment.offer->>'billing_cycle',sampled_at);
  if not found then return jsonb_build_object('allocated',false,'reason','outside_paid_window'); end if;
  select * into previous from editorlm_private.paid_period_receipts where environment=payment.environment
    and subscription_id=payment.subscription_id and period_start=period.period_start;
  if found then
    if previous.purchase_id<>p_purchase or previous.period_end<>period.period_end then raise exception 'paid_period_conflict'; end if;
    return to_jsonb(previous)||jsonb_build_object('allocated',true);
  end if;
  units:=(payment.offer->>'credit_units')::bigint
    -case when period.paid_month=1 then payment.first_period_deduction_units else 0 end;
  if units>0 then
    entry:=editorlm_private.post_credit(owner,'monthly_subscription_grant',units,'paid-period:'||receipt::text,'Monthly subscription credits');
    insert into editorlm_private.paid_credit_allocations(id,account_id,grant_entry_id,environment,transaction_id,line_id,subscription_id,
      kind,credit_units,period_start,period_end,purchased_at,expires_at)
      values(receipt,owner,entry,payment.environment,payment.transaction_id,payment.line_id,payment.subscription_id,
        'subscription',units,period.period_start,period.period_end,payment.paid_at,period.period_end);
  end if;
  insert into editorlm_private.paid_period_receipts(id,purchase_id,account_id,environment,subscription_id,period_start,period_end,credit_units,grant_entry_id,allocation_id)
    values(receipt,p_purchase,owner,payment.environment,payment.subscription_id,period.period_start,period.period_end,units,entry,
      case when units>0 then receipt end) returning * into previous;
  if payment.charge_kind='upgrade' and period.paid_month=1 then
    insert into editorlm_private.upgrade_period_deductions values(receipt,(payment.offer->>'credit_units')::bigint,
      payment.first_period_deduction_units);
  end if;
  perform editorlm_private.apply_purchase_refunds(p_purchase);
  perform editorlm_private.sync_plan_capabilities(owner);
  perform editorlm_private.assert_credit_funding(owner);
  return to_jsonb(previous)||jsonb_build_object('allocated',true);
end $$;

-- Bounded scheduling of paid annual periods; closed checkout is immaterial.
-- A failed account is left for another run; error details never expose facts.
create function editorlm_private.allocate_due_paid_periods(p_limit integer) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare candidate record; result jsonb; granted integer:=0; failures integer:=0;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'paid_period_limit_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  for candidate in with base_payments as materialized (select * from editorlm_private.settled_purchases where kind='base')
    select p.id,p.account_id from base_payments p
    join public.editorlm_accounts a on a.id=p.account_id
    join editorlm_private.payment_subscriptions s on (s.environment,s.subscription_id)=(p.environment,p.subscription_id)
    cross join lateral editorlm_private.current_subscription_credit_period(p.anchor,
      case when p.charge_kind='upgrade' then p.anchor else p.paid_start end,p.paid_end,p.offer->>'billing_cycle',clock_timestamp()) period
    where p.kind='base' and p.disposition='settled' and a.status not in ('closing','deleted') and s.state<>'ended'
      and editorlm_private.purchase_rights_allowed(p.id)
      and not exists(select 1 from editorlm_private.paid_purchase_replacements where old_purchase_id=p.id)
      and not exists(select 1 from editorlm_private.paid_period_receipts r where r.environment=p.environment
        and r.subscription_id=p.subscription_id and r.period_start=period.period_start)
    order by p.account_id,p.id limit p_limit for update of a skip locked loop
    begin
      result:=editorlm_private.allocate_paid_purchase_period(candidate.id);
      if (result->>'allocated')::boolean then granted:=granted+1; end if;
    exception when others then
      failures:=failures+1;
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('paid-period:'||candidate.id::text,candidate.account_id,'paid_period_allocation_failed')
        on conflict(operation_key) do update set resolved_at=null;
    end;
  end loop;
  return jsonb_build_object('allocated',granted,'failed_accounts',failures);
end $$;

-- Internal observation contract: one fully paid, undiscounted USD line for a
-- server-bound checkout or a renewal of its recorded base subscription. Both
-- use the same financial receipts and allocation path. The explicit renewal
-- flag never authorizes a changed price, owner, subscription or original anchor.
-- Upgrades and multi-line changes still require their own verified contract.
create function editorlm_private.settle_purchase_payment(p_environment text,p_event text,p_worker uuid,p_token uuid,
  p_intent uuid,p_observation jsonb,p_evidence_sha256 text,p_renewal boolean default false) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare intent editorlm_private.purchase_intents; event editorlm_private.payment_events;
  previous editorlm_private.payment_settlement_receipts; payment editorlm_private.settled_purchases;
  initial_payment editorlm_private.settled_purchases; start_month integer;
  subscription editorlm_private.payment_subscriptions; owner uuid; account_status text; keys text[]; observed_facts jsonb;
  request_hash text; facts_hash text; paid_at timestamptz; starts_at timestamptz; ends_at timestamptz; anchor_at timestamptz;
  new_id uuid:=gen_random_uuid(); assignment uuid; disposition text:='settled'; units bigint; entry bigint; allocation uuid;
  result jsonb; period_result jsonb; subscription_key text; completion_outcome text; completion_error text;
  terms_ jsonb; current_terms jsonb; term_end timestamptz; renewal_review boolean:=false;
begin
  if (p_event ~ '^[A-Za-z0-9_-]{1,128}$' and p_worker is not null and p_token is not null and p_intent is not null
    and p_evidence_sha256 ~ '^[a-f0-9]{64}$' and jsonb_typeof(p_observation)='object' and p_renewal is not null) is not true
    then raise exception 'payment_observation_invalid'; end if;
  select array_agg(k order by k) into keys from jsonb_object_keys(p_observation-array['payment_funding','renewal_change_id','invoice_reference']) k;
  if keys is distinct from array['amount_minor','anchor','currency','customer_id','invoice_id','line_count','line_id','paid_at','paid_end','paid_start',
      'product_id','provider_price_id','quantity','status','subscription_id','subscription_state','tax_mode','transaction_id']
    or p_observation->>'status' is distinct from 'paid' or p_observation->>'currency' is distinct from 'USD'
    or p_observation->>'tax_mode' is distinct from 'included' or p_observation->'quantity' is distinct from '1'::jsonb
    or (not p_observation ? 'invoice_reference' and p_observation->'line_count' is distinct from '1'::jsonb)
    or jsonb_typeof(p_observation->'amount_minor') is distinct from 'string'
    or (p_observation->>'amount_minor' ~ '^[1-9][0-9]{0,11}$') is not true
    then raise exception 'payment_observation_invalid'; end if;
  -- Multi-item renewals must derive their base line from the immutable invoice.
  -- The base amount stays line-specific (including for refunds); invoice cash
  -- and credit remain aggregate evidence, never an invented per-line split.
  if p_observation ? 'invoice_reference' then
    if not p_renewal or p_observation ? 'payment_funding'
      or p_observation is distinct from editorlm_private.recurring_invoice_base_observation(
        p_environment,p_intent,p_observation->>'invoice_reference')
      then raise exception 'payment_observation_invalid'; end if;
  end if;
  if p_observation ? 'renewal_change_id' and (p_renewal and jsonb_typeof(p_observation->'renewal_change_id')='string'
    and p_observation->>'renewal_change_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true
    then raise exception 'payment_observation_invalid'; end if;
  if p_observation ? 'payment_funding' then
    if (p_renewal and jsonb_typeof(p_observation->'payment_funding')='object'
      and (p_observation->'payment_funding')-array['cash_minor','credit_minor']='{}'::jsonb
      and jsonb_typeof(p_observation#>'{payment_funding,cash_minor}')='string'
      and jsonb_typeof(p_observation#>'{payment_funding,credit_minor}')='string'
      and p_observation#>>'{payment_funding,cash_minor}' ~ '^(0|[1-9][0-9]{0,11})$'
      and p_observation#>>'{payment_funding,credit_minor}' ~ '^[1-9][0-9]{0,11}$') is not true
      then raise exception 'payment_observation_invalid'; end if;
    if (p_observation#>>'{payment_funding,cash_minor}')::bigint+(p_observation#>>'{payment_funding,credit_minor}')::bigint
      <>(p_observation->>'amount_minor')::bigint then raise exception 'payment_observation_invalid'; end if;
  end if;
  if exists(select 1 from unnest(array['customer_id','invoice_id','line_id','product_id','provider_price_id','transaction_id']) k
    where jsonb_typeof(p_observation->k) is distinct from 'string' or (p_observation->>k ~ '^[A-Za-z0-9_-]{1,128}$') is not true)
    then raise exception 'payment_observation_invalid'; end if;
  if exists(select 1 from unnest(array['paid_at','paid_start','paid_end','anchor']) k
    where p_observation->k<>'null'::jsonb and (jsonb_typeof(p_observation->k)<>'string'
      or (p_observation->>k ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true))
    then raise exception 'payment_observation_invalid'; end if;
  begin
    paid_at:=(p_observation->>'paid_at')::timestamptz;
    starts_at:=(p_observation->>'paid_start')::timestamptz; ends_at:=(p_observation->>'paid_end')::timestamptz;
    anchor_at:=(p_observation->>'anchor')::timestamptz;
  exception when others then raise exception 'payment_observation_invalid'; end;
  if paid_at is null or not isfinite(paid_at) or paid_at>clock_timestamp() then raise exception 'payment_observation_invalid'; end if;
  observed_facts:=p_observation||jsonb_build_object('paid_at',to_char(paid_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'paid_start',to_char(starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'paid_end',to_char(ends_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'anchor',to_char(anchor_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  -- Current subscription state is observation evidence, not an immutable money
  -- fact. A later duplicate event must not regrant just because it has changed.
  facts_hash:=encode(sha256(convert_to((observed_facts-'subscription_state')::text,'UTF8')),'hex');
  request_hash:=encode(sha256(convert_to(jsonb_build_array(p_intent,observed_facts,p_evidence_sha256,p_renewal)::text,'UTF8')),'hex');
  perform 1 from public.embedding_service_config where singleton for share;
  perform editorlm_private.require_payment_environment(p_environment);
  select account_id into owner from editorlm_private.purchase_intents where id=p_intent;
  select status into account_status from public.editorlm_accounts where id=owner for update;
  perform 1 from public.embedding_entitlements where account_id=owner for update;
  select * into intent from editorlm_private.purchase_intents where id=p_intent for update;
  if not found or intent.environment<>p_environment then raise exception 'payment_purchase_missing'; end if;
  select * into event from editorlm_private.payment_events where environment=p_environment and event_id=p_event for update;
  if not found then raise exception 'payment_event_missing'; end if;
  select * into previous from editorlm_private.payment_settlement_receipts where environment=p_environment and event_id=p_event and lease_token=p_token;
  if found then
    if previous.worker_id<>p_worker or previous.request_sha256<>request_hash then raise exception 'payment_settlement_conflict'; end if;
    return previous.result;
  end if;
  if event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  if p_renewal and intent.kind='base' then
    terms_:=editorlm_private.subscription_payment_terms(intent.id,starts_at,(p_observation->>'renewal_change_id')::uuid);
    if terms_ is null then raise exception 'payment_renewal_mismatch'; end if;
    intent.offer:=terms_->'offer'; intent.price_id:=(terms_->>'price_id')::uuid;
    intent.price_revision:=(terms_->>'price_revision')::integer;
    term_end:=(terms_->>'ends_at')::timestamptz;
    renewal_review:=coalesce((terms_->>'renewal_terms_review')::boolean,false);
  end if;
  if event.resource_kind<>'transaction' or event.resource_id<>observed_facts->>'transaction_id'
    or (not p_renewal and intent.transaction_id is distinct from observed_facts->>'transaction_id')
    or intent.state not in ('checkout_ready','paid')
    or intent.customer_id is distinct from observed_facts->>'customer_id'
    or (intent.offer->>'product_id',intent.offer->>'provider_price_id',intent.offer->>'amount_minor')
       is distinct from (observed_facts->>'product_id',observed_facts->>'provider_price_id',observed_facts->>'amount_minor')
    then raise exception 'payment_purchase_mismatch'; end if;
  subscription_key:=observed_facts->>'subscription_id';
  if p_renewal then
    select * into initial_payment from editorlm_private.settled_purchases where intent_id=p_intent and charge_kind='initial';
    if not found or intent.kind<>'base' or intent.state<>'paid'
      or (initial_payment.environment,initial_payment.account_id,initial_payment.subscription_id,(terms_->>'anchor')::timestamptz)
        is distinct from (p_environment,owner,subscription_key,anchor_at)
      or observed_facts->>'transaction_id'=initial_payment.transaction_id
      or (starts_at>=(terms_->>'initial_paid_end')::timestamptz) is not true
      then raise exception 'payment_renewal_mismatch'; end if;
  end if;
  if intent.kind='base' then
    if (jsonb_typeof(observed_facts->'subscription_id')='string' and subscription_key ~ '^[A-Za-z0-9_-]{1,128}$'
      and observed_facts->>'subscription_state' in ('active','retrying','ended') and (p_renewal or starts_at=anchor_at)
      and isfinite(starts_at) and isfinite(ends_at)) is not true
      then raise exception 'payment_observation_invalid'; end if;
    begin
      perform 1 from editorlm_private.current_subscription_credit_period(anchor_at,starts_at,ends_at,intent.offer->>'billing_cycle',starts_at);
    exception when others then raise exception 'payment_observation_invalid'; end;
    start_month:=(extract(year from starts_at at time zone 'UTC')::integer-extract(year from anchor_at at time zone 'UTC')::integer)*12
      +extract(month from starts_at at time zone 'UTC')::integer-extract(month from anchor_at at time zone 'UTC')::integer;
    if intent.offer->>'billing_cycle'='year' and start_month%12<>0 then raise exception 'payment_observation_invalid'; end if;
  elsif starts_at is not null or ends_at is not null or anchor_at is not null or observed_facts->'subscription_state'<>'null'::jsonb
    or (intent.kind='topup' and jsonb_typeof(observed_facts->'subscription_id') is distinct from 'string')
    or (intent.kind='topup' and subscription_key is distinct from intent.subscription_id)
    or (intent.kind='service' and subscription_key is not null) then raise exception 'payment_observation_invalid'; end if;
  select * into payment from editorlm_private.settled_purchases where environment=p_environment and transaction_id=observed_facts->>'transaction_id';
  if found then
    if payment.intent_id<>p_intent or payment.facts_sha256<>facts_hash
      or (payment.charge_kind='renewal')<>p_renewal then raise exception 'payment_facts_conflict'; end if;
    select r.result into result from editorlm_private.payment_settlement_receipts r where r.purchase_id=payment.id limit 1;
    if result is null then raise exception 'payment_receipt_missing'; end if;
    disposition:=payment.disposition;
  else
    -- Account lock serializes all writers for this subscription. Reject even
    -- future/unallocated overlapping windows, not just duplicate credit grants.
    if p_renewal and not renewal_review and term_end is not null and ends_at>term_end then raise exception 'payment_period_conflict'; end if;
    if intent.kind='base' and not renewal_review and exists(select 1 from editorlm_private.settled_purchases p
      left join editorlm_private.paid_purchase_replacements replacement on replacement.old_purchase_id=p.id
      where p.environment=p_environment and p.subscription_id=subscription_key and p.kind='base'
        and p.paid_start<ends_at and least(p.paid_end,replacement.effective_at)>starts_at
        and not p.renewal_terms_review)
      then raise exception 'payment_period_conflict'; end if;
    if renewal_review then disposition:='subscription_review'; end if;
    if account_status in ('closing','deleted') then disposition:='account_review'; end if;
    if subscription_key is not null then
      select * into subscription from editorlm_private.payment_subscriptions where environment=p_environment and subscription_id=subscription_key;
      if found then
        if intent.kind='base' then current_terms:=editorlm_private.subscription_paid_terms(intent.id); end if;
        if (subscription.account_id,subscription.customer_id) is distinct from (owner,intent.customer_id)
          or (intent.kind='base' and (subscription.base_price_id,subscription.base_revision) is distinct from
            (coalesce((current_terms->>'price_id')::uuid,intent.price_id),coalesce((current_terms->>'price_revision')::integer,intent.price_revision)))
          then raise exception 'payment_subscription_mismatch'; end if;
        if subscription.state='ended' and disposition='settled' then disposition:='subscription_review'; end if;
      elsif intent.kind='base' and not p_renewal then
        insert into editorlm_private.payment_subscriptions values(p_environment,subscription_key,owner,intent.customer_id,
          intent.price_id,intent.price_revision,observed_facts->>'subscription_state',ends_at,p_evidence_sha256);
      else raise exception 'payment_subscription_mismatch'; end if;
    end if;
    if intent.kind='topup' and disposition='settled'
      and not editorlm_private.subscription_paid_access_allowed(p_environment,subscription_key,owner)
      then disposition:='subscription_review'; end if;
    if intent.kind='base' and observed_facts->>'subscription_state'='ended' then
      -- A financial observation has no authoritative termination time or
      -- revision-bound lifecycle read. Preserve an existing subscription's
      -- state and funds until the separate lifecycle confirmation completes.
      -- A first observed already-ended subscription remains review-only, as
      -- initialized above, and cannot create rights or accept another topup.
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('subscription-refresh:'||p_environment||':'||subscription_key,owner,'subscription_state_refresh_required')
        on conflict(operation_key) do update set resolved_at=null;
      if disposition='settled' then disposition:='subscription_review'; end if;
    end if;
    if intent.kind='base' and not renewal_review then
      -- Every accepted base payment invalidates an earlier provider read. Retain
      -- known paid coverage even while its entitlement needs review, without
      -- changing a terminal subscription or inventing a grant.
      update editorlm_private.payment_subscriptions
        set paid_until=case when state='ended' then paid_until else greatest(paid_until,ends_at) end
        where environment=p_environment and subscription_id=subscription_key;
    end if;
    if intent.kind='base' and disposition='settled' then
      assignment:=gen_random_uuid();
      insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source)
        values(assignment,owner,(intent.offer->>'plan_id')::uuid,(intent.offer->>'plan_revision')::integer,starts_at,ends_at,'payment');
    end if;
    insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,account_id,environment,transaction_id,line_id,invoice_id,kind,subscription_id,
      facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition,offer,renewal_terms_review)
      values(new_id,p_intent,case when p_renewal then 'renewal' else 'initial' end,owner,p_environment,observed_facts->>'transaction_id',observed_facts->>'line_id',observed_facts->>'invoice_id',intent.kind,subscription_key,
        observed_facts,facts_hash,p_evidence_sha256,assignment,paid_at,anchor_at,starts_at,ends_at,disposition,intent.offer,renewal_review) returning * into payment;
    if intent.kind='base' and disposition='settled' then
      current_terms:=editorlm_private.subscription_paid_terms(intent.id);
      update editorlm_private.payment_subscriptions set base_price_id=(current_terms->>'price_id')::uuid,
        base_revision=(current_terms->>'price_revision')::integer
        where environment=p_environment and subscription_id=subscription_key and
          (base_price_id,base_revision) is distinct from
          ((current_terms->>'price_id')::uuid,(current_terms->>'price_revision')::integer);
      if p_renewal and terms_->>'renewal_change_id' is not null then
        update editorlm_private.renewal_change_preparations set state='applied'
          where id=(terms_->>'renewal_change_id')::uuid and state='scheduled';
      end if;
    end if;
    if intent.kind='topup' and disposition='settled' then
      units:=(intent.offer->>'credit_units')::bigint; allocation:=gen_random_uuid();
      entry:=editorlm_private.post_credit(owner,'paid_topup',units,'paid-purchase:'||payment.id::text,'Purchased credits');
      insert into editorlm_private.paid_credit_allocations(id,account_id,grant_entry_id,environment,transaction_id,line_id,subscription_id,kind,credit_units,purchased_at)
        values(allocation,owner,entry,p_environment,payment.transaction_id,payment.line_id,subscription_key,'topup',units,paid_at);
    elsif intent.kind='base' then
      period_result:=editorlm_private.allocate_paid_purchase_period(payment.id);
      -- A late paid window can retain dunning access without a current credit
      -- allocation. Capability synchronization must not depend on minting a lot.
      if disposition='settled' and not coalesce((period_result->>'allocated')::boolean,false) then
        perform editorlm_private.sync_plan_capabilities(owner);
      end if;
    end if;
    update public.editorlm_accounts set ever_paid=true where id=owner;
    update editorlm_private.purchase_intents set state='paid' where id=p_intent;
    perform editorlm_private.assert_credit_funding(owner);
    result:=jsonb_build_object('purchase_id',payment.id,'intent_id',p_intent,'disposition',disposition,
      'grant_entry_id',entry,'allocation_id',allocation,'period',period_result);
  end if;
  completion_outcome:=case when disposition='settled' then 'processed' else 'attention' end;
  completion_error:=case when disposition='account_review' then 'paid_account_closed'
    when disposition='subscription_review' and renewal_review then 'paid_renewal_terms_review'
    when disposition='subscription_review' then 'paid_subscription_review' end;
  if completion_error is not null then
    -- One account-linked alert per financial fact, independent of webhook
    -- delivery count. Replaying evidence must not reopen a resolved review.
    insert into public.editorlm_incidents(operation_key,account_id,code)
      values('paid-review:'||payment.id::text,payment.account_id,completion_error)
      on conflict(operation_key) do nothing;
  end if;
  -- Revalidates the live lease after every write. An expiry here rolls back the
  -- financial posting, ownership, plan, allocation, paid flag and receipt.
  perform editorlm_private.complete_payment_event(p_environment,p_event,p_worker,p_token,completion_outcome,completion_error,null);
  insert into editorlm_private.payment_settlement_receipts values(p_environment,p_event,p_token,p_worker,payment.id,request_hash,result);
  return result;
end $$;

revoke all on function editorlm_private.allocate_paid_purchase_period(uuid),editorlm_private.allocate_due_paid_periods(integer),
  editorlm_private.settle_purchase_payment(text,text,uuid,uuid,uuid,jsonb,text,boolean)
  from public,anon,authenticated,service_role,editorlm_account_web;
