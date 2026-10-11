-- Fresh-install upgrade preparation. This is not permission to charge Paddle.
-- A provider preview, explicit final consent and verified settlement remain
-- separate steps; none may infer successful payment from this local quote.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'subscription_changes_require_fresh_installation'; end if;
end $$;

-- Only upgrade-created first periods carry a deduction; the allocation writer
-- owns these receipts in credit-payment-settlement.sql.
create table editorlm_private.subscription_upgrade_preparations (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id),
  environment text not null,
  subscription_id text not null,
  subscription_revision bigint not null,
  old_period_id uuid not null references editorlm_private.paid_period_receipts(id),
  allocation_id uuid references editorlm_private.paid_credit_allocations(id),
  price_id uuid not null,
  price_revision integer not null,
  policy_revision integer not null,
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null check(isfinite(expires_at)),
  state text not null default 'waiting' check(state in ('waiting','quoted','accepted','dispatching','uncertain','observed','rejected','cancelled','expired','settled')),
  quote jsonb check(jsonb_typeof(quote)='object'),
  foreign key(environment,subscription_id,account_id)
    references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  foreign key(price_id,price_revision) references editorlm_private.sales_price_confirmations(price_id,revision),
  check(expires_at>created_at),
  check(state not in ('quoted','accepted','dispatching','uncertain','observed','rejected','settled') or quote is not null)
);
create unique index one_subscription_upgrade_preparation
  on editorlm_private.subscription_upgrade_preparations(environment,subscription_id)
    where state in ('waiting','quoted','accepted','dispatching','uncertain','observed');
create index upgrade_allocation_hold_gate on editorlm_private.subscription_upgrade_preparations(allocation_id,expires_at)
  where state in ('waiting','quoted','accepted');
create index upgrade_subscription_send_gate on editorlm_private.subscription_upgrade_preparations(environment,subscription_id)
  where state in ('dispatching','uncertain','observed');
revoke all on editorlm_private.upgrade_period_deductions,editorlm_private.subscription_upgrade_preparations
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.guard_upgrade_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-array['state','quote']) is distinct from (to_jsonb(old)-array['state','quote'])
    or (old.quote is not null and new.quote is distinct from old.quote)
    or (old.state<>new.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('dispatching','cancelled','expired'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected'))
      or (old.state in ('uncertain','observed') and new.state='rejected' and exists(
        select 1 from editorlm_private.upgrade_nonpayment_resolutions where preparation_id=old.id))
      or (old.state in ('dispatching','uncertain','observed') and new.state='settled')))
    then raise exception 'upgrade_preparation_immutable'; end if;
  return new;
end $$;
create trigger upgrade_preparation_immutable before update or delete on editorlm_private.subscription_upgrade_preparations
  for each row execute function editorlm_private.guard_upgrade_preparation();
create trigger upgrade_preparation_no_truncate before truncate on editorlm_private.subscription_upgrade_preparations
  for each statement execute function editorlm_private.guard_payment_event();

-- Integer microcredits and integer microseconds; never binary floating point.
create function editorlm_private.upgrade_credit_calculation(p_old bigint,p_new bigint,p_used bigint,p_deduction bigint,
  p_start timestamptz,p_end timestamptz,p_at timestamptz) returns jsonb
language plpgsql immutable set search_path=pg_catalog as $$
declare elapsed numeric; duration numeric; earned bigint; deduction bigint;
begin
  if (p_old between 0 and 1000000000000 and p_new between p_old and 1000000000000
    and p_deduction between 0 and p_old and p_used between 0 and p_old-p_deduction
    and isfinite(p_start) and isfinite(p_end) and isfinite(p_at)
    and p_start<p_end and p_at>=p_start and p_at<p_end) is not true
    then raise exception 'upgrade_credit_calculation_invalid'; end if;
  elapsed:=extract(epoch from p_at-p_start)*1000000;
  duration:=extract(epoch from p_end-p_start)*1000000;
  earned:=div(p_old::numeric*elapsed,duration)::bigint;
  deduction:=greatest(0,p_deduction+p_used-earned);
  return jsonb_build_object('old_credit_units',p_old::text,'new_credit_units',p_new::text,
    'used_credit_units',p_used::text,'previous_deduction_units',p_deduction::text,
    'elapsed_allowance_units',earned::text,'deduction_units',deduction::text,
    'grant_credit_units',(p_new-deduction)::text,'period_start',p_start,'period_end',p_end,'calculated_at',p_at);
end $$;

create function editorlm_private.upgrade_offer(p_owner uuid,p_environment text,p_price uuid,p_revision integer) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare item editorlm_private.sales_prices; policy editorlm_private.purchase_policies; offer jsonb;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  select * into item from editorlm_private.sales_prices where id=p_price for share;
  if not found or item.environment<>p_environment or item.kind<>'base' or not item.enabled
    or item.published_revision is distinct from p_revision then raise exception 'purchase_offer_unavailable'; end if;
  offer:=editorlm_private.sales_price_snapshot(p_price,p_revision);
  perform editorlm_private.validate_sales_price((select definition from editorlm_private.sales_price_versions
    where price_id=p_price and revision=p_revision));
  select * into policy from editorlm_private.purchase_policies where environment=p_environment for share;
  if not found or offer->>'provider_price_id' is null
    or (offer->>'terms_version',offer->>'privacy_version') is distinct from (policy.terms_version,policy.privacy_version)
    or not ((offer->>'is_public')::boolean or exists(select 1 from editorlm_private.private_sales_offers
      where account_id=p_owner and price_id=p_price and revision=p_revision and expires_at>clock_timestamp()))
    then raise exception 'purchase_offer_unavailable'; end if;
  perform 1 from public.editorlm_plans where id=(offer->>'plan_id')::uuid and active for share;
  if not found then raise exception 'purchase_offer_unavailable'; end if;
  return offer||jsonb_build_object('policy_revision',policy.revision,'quote_seconds',policy.quote_seconds);
end $$;

create function editorlm_private.begin_subscription_upgrade(p_owner uuid,p_environment text,p_subscription text,
  p_price uuid,p_revision integer,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare previous editorlm_private.subscription_upgrade_preparations; subscription editorlm_private.payment_subscriptions;
  period editorlm_private.paid_period_receipts; offer jsonb; old_offer jsonb; sampled timestamptz;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into previous from editorlm_private.subscription_upgrade_preparations where id=p_action;
  if found then
    if (previous.account_id,previous.environment,previous.subscription_id,previous.price_id,previous.price_revision)
      is distinct from (p_owner,p_environment,p_subscription,p_price,p_revision) then raise exception 'upgrade_action_conflict'; end if;
    return jsonb_build_object('id',previous.id,'state',previous.state,'expires_at',previous.expires_at);
  end if;
  if p_action is null or not editorlm_private.active_verified_account(p_owner) then raise exception 'account_inactive'; end if;
  if exists(select 1 from editorlm_private.refund_credit_work w join editorlm_private.settled_purchases p on p.id=w.purchase_id
    where p.account_id=p_owner and p.environment=p_environment and p.subscription_id=p_subscription and w.state<>'done')
    then raise exception 'upgrade_not_ready'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  perform 1 from public.embedding_entitlements where account_id=p_owner for update;
  select * into subscription from editorlm_private.payment_subscriptions where environment=p_environment
    and subscription_id=p_subscription and account_id=p_owner;
  if not found or subscription.state<>'active' or subscription.cancel_at is not null
    or subscription.ended_at is not null or subscription.paid_until<=clock_timestamp() then raise exception 'upgrade_subscription_unavailable'; end if;
  offer:=editorlm_private.upgrade_offer(p_owner,p_environment,p_price,p_revision);
  old_offer:=editorlm_private.sales_price_snapshot(subscription.base_price_id,subscription.base_revision);
  if (subscription.base_price_id,subscription.base_revision)=(p_price,p_revision)
    or (offer->>'credit_units')::bigint<(old_offer->>'credit_units')::bigint
    then raise exception 'upgrade_requires_non_decreasing_allocation'; end if;
  if ((offer->>'amount_minor')::numeric * case old_offer->>'billing_cycle' when 'year' then 12 else 1 end
    <(old_offer->>'amount_minor')::numeric * case offer->>'billing_cycle' when 'year' then 12 else 1 end)
    then raise exception 'upgrade_requires_non_decreasing_price'; end if;
  sampled:=clock_timestamp();
  select * into period from editorlm_private.paid_period_receipts where environment=p_environment
    and subscription_id=p_subscription and period_start<=sampled and period_end>sampled order by period_start desc limit 1;
  if not found then raise exception 'upgrade_period_not_ready'; end if;
  if (select paid_end from editorlm_private.settled_purchases where id=period.purchase_id)
    is distinct from subscription.paid_until then raise exception 'upgrade_period_not_ready'; end if;
  if not editorlm_private.purchase_rights_allowed(period.purchase_id) then raise exception 'upgrade_subscription_unavailable'; end if;
  update editorlm_private.subscription_upgrade_preparations set state='expired'
    where account_id=p_owner and state in ('waiting','quoted','accepted') and expires_at<=sampled;
  if exists(select 1 from editorlm_private.subscription_upgrade_preparations where environment=p_environment
    and subscription_id=p_subscription and state in ('waiting','quoted','accepted','dispatching','uncertain','observed'))
    then raise exception 'upgrade_already_pending'; end if;
  insert into editorlm_private.subscription_upgrade_preparations(id,account_id,environment,subscription_id,subscription_revision,
    old_period_id,allocation_id,price_id,price_revision,policy_revision,offer,created_at,expires_at)
    values(p_action,p_owner,p_environment,p_subscription,subscription.lifecycle_revision,period.id,period.allocation_id,
      p_price,p_revision,(offer->>'policy_revision')::integer,offer,sampled,
      least(period.period_end,sampled+make_interval(secs=>(offer->>'quote_seconds')::integer))) returning * into previous;
  return jsonb_build_object('id',previous.id,'state',previous.state,'expires_at',previous.expires_at);
end $$;

create function editorlm_private.prepare_subscription_upgrade_quote(p_owner uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; subscription editorlm_private.payment_subscriptions;
  period editorlm_private.paid_period_receipts; lot editorlm_private.paid_credit_allocations;
  inherited editorlm_private.upgrade_period_deductions; old_units bigint; deduction bigint; offer jsonb; result_quote jsonb; sampled timestamptz;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  perform 1 from public.embedding_entitlements where account_id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner for update;
  if not found then raise exception 'upgrade_not_found'; end if;
  if preparation.state in ('cancelled','expired','dispatching','uncertain','observed','rejected','settled')
    then return jsonb_build_object('state',preparation.state); end if;
  sampled:=clock_timestamp();
  if preparation.expires_at<=sampled then
    update editorlm_private.subscription_upgrade_preparations set state='expired' where id=p_action;
    return jsonb_build_object('state','expired');
  end if;
  if not editorlm_private.active_verified_account(p_owner) then raise exception 'account_inactive'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  select * into subscription from editorlm_private.payment_subscriptions where environment=preparation.environment
    and subscription_id=preparation.subscription_id and account_id=p_owner;
  if subscription.lifecycle_revision is distinct from preparation.subscription_revision or subscription.state<>'active'
    or subscription.cancel_at is not null or subscription.paid_until<=sampled then raise exception 'upgrade_subscription_changed'; end if;
  offer:=editorlm_private.upgrade_offer(p_owner,preparation.environment,preparation.price_id,preparation.price_revision);
  if offer is distinct from preparation.offer then raise exception 'upgrade_offer_changed'; end if;
  select * into period from editorlm_private.paid_period_receipts where id=preparation.old_period_id;
  if not editorlm_private.purchase_rights_allowed(period.purchase_id) then raise exception 'upgrade_subscription_unavailable'; end if;
  select * into lot from editorlm_private.paid_credit_allocations where id=period.allocation_id;
  if coalesce(lot.reserved_units,0)>0 or exists(select 1 from editorlm_private.paid_credit_holds
    where allocation_id=period.allocation_id and charged_units is null) then return jsonb_build_object('state','waiting'); end if;
  select * into inherited from editorlm_private.upgrade_period_deductions where period_id=period.id;
  deduction:=coalesce(inherited.deducted_units,0);
  old_units:=period.credit_units+deduction;
  if (inherited.period_id is not null and inherited.nominal_units<>old_units)
    or old_units<>(editorlm_private.sales_price_snapshot(subscription.base_price_id,subscription.base_revision)->>'credit_units')::bigint
    or (period.allocation_id is not null and (lot.account_id<>p_owner or lot.kind<>'subscription'
      or lot.credit_units<>period.credit_units or lot.cancelled_units<>0 or lot.expires_at<period.period_end))
    then raise exception 'upgrade_period_changed'; end if;
  if preparation.quote is not null then
    if (preparation.quote->>'used_credit_units')::bigint<>coalesce(lot.used_units,0)
      or (preparation.quote->>'previous_deduction_units')::bigint<>deduction then raise exception 'upgrade_period_changed'; end if;
    return preparation.quote;
  end if;
  result_quote:=editorlm_private.upgrade_credit_calculation(old_units,(offer->>'credit_units')::bigint,
    coalesce(lot.used_units,0),deduction,period.period_start,period.period_end,clock_timestamp())
    ||jsonb_build_object('id',preparation.id,'state','quoted','balance_unit','microcredits','units_per_credit','1000000',
      'expires_at',preparation.expires_at,'old_period_id',period.id,'new_price_id',preparation.price_id,'new_price_revision',preparation.price_revision);
  update editorlm_private.subscription_upgrade_preparations set state='quoted',quote=result_quote where id=p_action;
  return result_quote;
end $$;

create function editorlm_private.cancel_subscription_upgrade(p_owner uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner for update;
  if not found then raise exception 'upgrade_not_found'; end if;
  if preparation.state in ('waiting','quoted','accepted') then
    update editorlm_private.subscription_upgrade_preparations set state='cancelled' where id=p_action returning * into preparation;
  end if;
  return jsonb_build_object('id',p_action,'state',preparation.state);
end $$;

create table editorlm_private.subscription_upgrade_offers (
  preparation_id uuid primary key references editorlm_private.subscription_upgrade_preparations(id),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  provider_evidence_sha256 text not null check(provider_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  quote_sha256 text not null check(quote_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
create table editorlm_private.subscription_upgrade_consents (
  preparation_id uuid primary key references editorlm_private.subscription_upgrade_offers(preparation_id),
  account_id uuid not null references public.editorlm_accounts(id),
  action_id uuid not null,
  quote_sha256 text not null,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default clock_timestamp(),
  unique(account_id,action_id)
);
revoke all on editorlm_private.subscription_upgrade_offers,editorlm_private.subscription_upgrade_consents
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger upgrade_offer_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_offers
  for each statement execute function editorlm_private.guard_payment_event();
create trigger upgrade_consent_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_consents
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.subscription_upgrade_preview_context(p_owner uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare quote jsonb; preparation editorlm_private.subscription_upgrade_preparations; period editorlm_private.paid_period_receipts;
  payment editorlm_private.settled_purchases; intent editorlm_private.purchase_intents; next_date timestamptz;
begin
  quote:=editorlm_private.prepare_subscription_upgrade_quote(p_owner,p_action);
  if quote->>'state'<>'quoted' then return quote; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  select * into period from editorlm_private.paid_period_receipts where id=preparation.old_period_id;
  select * into payment from editorlm_private.settled_purchases where id=period.purchase_id;
  select * into intent from editorlm_private.purchase_intents where id=payment.intent_id;
  next_date:=editorlm_private.credit_month_boundary((quote->>'calculated_at')::timestamptz,
    case preparation.offer->>'billing_cycle' when 'year' then 12 else 1 end);
  return jsonb_build_object('target',editorlm_private.require_payment_environment(preparation.environment),
    'id',preparation.id,'state',preparation.state,'quote',quote,'offer',preparation.offer,
    'expires_at',preparation.expires_at,'next_billed_at',next_date,
    'old_billing_period',jsonb_build_object('starts_at',payment.paid_start,'ends_at',payment.paid_end),
    'old_transaction_id',payment.transaction_id,'old_line_id',payment.line_id,
    'intent',jsonb_build_object('id',intent.id,'account_id',intent.account_id,'environment',intent.environment,
      'dispatch_id',intent.dispatch_id,'transaction_id',intent.transaction_id,'customer_id',intent.customer_id,'offer',payment.offer,
      'subscription_id',payment.subscription_id,'anchor',(select to_char(p.anchor at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        from editorlm_private.settled_purchases p where p.intent_id=intent.id and p.charge_kind='initial'),
      'provider_custom_data',editorlm_private.subscription_terms(intent.id,clock_timestamp())->'provider_custom_data'));
end $$;

create function editorlm_private.record_subscription_upgrade_offer(p_owner uuid,p_action uuid,p_projection jsonb,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare context jsonb; keys text[]; key text; previous editorlm_private.subscription_upgrade_offers;
  preparation editorlm_private.subscription_upgrade_preparations; digest text; price bigint; credit bigint; used_credit bigint; due bigint;
begin
  if (jsonb_typeof(p_projection)='object' and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'upgrade_preview_invalid'; end if;
  select array_agg(k order by k) into keys from jsonb_object_keys(p_projection) k;
  if keys is distinct from array['currency','customer_id','due_minor','effective_at','existing_credit_applied_minor',
    'future_credit_minor','new_cycle_amount_minor','new_price_id','next_billed_at','old_credit_minor','old_line_id',
    'old_transaction_id','recurring_amount_minor','subscription_id'] then raise exception 'upgrade_preview_invalid'; end if;
  foreach key in array array['due_minor','existing_credit_applied_minor','future_credit_minor','new_cycle_amount_minor','old_credit_minor','recurring_amount_minor'] loop
    if jsonb_typeof(p_projection->key) is distinct from 'string' or (p_projection->>key ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'upgrade_preview_invalid'; end if;
  end loop;
  context:=editorlm_private.subscription_upgrade_preview_context(p_owner,p_action);
  if context->>'state' not in ('quoted','accepted') then raise exception 'upgrade_not_ready'; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action;
  if (p_projection->>'subscription_id',p_projection->>'customer_id',p_projection->>'new_price_id',p_projection->>'currency',
      p_projection->>'old_transaction_id',p_projection->>'old_line_id')
    is distinct from (context#>>'{intent,subscription_id}',context#>>'{intent,customer_id}',context#>>'{offer,provider_price_id}',
      'USD',context->>'old_transaction_id',context->>'old_line_id') then raise exception 'upgrade_preview_mismatch'; end if;
  price:=(context#>>'{offer,amount_minor}')::bigint;
  credit:=(p_projection->>'old_credit_minor')::bigint;
  used_credit:=(p_projection->>'existing_credit_applied_minor')::bigint;
  due:=(p_projection->>'due_minor')::bigint;
  if (p_projection->>'new_cycle_amount_minor')::bigint<>price or (p_projection->>'recurring_amount_minor')::bigint<>price
    or credit>(context#>>'{intent,offer,amount_minor}')::bigint or due<>greatest(0,price-credit)-used_credit
    or (p_projection->>'future_credit_minor')::bigint<>greatest(0,credit-price)
    or (p_projection->>'next_billed_at')::timestamptz is distinct from (context->>'next_billed_at')::timestamptz
    or ((p_projection->>'effective_at')::timestamptz>=(context#>>'{quote,calculated_at}')::timestamptz
      and (p_projection->>'effective_at')::timestamptz<least((context#>>'{quote,calculated_at}')::timestamptz+interval '60 seconds',preparation.expires_at)) is not true
    then raise exception 'upgrade_preview_mismatch'; end if;
  select * into previous from editorlm_private.subscription_upgrade_offers where preparation_id=p_action;
  if found then
    if previous.projection<>p_projection then raise exception 'upgrade_preview_conflict'; end if;
    return to_jsonb(previous);
  end if;
  digest:=encode(sha256(convert_to(jsonb_build_array(p_owner,p_action,preparation.quote,preparation.offer,p_projection)::text,'UTF8')),'hex');
  insert into editorlm_private.subscription_upgrade_offers(preparation_id,projection,provider_evidence_sha256,quote_sha256)
    values(p_action,p_projection,p_evidence,digest) returning * into previous;
  return to_jsonb(previous);
end $$;

-- Consent is evidence only. Dispatch separately revalidates and durably fences
-- the accepted preparation; an uncertain send must never expire or cancel.
create function editorlm_private.accept_subscription_upgrade(p_owner uuid,p_action uuid,p_consent uuid,
  p_quote_sha256 text,p_terms text,p_privacy text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare previous editorlm_private.subscription_upgrade_consents; offer editorlm_private.subscription_upgrade_offers;
  preparation editorlm_private.subscription_upgrade_preparations; quote jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  if p_consent is null or (p_quote_sha256 ~ '^[a-f0-9]{64}$') is not true then raise exception 'upgrade_consent_invalid'; end if;
  select * into previous from editorlm_private.subscription_upgrade_consents where preparation_id=p_action;
  if found then
    if (previous.account_id,previous.action_id,previous.quote_sha256,previous.terms_version,previous.privacy_version)
      is distinct from (p_owner,p_consent,p_quote_sha256,p_terms,p_privacy) then raise exception 'upgrade_consent_conflict'; end if;
    return to_jsonb(previous);
  end if;
  quote:=editorlm_private.prepare_subscription_upgrade_quote(p_owner,p_action);
  if quote->>'state'<>'quoted' then raise exception 'upgrade_not_ready'; end if;
  select * into offer from editorlm_private.subscription_upgrade_offers where preparation_id=p_action;
  if not found or offer.quote_sha256<>p_quote_sha256
    or (preparation.offer->>'terms_version',preparation.offer->>'privacy_version') is distinct from (p_terms,p_privacy)
    then raise exception 'upgrade_consent_invalid'; end if;
  insert into editorlm_private.subscription_upgrade_consents(preparation_id,account_id,action_id,quote_sha256,terms_version,privacy_version)
    values(p_action,p_owner,p_consent,p_quote_sha256,p_terms,p_privacy) returning * into previous;
  update editorlm_private.subscription_upgrade_preparations set state='accepted' where id=p_action;
  return to_jsonb(previous);
end $$;

create table editorlm_private.subscription_upgrade_sends (
  preparation_id uuid primary key references editorlm_private.subscription_upgrade_consents(preparation_id),
  dispatch_id uuid not null unique,
  worker_id uuid not null,
  quote_sha256 text not null check(quote_sha256 ~ '^[a-f0-9]{64}$'),
  preview_evidence_sha256 text not null check(preview_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  preview_projection jsonb not null check(jsonb_typeof(preview_projection)='object'),
  context jsonb not null check(jsonb_typeof(context)='object'),
  request jsonb not null check(jsonb_typeof(request)='object'),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  authorized_at timestamptz not null check(isfinite(authorized_at)),
  send_before timestamptz not null check(isfinite(send_before) and send_before>authorized_at)
);
create table editorlm_private.subscription_upgrade_send_results (
  dispatch_id uuid primary key references editorlm_private.subscription_upgrade_sends(dispatch_id),
  worker_id uuid not null,
  outcome text not null check(outcome in ('unknown','rejected','observed','not_sent')),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
revoke all on editorlm_private.subscription_upgrade_sends,editorlm_private.subscription_upgrade_send_results
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger upgrade_send_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_sends
  for each statement execute function editorlm_private.guard_payment_event();
create trigger upgrade_send_result_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_send_results
  for each statement execute function editorlm_private.guard_payment_event();

-- One durable permit per preparation. A lost authorization response MUST NOT
-- cause a send: every replay returns should_send=false, even to the same worker.
-- This internal contract is not granted to a runtime role. Provider execution
-- and verified financial settlement must be connected before runtime activation.
create function editorlm_private.authorize_subscription_upgrade_send(p_owner uuid,p_action uuid,p_worker uuid,p_dispatch uuid,
  p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; previous editorlm_private.subscription_upgrade_sends;
  offer editorlm_private.subscription_upgrade_offers; consent editorlm_private.subscription_upgrade_consents;
  context_ jsonb; body jsonb; sampled timestamptz; effective timestamptz; deadline timestamptz; digest text;
begin
  if (p_worker is not null and p_dispatch is not null and jsonb_typeof(p_projection)='object'
    and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'upgrade_send_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  select * into previous from editorlm_private.subscription_upgrade_sends where preparation_id=p_action;
  if found then
    return jsonb_build_object('should_send',false,'state',preparation.state,'dispatch_id',previous.dispatch_id);
  end if;
  context_:=editorlm_private.subscription_upgrade_preview_context(p_owner,p_action);
  if context_->>'state' is distinct from 'accepted' then raise exception 'upgrade_consent_required'; end if;
  select * into offer from editorlm_private.subscription_upgrade_offers where preparation_id=p_action;
  select * into consent from editorlm_private.subscription_upgrade_consents where preparation_id=p_action;
  if consent.account_id is distinct from p_owner or consent.quote_sha256 is distinct from offer.quote_sha256
    or offer.quote_sha256 is null then raise exception 'upgrade_consent_invalid'; end if;
  -- Fresh preview may have a later sampling instant. Every commercial field,
  -- including cash credit and the fixed renewal anchor, must remain identical.
  if (p_projection-'effective_at') is distinct from (offer.projection-'effective_at')
    or jsonb_typeof(p_projection->'effective_at') is distinct from 'string'
    or (p_projection->>'effective_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
    then raise exception 'upgrade_preview_changed'; end if;
  begin effective:=(p_projection->>'effective_at')::timestamptz;
  exception when others then raise exception 'upgrade_send_invalid'; end;
  sampled:=clock_timestamp();
  if not isfinite(effective) or effective<sampled-interval '60 seconds' or effective>sampled
    or effective<(preparation.quote->>'calculated_at')::timestamptz or preparation.expires_at<=sampled
    then raise exception 'upgrade_preview_stale'; end if;
  deadline:=least(preparation.expires_at,sampled+interval '30 seconds');
  body:=jsonb_build_object('items',jsonb_build_array(jsonb_build_object('price_id',preparation.offer->>'provider_price_id','quantity',1)),
    'next_billed_at',context_->>'next_billed_at','proration_billing_mode','prorated_immediately','on_payment_failure','prevent_change',
    'custom_data',jsonb_build_object('editorlm_account_id',p_owner,'editorlm_environment',preparation.environment,
      'editorlm_project_ref',context_#>>'{target,project_ref}','editorlm_intent_id',context_#>>'{intent,id}',
      'editorlm_dispatch_id',context_#>>'{intent,dispatch_id}','editorlm_upgrade_id',p_action,
      'editorlm_upgrade_dispatch_id',p_dispatch,'editorlm_upgrade_quote_sha256',offer.quote_sha256));
  digest:=encode(sha256(convert_to(body::text,'UTF8')),'hex');
  insert into editorlm_private.subscription_upgrade_sends(preparation_id,dispatch_id,worker_id,quote_sha256,
    preview_evidence_sha256,preview_projection,context,request,request_sha256,authorized_at,send_before)
    values(p_action,p_dispatch,p_worker,offer.quote_sha256,p_evidence,p_projection,context_,body,digest,sampled,deadline)
    returning * into previous;
  update editorlm_private.subscription_upgrade_preparations set state='dispatching' where id=p_action;
  return to_jsonb(previous)||jsonb_build_object('should_send',true,'state','dispatching',
    'valid_for_seconds',greatest(0,floor(extract(epoch from deadline-clock_timestamp()))::integer));
end $$;

-- A transport observation never grants credits, changes the plan, or proves
-- payment. Unknown and observed outcomes retain the barrier for reconciliation.
-- not_sent is reserved for the same worker's definite pre-HTTP abort; another
-- worker cannot infer it from a timeout, empty search, or an expired permit.
create function editorlm_private.record_subscription_upgrade_send(p_owner uuid,p_action uuid,p_worker uuid,p_dispatch uuid,
  p_outcome text,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; permission editorlm_private.subscription_upgrade_sends;
  previous editorlm_private.subscription_upgrade_send_results;
begin
  if (p_outcome in ('unknown','rejected','observed','not_sent') and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'upgrade_send_result_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=p_action;
  if not found or permission.worker_id is distinct from p_worker or permission.dispatch_id is distinct from p_dispatch
    then raise exception 'upgrade_send_not_authorized'; end if;
  select * into previous from editorlm_private.subscription_upgrade_send_results where dispatch_id=p_dispatch;
  if found then
    if (previous.worker_id,previous.outcome,previous.evidence_sha256) is distinct from (p_worker,p_outcome,p_evidence)
      then raise exception 'upgrade_send_result_conflict'; end if;
    return to_jsonb(previous);
  end if;
  if preparation.state<>'dispatching' then raise exception 'upgrade_send_result_conflict'; end if;
  insert into editorlm_private.subscription_upgrade_send_results(dispatch_id,worker_id,outcome,evidence_sha256)
    values(p_dispatch,p_worker,p_outcome,p_evidence) returning * into previous;
  update editorlm_private.subscription_upgrade_preparations
    set state=case p_outcome when 'unknown' then 'uncertain' when 'observed' then 'observed' else 'rejected' end where id=p_action;
  return to_jsonb(previous);
end $$;

-- Recovery remains readable after checkout closure, suspension or quote expiry.
-- This returns evidence, never another provider-send permit.
create function editorlm_private.subscription_upgrade_send_context(p_owner uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; permission editorlm_private.subscription_upgrade_sends;
  observation editorlm_private.subscription_upgrade_send_results;
begin
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=p_action;
  if not found then return jsonb_build_object('state',preparation.state,'should_send',false); end if;
  select * into observation from editorlm_private.subscription_upgrade_send_results where dispatch_id=permission.dispatch_id;
  return to_jsonb(permission)||jsonb_build_object('state',preparation.state,'should_send',false,'result',to_jsonb(observation));
end $$;

-- A verified financial observation is durable before replacement allocation.
-- Recording it alone never releases the pending barrier or grants credits.
create table editorlm_private.subscription_upgrade_payments (
  preparation_id uuid primary key references editorlm_private.subscription_upgrade_sends(preparation_id),
  environment text not null check(environment in ('sandbox','live')),
  transaction_id text not null check(transaction_id ~ '^txn_[a-z0-9]{26}$'),
  adjustment_id text check(adjustment_id ~ '^adj_[a-z0-9]{26}$'),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  evidence_sha256 jsonb not null check(jsonb_typeof(evidence_sha256)='array'),
  verified_at timestamptz not null default clock_timestamp(),
  unique(environment,transaction_id), unique(environment,adjustment_id)
);
revoke all on editorlm_private.subscription_upgrade_payments
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger upgrade_payment_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_payments
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.record_subscription_upgrade_payment(p_owner uuid,p_action uuid,p_projection jsonb,p_evidence jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; permission editorlm_private.subscription_upgrade_sends;
  previous editorlm_private.subscription_upgrade_payments; expected jsonb; key_ text;
  paid timestamptz; starts timestamptz; ends timestamptz; anchor_ timestamptz; original_anchor timestamptz;
begin
  if (jsonb_typeof(p_projection)='object' and jsonb_typeof(p_evidence)='array') is not true
    then raise exception 'upgrade_payment_invalid'; end if;
  if jsonb_array_length(p_evidence) not between 4 and 202 or exists(
    select 1 from jsonb_array_elements(p_evidence) value where jsonb_typeof(value)<>'string'
      or (value#>>'{}' ~ '^[a-f0-9]{64}$') is not true)
    then raise exception 'upgrade_payment_invalid'; end if;
  if (select array_agg(key order by key) from jsonb_object_keys(p_projection) key) is distinct from
    (select array_agg(key order by key) from unnest(array['preparation_id','dispatch_id','quote_sha256',
      'transaction_id','subscription_id','customer_id','invoice_id','line_id','adjustment_id','provider_price_id',
      'product_id','currency','new_cycle_amount_minor','old_credit_minor','existing_credit_applied_minor',
      'due_minor','future_credit_minor','paid_at','provider_first_billed_at','credit_anchor','paid_start','paid_end']) key)
    then raise exception 'upgrade_payment_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=p_action;
  if not found then raise exception 'upgrade_send_not_authorized'; end if;
  expected:=permission.preview_projection||jsonb_build_object('preparation_id',p_action,'dispatch_id',permission.dispatch_id,
    'quote_sha256',permission.quote_sha256,'provider_price_id',preparation.offer->>'provider_price_id',
    'product_id',preparation.offer->>'product_id');
  foreach key_ in array array['preparation_id','dispatch_id','quote_sha256','subscription_id','customer_id',
    'provider_price_id','product_id','currency','new_cycle_amount_minor','old_credit_minor',
    'existing_credit_applied_minor','due_minor','future_credit_minor'] loop
    if p_projection->key_ is distinct from expected->key_ then raise exception 'upgrade_payment_terms_changed'; end if;
  end loop;
  if (jsonb_typeof(p_projection->'transaction_id')='string' and p_projection->>'transaction_id' ~ '^txn_[a-z0-9]{26}$'
    and p_projection->>'transaction_id'<>permission.context->>'old_transaction_id'
    and p_projection->>'transaction_id'<>permission.context#>>'{intent,transaction_id}'
    and jsonb_typeof(p_projection->'line_id')='string' and p_projection->>'line_id' ~ '^txnitm_[a-z0-9]{26}$'
    and jsonb_typeof(p_projection->'invoice_id')='string' and p_projection->>'invoice_id' ~ '^[A-Za-z0-9_-]{1,128}$'
    and (p_projection->'adjustment_id'='null'::jsonb or
      (jsonb_typeof(p_projection->'adjustment_id')='string' and p_projection->>'adjustment_id' ~ '^adj_[a-z0-9]{26}$')))
    is not true then raise exception 'upgrade_payment_invalid'; end if;
  foreach key_ in array array['paid_at','provider_first_billed_at','credit_anchor','paid_start','paid_end'] loop
    if (jsonb_typeof(p_projection->key_)='string' and p_projection->>key_ ~
      '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
      then raise exception 'upgrade_payment_invalid'; end if;
  end loop;
  begin
    paid:=(p_projection->>'paid_at')::timestamptz; starts:=(p_projection->>'paid_start')::timestamptz;
    ends:=(p_projection->>'paid_end')::timestamptz; anchor_:=(p_projection->>'credit_anchor')::timestamptz;
    original_anchor:=(p_projection->>'provider_first_billed_at')::timestamptz;
  exception when others then raise exception 'upgrade_payment_invalid'; end;
  if (paid>=permission.authorized_at and paid<=clock_timestamp() and isfinite(paid)
    and anchor_=(preparation.quote->>'calculated_at')::timestamptz
    and original_anchor=(permission.context#>>'{intent,anchor}')::timestamptz
    and starts>=anchor_ and starts<permission.send_before+interval '60 seconds'
    and ends=(permission.context->>'next_billed_at')::timestamptz and ends>starts) is not true
    then raise exception 'upgrade_payment_period_invalid'; end if;
  select * into previous from editorlm_private.subscription_upgrade_payments where preparation_id=p_action;
  if found then
    if previous.projection is distinct from p_projection then raise exception 'upgrade_payment_conflict'; end if;
    -- Subsequent GET hashes may differ (updated metadata). Retain first proof.
    return to_jsonb(previous);
  end if;
  if preparation.state not in ('dispatching','uncertain','observed') then raise exception 'upgrade_payment_state_invalid'; end if;
  if exists(select 1 from editorlm_private.settled_purchases where environment=preparation.environment
    and transaction_id=p_projection->>'transaction_id') then raise exception 'upgrade_payment_transaction_used'; end if;
  insert into editorlm_private.subscription_upgrade_payments(preparation_id,environment,transaction_id,adjustment_id,projection,evidence_sha256)
    values(p_action,preparation.environment,p_projection->>'transaction_id',p_projection->>'adjustment_id',p_projection,p_evidence)
    returning * into previous;
  return to_jsonb(previous);
end $$;

create table editorlm_private.subscription_upgrade_settlements (
  preparation_id uuid primary key references editorlm_private.subscription_upgrade_payments(preparation_id),
  purchase_id uuid not null unique references editorlm_private.settled_purchases(id),
  result jsonb not null check(jsonb_typeof(result)='object'),
  settled_at timestamptz not null default clock_timestamp()
);
revoke all on editorlm_private.subscription_upgrade_settlements
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger upgrade_settlement_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_settlements
  for each statement execute function editorlm_private.guard_payment_event();

-- The account lock serializes settlement, spending, ordinary allocation and
-- closure. Every write below rolls back together, including the final receipt.
-- Runtime routing/event leases will wrap this private operation separately.
create function editorlm_private.settle_subscription_upgrade(p_owner uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; proof editorlm_private.subscription_upgrade_payments;
  previous editorlm_private.subscription_upgrade_settlements; old_period editorlm_private.paid_period_receipts;
  old_payment editorlm_private.settled_purchases; subscription editorlm_private.payment_subscriptions;
  lot editorlm_private.paid_credit_allocations; status_ text; facts jsonb; anchor_ timestamptz; end_ timestamptz;
  purchase_ uuid:=gen_random_uuid(); assignment_ uuid:=gen_random_uuid(); amount bigint; removed bigint:=0;
  period_ jsonb; result_ jsonb; evidence_ text; current_offer jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  select status into status_ from public.editorlm_accounts where id=p_owner for update;
  perform 1 from public.embedding_entitlements where account_id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  select * into previous from editorlm_private.subscription_upgrade_settlements where preparation_id=p_action;
  if found then return previous.result; end if;
  perform editorlm_private.require_payment_environment(preparation.environment);
  select * into proof from editorlm_private.subscription_upgrade_payments where preparation_id=p_action;
  if not found then raise exception 'upgrade_payment_required'; end if;
  if preparation.state not in ('dispatching','uncertain','observed') then raise exception 'upgrade_payment_state_invalid'; end if;
  if status_ in ('closing','deleted') then raise exception 'upgrade_account_review'; end if;
  select * into subscription from editorlm_private.payment_subscriptions
    where environment=preparation.environment and subscription_id=preparation.subscription_id;
  select * into old_period from editorlm_private.paid_period_receipts where id=preparation.old_period_id;
  select * into old_payment from editorlm_private.settled_purchases where id=old_period.purchase_id;
  current_offer:=editorlm_private.sales_price_snapshot(subscription.base_price_id,subscription.base_revision);
  if subscription.account_id is distinct from p_owner or subscription.state<>'active' or subscription.cancel_at is not null
    or current_offer->>'provider_price_id' is distinct from old_payment.offer->>'provider_price_id'
    or old_payment.account_id is distinct from p_owner or old_payment.disposition<>'settled'
    or exists(select 1 from editorlm_private.paid_purchase_replacements where old_purchase_id=old_payment.id)
    then raise exception 'upgrade_subscription_review'; end if;
  facts:=proof.projection; anchor_:=(facts->>'credit_anchor')::timestamptz; end_:=(facts->>'paid_end')::timestamptz;
  if exists(select 1 from editorlm_private.settled_purchases p where p.environment=preparation.environment
    and p.subscription_id=preparation.subscription_id and p.kind='base' and p.id<>old_payment.id
    and p.paid_end>anchor_ and not exists(select 1 from editorlm_private.paid_purchase_replacements r where r.old_purchase_id=p.id))
    then raise exception 'upgrade_paid_window_review'; end if;
  select * into lot from editorlm_private.paid_credit_allocations where id=preparation.allocation_id;
  if (preparation.quote->>'used_credit_units')::bigint is distinct from coalesce(lot.used_units,0)
    or coalesce(lot.reserved_units,0)<>0 then raise exception 'upgrade_period_changed'; end if;
  -- A delayed reconciliation can cross a monthly boundary. Retire every lot
  -- created by the replaced payment, not an unrelated topup or gift.
  for lot in select * from editorlm_private.paid_credit_allocations where account_id=p_owner
    and environment=preparation.environment and transaction_id=old_payment.transaction_id and kind='subscription'
    order by id for update loop
    if lot.reserved_units<>0 or exists(select 1 from editorlm_private.paid_credit_holds
      where allocation_id=lot.id and charged_units is null)
      or (lot.id is distinct from preparation.allocation_id and lot.period_start>=anchor_ and lot.used_units<>0)
      then raise exception 'upgrade_period_changed'; end if;
    amount:=lot.credit_units-lot.used_units-lot.cancelled_units;
    if amount>0 then
      update editorlm_private.paid_credit_allocations set cancelled_units=cancelled_units+amount where id=lot.id;
      perform editorlm_private.post_credit(p_owner,'adjustment',-amount,'upgrade-retire:'||p_action::text||':'||lot.id::text,
        'Replaced subscription allocation',null,lot.grant_entry_id);
      removed:=removed+amount;
    end if;
  end loop;
  update public.editorlm_plan_assignments set revoked_at=anchor_ where id=old_payment.assignment_id and revoked_at is null;
  insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source)
    values(assignment_,p_owner,(preparation.offer->>'plan_id')::uuid,(preparation.offer->>'plan_revision')::integer,anchor_,end_,'payment');
  evidence_:=encode(sha256(convert_to(proof.evidence_sha256::text,'UTF8')),'hex');
  insert into editorlm_private.settled_purchases(id,intent_id,charge_kind,account_id,environment,transaction_id,line_id,invoice_id,
    kind,subscription_id,facts,facts_sha256,evidence_sha256,assignment_id,paid_at,anchor,paid_start,paid_end,disposition,offer,first_period_deduction_units)
    values(purchase_,old_payment.intent_id,'upgrade',p_owner,preparation.environment,proof.transaction_id,facts->>'line_id',facts->>'invoice_id',
      'base',preparation.subscription_id,facts,encode(sha256(convert_to(facts::text,'UTF8')),'hex'),evidence_,assignment_,
      (facts->>'paid_at')::timestamptz,anchor_,(facts->>'paid_start')::timestamptz,end_,'settled',preparation.offer,
      (preparation.quote->>'deduction_units')::bigint);
  insert into editorlm_private.paid_purchase_replacements values(old_payment.id,purchase_,anchor_);
  update editorlm_private.payment_subscriptions set base_price_id=preparation.price_id,base_revision=preparation.price_revision,
    paid_until=end_,evidence_sha256=evidence_ where environment=preparation.environment and subscription_id=preparation.subscription_id;
  period_:=editorlm_private.allocate_paid_purchase_period(purchase_);
  perform editorlm_private.sync_plan_capabilities(p_owner);
  perform editorlm_private.assert_credit_funding(p_owner);
  update editorlm_private.subscription_upgrade_preparations set state='settled' where id=p_action;
  result_:=jsonb_build_object('preparation_id',p_action,'purchase_id',purchase_,'retired_credit_units',removed::text,'period',period_);
  insert into editorlm_private.subscription_upgrade_settlements values(p_action,purchase_,result_,clock_timestamp());
  return result_;
end $$;

-- Runtime event routing can settle an already-authorized send; it cannot
-- prepare/consent/authorize a mutation or call the private financial writers.
create function editorlm_payments.upgrade_context(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_identity jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; preparation editorlm_private.subscription_upgrade_preparations;
  permission editorlm_private.subscription_upgrade_sends; settled editorlm_private.subscription_upgrade_settlements;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  if event.resource_kind<>'transaction' then raise exception 'payment_resource_invalid'; end if;
  if (jsonb_typeof(p_identity)='object' and p_identity-array['status','origin','customer_id','subscription_id','custom_data']='{}'::jsonb
    and p_identity->>'status'='completed' and p_identity->>'origin'='subscription_update'
    and p_identity#>>'{custom_data,editorlm_upgrade_id}' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true then return null; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=(p_identity#>>'{custom_data,editorlm_upgrade_id}')::uuid
    and environment=event.environment and subscription_id=p_identity->>'subscription_id';
  if not found or preparation.state not in ('dispatching','uncertain','observed','settled') then return null; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=preparation.id;
  if not found or permission.request->'custom_data' is distinct from p_identity->'custom_data'
    or permission.context#>>'{intent,customer_id}' is distinct from p_identity->>'customer_id' then return null; end if;
  select * into settled from editorlm_private.subscription_upgrade_settlements where preparation_id=preparation.id;
  if found and not exists(select 1 from editorlm_private.settled_purchases where id=settled.purchase_id and transaction_id=event.resource_id)
    then return null; end if;
  return jsonb_build_object('preparation_id',preparation.id,'settled',settled.preparation_id is not null,
    'permission',to_jsonb(permission)||jsonb_build_object('state',preparation.state,'should_send',false));
end $$;

create function editorlm_payments.settle_upgrade(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_action uuid,p_projection jsonb,p_evidence jsonb,p_identity jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; event editorlm_private.payment_events;
  previous editorlm_private.payment_settlement_receipts; settled editorlm_private.subscription_upgrade_settlements;
  context_ jsonb; result_ jsonb; request_ text;
begin
  perform editorlm_payments.contract(p_target);
  perform 1 from public.embedding_service_config where singleton for share;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and environment=p_target->>'environment';
  if not found then raise exception 'upgrade_not_found'; end if;
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  perform 1 from public.embedding_entitlements where account_id=preparation.account_id for update;
  select * into event from editorlm_private.payment_events where environment=preparation.environment and event_id=p_event for update;
  request_:=encode(sha256(convert_to(jsonb_build_array(p_action,p_projection,p_evidence,p_identity)::text,'UTF8')),'hex');
  select * into previous from editorlm_private.payment_settlement_receipts
    where environment=preparation.environment and event_id=p_event and lease_token=p_token;
  if found then
    if previous.worker_id is distinct from p_worker or previous.request_sha256 is distinct from request_
      then raise exception 'payment_settlement_conflict'; end if;
    return previous.result;
  end if;
  context_:=editorlm_payments.upgrade_context(p_target,p_worker,p_event,p_token,p_identity);
  if context_ is null or context_->>'preparation_id' is distinct from p_action::text then raise exception 'upgrade_payment_scope_invalid'; end if;
  select * into settled from editorlm_private.subscription_upgrade_settlements where preparation_id=p_action;
  if found then
    -- This is an identity-confirmed duplicate acknowledgment, not fresh proof
    -- of payment. Preserve the original verified financial receipt even after
    -- subsequent renewals/upgrades/refunds change current provider objects.
    if p_projection is null then
      if (jsonb_typeof(p_evidence)='object' and p_evidence-'transaction_identity_sha256'='{}'::jsonb
        and jsonb_typeof(p_evidence->'transaction_identity_sha256')='string'
        and p_evidence->>'transaction_identity_sha256' ~ '^[a-f0-9]{64}$') is not true
        then raise exception 'upgrade_duplicate_evidence_invalid'; end if;
    else
      -- Another event may have settled while this worker was fetching proof.
      -- Accept only the exact original projection; retain its first evidence.
      if (jsonb_typeof(p_evidence)='object' and p_evidence-'responses_sha256'='{}'::jsonb
        and jsonb_typeof(p_evidence->'responses_sha256')='array'
        and p_projection->>'transaction_id'=event.resource_id) is not true then raise exception 'upgrade_payment_invalid'; end if;
      perform editorlm_private.record_subscription_upgrade_payment(preparation.account_id,p_action,p_projection,p_evidence->'responses_sha256');
    end if;
    result_:=settled.result;
  else
    if (jsonb_typeof(p_evidence)='object' and p_evidence-'responses_sha256'='{}'::jsonb
      and jsonb_typeof(p_evidence->'responses_sha256')='array'
      and p_projection->>'transaction_id'=event.resource_id) is not true then raise exception 'upgrade_payment_invalid'; end if;
    perform editorlm_private.record_subscription_upgrade_payment(preparation.account_id,p_action,p_projection,p_evidence->'responses_sha256');
    result_:=editorlm_private.settle_subscription_upgrade(preparation.account_id,p_action);
    select * into settled from editorlm_private.subscription_upgrade_settlements where preparation_id=p_action;
  end if;
  -- Lease expiry or any later receipt failure rolls back the financial proof,
  -- replacement, event completion and all ledger/plan changes together.
  -- Close only incidents whose exact transaction is now financially proven.
  -- A multiple-candidate conflict may represent another charge; retain it.
  update public.editorlm_incidents i set resolved_at=clock_timestamp()
    where i.resolved_at is null and (
      i.operation_key='payment-upgrade:'||preparation.environment||':'||p_action::text
      or exists(select 1 from editorlm_private.upgrade_scan_receipts r
        where r.preparation_id=p_action and r.environment=preparation.environment
          and r.transaction_id=event.resource_id and not (r.progress->>'conflict')::boolean
          and (i.operation_key='payment-event:'||r.environment||':upgrade_found_'||r.event_id
            or (r.transaction_status='canceled' and i.operation_key='payment-event:'||r.environment||':'||r.event_id))));
  perform editorlm_private.complete_payment_event(preparation.environment,p_event,p_worker,p_token,'processed',null,null);
  insert into editorlm_private.payment_settlement_receipts
    values(preparation.environment,p_event,p_token,p_worker,settled.purchase_id,request_,result_);
  return result_;
end $$;
revoke all on function editorlm_payments.upgrade_context(jsonb,uuid,text,uuid,jsonb),
  editorlm_payments.settle_upgrade(jsonb,uuid,text,uuid,uuid,jsonb,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.upgrade_context(jsonb,uuid,text,uuid,jsonb),
  editorlm_payments.settle_upgrade(jsonb,uuid,text,uuid,uuid,jsonb,jsonb,jsonb) to editorlm_payment_worker;

revoke all on function editorlm_private.guard_upgrade_preparation(),
  editorlm_private.upgrade_credit_calculation(bigint,bigint,bigint,bigint,timestamptz,timestamptz,timestamptz),
  editorlm_private.upgrade_offer(uuid,text,uuid,integer),
  editorlm_private.begin_subscription_upgrade(uuid,text,text,uuid,integer,uuid),
  editorlm_private.prepare_subscription_upgrade_quote(uuid,uuid),editorlm_private.cancel_subscription_upgrade(uuid,uuid),
  editorlm_private.subscription_upgrade_preview_context(uuid,uuid),editorlm_private.record_subscription_upgrade_offer(uuid,uuid,jsonb,text),
  editorlm_private.accept_subscription_upgrade(uuid,uuid,uuid,text,text,text),
  editorlm_private.authorize_subscription_upgrade_send(uuid,uuid,uuid,uuid,jsonb,text),
  editorlm_private.record_subscription_upgrade_send(uuid,uuid,uuid,uuid,text,text),
  editorlm_private.subscription_upgrade_send_context(uuid,uuid),
  editorlm_private.record_subscription_upgrade_payment(uuid,uuid,jsonb,jsonb),
  editorlm_private.settle_subscription_upgrade(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Browser operations use auth.uid(), never a submitted account/subscription or
-- provider identity. Commercial snapshots deliberately omit provider evidence.
create function editorlm_private.subscription_upgrade_owner_snapshot(p_owner uuid,p_id uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'environment',p.environment,'price_id',p.price_id,'price_revision',p.price_revision,
    'policy_revision',p.policy_revision,'created_at',p.created_at,'expires_at',p.expires_at,
    'state',case when p.state in ('waiting','quoted','accepted') and p.expires_at<=statement_timestamp() then 'expired' else p.state end,
    'offer',(p.offer-array['id','revision','current_revision','published_revision','enabled','is_published',
      'quantity_min','quantity_max','provider_confirmed','product_id','provider_price_id','policy_revision','quote_seconds'])
      ||jsonb_build_object('quantity',1),
    'credit_quote',case when p.quote is not null then p.quote-array['id','state','balance_unit','units_per_credit',
      'expires_at','old_period_id','new_price_id','new_price_revision'] end,
    'money_quote',case when o.preparation_id is not null then o.projection-array['customer_id','subscription_id',
      'new_price_id','old_transaction_id','old_line_id'] end,
    'quote_sha256',o.quote_sha256,'consent_action_id',c.action_id)
  from editorlm_private.subscription_upgrade_preparations p
  left join editorlm_private.subscription_upgrade_offers o on o.preparation_id=p.id
  left join editorlm_private.subscription_upgrade_consents c on c.preparation_id=p.id
  where p.account_id=p_owner and p.id=p_id;
$$;

create function public.get_editorlm_subscription_upgrade(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; selected_environment text;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into selected_environment from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(selected_environment);
  return editorlm_private.subscription_upgrade_owner_snapshot(actor,p_id);
end $$;

create function public.prepare_editorlm_subscription_upgrade(p_price_id uuid,p_revision integer,p_action_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; selected_environment text; item editorlm_private.subscription_upgrade_preparations; subscription text;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into selected_environment from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(selected_environment);
  select * into item from editorlm_private.subscription_upgrade_preparations where id=p_action_id;
  if found then
    if item.account_id<>actor then raise exception 'upgrade_not_found'; end if;
    if (item.price_id,item.price_revision,item.environment) is distinct from (p_price_id,p_revision,selected_environment)
      then raise exception 'upgrade_action_conflict'; end if;
    return editorlm_private.subscription_upgrade_owner_snapshot(actor,p_action_id);
  end if;
  if p_action_id is null or p_price_id is null or (p_revision>0) is not true then raise exception 'upgrade_invalid'; end if;
  select subscription_id into subscription from editorlm_private.payment_subscriptions
    where account_id=actor and environment=selected_environment and state<>'ended';
  if not found then raise exception 'upgrade_subscription_unavailable'; end if;
  perform editorlm_private.begin_subscription_upgrade(actor,selected_environment,subscription,p_price_id,p_revision,p_action_id);
  return editorlm_private.subscription_upgrade_owner_snapshot(actor,p_action_id);
end $$;

create function public.cancel_editorlm_subscription_upgrade(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; snapshot_ jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  snapshot_:=editorlm_private.subscription_upgrade_owner_snapshot(actor,p_id);
  if snapshot_ is null then raise exception 'upgrade_not_found'; end if;
  perform editorlm_private.require_payment_environment(snapshot_->>'environment');
  perform editorlm_private.cancel_subscription_upgrade(actor,p_id);
  return editorlm_private.subscription_upgrade_owner_snapshot(actor,p_id);
end $$;

create function public.accept_editorlm_subscription_upgrade(p_id uuid,p_action_id uuid,p_quote_sha256 text,
  p_terms_version text,p_privacy_version text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; snapshot_ jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  snapshot_:=editorlm_private.subscription_upgrade_owner_snapshot(actor,p_id);
  if snapshot_ is null then raise exception 'upgrade_not_found'; end if;
  perform editorlm_private.require_payment_environment(snapshot_->>'environment');
  perform editorlm_private.accept_subscription_upgrade(actor,p_id,p_action_id,p_quote_sha256,p_terms_version,p_privacy_version);
  return editorlm_private.subscription_upgrade_owner_snapshot(actor,p_id);
end $$;

revoke all on function editorlm_private.subscription_upgrade_owner_snapshot(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.get_editorlm_subscription_upgrade(uuid),
  public.prepare_editorlm_subscription_upgrade(uuid,integer,uuid),public.cancel_editorlm_subscription_upgrade(uuid),
  public.accept_editorlm_subscription_upgrade(uuid,uuid,text,text,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_editorlm_subscription_upgrade(uuid),
  public.prepare_editorlm_subscription_upgrade(uuid,integer,uuid),public.cancel_editorlm_subscription_upgrade(uuid),
  public.accept_editorlm_subscription_upgrade(uuid,uuid,text,text,text) to authenticated;

create function public.get_editorlm_current_subscription_upgrade() returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; selected_environment text; selected_id uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into selected_environment from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(selected_environment);
  select id into selected_id from editorlm_private.subscription_upgrade_preparations
    where account_id=actor and environment=selected_environment
    order by (state in ('dispatching','uncertain','observed') or
      state in ('waiting','quoted','accepted') and expires_at>clock_timestamp()) desc,created_at desc,id desc limit 1;
  return editorlm_private.subscription_upgrade_owner_snapshot(actor,selected_id);
end $$;
revoke all on function public.get_editorlm_current_subscription_upgrade()
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_editorlm_current_subscription_upgrade() to authenticated;

-- Trusted website coordination can read/record a preview and dispatch only
-- an existing owner-consented operation. It cannot consent, settle or grant.
create function editorlm_web.subscription_upgrade(p_target jsonb,p_owner uuid,p_id uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare binding jsonb; preparation editorlm_private.subscription_upgrade_preparations; keys_ text[];
begin
  binding:=editorlm_private.require_payment_environment(p_target->>'environment');
  if p_target is distinct from binding then raise exception 'purchase_environment_mismatch'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=p_owner and a.auth_user_id=p_owner and u.email_confirmed_at is not null and a.status<>'deleted' for update of a;
  if not found then raise exception 'request_not_allowed'; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations
    where id=p_id and account_id=p_owner and environment=p_target->>'environment';
  if not found then raise exception 'upgrade_not_found'; end if;
  if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'upgrade_invalid'; end if;
  select coalesce(array_agg(key order by key),array[]::text[]) into keys_ from jsonb_object_keys(p_data) key;
  if p_action='context' and p_data='{}'::jsonb then
    return editorlm_private.subscription_upgrade_preview_context(p_owner,p_id);
  elsif p_action='offer' and keys_=array['evidence_sha256','projection'] then
    return editorlm_private.record_subscription_upgrade_offer(p_owner,p_id,p_data->'projection',p_data->>'evidence_sha256');
  elsif p_action='authorize' and keys_=array['dispatch_id','evidence_sha256','projection','worker_id'] then
    return editorlm_private.authorize_subscription_upgrade_send(p_owner,p_id,(p_data->>'worker_id')::uuid,
      (p_data->>'dispatch_id')::uuid,p_data->'projection',p_data->>'evidence_sha256');
  elsif p_action='record' and keys_=array['dispatch_id','evidence_sha256','outcome','worker_id'] then
    return editorlm_private.record_subscription_upgrade_send(p_owner,p_id,(p_data->>'worker_id')::uuid,
      (p_data->>'dispatch_id')::uuid,p_data->>'outcome',p_data->>'evidence_sha256');
  end if;
  raise exception 'upgrade_invalid';
end $$;
revoke all on function editorlm_web.subscription_upgrade(jsonb,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.subscription_upgrade(jsonb,uuid,uuid,text,jsonb) to editorlm_account_web;

create function editorlm_payments.pending_upgrade(p_target jsonb,p_worker uuid,p_event text,p_token uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; check_ editorlm_private.payment_rechecks;
  preparation editorlm_private.subscription_upgrade_preparations;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.event_type<>'upgrade.recheck' or event.resource_kind<>'subscription' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into check_ from editorlm_private.payment_rechecks where environment=event.environment and kind='upgrade' and event_id=p_event;
  if not found then raise exception 'payment_recheck_missing'; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations
    where id=check_.resource_id::uuid and environment=event.environment and subscription_id=event.resource_id;
  if not found then raise exception 'payment_recheck_scope_invalid'; end if;
  if preparation.state not in ('dispatching','uncertain','observed') then return null; end if;
  return jsonb_build_object('preparation_id',preparation.id,'progress',check_.progress,
    'permission',editorlm_private.subscription_upgrade_send_context(preparation.account_id,preparation.id));
end $$;

-- Saving a scan can queue a fresh authoritative financial read, never settle,
-- release funding, or infer that an empty provider list permits another send.
create table editorlm_private.upgrade_scan_receipts (
  environment text not null,event_id text not null,lease_token uuid not null,worker_id uuid not null,
  preparation_id uuid not null references editorlm_private.subscription_upgrade_preparations(id),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  provider_evidence_sha256 text check(provider_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  progress jsonb not null,transaction_id text,transaction_status text,result jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.payment_event_results(environment,event_id,lease_token)
);
revoke all on editorlm_private.upgrade_scan_receipts
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger upgrade_scan_receipt_immutable before update or delete or truncate on editorlm_private.upgrade_scan_receipts
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_payments.save_upgrade_scan(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_progress jsonb,p_identity jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare check_ editorlm_private.payment_rechecks; preparation editorlm_private.subscription_upgrade_preparations;
  permission editorlm_private.subscription_upgrade_sends; event editorlm_private.payment_events;
  outcome_ text; error_ text; found_event text; result_ jsonb; request_hash text;
  previous editorlm_private.upgrade_scan_receipts;
begin
  perform editorlm_payments.contract(p_target);
  request_hash:=encode(sha256(convert_to(jsonb_build_array(p_progress,p_identity,p_evidence)::text,'UTF8')),'hex');
  select * into previous from editorlm_private.upgrade_scan_receipts
    where environment=p_target->>'environment' and event_id=p_event and lease_token=p_token;
  if found then
    if previous.worker_id is distinct from p_worker or previous.request_sha256<>request_hash
      then raise exception 'upgrade_scan_receipt_conflict'; end if;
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
  select * into check_ from editorlm_private.payment_rechecks where environment=p_target->>'environment' and kind='upgrade' and event_id=p_event;
  if not found then raise exception 'payment_recheck_missing'; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=check_.resource_id::uuid;
  if not found then raise exception 'payment_recheck_scope_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  select * into event from editorlm_private.payment_events where environment=check_.environment and event_id=p_event for update;
  if not found or event.event_type<>'upgrade.recheck' or event.resource_kind<>'subscription' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=preparation.id for update;
  if preparation.environment<>event.environment or preparation.subscription_id<>event.resource_id
    then raise exception 'payment_recheck_scope_invalid'; end if;
  if preparation.state not in ('dispatching','uncertain','observed') then
    return editorlm_payments.finish(p_target,p_worker,p_event,p_token,'processed',null);
  end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=preparation.id;
  if not found then raise exception 'upgrade_send_not_authorized'; end if;
  if p_identity is not null then
    if (jsonb_typeof(p_identity)='object' and p_identity-array['id','status','origin','customer_id','subscription_id','custom_data']='{}'::jsonb
      and p_identity ?& array['id','status','origin','customer_id','subscription_id','custom_data']
      and p_identity->>'id'=p_progress->>'candidate_id' and p_identity->>'id' ~ '^txn_[a-z0-9]{26}$'
      and p_identity->>'origin'='subscription_update' and p_identity->>'status' in ('draft','ready','billed','paid','completed','past_due','canceled')
      and p_identity->>'customer_id'=permission.context#>>'{intent,customer_id}'
      and p_identity->>'subscription_id'=preparation.subscription_id
      and p_identity->'custom_data'=permission.request->'custom_data'
      and (p_progress->>'complete')::boolean and not (p_progress->>'conflict')::boolean
      and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'upgrade_scan_identity_invalid'; end if;
  end if;
  if (p_progress->>'conflict')::boolean then
    outcome_:='attention'; error_:='upgrade_reconciliation_conflict';
  elsif p_identity->>'status'='completed' then
    found_event:='upgrade_found_'||p_event;
    perform editorlm_private.receive_payment_event(preparation.environment,found_event,
      encode(sha256(convert_to(found_event,'UTF8')),'hex'),'transaction.recheck','transaction',p_identity->>'id',permission.authorized_at);
    outcome_:='processed';
  elsif p_identity->>'status'='canceled' then
    outcome_:='attention'; error_:='upgrade_canceled_review';
  else
    outcome_:='retry'; error_:=case when not (p_progress->>'complete')::boolean then 'upgrade_scan_incomplete'
      when p_identity is not null then 'upgrade_payment_pending' else 'upgrade_not_found' end;
    if (p_progress->>'complete')::boolean and p_identity is null then
      insert into public.editorlm_incidents(operation_key,account_id,code,metrics)
        values('payment-upgrade:'||preparation.environment||':'||preparation.id::text,preparation.account_id,'upgrade_outcome_unknown',
          jsonb_build_object('environment',preparation.environment,'preparation_id',preparation.id))
        on conflict(operation_key) do update set resolved_at=null;
    end if;
  end if;
  update editorlm_private.payment_rechecks set progress=p_progress
    where environment=check_.environment and kind=check_.kind and resource_id=check_.resource_id;
  result_:=editorlm_payments.finish(p_target,p_worker,p_event,p_token,outcome_,error_);
  insert into editorlm_private.upgrade_scan_receipts(environment,event_id,lease_token,worker_id,preparation_id,request_sha256,
    provider_evidence_sha256,progress,transaction_id,transaction_status,result)
    values(p_target->>'environment',p_event,p_token,p_worker,preparation.id,request_hash,p_evidence,p_progress,p_identity->>'id',p_identity->>'status',result_);
  return result_;
end $$;
revoke all on function editorlm_payments.pending_upgrade(jsonb,uuid,text,uuid),
  editorlm_payments.save_upgrade_scan(jsonb,uuid,text,uuid,jsonb,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.pending_upgrade(jsonb,uuid,text,uuid),
  editorlm_payments.save_upgrade_scan(jsonb,uuid,text,uuid,jsonb,jsonb,text) to editorlm_payment_worker;

create table editorlm_private.subscription_upgrade_reviews (
  action_id uuid primary key,preparation_id uuid not null references editorlm_private.subscription_upgrade_preparations(id),
  actor_id uuid not null,previous_event_id text,event_id text,
  outcome text not null check(outcome in ('queued','already_scheduled','no_longer_pending')),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  recorded_at timestamptz not null default clock_timestamp()
);
create index upgrade_reviews_preparation on editorlm_private.subscription_upgrade_reviews(preparation_id,recorded_at desc);
revoke all on editorlm_private.subscription_upgrade_reviews
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger upgrade_review_immutable before update or delete or truncate on editorlm_private.subscription_upgrade_reviews
  for each statement execute function editorlm_private.guard_payment_event();

create function public.admin_get_editorlm_upgrade_queue(p_environment text,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); total_ bigint; rows_ jsonb;
begin
  if (p_environment in ('sandbox','live') and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'upgrade_review_invalid'; end if;
  select count(*) into total_ from editorlm_private.subscription_upgrade_preparations p
    join editorlm_private.subscription_upgrade_sends s on s.preparation_id=p.id
    where p.environment=p_environment and (p.state in ('uncertain','observed') or p.state='dispatching' and s.send_before<=statement_timestamp());
  select coalesce(jsonb_agg(x.item order by x.id),'[]'::jsonb) into rows_ from (
    select p.id,jsonb_build_object('id',p.id,'account_id',p.account_id,'environment',p.environment,'state',p.state,
      'authorized_at',s.authorized_at,'send_before',s.send_before,'event_id',r.event_id,'event_state',e.state,
      'error_code',e.error_code,'available_at',e.available_at,'candidate_id',r.progress->>'candidate_id',
      'review',(select to_jsonb(v) from editorlm_private.subscription_upgrade_reviews v where v.preparation_id=p.id
        order by v.recorded_at desc,v.action_id desc limit 1)) item
    from editorlm_private.subscription_upgrade_preparations p join editorlm_private.subscription_upgrade_sends s on s.preparation_id=p.id
    left join editorlm_private.payment_rechecks r on r.environment=p.environment and r.kind='upgrade' and r.resource_id=p.id::text
    left join editorlm_private.payment_events e on e.environment=r.environment and e.event_id=r.event_id
    where p.environment=p_environment and (p.state in ('uncertain','observed') or p.state='dispatching' and s.send_before<=statement_timestamp())
    order by p.id offset p_offset limit p_limit
  ) x;
  return jsonb_build_object('rows',rows_,'total',total_,'offset',p_offset,'limit',p_limit);
end $$;

create function public.admin_recheck_editorlm_upgrade(p_id uuid,p_expected_event text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; result_ jsonb;
  action_ text:=editorlm_private.billing_action('recheck_upgrade',jsonb_build_array(p_id,p_expected_event));
  preparation editorlm_private.subscription_upgrade_preparations; check_ editorlm_private.payment_rechecks;
  event editorlm_private.payment_events; target_ jsonb; outcome_ text; next_event text;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or (p_expected_event is not null and p_expected_event !~ '^[A-Za-z0-9_-]{1,128}$')
    then raise exception 'upgrade_review_invalid'; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_id;
  if not found then raise exception 'upgrade_not_found'; end if;
  target_:=editorlm_private.require_payment_environment(preparation.environment);
  perform pg_advisory_xact_lock(hashtext('editorlm:payment-rechecks:'||preparation.environment));
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_id for update;
  select * into check_ from editorlm_private.payment_rechecks
    where environment=preparation.environment and kind='upgrade' and resource_id=p_id::text for update;
  if check_.event_id is distinct from p_expected_event then raise exception 'upgrade_review_stale'; end if;
  next_event:=check_.event_id;
  if preparation.state not in ('dispatching','uncertain','observed') then
    outcome_:='no_longer_pending';
  else
    if preparation.state='dispatching' and exists(select 1 from editorlm_private.subscription_upgrade_sends
      where preparation_id=p_id and send_before>clock_timestamp()) then raise exception 'upgrade_send_active'; end if;
    select * into event from editorlm_private.payment_events where environment=preparation.environment and event_id=check_.event_id for update;
    if found and event.state in ('queued','processing') then
      outcome_:='already_scheduled';
    else
      next_event:='upgrade_admin_'||p_action_id::text;
      perform editorlm_private.receive_payment_event(preparation.environment,next_event,
        encode(sha256(convert_to(next_event,'UTF8')),'hex'),'upgrade.recheck','subscription',preparation.subscription_id,clock_timestamp());
      insert into editorlm_private.payment_rechecks(environment,kind,resource_id,event_id,next_due,progress)
        values(preparation.environment,'upgrade',p_id::text,next_event,clock_timestamp()+interval '5 minutes',null)
        on conflict(environment,kind,resource_id) do update set event_id=excluded.event_id,next_due=excluded.next_due,progress=null;
      outcome_:='queued';
    end if;
  end if;
  insert into editorlm_private.subscription_upgrade_reviews(action_id,preparation_id,actor_id,previous_event_id,event_id,outcome,reason)
    values(p_action_id,p_id,actor,p_expected_event,next_event,outcome_,btrim(p_reason)) returning to_jsonb(subscription_upgrade_reviews.*) into result_;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_upgrade_review_operation(p_id uuid,p_expected_event text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action_ text:=editorlm_private.billing_action('recheck_upgrade',jsonb_build_array(p_id,p_expected_event));
begin
  if p_id is null or p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or (p_expected_event is not null and p_expected_event !~ '^[A-Za-z0-9_-]{1,128}$') then raise exception 'upgrade_review_invalid'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;
revoke all on function public.admin_get_editorlm_upgrade_queue(text,integer,integer),
  public.admin_recheck_editorlm_upgrade(uuid,text,uuid,text),public.admin_get_editorlm_upgrade_review_operation(uuid,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_upgrade_queue(text,integer,integer),
  public.admin_recheck_editorlm_upgrade(uuid,text,uuid,text),public.admin_get_editorlm_upgrade_review_operation(uuid,text,uuid,text) to authenticated;

-- A scan's canceled status is insufficient. Retain the separately verified
-- old subscription and absence of captured/credited value without releasing
-- the upgrade barrier; only an audited administrator resolution may do that.
create table editorlm_private.upgrade_nonpayment_reads (
  id uuid primary key default gen_random_uuid(),environment text not null,event_id text not null,lease_token uuid not null,
  worker_id uuid not null,preparation_id uuid not null references editorlm_private.subscription_upgrade_preparations(id),
  request_sha256 text not null,projection jsonb not null,responses_sha256 jsonb not null,result jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  unique(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.upgrade_scan_receipts(environment,event_id,lease_token)
);
create index upgrade_nonpayment_order on editorlm_private.upgrade_nonpayment_reads(preparation_id,recorded_at desc,id desc);
create trigger upgrade_nonpayment_immutable before update or delete or truncate on editorlm_private.upgrade_nonpayment_reads
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.upgrade_nonpayment_reads
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_payments.save_upgrade_nonpayment(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_progress jsonb,p_identity jsonb,p_evidence text,p_projection jsonb,p_hashes jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare saved_ editorlm_private.upgrade_nonpayment_reads; scan_ editorlm_private.upgrade_scan_receipts;
  permission editorlm_private.subscription_upgrade_sends; hash_ text; result_ jsonb; sampled_ timestamptz:=clock_timestamp();
begin
  perform editorlm_payments.contract(p_target);
  hash_:=encode(sha256(convert_to(jsonb_build_array(p_progress,p_identity,p_evidence,p_projection,p_hashes)::text,'UTF8')),'hex');
  select * into saved_ from editorlm_private.upgrade_nonpayment_reads
    where (environment,event_id,lease_token)=(p_target->>'environment',p_event,p_token);
  if found then
    if saved_.worker_id is distinct from p_worker or saved_.request_sha256<>hash_ then raise exception 'upgrade_nonpayment_conflict'; end if;
    return saved_.result;
  end if;
  result_:=editorlm_payments.save_upgrade_scan(p_target,p_worker,p_event,p_token,p_progress,p_identity,p_evidence);
  select * into scan_ from editorlm_private.upgrade_scan_receipts
    where (environment,event_id,lease_token,worker_id)=(p_target->>'environment',p_event,p_token,p_worker);
  if not found or scan_.transaction_status<>'canceled' or not (scan_.progress->>'complete')::boolean
    or (scan_.progress->>'conflict')::boolean then raise exception 'upgrade_nonpayment_invalid'; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=scan_.preparation_id;
  if (jsonb_typeof(p_projection)='object' and p_projection ?& array['preparation_id','dispatch_id','quote_sha256','transaction_id',
      'subscription_id','customer_id','old_price_id','old_product_id','old_paid_start','old_paid_end','transaction_created_at',
      'transaction_updated_at','subscription_updated_at','failed_payment_attempts','outcome']
    and p_projection-array['preparation_id','dispatch_id','quote_sha256','transaction_id','subscription_id','customer_id',
      'old_price_id','old_product_id','old_paid_start','old_paid_end','transaction_created_at','transaction_updated_at',
      'subscription_updated_at','failed_payment_attempts','outcome']='{}'::jsonb
    and p_projection->>'outcome'='canceled_unpaid'
    and p_projection->>'preparation_id'=permission.preparation_id::text and p_projection->>'dispatch_id'=permission.dispatch_id::text
    and p_projection->>'quote_sha256'=permission.quote_sha256 and p_projection->>'transaction_id'=scan_.transaction_id
    and p_projection->>'subscription_id'=permission.context#>>'{intent,subscription_id}'
    and p_projection->>'customer_id'=permission.context#>>'{intent,customer_id}'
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
    then raise exception 'upgrade_nonpayment_invalid'; end if;
  insert into editorlm_private.upgrade_nonpayment_reads(environment,event_id,lease_token,worker_id,preparation_id,request_sha256,projection,responses_sha256,result)
    values(p_target->>'environment',p_event,p_token,p_worker,scan_.preparation_id,hash_,p_projection,p_hashes,result_);
  return result_;
end $$;
revoke all on function editorlm_payments.save_upgrade_nonpayment(jsonb,uuid,text,uuid,jsonb,jsonb,text,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.save_upgrade_nonpayment(jsonb,uuid,text,uuid,jsonb,jsonb,text,jsonb,jsonb) to editorlm_payment_worker;

create table editorlm_private.upgrade_nonpayment_resolutions (
  action_id uuid primary key,preparation_id uuid not null unique references editorlm_private.subscription_upgrade_preparations(id),
  read_id uuid not null unique references editorlm_private.upgrade_nonpayment_reads(id),actor_id uuid not null,
  reason text not null,preview jsonb not null,recorded_at timestamptz not null default clock_timestamp()
);
create trigger upgrade_nonpayment_resolution_immutable before update or delete or truncate on editorlm_private.upgrade_nonpayment_resolutions
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.upgrade_nonpayment_resolutions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.upgrade_nonpayment_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; evidence editorlm_private.upgrade_nonpayment_reads;
  permission editorlm_private.subscription_upgrade_sends; subscription editorlm_private.payment_subscriptions;
  latest_scan editorlm_private.upgrade_scan_receipts;
  check_ editorlm_private.payment_rechecks; event_ editorlm_private.payment_events; result_ jsonb; now_ timestamptz:=clock_timestamp();
begin
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_id;
  if not found then raise exception 'upgrade_not_found'; end if;
  perform editorlm_private.require_payment_environment(preparation.environment);
  select * into evidence from editorlm_private.upgrade_nonpayment_reads where preparation_id=p_id order by recorded_at desc,id desc limit 1;
  if not found or evidence.recorded_at>now_ or evidence.recorded_at<=now_-interval '5 minutes'
    then raise exception 'upgrade_nonpayment_fresh_read_required'; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=p_id;
  select * into subscription from editorlm_private.payment_subscriptions
    where environment=preparation.environment and subscription_id=preparation.subscription_id;
  select * into check_ from editorlm_private.payment_rechecks
    where environment=preparation.environment and kind='upgrade' and resource_id=p_id::text;
  select * into event_ from editorlm_private.payment_events where environment=evidence.environment and event_id=evidence.event_id;
  select * into latest_scan from editorlm_private.upgrade_scan_receipts where preparation_id=p_id
    order by recorded_at desc,event_id desc,lease_token desc limit 1;
  if preparation.state not in ('dispatching','uncertain','observed') or permission.send_before+interval '60 seconds'>evidence.recorded_at
    or (latest_scan.event_id,latest_scan.lease_token) is distinct from (evidence.event_id,evidence.lease_token)
    or check_.event_id is distinct from evidence.event_id or event_.state is distinct from 'attention'
    or subscription.account_id is distinct from preparation.account_id or subscription.lifecycle_revision is distinct from preparation.subscription_revision
    or subscription.state<>'active' or subscription.cancel_at is not null or subscription.ended_at is not null
    or editorlm_private.sales_price_snapshot(subscription.base_price_id,subscription.base_revision)->>'provider_price_id'
      is distinct from evidence.projection->>'old_price_id'
    or exists(select 1 from editorlm_private.subscription_upgrade_payments where preparation_id=p_id)
    or exists(select 1 from editorlm_private.subscription_upgrade_settlements where preparation_id=p_id)
    or exists(select 1 from editorlm_private.upgrade_scan_receipts where preparation_id=p_id and (
      (progress->>'conflict')::boolean or transaction_status in ('paid','completed')
      or transaction_id is not null and transaction_id<>evidence.projection->>'transaction_id'))
    or exists(select 1 from editorlm_private.payment_events where environment=preparation.environment
      and (state in ('queued','processing') or last_received_at>evidence.recorded_at)
      and event_id<>evidence.event_id
      and (resource_kind='subscription' and resource_id=preparation.subscription_id
        or resource_kind='transaction' and resource_id=evidence.projection->>'transaction_id'))
    then raise exception 'upgrade_nonpayment_review_required'; end if;
  result_:=jsonb_build_object('preparation_id',p_id,'read_id',evidence.id,'account_id',preparation.account_id,
    'environment',preparation.environment,'transaction_id',evidence.projection->>'transaction_id',
    'subscription_id',preparation.subscription_id,'recorded_at',evidence.recorded_at,'old_price_id',evidence.projection->>'old_price_id',
    'old_paid_end',evidence.projection->>'old_paid_end','state',preparation.state,'event_id',evidence.event_id,
    'subscription_revision',subscription.lifecycle_revision,'evidence_sha256',evidence.request_sha256);
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;
create function public.admin_preview_editorlm_upgrade_nonpayment(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.upgrade_nonpayment_preview(p_id);
end $$;
create function public.admin_resolve_editorlm_upgrade_nonpayment(p_id uuid,p_preview_sha256 text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); saved_ text; preview_ jsonb; result_ jsonb;
  preparation editorlm_private.subscription_upgrade_preparations;
  action_ text:=editorlm_private.billing_action('upgrade_nonpayment',jsonb_build_array(p_id,p_preview_sha256));
begin
  saved_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if saved_ is not null then return saved_::jsonb; end if;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_id;
  if not found then raise exception 'upgrade_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:payment-rechecks:'||preparation.environment));
  perform 1 from public.editorlm_accounts where id=preparation.account_id for update;
  preview_:=editorlm_private.upgrade_nonpayment_preview(p_id);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'upgrade_review_stale'; end if;
  insert into editorlm_private.upgrade_nonpayment_resolutions(action_id,preparation_id,read_id,actor_id,reason,preview)
    values(p_action_id,p_id,(preview_->>'read_id')::uuid,actor_,btrim(p_reason),preview_);
  update editorlm_private.subscription_upgrade_preparations set state='rejected' where id=p_id;
  update public.editorlm_incidents i set resolved_at=clock_timestamp() where i.resolved_at is null and (
    i.operation_key='payment-upgrade:'||preparation.environment||':'||p_id::text and i.code='upgrade_outcome_unknown'
    or exists(select 1 from editorlm_private.upgrade_scan_receipts r where r.preparation_id=p_id
      and r.transaction_id=preview_->>'transaction_id' and r.transaction_status='canceled'
      and i.operation_key='payment-event:'||r.environment||':'||r.event_id and i.code='upgrade_canceled_review'));
  result_:=jsonb_build_object('action_id',p_action_id,'preparation_id',p_id,'read_id',preview_->>'read_id',
    'preview_sha256',p_preview_sha256,'state','rejected');
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;
create function public.admin_get_editorlm_upgrade_nonpayment_operation(p_id uuid,p_preview_sha256 text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); saved_ text;
  action_ text:=editorlm_private.billing_action('upgrade_nonpayment',jsonb_build_array(p_id,p_preview_sha256));
begin
  saved_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when saved_ is null then jsonb_build_object('state','not_confirmed') else jsonb_build_object('state','committed','result',saved_::jsonb) end;
end $$;
revoke all on function editorlm_private.upgrade_nonpayment_preview(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_upgrade_nonpayment(uuid),
  public.admin_resolve_editorlm_upgrade_nonpayment(uuid,text,uuid,text),public.admin_get_editorlm_upgrade_nonpayment_operation(uuid,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_upgrade_nonpayment(uuid),
  public.admin_resolve_editorlm_upgrade_nonpayment(uuid,text,uuid,text),public.admin_get_editorlm_upgrade_nonpayment_operation(uuid,text,uuid,text) to authenticated;
