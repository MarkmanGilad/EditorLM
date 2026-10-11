-- Fresh installation only. Add-on preparation and consent grant no rights and
-- do not themselves authorize a provider write. Internal dispatch permission
-- is separate and remains ungranted until paid reconciliation is connected.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.renewal_change_endings') is null
    then raise exception 'addon_changes_require_fresh_installation'; end if;
end $$;

create table editorlm_private.subscription_addon_preparations (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id),
  environment text not null,
  subscription_id text not null,
  subscription_revision bigint not null,
  paid_purchase_id uuid not null references editorlm_private.settled_purchases(id),
  price_id uuid not null,
  price_revision integer not null,
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  current_terms jsonb not null check(jsonb_typeof(current_terms)='object'),
  created_at timestamptz not null check(isfinite(created_at)),
  expires_at timestamptz not null check(isfinite(expires_at) and expires_at>created_at),
  state text not null default 'waiting' check(state in ('waiting','quoted','accepted','cancelled','expired','dispatching','uncertain','observed','rejected')),
  foreign key(environment,subscription_id,account_id)
    references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  foreign key(price_id,price_revision) references editorlm_private.sales_price_confirmations(price_id,revision)
);
create unique index one_subscription_addon_preparation on editorlm_private.subscription_addon_preparations(environment,subscription_id)
  where state in ('waiting','quoted','accepted','dispatching','uncertain','observed');
create table editorlm_private.subscription_addon_quotes (
  preparation_id uuid primary key references editorlm_private.subscription_addon_preparations(id),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  quote_sha256 text not null check(quote_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
create table editorlm_private.subscription_addon_consents (
  preparation_id uuid primary key references editorlm_private.subscription_addon_quotes(preparation_id),
  account_id uuid not null references public.editorlm_accounts(id),
  action_id uuid not null,
  quote_sha256 text not null,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default clock_timestamp(),
  unique(account_id,action_id)
);
revoke all on editorlm_private.subscription_addon_preparations,editorlm_private.subscription_addon_quotes,
  editorlm_private.subscription_addon_consents
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.guard_addon_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'state') is distinct from (to_jsonb(old)-'state')
    or (new.state<>old.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('cancelled','expired','dispatching'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected'))))
    then raise exception 'addon_preparation_immutable'; end if;
  return new;
end $$;
create trigger addon_preparation_immutable before update or delete on editorlm_private.subscription_addon_preparations
  for each row execute function editorlm_private.guard_addon_preparation();
create trigger addon_preparation_no_truncate before truncate on editorlm_private.subscription_addon_preparations
  for each statement execute function editorlm_private.guard_payment_event();
create trigger addon_quote_immutable before update or delete or truncate on editorlm_private.subscription_addon_quotes
  for each statement execute function editorlm_private.guard_payment_event();
create trigger addon_consent_immutable before update or delete or truncate on editorlm_private.subscription_addon_consents
  for each statement execute function editorlm_private.guard_payment_event();

-- All three preparation routes take the same account lock. An accepted quote
-- cannot race another change of the provider's complete item list.
create function editorlm_private.guard_addon_change_exclusion() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  perform 1 from public.editorlm_accounts where id=new.account_id for update;
  if exists(select 1 from editorlm_private.subscription_addon_preparations where account_id=new.account_id
    and environment=new.environment and subscription_id=new.subscription_id
    and (state in ('dispatching','uncertain','observed') or state in ('waiting','quoted','accepted') and expires_at>clock_timestamp()))
    then raise exception 'subscription_change_already_pending'; end if;
  if tg_table_name='subscription_addon_preparations' and (
    exists(select 1 from editorlm_private.subscription_upgrade_preparations where account_id=new.account_id
      and environment=new.environment and subscription_id=new.subscription_id
      and (state in ('dispatching','uncertain','observed') or state in ('waiting','quoted','accepted') and expires_at>clock_timestamp()))
    or exists(select 1 from editorlm_private.renewal_change_preparations where account_id=new.account_id
      and environment=new.environment and subscription_id=new.subscription_id
      and (state in ('dispatching','uncertain','observed','scheduled') or state in ('waiting','quoted','accepted') and expires_at>clock_timestamp())))
    then raise exception 'subscription_change_already_pending'; end if;
  return new;
end $$;
create trigger addon_change_exclusion before insert on editorlm_private.subscription_addon_preparations
  for each row execute function editorlm_private.guard_addon_change_exclusion();
create trigger upgrade_addon_exclusion before insert on editorlm_private.subscription_upgrade_preparations
  for each row execute function editorlm_private.guard_addon_change_exclusion();
create trigger renewal_addon_exclusion before insert on editorlm_private.renewal_change_preparations
  for each row execute function editorlm_private.guard_addon_change_exclusion();

create function editorlm_private.addon_offer(p_owner uuid,p_environment text,p_price uuid,p_revision integer,p_payment uuid) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare price editorlm_private.sales_prices; policy editorlm_private.purchase_policies;
  payment editorlm_private.settled_purchases; offer_ jsonb; plan public.editorlm_plan_versions; terms jsonb;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  select * into price from editorlm_private.sales_prices where id=p_price for share;
  if not found or price.environment<>p_environment or price.kind not in ('capability','storage','compute')
    or not price.enabled or price.published_revision is distinct from p_revision
    then raise exception 'purchase_offer_unavailable'; end if;
  offer_:=editorlm_private.sales_price_snapshot(p_price,p_revision);
  perform editorlm_private.validate_sales_price((select definition from editorlm_private.sales_price_versions where price_id=p_price and revision=p_revision));
  select * into policy from editorlm_private.purchase_policies where environment=p_environment for share;
  if not found or offer_->>'provider_price_id' is null or offer_->>'credit_units'<>'0'
    or (offer_->>'terms_version',offer_->>'privacy_version') is distinct from (policy.terms_version,policy.privacy_version)
    or not ((offer_->>'is_public')::boolean or exists(select 1 from editorlm_private.private_sales_offers
      where account_id=p_owner and price_id=p_price and revision=p_revision and expires_at>clock_timestamp()))
    then raise exception 'purchase_offer_unavailable'; end if;
  select * into payment from editorlm_private.settled_purchases where id=p_payment and account_id=p_owner
    and environment=p_environment and kind='base' and disposition='settled';
  if not found or offer_->>'billing_cycle' is distinct from payment.offer->>'billing_cycle'
    then raise exception 'addon_billing_cycle_unavailable'; end if;
  select * into plan from public.editorlm_plan_versions
    where plan_id=(payment.offer->>'plan_id')::uuid and revision=(payment.offer->>'plan_revision')::integer;
  if price.kind in ('storage','compute') and plan.deployment is distinct from 'cloud'
    then raise exception 'addon_cloud_required'; end if;
  if (price.kind='capability' and offer_->>'capability_id'=any(plan.capability_ids))
    or (price.kind='compute' and offer_->>'machine_resource'=plan.machine_resource)
    then raise exception 'addon_already_included'; end if;
  terms:=editorlm_private.provider_subscription_terms(payment.intent_id);
  if exists(select 1 from jsonb_array_elements(coalesce(terms->'addon_offers','[]'::jsonb)) a
      where a->>'provider_price_id'=offer_->>'provider_price_id'
        or (a->>'kind',a->>'capability_id') is not distinct from (offer_->>'kind',offer_->>'capability_id'))
    then raise exception 'addon_already_present'; end if;
  return offer_||jsonb_build_object('policy_revision',policy.revision,'quote_seconds',policy.quote_seconds);
end $$;

-- Shared admission for browsing and preparation. Neither browsing nor this
-- helper creates a reservation, sends a provider request or changes funds.
create function editorlm_private.addon_paid_purchase(p_owner uuid,p_environment text) returns uuid
language plpgsql set search_path=pg_catalog as $$
declare sub editorlm_private.payment_subscriptions; payment editorlm_private.settled_purchases; at_ timestamptz;
begin
  if not editorlm_private.active_verified_account(p_owner) then raise exception 'account_inactive'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  at_:=clock_timestamp();
  select * into sub from editorlm_private.payment_subscriptions where account_id=p_owner and environment=p_environment and state<>'ended';
  if not found or sub.state<>'active' or sub.cancel_at is not null or sub.ended_at is not null
    or sub.paid_until<=at_+interval '30 minutes' then raise exception 'addon_subscription_unavailable'; end if;
  select * into payment from editorlm_private.settled_purchases p where account_id=p_owner and environment=p_environment
    and subscription_id=sub.subscription_id and kind='base' and disposition='settled' and paid_start<=at_ and paid_end>at_
    and not exists(select 1 from editorlm_private.paid_purchase_replacements r where r.old_purchase_id=p.id)
    order by paid_start desc,id desc limit 1;
  if not found or payment.paid_end<>sub.paid_until then raise exception 'addon_period_unavailable'; end if;
  if not editorlm_private.purchase_rights_allowed(payment.id)
    or exists(select 1 from editorlm_private.refund_credit_work w join editorlm_private.settled_purchases p on p.id=w.purchase_id
      where p.account_id=p_owner and p.environment=p_environment and p.subscription_id=sub.subscription_id and w.state<>'done')
    then raise exception 'addon_subscription_changed'; end if;
  return payment.id;
end $$;

create function public.list_editorlm_addon_offers(p_after uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; paid uuid; candidate record; offer_ jsonb; rows jsonb:='[]';
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  perform 1 from public.editorlm_accounts where id=actor for update;
  paid:=editorlm_private.addon_paid_purchase(actor,env);
  for candidate in
    select s.id,s.published_revision from editorlm_private.sales_prices s
    join editorlm_private.sales_price_versions v on v.price_id=s.id and v.revision=s.published_revision
    join editorlm_private.sales_price_confirmations c on c.price_id=s.id and c.revision=s.published_revision
    join editorlm_private.purchase_policies p on p.environment=s.environment
    where s.environment=env and s.enabled and s.kind in ('capability','storage','compute') and (p_after is null or s.id>p_after)
      and (v.definition->>'terms_version',v.definition->>'privacy_version')=(p.terms_version,p.privacy_version)
      and ((v.definition->>'is_public')::boolean or exists(select 1 from editorlm_private.private_sales_offers o
        where o.account_id=actor and o.price_id=s.id and o.revision=s.published_revision and o.expires_at>clock_timestamp()))
    order by s.id
  loop
    begin
      offer_:=editorlm_private.addon_offer(actor,env,candidate.id,candidate.published_revision,paid);
    exception when raise_exception then
      if sqlerrm in ('purchase_offer_unavailable','addon_billing_cycle_unavailable','addon_cloud_required','addon_already_present','addon_already_included',
        'sales_price_plan_unavailable','sales_price_capability_unavailable','credit_rate_unavailable') then continue; end if;
      raise;
    end;
    rows:=rows||jsonb_build_array(jsonb_build_object('price_id',candidate.id,'price_revision',candidate.published_revision,
      'name',offer_->>'name','kind',offer_->>'kind','amount_minor',offer_->>'amount_minor','billing_cycle',offer_->>'billing_cycle',
      'credit_units','0','capability_id',offer_->'capability_id','machine_resource',offer_->'machine_resource','storage_gib',offer_->'storage_gib'));
    exit when jsonb_array_length(rows)=51;
  end loop;
  return rows;
end $$;

create function editorlm_private.addon_context(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; sub editorlm_private.payment_subscriptions;
  payment editorlm_private.settled_purchases; intent editorlm_private.purchase_intents; terms jsonb; at_ timestamptz;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if not editorlm_private.active_verified_account(p_owner) then raise exception 'account_inactive'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  if item.state not in ('waiting','quoted','accepted') or item.expires_at<=clock_timestamp() then raise exception 'addon_change_not_ready'; end if;
  select * into sub from editorlm_private.payment_subscriptions where environment=item.environment and subscription_id=item.subscription_id;
  select * into payment from editorlm_private.settled_purchases where id=item.paid_purchase_id;
  at_:=clock_timestamp();
  if sub.account_id is distinct from p_owner or sub.state<>'active' or sub.cancel_at is not null or sub.ended_at is not null
    or sub.lifecycle_revision<>item.subscription_revision or sub.paid_until<>payment.paid_end
    or payment.paid_start>at_ or payment.paid_end<=at_+interval '30 minutes'
    or not editorlm_private.purchase_rights_allowed(payment.id)
    or exists(select 1 from editorlm_private.paid_purchase_replacements where old_purchase_id=payment.id)
    or exists(select 1 from editorlm_private.refund_credit_work w join editorlm_private.settled_purchases p on p.id=w.purchase_id
      where p.account_id=p_owner and p.environment=item.environment and p.subscription_id=item.subscription_id and w.state<>'done')
    then raise exception 'addon_subscription_changed'; end if;
  if editorlm_private.addon_offer(p_owner,item.environment,item.price_id,item.price_revision,payment.id) is distinct from item.offer
    then raise exception 'addon_offer_changed'; end if;
  select * into intent from editorlm_private.purchase_intents where id=payment.intent_id;
  terms:=editorlm_private.provider_subscription_terms(intent.id);
  if terms is distinct from item.current_terms then raise exception 'addon_subscription_changed'; end if;
  return jsonb_build_object('id',item.id,'state',item.state,'target',editorlm_private.require_payment_environment(item.environment),
    'offer',item.offer,'calculated_at',item.created_at,'expires_at',item.expires_at,'next_billed_at',payment.paid_end,
    'old_billing_period',jsonb_build_object('starts_at',payment.paid_start,'ends_at',payment.paid_end),
    'intent',jsonb_build_object('id',intent.id,'account_id',p_owner,'environment',item.environment,'dispatch_id',intent.dispatch_id,
      'transaction_id',intent.transaction_id,'customer_id',intent.customer_id,'offer',terms->'offer',
      'addon_offers',coalesce(terms->'addon_offers','[]'::jsonb),'subscription_id',item.subscription_id,
      'anchor',terms->'provider_anchor','provider_custom_data',terms->'provider_custom_data'));
end $$;

create function editorlm_private.addon_snapshot(p_owner uuid,p_id uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'environment',p.environment,'price_id',p.price_id,'price_revision',p.price_revision,
    'created_at',p.created_at,'expires_at',p.expires_at,
    'state',case when p.state in ('waiting','quoted','accepted') and p.expires_at<=statement_timestamp() then 'expired' else p.state end,
    'offer',(p.offer-array['id','revision','current_revision','published_revision','enabled','is_published','quantity_min','quantity_max',
      'provider_confirmed','product_id','provider_price_id','policy_revision','quote_seconds'])||jsonb_build_object('quantity',1),
    'money_quote',q.projection-array['subscription_id','customer_id','added_price_id'],
    'quote_sha256',q.quote_sha256,'consent_action_id',c.action_id)
  from editorlm_private.subscription_addon_preparations p
  left join editorlm_private.subscription_addon_quotes q on q.preparation_id=p.id
  left join editorlm_private.subscription_addon_consents c on c.preparation_id=p.id
  where p.id=p_id and p.account_id=p_owner;
$$;
create function public.get_editorlm_addon_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  perform editorlm_private.require_payment_environment((select environment from editorlm_private.payment_deployment where singleton));
  return editorlm_private.addon_snapshot(actor,p_id);
end $$;

create function public.get_editorlm_current_addon_change() returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; operation uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  select id into operation from editorlm_private.subscription_addon_preparations
    where account_id=actor and environment=env
      and (state in ('dispatching','uncertain','observed') or state in ('waiting','quoted','accepted') and expires_at>clock_timestamp())
    order by created_at desc,id desc limit 1;
  return editorlm_private.addon_snapshot(actor,operation);
end $$;

create function public.prepare_editorlm_addon_change(p_price_id uuid,p_revision integer,p_action_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; item editorlm_private.subscription_addon_preparations;
  sub editorlm_private.payment_subscriptions; payment editorlm_private.settled_purchases; offer_ jsonb; terms jsonb; at_ timestamptz; paid_id uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_action_id;
  if found then
    if item.account_id<>actor then raise exception 'addon_change_not_found'; end if;
    if (item.price_id,item.price_revision,item.environment) is distinct from (p_price_id,p_revision,env)
      then raise exception 'addon_change_action_conflict'; end if;
    return editorlm_private.addon_snapshot(actor,p_action_id);
  end if;
  if p_action_id is null or p_price_id is null or (p_revision>0) is not true then raise exception 'addon_change_invalid'; end if;
  at_:=clock_timestamp();
  paid_id:=editorlm_private.addon_paid_purchase(actor,env);
  select * into payment from editorlm_private.settled_purchases where id=paid_id;
  select * into sub from editorlm_private.payment_subscriptions where environment=env and subscription_id=payment.subscription_id;
  offer_:=editorlm_private.addon_offer(actor,env,p_price_id,p_revision,payment.id);
  terms:=editorlm_private.provider_subscription_terms(payment.intent_id);
  update editorlm_private.subscription_addon_preparations set state='expired' where account_id=actor
    and state in ('waiting','quoted','accepted') and expires_at<=at_;
  insert into editorlm_private.subscription_addon_preparations(id,account_id,environment,subscription_id,subscription_revision,
    paid_purchase_id,price_id,price_revision,offer,current_terms,created_at,expires_at)
    values(p_action_id,actor,env,sub.subscription_id,sub.lifecycle_revision,payment.id,p_price_id,p_revision,offer_,terms,at_,
      least(payment.paid_end-interval '30 minutes',at_+make_interval(secs=>(offer_->>'quote_seconds')::integer)));
  perform editorlm_private.addon_context(actor,p_action_id);
  return editorlm_private.addon_snapshot(actor,p_action_id);
end $$;

create function editorlm_private.record_addon_quote(p_owner uuid,p_id uuid,p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare context jsonb; item editorlm_private.subscription_addon_preparations; prior editorlm_private.subscription_addon_quotes;
  k text; full_ bigint; charge_ bigint; credit_ bigint; recurring_ numeric; effective_ timestamptz; start_ timestamptz; end_ timestamptz;
  duration_ numeric; remaining_ numeric; tolerance_ numeric; hash_ text;
begin
  context:=editorlm_private.addon_context(p_owner,p_id);
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id;
  if (jsonb_typeof(p_projection)='object' and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'addon_preview_invalid'; end if;
  if (select array_agg(key order by key) from jsonb_object_keys(p_projection) key) is distinct from
    array['added_price_id','charge_minor','currency','customer_id','due_now_minor','effective_at','existing_credit_applied_minor',
      'next_due_minor','next_period_end','paid_end','recurring_amount_minor','subscription_id']
    then raise exception 'addon_preview_invalid'; end if;
  foreach k in array array['charge_minor','due_now_minor','existing_credit_applied_minor','next_due_minor','recurring_amount_minor'] loop
    if (jsonb_typeof(p_projection->k)='string' and p_projection->>k ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'addon_preview_invalid'; end if;
  end loop;
  foreach k in array array['effective_at','paid_end','next_period_end'] loop
    if jsonb_typeof(p_projection->k) is distinct from 'string' or not isfinite((p_projection->>k)::timestamptz)
      then raise exception 'addon_preview_invalid'; end if;
  end loop;
  effective_:=(p_projection->>'effective_at')::timestamptz;
  start_:=(context#>>'{old_billing_period,starts_at}')::timestamptz;
  end_:=(context#>>'{old_billing_period,ends_at}')::timestamptz;
  full_:=(item.offer->>'amount_minor')::bigint;
  charge_:=(p_projection->>'charge_minor')::bigint; credit_:=(p_projection->>'existing_credit_applied_minor')::bigint;
  select full_+(context#>>'{intent,offer,amount_minor}')::numeric+coalesce(sum((a->>'amount_minor')::numeric),0)
    into recurring_ from jsonb_array_elements(context#>'{intent,addon_offers}') a;
  duration_:=extract(epoch from end_-start_)*1000000;
  remaining_:=extract(epoch from end_-effective_)*1000000;
  tolerance_:=ceil(full_::numeric*60000000/duration_)+1;
  if (p_projection->>'subscription_id',p_projection->>'customer_id',p_projection->>'added_price_id',p_projection->>'currency')
      is distinct from (item.subscription_id,context#>>'{intent,customer_id}',item.offer->>'provider_price_id','USD')
    or effective_<item.created_at or effective_>=least(item.created_at+interval '60 seconds',item.expires_at)
    or (p_projection->>'paid_end')::timestamptz is distinct from end_
    or (p_projection->>'next_period_end')::timestamptz is distinct from editorlm_private.credit_month_boundary(end_,
      case item.offer->>'billing_cycle' when 'year' then 12 else 1 end)
    or charge_>full_ or abs(charge_-floor(full_::numeric*remaining_/duration_))>tolerance_
    or credit_>charge_ or (p_projection->>'due_now_minor')::bigint<>charge_-credit_
    or (p_projection->>'recurring_amount_minor')::numeric<>recurring_
    or (p_projection->>'next_due_minor')::numeric>recurring_
    then raise exception 'addon_preview_mismatch'; end if;
  select * into prior from editorlm_private.subscription_addon_quotes where preparation_id=p_id;
  if found then
    if prior.projection<>p_projection then raise exception 'addon_preview_conflict'; end if;
    return to_jsonb(prior);
  end if;
  if item.state<>'waiting' then raise exception 'addon_change_not_ready'; end if;
  hash_:=encode(sha256(convert_to(jsonb_build_array(p_owner,p_id,item.paid_purchase_id,item.subscription_revision,
    item.current_terms,item.offer,p_projection)::text,'UTF8')),'hex');
  insert into editorlm_private.subscription_addon_quotes(preparation_id,projection,evidence_sha256,quote_sha256)
    values(p_id,p_projection,p_evidence,hash_) returning * into prior;
  update editorlm_private.subscription_addon_preparations set state='quoted' where id=p_id;
  return to_jsonb(prior);
end $$;

create function public.accept_editorlm_addon_change(p_id uuid,p_action_id uuid,p_quote_sha256 text,p_terms_version text,p_privacy_version text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; item editorlm_private.subscription_addon_preparations; quote editorlm_private.subscription_addon_quotes;
  prior editorlm_private.subscription_addon_consents;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=actor;
  if not found then raise exception 'addon_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if p_action_id is null or (p_quote_sha256 ~ '^[a-f0-9]{64}$') is not true then raise exception 'addon_consent_invalid'; end if;
  select * into prior from editorlm_private.subscription_addon_consents where preparation_id=p_id;
  if found then
    if (prior.account_id,prior.action_id,prior.quote_sha256,prior.terms_version,prior.privacy_version) is distinct from
      (actor,p_action_id,p_quote_sha256,p_terms_version,p_privacy_version) then raise exception 'addon_consent_conflict'; end if;
    return editorlm_private.addon_snapshot(actor,p_id);
  end if;
  perform editorlm_private.addon_context(actor,p_id);
  select * into quote from editorlm_private.subscription_addon_quotes where preparation_id=p_id;
  if not found or item.state<>'quoted' or quote.quote_sha256<>p_quote_sha256
    or (item.offer->>'terms_version',item.offer->>'privacy_version') is distinct from (p_terms_version,p_privacy_version)
    then raise exception 'addon_consent_invalid'; end if;
  insert into editorlm_private.subscription_addon_consents(preparation_id,account_id,action_id,quote_sha256,terms_version,privacy_version)
    values(p_id,actor,p_action_id,p_quote_sha256,p_terms_version,p_privacy_version);
  update editorlm_private.subscription_addon_preparations set state='accepted' where id=p_id;
  return editorlm_private.addon_snapshot(actor,p_id);
end $$;

create function public.cancel_editorlm_addon_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; item editorlm_private.subscription_addon_preparations;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=actor;
  if not found then raise exception 'addon_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if item.state in ('waiting','quoted','accepted') then
    update editorlm_private.subscription_addon_preparations set state='cancelled' where id=p_id;
  elsif item.state not in ('cancelled','expired') then raise exception 'addon_change_already_sent'; end if;
  return editorlm_private.addon_snapshot(actor,p_id);
end $$;

create function editorlm_web.addon_change(p_target jsonb,p_owner uuid,p_id uuid,p_action text,p_data jsonb) returns jsonb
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
  end if;
  raise exception 'addon_change_invalid';
end $$;

revoke all on function editorlm_private.guard_addon_preparation(),editorlm_private.guard_addon_change_exclusion(),
  editorlm_private.addon_offer(uuid,text,uuid,integer,uuid),editorlm_private.addon_context(uuid,uuid),editorlm_private.addon_snapshot(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.get_editorlm_addon_change(uuid),public.prepare_editorlm_addon_change(uuid,integer,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_editorlm_addon_change(uuid),public.prepare_editorlm_addon_change(uuid,integer,uuid) to authenticated;
revoke all on function editorlm_private.record_addon_quote(uuid,uuid,jsonb,text),
  public.accept_editorlm_addon_change(uuid,uuid,text,text,text),public.cancel_editorlm_addon_change(uuid),
  editorlm_web.addon_change(jsonb,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.accept_editorlm_addon_change(uuid,uuid,text,text,text),public.cancel_editorlm_addon_change(uuid) to authenticated;
grant execute on function editorlm_web.addon_change(jsonb,uuid,uuid,text,jsonb) to editorlm_account_web;
revoke all on function editorlm_private.addon_paid_purchase(uuid,text),public.list_editorlm_addon_offers(uuid),
  public.get_editorlm_current_addon_change()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.list_editorlm_addon_offers(uuid),public.get_editorlm_current_addon_change() to authenticated;

-- These internal authorities deliberately have no runtime grant. The account
-- service still only records consent; paid reconciliation must be connected
-- before a website path is permitted to call authorize or send.
create table editorlm_private.subscription_addon_sends (
  preparation_id uuid primary key references editorlm_private.subscription_addon_consents(preparation_id),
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
create table editorlm_private.subscription_addon_send_results (
  dispatch_id uuid primary key references editorlm_private.subscription_addon_sends(dispatch_id),
  worker_id uuid not null,
  outcome text not null check(outcome in ('unknown','rejected','observed','not_sent')),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
revoke all on editorlm_private.subscription_addon_sends,editorlm_private.subscription_addon_send_results
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_send_immutable before update or delete or truncate on editorlm_private.subscription_addon_sends
  for each statement execute function editorlm_private.guard_payment_event();
create trigger addon_send_result_immutable before update or delete or truncate on editorlm_private.subscription_addon_send_results
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.authorize_addon_send(p_owner uuid,p_id uuid,p_worker uuid,p_dispatch uuid,
  p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; prior editorlm_private.subscription_addon_sends;
  quote editorlm_private.subscription_addon_quotes; consent editorlm_private.subscription_addon_consents;
  pending jsonb; body jsonb; items jsonb; sampled timestamptz; effective timestamptz; deadline timestamptz;
begin
  if (p_worker is not null and p_dispatch is not null and jsonb_typeof(p_projection)='object'
    and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'addon_send_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  select * into prior from editorlm_private.subscription_addon_sends where preparation_id=p_id;
  if found then return jsonb_build_object('should_send',false,'state',item.state,'dispatch_id',prior.dispatch_id); end if;
  pending:=editorlm_private.addon_context(p_owner,p_id);
  if pending->>'state' is distinct from 'accepted' then raise exception 'addon_consent_required'; end if;
  select * into quote from editorlm_private.subscription_addon_quotes where preparation_id=p_id;
  select * into consent from editorlm_private.subscription_addon_consents where preparation_id=p_id;
  if consent.account_id is distinct from p_owner or consent.quote_sha256 is distinct from quote.quote_sha256
    or quote.quote_sha256 is null then raise exception 'addon_consent_invalid'; end if;
  if (p_projection-'effective_at') is distinct from (quote.projection-'effective_at')
    or jsonb_typeof(p_projection->'effective_at') is distinct from 'string'
    or (p_projection->>'effective_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
    then raise exception 'addon_preview_changed'; end if;
  begin effective:=(p_projection->>'effective_at')::timestamptz;
  exception when others then raise exception 'addon_send_invalid'; end;
  sampled:=clock_timestamp();
  if not isfinite(effective) or effective<sampled-interval '60 seconds' or effective>sampled
    or effective<(quote.projection->>'effective_at')::timestamptz or item.expires_at<=sampled
    then raise exception 'addon_preview_stale'; end if;
  deadline:=least(item.expires_at,sampled+interval '30 seconds');
  select jsonb_agg(jsonb_build_object('price_id',value->>'provider_price_id','quantity',1) order by ordinality)
    into items from jsonb_array_elements(jsonb_build_array(pending#>'{intent,offer}')
      ||coalesce(pending#>'{intent,addon_offers}','[]'::jsonb)||jsonb_build_array(item.offer)) with ordinality;
  body:=jsonb_build_object('items',items,'proration_billing_mode','prorated_immediately','on_payment_failure','prevent_change',
    'custom_data',jsonb_build_object('editorlm_account_id',p_owner,'editorlm_environment',item.environment,
      'editorlm_project_ref',pending#>>'{target,project_ref}','editorlm_intent_id',pending#>>'{intent,id}',
      'editorlm_dispatch_id',pending#>>'{intent,dispatch_id}','editorlm_addon_id',p_id,
      'editorlm_addon_dispatch_id',p_dispatch,'editorlm_addon_quote_sha256',quote.quote_sha256));
  insert into editorlm_private.subscription_addon_sends(preparation_id,dispatch_id,worker_id,quote_sha256,
    preview_evidence_sha256,preview_projection,context,request,request_sha256,authorized_at,send_before)
    values(p_id,p_dispatch,p_worker,quote.quote_sha256,p_evidence,p_projection,pending,body,
      encode(sha256(convert_to(body::text,'UTF8')),'hex'),sampled,deadline) returning * into prior;
  update editorlm_private.subscription_addon_preparations set state='dispatching' where id=p_id;
  return to_jsonb(prior)||jsonb_build_object('should_send',true,'state','dispatching',
    'valid_for_seconds',greatest(0,floor(extract(epoch from deadline-clock_timestamp()))::integer));
end $$;

create function editorlm_private.record_addon_send(p_owner uuid,p_id uuid,p_worker uuid,p_dispatch uuid,
  p_outcome text,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; permit editorlm_private.subscription_addon_sends;
  prior editorlm_private.subscription_addon_send_results;
begin
  if (p_outcome in ('unknown','rejected','observed','not_sent') and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'addon_send_result_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  select * into permit from editorlm_private.subscription_addon_sends where preparation_id=p_id;
  if not found or (permit.worker_id,permit.dispatch_id) is distinct from (p_worker,p_dispatch)
    then raise exception 'addon_send_not_authorized'; end if;
  select * into prior from editorlm_private.subscription_addon_send_results where dispatch_id=p_dispatch;
  if found then
    if (prior.worker_id,prior.outcome,prior.evidence_sha256) is distinct from (p_worker,p_outcome,p_evidence)
      then raise exception 'addon_send_result_conflict'; end if;
    return to_jsonb(prior);
  end if;
  if item.state<>'dispatching' then raise exception 'addon_send_result_conflict'; end if;
  insert into editorlm_private.subscription_addon_send_results(dispatch_id,worker_id,outcome,evidence_sha256)
    values(p_dispatch,p_worker,p_outcome,p_evidence) returning * into prior;
  update editorlm_private.subscription_addon_preparations set state=case p_outcome
    when 'unknown' then 'uncertain' when 'observed' then 'observed' else 'rejected' end where id=p_id;
  return to_jsonb(prior);
end $$;

create function editorlm_private.addon_send_context(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; permit editorlm_private.subscription_addon_sends;
  observation editorlm_private.subscription_addon_send_results;
begin
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  select * into permit from editorlm_private.subscription_addon_sends where preparation_id=p_id;
  if not found then return jsonb_build_object('state',item.state,'should_send',false); end if;
  select * into observation from editorlm_private.subscription_addon_send_results where dispatch_id=permit.dispatch_id;
  return to_jsonb(permit)||jsonb_build_object('state',item.state,'should_send',false,'result',to_jsonb(observation));
end $$;
revoke all on function editorlm_private.authorize_addon_send(uuid,uuid,uuid,uuid,jsonb,text),
  editorlm_private.record_addon_send(uuid,uuid,uuid,uuid,text,text),editorlm_private.addon_send_context(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
