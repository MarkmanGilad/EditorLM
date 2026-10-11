-- Fresh installation only. Deferred changes preserve the current paid rights.
-- Preparation/preview/consent are evidence, not provider dispatch or renewal.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'renewal_changes_require_fresh_installation'; end if;
end $$;

create table editorlm_private.renewal_change_preparations (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id),
  environment text not null,
  subscription_id text not null,
  subscription_revision bigint not null,
  paid_purchase_id uuid not null references editorlm_private.settled_purchases(id),
  price_id uuid not null,
  price_revision integer not null,
  policy_revision integer not null,
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  consent_terms jsonb check(consent_terms is null or (jsonb_typeof(consent_terms)='object'
    and consent_terms-array['terms_version','privacy_version']='{}'::jsonb
    and (consent_terms->>'terms_version' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') is true
    and (consent_terms->>'privacy_version' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') is true)),
  created_at timestamptz not null check(isfinite(created_at)),
  expires_at timestamptz not null check(isfinite(expires_at) and expires_at>created_at),
  effective_at timestamptz not null check(isfinite(effective_at) and effective_at>=expires_at+interval '30 minutes'),
  state text not null default 'waiting' check(state in ('waiting','quoted','accepted','cancelled','expired',
    'dispatching','uncertain','observed','rejected','scheduled','applied')),
  foreign key(environment,subscription_id,account_id)
    references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  foreign key(price_id,price_revision) references editorlm_private.sales_price_confirmations(price_id,revision)
);
create unique index one_renewal_change_preparation on editorlm_private.renewal_change_preparations(environment,subscription_id)
  where state in ('waiting','quoted','accepted','dispatching','uncertain','observed','scheduled');
create table editorlm_private.renewal_change_offers (
  preparation_id uuid primary key references editorlm_private.renewal_change_preparations(id),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  quote_sha256 text not null check(quote_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
create table editorlm_private.renewal_change_consents (
  preparation_id uuid primary key references editorlm_private.renewal_change_offers(preparation_id),
  account_id uuid not null references public.editorlm_accounts(id),
  action_id uuid not null,
  quote_sha256 text not null,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default clock_timestamp(),
  unique(account_id,action_id)
);
revoke all on editorlm_private.renewal_change_preparations,editorlm_private.renewal_change_offers,
  editorlm_private.renewal_change_consents
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create function editorlm_private.guard_renewal_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'state') is distinct from (to_jsonb(old)-'state')
    or (new.state<>old.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('cancelled','expired','dispatching'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected'))
      or (old.state in ('dispatching','uncertain','observed') and new.state='scheduled')
      or (old.state='scheduled' and new.state='applied')))
    then raise exception 'renewal_preparation_immutable'; end if;
  return new;
end $$;
create trigger renewal_preparation_immutable before update or delete on editorlm_private.renewal_change_preparations
  for each row execute function editorlm_private.guard_renewal_preparation();
create trigger renewal_preparation_no_truncate before truncate on editorlm_private.renewal_change_preparations
  for each statement execute function editorlm_private.guard_payment_event();
create trigger renewal_offer_immutable before update or delete or truncate on editorlm_private.renewal_change_offers
  for each statement execute function editorlm_private.guard_payment_event();
create trigger renewal_consent_immutable before update or delete or truncate on editorlm_private.renewal_change_consents
  for each statement execute function editorlm_private.guard_payment_event();

-- Both directions use the same account lock. A waiting downgrade cannot race
-- a new immediate upgrade, and a dispatched upgrade never expires this gate.
create function editorlm_private.guard_subscription_change_exclusion() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  perform 1 from public.editorlm_accounts where id=new.account_id for update;
  if tg_table_name='subscription_upgrade_preparations' then
    if exists(select 1 from editorlm_private.renewal_change_preparations where account_id=new.account_id
      and environment=new.environment and subscription_id=new.subscription_id
      and (state in ('dispatching','uncertain','observed','scheduled') or
        state in ('waiting','quoted','accepted') and expires_at>clock_timestamp()))
      then raise exception 'subscription_change_already_pending'; end if;
  else
    if exists(select 1 from editorlm_private.subscription_upgrade_preparations where account_id=new.account_id
      and environment=new.environment and subscription_id=new.subscription_id
      and (state in ('dispatching','uncertain','observed') or
        state in ('waiting','quoted','accepted') and expires_at>clock_timestamp()))
      then raise exception 'subscription_change_already_pending'; end if;
  end if;
  return new;
end $$;
create trigger upgrade_renewal_exclusion before insert on editorlm_private.subscription_upgrade_preparations
  for each row execute function editorlm_private.guard_subscription_change_exclusion();
create trigger renewal_upgrade_exclusion before insert on editorlm_private.renewal_change_preparations
  for each row execute function editorlm_private.guard_subscription_change_exclusion();

create function editorlm_private.renewal_preparation_offer(p_item editorlm_private.renewal_change_preparations) returns jsonb
language sql set search_path=pg_catalog as $$
  select editorlm_private.upgrade_offer(p_item.account_id,p_item.environment,p_item.price_id,p_item.price_revision);
$$;

create function editorlm_private.renewal_change_context(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.renewal_change_preparations; sub editorlm_private.payment_subscriptions;
  payment editorlm_private.settled_purchases; intent editorlm_private.purchase_intents; current_offer jsonb; terms jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'renewal_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if not editorlm_private.active_verified_account(p_owner) then raise exception 'account_inactive'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  if item.state not in ('waiting','quoted','accepted') or item.expires_at<=clock_timestamp()
    then raise exception 'renewal_change_not_ready'; end if;
  select * into sub from editorlm_private.payment_subscriptions where environment=item.environment and subscription_id=item.subscription_id;
  select * into payment from editorlm_private.settled_purchases where id=item.paid_purchase_id;
  if sub.account_id is distinct from p_owner or sub.state<>'active' or sub.cancel_at is not null or sub.ended_at is not null
    or sub.lifecycle_revision<>item.subscription_revision or sub.paid_until<>item.effective_at
    or payment.paid_end<>item.effective_at or not editorlm_private.purchase_rights_allowed(payment.id)
    or exists(select 1 from editorlm_private.paid_purchase_replacements where old_purchase_id=payment.id)
    or exists(select 1 from editorlm_private.refund_credit_work w join editorlm_private.settled_purchases p on p.id=w.purchase_id
      where p.account_id=p_owner and p.environment=item.environment and p.subscription_id=item.subscription_id and w.state<>'done')
    then raise exception 'renewal_change_subscription_changed'; end if;
  current_offer:=editorlm_private.renewal_preparation_offer(item);
  if current_offer is distinct from item.offer then raise exception 'renewal_change_offer_changed'; end if;
  select * into intent from editorlm_private.purchase_intents where id=payment.intent_id;
  terms:=editorlm_private.subscription_terms(intent.id,clock_timestamp());
  return jsonb_build_object('id',item.id,'state',item.state,'target',editorlm_private.require_payment_environment(item.environment),
    'offer',item.offer,'calculated_at',item.created_at,'expires_at',item.expires_at,'next_billed_at',item.effective_at,
    'old_billing_period',jsonb_build_object('starts_at',payment.paid_start,'ends_at',payment.paid_end),
    'intent',jsonb_build_object('id',intent.id,'account_id',intent.account_id,'environment',intent.environment,
      'dispatch_id',intent.dispatch_id,'transaction_id',intent.transaction_id,'customer_id',intent.customer_id,
      'offer',payment.offer,'subscription_id',payment.subscription_id,'anchor',terms->'provider_anchor',
      'provider_custom_data',terms->'provider_custom_data'));
end $$;

create function editorlm_private.renewal_change_snapshot(p_owner uuid,p_id uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'environment',p.environment,'price_id',p.price_id,'price_revision',p.price_revision,
    'policy_revision',p.policy_revision,'created_at',p.created_at,'expires_at',p.expires_at,'effective_at',p.effective_at,
    'state',case when p.state in ('waiting','quoted','accepted') and p.expires_at<=statement_timestamp() then 'expired' else p.state end,
    'offer',(p.offer-array['id','revision','current_revision','published_revision','enabled','is_published',
      'quantity_min','quantity_max','provider_confirmed','product_id','provider_price_id','policy_revision','quote_seconds'])
      ||jsonb_build_object('quantity',1),
    'money_quote',o.projection-array['subscription_id','customer_id','old_price_id','new_price_id'],
    'quote_sha256',o.quote_sha256,'consent_action_id',c.action_id,
    'consent_terms',coalesce(p.consent_terms,jsonb_build_object('terms_version',p.offer->>'terms_version','privacy_version',p.offer->>'privacy_version')))
  from editorlm_private.renewal_change_preparations p
  left join editorlm_private.renewal_change_offers o on o.preparation_id=p.id
  left join editorlm_private.renewal_change_consents c on c.preparation_id=p.id
  where p.id=p_id and p.account_id=p_owner;
$$;

create function public.get_editorlm_renewal_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  perform editorlm_private.require_payment_environment((select environment from editorlm_private.payment_deployment where singleton));
  return editorlm_private.renewal_change_snapshot(actor,p_id);
end $$;

create function public.get_editorlm_current_renewal_change() returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; selected uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  select id into selected from editorlm_private.renewal_change_preparations
    where account_id=actor and environment=env
    order by (state in ('dispatching','uncertain','observed','scheduled') or
      state in ('waiting','quoted','accepted') and expires_at>clock_timestamp()) desc,created_at desc,id desc limit 1;
  return editorlm_private.renewal_change_snapshot(actor,selected);
end $$;
revoke all on function public.get_editorlm_current_renewal_change()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_editorlm_current_renewal_change() to authenticated;

create function public.prepare_editorlm_renewal_change(p_price_id uuid,p_revision integer,p_action_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; item editorlm_private.renewal_change_preparations; sub editorlm_private.payment_subscriptions;
  payment editorlm_private.settled_purchases; offer jsonb; at_ timestamptz; expiry timestamptz;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_action_id;
  if found then
    if item.account_id<>actor then raise exception 'renewal_change_not_found'; end if;
    if (item.price_id,item.price_revision,item.environment) is distinct from (p_price_id,p_revision,env)
      then raise exception 'renewal_change_action_conflict'; end if;
    return editorlm_private.renewal_change_snapshot(actor,p_action_id);
  end if;
  if p_action_id is null or p_price_id is null or (p_revision>0) is not true then raise exception 'renewal_change_invalid'; end if;
  if not editorlm_private.active_verified_account(actor) then raise exception 'account_inactive'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  at_:=clock_timestamp();
  select * into sub from editorlm_private.payment_subscriptions where account_id=actor and environment=env and state<>'ended';
  if not found or sub.state<>'active' or sub.cancel_at is not null or sub.ended_at is not null
    or sub.paid_until<=at_+interval '30 minutes' then raise exception 'renewal_change_subscription_unavailable'; end if;
  select * into payment from editorlm_private.settled_purchases p where account_id=actor and environment=env
    and subscription_id=sub.subscription_id and kind='base' and disposition='settled' and paid_start<=at_ and paid_end>at_
    and not exists(select 1 from editorlm_private.paid_purchase_replacements r where r.old_purchase_id=p.id)
    order by paid_start desc,id desc limit 1;
  if not found or payment.paid_end<>sub.paid_until then raise exception 'renewal_change_period_unavailable'; end if;
  offer:=editorlm_private.upgrade_offer(actor,env,p_price_id,p_revision);
  -- Allocation decrease or a cheaper cadence-normalized offer follows the
  -- deferred path. Exact integer products avoid rounding annual/monthly USD.
  if (sub.base_price_id,sub.base_revision)=(p_price_id,p_revision)
    or not ((offer->>'credit_units')::bigint<(payment.offer->>'credit_units')::bigint
      or (offer->>'amount_minor')::numeric * case payment.offer->>'billing_cycle' when 'year' then 12 else 1 end
        <(payment.offer->>'amount_minor')::numeric * case offer->>'billing_cycle' when 'year' then 12 else 1 end)
    then raise exception 'renewal_change_requires_downgrade'; end if;
  update editorlm_private.renewal_change_preparations set state='expired' where account_id=actor
    and state in ('waiting','quoted','accepted') and expires_at<=at_;
  if exists(select 1 from editorlm_private.renewal_change_preparations where account_id=actor and environment=env
    and subscription_id=sub.subscription_id and state in ('waiting','quoted','accepted','dispatching','uncertain','observed','scheduled'))
    then raise exception 'subscription_change_already_pending'; end if;
  expiry:=least(sub.paid_until-interval '30 minutes',at_+make_interval(secs=>(offer->>'quote_seconds')::integer));
  insert into editorlm_private.renewal_change_preparations(id,account_id,environment,subscription_id,subscription_revision,
    paid_purchase_id,price_id,price_revision,policy_revision,offer,created_at,expires_at,effective_at)
    values(p_action_id,actor,env,sub.subscription_id,sub.lifecycle_revision,payment.id,p_price_id,p_revision,
      (offer->>'policy_revision')::integer,offer,at_,expiry,payment.paid_end);
  perform editorlm_private.renewal_change_context(actor,p_action_id);
  return editorlm_private.renewal_change_snapshot(actor,p_action_id);
end $$;

create function editorlm_private.record_renewal_change_offer(p_owner uuid,p_id uuid,p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare context jsonb; item editorlm_private.renewal_change_preparations; prior editorlm_private.renewal_change_offers;
  k text; price bigint; credit bigint; hash text;
begin
  context:=editorlm_private.renewal_change_context(p_owner,p_id);
  select * into item from editorlm_private.renewal_change_preparations where id=p_id;
  if (jsonb_typeof(p_projection)='object' and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'renewal_change_preview_invalid'; end if;
  if (select array_agg(key order by key) from jsonb_object_keys(p_projection) key) is distinct from
    array['credit_now_minor','currency','customer_id','due_now_minor','effective_at','existing_credit_applied_minor',
      'new_price_id','next_due_minor','next_period_end','old_price_id','recurring_amount_minor','subscription_id']
    then raise exception 'renewal_change_preview_invalid'; end if;
  foreach k in array array['credit_now_minor','due_now_minor','existing_credit_applied_minor','next_due_minor','recurring_amount_minor'] loop
    if (jsonb_typeof(p_projection->k)='string' and p_projection->>k ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'renewal_change_preview_invalid'; end if;
  end loop;
  price:=(item.offer->>'amount_minor')::bigint; credit:=(p_projection->>'existing_credit_applied_minor')::bigint;
  if (p_projection->>'subscription_id',p_projection->>'customer_id',p_projection->>'old_price_id',p_projection->>'new_price_id',
      p_projection->>'currency',p_projection->>'due_now_minor',p_projection->>'credit_now_minor') is distinct from
    (item.subscription_id,context#>>'{intent,customer_id}',context#>>'{intent,offer,provider_price_id}',
      item.offer->>'provider_price_id','USD','0','0')
    or (p_projection->>'recurring_amount_minor')::bigint<>price or credit>price
    or (p_projection->>'next_due_minor')::bigint<>price-credit
    or (p_projection->>'effective_at')::timestamptz is distinct from item.effective_at
    or (p_projection->>'next_period_end')::timestamptz is distinct from editorlm_private.credit_month_boundary(item.effective_at,
      case item.offer->>'billing_cycle' when 'year' then 12 else 1 end)
    then raise exception 'renewal_change_preview_mismatch'; end if;
  select * into prior from editorlm_private.renewal_change_offers where preparation_id=p_id;
  if found then
    if prior.projection<>p_projection then raise exception 'renewal_change_preview_conflict'; end if;
    return to_jsonb(prior);
  end if;
  if item.state<>'waiting' then raise exception 'renewal_change_not_ready'; end if;
  hash:=encode(sha256(convert_to(jsonb_build_array(p_owner,p_id,item.paid_purchase_id,item.subscription_revision,
    item.offer,item.consent_terms,item.effective_at,p_projection)::text,'UTF8')),'hex');
  insert into editorlm_private.renewal_change_offers(preparation_id,projection,evidence_sha256,quote_sha256)
    values(p_id,p_projection,p_evidence,hash) returning * into prior;
  update editorlm_private.renewal_change_preparations set state='quoted' where id=p_id;
  return to_jsonb(prior);
end $$;

create function public.accept_editorlm_renewal_change(p_id uuid,p_action_id uuid,p_quote_sha256 text,p_terms_version text,p_privacy_version text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; item editorlm_private.renewal_change_preparations; offer editorlm_private.renewal_change_offers;
  prior editorlm_private.renewal_change_consents;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=actor;
  if not found then raise exception 'renewal_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if p_action_id is null or (p_quote_sha256 ~ '^[a-f0-9]{64}$') is not true then raise exception 'renewal_change_consent_invalid'; end if;
  select * into prior from editorlm_private.renewal_change_consents where preparation_id=p_id;
  if found then
    if (prior.account_id,prior.action_id,prior.quote_sha256,prior.terms_version,prior.privacy_version) is distinct from
      (actor,p_action_id,p_quote_sha256,p_terms_version,p_privacy_version) then raise exception 'renewal_change_consent_conflict'; end if;
    return editorlm_private.renewal_change_snapshot(actor,p_id);
  end if;
  perform editorlm_private.renewal_change_context(actor,p_id);
  select * into offer from editorlm_private.renewal_change_offers where preparation_id=p_id;
  if not found or item.state<>'quoted' or offer.quote_sha256<>p_quote_sha256
    or (coalesce(item.consent_terms->>'terms_version',item.offer->>'terms_version'),
        coalesce(item.consent_terms->>'privacy_version',item.offer->>'privacy_version')) is distinct from (p_terms_version,p_privacy_version)
    then raise exception 'renewal_change_consent_invalid'; end if;
  insert into editorlm_private.renewal_change_consents(preparation_id,account_id,action_id,quote_sha256,terms_version,privacy_version)
    values(p_id,actor,p_action_id,p_quote_sha256,p_terms_version,p_privacy_version);
  update editorlm_private.renewal_change_preparations set state='accepted' where id=p_id;
  return editorlm_private.renewal_change_snapshot(actor,p_id);
end $$;

create function public.cancel_editorlm_renewal_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; item editorlm_private.renewal_change_preparations;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=actor;
  if not found then raise exception 'renewal_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if item.state in ('waiting','quoted','accepted') then
    update editorlm_private.renewal_change_preparations set state='cancelled' where id=p_id;
  elsif item.state not in ('cancelled','expired','rejected') then
    raise exception 'renewal_change_already_sent';
  end if;
  return editorlm_private.renewal_change_snapshot(actor,p_id);
end $$;

create function editorlm_web.renewal_change(p_target jsonb,p_owner uuid,p_id uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare binding jsonb; keys_ text[];
begin
  binding:=editorlm_private.require_payment_environment(p_target->>'environment');
  if p_target is distinct from binding then raise exception 'purchase_environment_mismatch'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=p_owner and a.auth_user_id=p_owner and u.email_confirmed_at is not null and a.status<>'deleted' for update of a;
  if not found then raise exception 'request_not_allowed'; end if;
  if not exists(select 1 from editorlm_private.renewal_change_preparations where id=p_id
    and account_id=p_owner and environment=p_target->>'environment') then raise exception 'renewal_change_not_found'; end if;
  if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'renewal_change_invalid'; end if;
  select coalesce(array_agg(key order by key),array[]::text[]) into keys_ from jsonb_object_keys(p_data) key;
  if p_action='context' and p_data='{}'::jsonb then return editorlm_private.renewal_change_context(p_owner,p_id);
  elsif p_action='offer' and keys_=array['evidence_sha256','projection'] then
    return editorlm_private.record_renewal_change_offer(p_owner,p_id,p_data->'projection',p_data->>'evidence_sha256');
  elsif p_action='authorize' and keys_=array['dispatch_id','evidence_sha256','projection','worker_id'] then
    return editorlm_private.authorize_renewal_change(p_owner,p_id,(p_data->>'worker_id')::uuid,
      (p_data->>'dispatch_id')::uuid,p_data->'projection',p_data->>'evidence_sha256');
  elsif p_action='record' and keys_=array['dispatch_id','evidence_sha256','outcome','worker_id'] then
    return editorlm_private.record_renewal_change_send(p_owner,p_id,(p_data->>'worker_id')::uuid,
      (p_data->>'dispatch_id')::uuid,p_data->>'outcome',p_data->>'evidence_sha256');
  end if;
  raise exception 'renewal_change_invalid';
end $$;
revoke all on function editorlm_private.guard_renewal_preparation(),editorlm_private.guard_subscription_change_exclusion(),
  editorlm_private.renewal_preparation_offer(editorlm_private.renewal_change_preparations),
  editorlm_private.renewal_change_context(uuid,uuid),editorlm_private.renewal_change_snapshot(uuid,uuid),
  editorlm_private.record_renewal_change_offer(uuid,uuid,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.get_editorlm_renewal_change(uuid),public.prepare_editorlm_renewal_change(uuid,integer,uuid),
  public.accept_editorlm_renewal_change(uuid,uuid,text,text,text),public.cancel_editorlm_renewal_change(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_editorlm_renewal_change(uuid),public.prepare_editorlm_renewal_change(uuid,integer,uuid),
  public.accept_editorlm_renewal_change(uuid,uuid,text,text,text),public.cancel_editorlm_renewal_change(uuid) to authenticated;
revoke all on function editorlm_web.renewal_change(jsonb,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.renewal_change(jsonb,uuid,uuid,text,jsonb) to editorlm_account_web;

create table editorlm_private.renewal_change_sends (
  preparation_id uuid primary key references editorlm_private.renewal_change_consents(preparation_id),
  dispatch_id uuid not null unique,
  worker_id uuid not null,
  quote_sha256 text not null check(quote_sha256 ~ '^[a-f0-9]{64}$'),
  preview_evidence_sha256 text not null check(preview_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  context jsonb not null check(jsonb_typeof(context)='object'),
  request jsonb not null check(jsonb_typeof(request)='object'),
  authorized_at timestamptz not null check(isfinite(authorized_at)),
  send_before timestamptz not null check(isfinite(send_before) and send_before>authorized_at)
);
create table editorlm_private.renewal_change_send_results (
  dispatch_id uuid primary key references editorlm_private.renewal_change_sends(dispatch_id),
  worker_id uuid not null,
  outcome text not null check(outcome in ('observed','unknown','rejected','not_sent')),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
create table editorlm_private.renewal_change_confirmations (
  preparation_id uuid primary key references editorlm_private.renewal_change_sends(preparation_id),
  environment text not null, event_id text not null, lease_token uuid not null, worker_id uuid not null,
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  confirmed_at timestamptz not null default clock_timestamp(),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id)
);
revoke all on editorlm_private.renewal_change_sends,editorlm_private.renewal_change_send_results,
  editorlm_private.renewal_change_confirmations
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger renewal_send_immutable before update or delete or truncate on editorlm_private.renewal_change_sends
  for each statement execute function editorlm_private.guard_payment_event();
create trigger renewal_result_immutable before update or delete or truncate on editorlm_private.renewal_change_send_results
  for each statement execute function editorlm_private.guard_payment_event();
create trigger renewal_confirmation_immutable before update or delete or truncate on editorlm_private.renewal_change_confirmations
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.authorize_renewal_change(p_owner uuid,p_id uuid,p_worker uuid,p_dispatch uuid,
  p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.renewal_change_preparations; prior editorlm_private.renewal_change_sends;
  quote editorlm_private.renewal_change_offers; consent editorlm_private.renewal_change_consents;
  context_ jsonb; body jsonb; at_ timestamptz; event_ text;
begin
  if (p_worker is not null and p_dispatch is not null and p_evidence ~ '^[a-f0-9]{64}$'
    and jsonb_typeof(p_projection)='object') is not true then raise exception 'renewal_change_send_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'renewal_change_not_found'; end if;
  select * into prior from editorlm_private.renewal_change_sends where preparation_id=p_id;
  if found then return jsonb_build_object('should_send',false,'state',item.state,'dispatch_id',prior.dispatch_id); end if;
  context_:=editorlm_private.renewal_change_context(p_owner,p_id);
  if item.state<>'accepted' then raise exception 'renewal_change_consent_required'; end if;
  select * into quote from editorlm_private.renewal_change_offers where preparation_id=p_id;
  select * into consent from editorlm_private.renewal_change_consents where preparation_id=p_id;
  if consent.account_id is distinct from p_owner or consent.quote_sha256 is distinct from quote.quote_sha256
    or quote.quote_sha256 is null then raise exception 'renewal_change_consent_invalid'; end if;
  if p_projection is distinct from quote.projection then raise exception 'renewal_change_preview_changed'; end if;
  at_:=clock_timestamp();
  if item.expires_at<=at_ then raise exception 'renewal_change_not_ready'; end if;
  body:=jsonb_build_object('items',jsonb_build_array(jsonb_build_object('price_id',item.offer->>'provider_price_id','quantity',1)),
    'next_billed_at',context_->>'next_billed_at','proration_billing_mode','do_not_bill','on_payment_failure','prevent_change',
    'custom_data',jsonb_build_object('editorlm_account_id',p_owner,'editorlm_environment',item.environment,
      'editorlm_project_ref',context_#>>'{target,project_ref}','editorlm_intent_id',context_#>>'{intent,id}',
      'editorlm_dispatch_id',context_#>>'{intent,dispatch_id}','editorlm_renewal_change_id',p_id,
      'editorlm_renewal_dispatch_id',p_dispatch,'editorlm_renewal_quote_sha256',quote.quote_sha256));
  insert into editorlm_private.renewal_change_sends(preparation_id,dispatch_id,worker_id,quote_sha256,
    preview_evidence_sha256,context,request,authorized_at,send_before)
    values(p_id,p_dispatch,p_worker,quote.quote_sha256,p_evidence,context_,body,at_,least(item.expires_at,at_+interval '30 seconds'))
    returning * into prior;
  update editorlm_private.renewal_change_preparations set state='dispatching' where id=p_id;
  event_:='renewal_change_'||p_dispatch::text;
  perform editorlm_private.receive_payment_event(item.environment,event_,encode(sha256(convert_to(event_,'UTF8')),'hex'),
    'subscription.recheck','subscription',item.subscription_id,at_);
  return to_jsonb(prior)||jsonb_build_object('should_send',true,'state','dispatching',
    'valid_for_seconds',greatest(0,floor(extract(epoch from prior.send_before-clock_timestamp()))::integer));
end $$;

create function editorlm_private.record_renewal_change_send(p_owner uuid,p_id uuid,p_worker uuid,p_dispatch uuid,
  p_outcome text,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.renewal_change_preparations; permission editorlm_private.renewal_change_sends;
  prior editorlm_private.renewal_change_send_results;
begin
  if (p_outcome in ('unknown','observed','rejected','not_sent') and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'renewal_change_send_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'renewal_change_not_found'; end if;
  select * into permission from editorlm_private.renewal_change_sends where preparation_id=p_id;
  if not found or (permission.worker_id,permission.dispatch_id) is distinct from (p_worker,p_dispatch)
    then raise exception 'renewal_change_send_not_authorized'; end if;
  select * into prior from editorlm_private.renewal_change_send_results where dispatch_id=p_dispatch;
  if found then
    if (prior.worker_id,prior.outcome,prior.evidence_sha256) is distinct from (p_worker,p_outcome,p_evidence)
      then raise exception 'renewal_change_send_conflict'; end if;
    return to_jsonb(prior);
  end if;
  if item.state not in ('dispatching','scheduled','applied','subscription_ended') or
    (item.state in ('scheduled','applied') and p_outcome in ('rejected','not_sent'))
    then raise exception 'renewal_change_send_conflict'; end if;
  insert into editorlm_private.renewal_change_send_results(dispatch_id,worker_id,outcome,evidence_sha256)
    values(p_dispatch,p_worker,p_outcome,p_evidence) returning * into prior;
  if item.state='dispatching' then
    update editorlm_private.renewal_change_preparations set state=case p_outcome
      when 'unknown' then 'uncertain' when 'observed' then 'observed' else 'rejected' end where id=p_id;
  end if;
  return to_jsonb(prior);
end $$;

create function editorlm_payments.pending_renewal_change(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_subscription text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; item editorlm_private.renewal_change_preparations;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  if event.resource_kind not in ('subscription','transaction') or
    (event.resource_kind='subscription' and event.resource_id is distinct from p_subscription) then raise exception 'payment_resource_invalid'; end if;
  select * into item from editorlm_private.renewal_change_preparations where environment=event.environment
    and subscription_id=p_subscription and state in ('dispatching','uncertain','observed');
  if not found then return null; end if;
  return (select to_jsonb(s)||jsonb_build_object('state',item.state,'should_send',false)
    from editorlm_private.renewal_change_sends s where s.preparation_id=item.id);
end $$;

create function editorlm_payments.confirm_renewal_change(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_id uuid,p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.renewal_change_preparations; permission editorlm_private.renewal_change_sends;
  event editorlm_private.payment_events; prior editorlm_private.renewal_change_confirmations; expected jsonb; at_ timestamptz;
begin
  perform editorlm_payments.contract(p_target);
  perform 1 from public.embedding_service_config where singleton for share;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and environment=p_target->>'environment';
  if not found then raise exception 'renewal_change_not_found'; end if;
  perform 1 from public.editorlm_accounts where id=item.account_id for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id;
  select * into permission from editorlm_private.renewal_change_sends where preparation_id=p_id;
  if not found then raise exception 'renewal_change_send_not_authorized'; end if;
  select * into prior from editorlm_private.renewal_change_confirmations where preparation_id=p_id;
  if found then
    if (prior.event_id,prior.lease_token,prior.worker_id,prior.projection,prior.evidence_sha256)
      is distinct from (p_event,p_token,p_worker,p_projection,p_evidence) then raise exception 'renewal_change_confirmation_conflict'; end if;
    return jsonb_build_object('confirmed',true,'preparation_id',p_id);
  end if;
  select * into event from editorlm_private.payment_events where environment=item.environment and event_id=p_event for update;
  if not found or event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  if event.resource_kind not in ('subscription','transaction') or
    (event.resource_kind='subscription' and event.resource_id<>item.subscription_id) then raise exception 'payment_resource_invalid'; end if;
  if (item.state in ('dispatching','uncertain','observed') and jsonb_typeof(p_projection)='object'
    and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'renewal_change_evidence_invalid'; end if;
  expected:=jsonb_build_object('preparation_id',p_id,'dispatch_id',permission.dispatch_id,'quote_sha256',permission.quote_sha256,
    'subscription_id',item.subscription_id,'customer_id',permission.context#>>'{intent,customer_id}',
    'new_price_id',item.offer->>'provider_price_id');
  if p_projection-array['effective_at','provider_updated_at'] is distinct from expected
    or jsonb_typeof(p_projection->'effective_at') is distinct from 'string'
    or jsonb_typeof(p_projection->'provider_updated_at') is distinct from 'string'
    or (p_projection->>'effective_at')::timestamptz is distinct from item.effective_at
    then raise exception 'renewal_change_evidence_invalid'; end if;
  at_:=(p_projection->>'provider_updated_at')::timestamptz;
  if not isfinite(at_) or at_<permission.authorized_at or at_>clock_timestamp()+interval '60 seconds'
    then raise exception 'renewal_change_evidence_invalid'; end if;
  insert into editorlm_private.renewal_change_confirmations(preparation_id,environment,event_id,lease_token,worker_id,projection,evidence_sha256)
    values(p_id,item.environment,p_event,p_token,p_worker,p_projection,p_evidence);
  update editorlm_private.renewal_change_preparations set state='scheduled' where id=p_id;
  return jsonb_build_object('confirmed',true,'preparation_id',p_id);
end $$;

-- Paid history and future provider configuration are separate axes. Keep the
-- preexisting paid-upgrade term selector as the historical basis.
alter function editorlm_private.subscription_terms(uuid,timestamptz) rename to paid_subscription_terms;
create function editorlm_private.subscription_terms(p_intent uuid,p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare base jsonb; selected editorlm_private.renewal_change_preparations; next_ timestamptz; custom_ jsonb;
begin
  base:=editorlm_private.paid_subscription_terms(p_intent,p_at);
  if base is null then return null; end if;
  select p.* into selected from editorlm_private.renewal_change_preparations p
    join editorlm_private.renewal_change_confirmations c on c.preparation_id=p.id
    join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
    where s.context#>>'{intent,id}'=p_intent::text and p.effective_at<=p_at
      and p.effective_at>=(base->>'anchor')::timestamptz order by p.effective_at desc,p.created_at desc limit 1;
  if found then
    select request->'custom_data' into custom_ from editorlm_private.renewal_change_sends where preparation_id=selected.id;
    base:=base||jsonb_build_object('offer',selected.offer,'price_id',selected.price_id,'price_revision',selected.price_revision,
      'anchor',selected.effective_at,'initial_paid_end',selected.effective_at,'provider_custom_data',custom_,
      'renewal_change_id',selected.id);
  end if;
  select min(p.effective_at) into next_ from editorlm_private.renewal_change_preparations p
    join editorlm_private.renewal_change_confirmations c on c.preparation_id=p.id
    join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
    where s.context#>>'{intent,id}'=p_intent::text and p.effective_at>(base->>'anchor')::timestamptz;
  return base||jsonb_build_object('ends_at',least((base->>'ends_at')::timestamptz,next_));
end $$;

create function editorlm_private.provider_subscription_terms(p_intent uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare base jsonb; selected editorlm_private.renewal_change_preparations; custom_ jsonb;
begin
  base:=editorlm_private.paid_subscription_terms(p_intent,statement_timestamp());
  if base is null then return null; end if;
  select p.* into selected from editorlm_private.renewal_change_preparations p
    join editorlm_private.renewal_change_confirmations c on c.preparation_id=p.id
    join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
    where s.context#>>'{intent,id}'=p_intent::text and p.effective_at>=(base->>'anchor')::timestamptz
    order by p.effective_at desc,p.created_at desc limit 1;
  if found then
    select request->'custom_data' into custom_ from editorlm_private.renewal_change_sends where preparation_id=selected.id;
    base:=base||jsonb_build_object('offer',selected.offer,'price_id',selected.price_id,'price_revision',selected.price_revision,
      'provider_custom_data',custom_,'renewal_change_id',selected.id);
  end if;
  return base;
end $$;

create function editorlm_private.subscription_paid_terms(p_intent uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare at_ timestamptz;
begin
  select paid_start into at_ from editorlm_private.settled_purchases where intent_id=p_intent and kind='base'
    and disposition='settled' order by paid_start desc limit 1;
  if not found then return editorlm_private.paid_subscription_terms(p_intent,statement_timestamp()); end if;
  return editorlm_private.subscription_terms(p_intent,at_);
end $$;
revoke all on function editorlm_private.authorize_renewal_change(uuid,uuid,uuid,uuid,jsonb,text),
  editorlm_private.record_renewal_change_send(uuid,uuid,uuid,uuid,text,text),
  editorlm_private.subscription_terms(uuid,timestamptz),editorlm_private.provider_subscription_terms(uuid),
  editorlm_private.subscription_paid_terms(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function editorlm_payments.pending_renewal_change(jsonb,uuid,text,uuid,text),
  editorlm_payments.confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_payments.pending_renewal_change(jsonb,uuid,text,uuid,text),
  editorlm_payments.confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text) to editorlm_payment_worker;

-- Operator rechecks retain immutable receipts and only schedule authoritative
-- reads. They cannot send a plan change, confirm provider state or post money.
create table editorlm_private.renewal_change_reviews (
  action_id uuid primary key,preparation_id uuid not null references editorlm_private.renewal_change_preparations(id),
  actor_id uuid not null,previous_event_id text,event_id text,
  outcome text not null check(outcome in ('queued','already_scheduled','no_longer_pending')),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  recorded_at timestamptz not null default clock_timestamp()
);
create index renewal_change_reviews_preparation on editorlm_private.renewal_change_reviews(preparation_id,recorded_at desc);
revoke all on editorlm_private.renewal_change_reviews
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger renewal_change_review_immutable before update or delete or truncate on editorlm_private.renewal_change_reviews
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.renewal_change_review_event(p_id uuid) returns editorlm_private.payment_events
language sql stable set search_path=pg_catalog as $$
  select e.* from editorlm_private.payment_events e
    join editorlm_private.renewal_change_preparations p on p.id=p_id and p.environment=e.environment
      and e.resource_kind='subscription' and e.resource_id=p.subscription_id
    join editorlm_private.renewal_change_sends s on s.preparation_id=p.id and e.first_received_at>=s.authorized_at
    order by (e.state in ('queued','processing')) desc,e.first_received_at desc,e.event_id desc limit 1;
$$;
revoke all on function editorlm_private.renewal_change_review_event(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function public.admin_get_editorlm_renewal_change_queue(p_environment text,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); total_ bigint; rows_ jsonb;
begin
  if (p_environment in ('sandbox','live') and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'renewal_change_review_invalid'; end if;
  select count(*) into total_ from editorlm_private.renewal_change_preparations p
    join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
    where p.environment=p_environment and (p.state in ('uncertain','observed') or p.state='dispatching' and s.send_before<=statement_timestamp());
  select coalesce(jsonb_agg(x.item order by x.id),'[]'::jsonb) into rows_ from (
    select p.id,jsonb_build_object('id',p.id,'account_id',p.account_id,'environment',p.environment,'state',p.state,
      'authorized_at',s.authorized_at,'send_before',s.send_before,'effective_at',p.effective_at,
      'event_id',e.event_id,'event_state',e.state,'error_code',e.error_code,'available_at',e.available_at,
      'review',(select to_jsonb(v) from editorlm_private.renewal_change_reviews v where v.preparation_id=p.id
        order by v.recorded_at desc,v.action_id desc limit 1)) item
    from editorlm_private.renewal_change_preparations p join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
    left join lateral editorlm_private.renewal_change_review_event(p.id) e on true
    where p.environment=p_environment and (p.state in ('uncertain','observed') or p.state='dispatching' and s.send_before<=statement_timestamp())
    order by p.id offset p_offset limit p_limit
  ) x;
  return jsonb_build_object('rows',rows_,'total',total_,'offset',p_offset,'limit',p_limit);
end $$;

create function public.admin_recheck_editorlm_renewal_change(p_id uuid,p_expected_event text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; result_ jsonb;
  action_ text:=editorlm_private.billing_action('recheck_renewal_change',jsonb_build_array(p_id,p_expected_event));
  item editorlm_private.renewal_change_preparations; event editorlm_private.payment_events;
  selected text; outcome_ text; next_event text;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or (p_expected_event is not null and p_expected_event !~ '^[A-Za-z0-9_-]{1,128}$')
    then raise exception 'renewal_change_review_invalid'; end if;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id;
  if not found then raise exception 'renewal_change_not_found'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  perform pg_advisory_xact_lock(hashtext('editorlm:payment-rechecks:'||item.environment));
  perform 1 from public.editorlm_accounts where id=item.account_id for update;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id for update;
  select event_id into selected from editorlm_private.renewal_change_review_event(p_id);
  if selected is distinct from p_expected_event then raise exception 'renewal_change_review_stale'; end if;
  next_event:=selected;
  if item.state not in ('dispatching','uncertain','observed') then
    outcome_:='no_longer_pending';
  else
    if item.state='dispatching' and exists(select 1 from editorlm_private.renewal_change_sends
      where preparation_id=p_id and send_before>clock_timestamp()) then raise exception 'renewal_change_send_active'; end if;
    select * into event from editorlm_private.payment_events where environment=item.environment and event_id=selected for update;
    if found and event.state in ('queued','processing') then
      outcome_:='already_scheduled';
    else
      next_event:='renewal_change_admin_'||p_action_id::text;
      perform editorlm_private.receive_payment_event(item.environment,next_event,
        encode(sha256(convert_to(next_event,'UTF8')),'hex'),'subscription.recheck','subscription',item.subscription_id,clock_timestamp());
      insert into editorlm_private.payment_rechecks(environment,kind,resource_id,event_id,next_due,progress)
        values(item.environment,'subscription',item.subscription_id,next_event,clock_timestamp()+interval '5 minutes',null)
        on conflict(environment,kind,resource_id) do update set event_id=excluded.event_id,next_due=excluded.next_due,progress=null;
      outcome_:='queued';
    end if;
  end if;
  insert into editorlm_private.renewal_change_reviews(action_id,preparation_id,actor_id,previous_event_id,event_id,outcome,reason)
    values(p_action_id,p_id,actor,p_expected_event,next_event,outcome_,btrim(p_reason)) returning to_jsonb(renewal_change_reviews.*) into result_;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_renewal_change_review_operation(p_id uuid,p_expected_event text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action_ text:=editorlm_private.billing_action('recheck_renewal_change',jsonb_build_array(p_id,p_expected_event));
begin
  if p_id is null or p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or (p_expected_event is not null and p_expected_event !~ '^[A-Za-z0-9_-]{1,128}$') then raise exception 'renewal_change_review_invalid'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;
revoke all on function public.admin_get_editorlm_renewal_change_queue(text,integer,integer),
  public.admin_recheck_editorlm_renewal_change(uuid,text,uuid,text),public.admin_get_editorlm_renewal_change_review_operation(uuid,text,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_renewal_change_queue(text,integer,integer),
  public.admin_recheck_editorlm_renewal_change(uuid,text,uuid,text),public.admin_get_editorlm_renewal_change_review_operation(uuid,text,uuid,text) to authenticated;
