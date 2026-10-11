-- Fresh-only purchase intentions. No provider calls, payment grants or runtime
-- worker authority. checkout_enabled remains closed by the existing launch gate.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'purchases_require_fresh_installation'; end if;
end $$;

create table editorlm_private.purchase_policies (
  environment text primary key check(environment in ('sandbox','live')),
  revision integer not null check(revision>0),
  quote_seconds integer not null check(quote_seconds between 1 and 86400),
  terms_version text not null check(terms_version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  privacy_version text not null check(privacy_version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$')
);
create table editorlm_private.payment_deployment (
  singleton boolean primary key default true check(singleton),
  environment text not null check(environment in ('sandbox','live')),
  project_ref text not null check(project_ref ~ '^[a-z]{20}$' and project_ref<>'kggaqypblwbpttlovtns'),
  account_origin text not null,
  bound_at timestamptz not null default clock_timestamp()
);

create function editorlm_private.require_payment_environment(p_environment text) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare binding editorlm_private.payment_deployment;
begin
  select * into binding from editorlm_private.payment_deployment where singleton;
  if not found then raise exception 'purchase_deployment_unconfigured'; end if;
  if p_environment is distinct from binding.environment then raise exception 'purchase_environment_mismatch'; end if;
  return jsonb_build_object('environment',binding.environment,'project_ref',binding.project_ref,'account_origin',binding.account_origin);
end $$;
create table editorlm_private.payment_customers (
  environment text not null check(environment in ('sandbox','live')),
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  customer_id text not null check(customer_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  primary key(environment,account_id), unique(environment,customer_id), unique(environment,account_id,customer_id)
);
-- Server-owned normalized subscription ownership and purchase eligibility.
-- This is not an entitlement grant. A future verified-payment/lifecycle writer
-- must update this and actual entitlement/period evidence atomically, taking the
-- account lock first. No runtime role can insert subscription evidence today.
create table editorlm_private.payment_subscriptions (
  environment text not null check(environment in ('sandbox','live')),
  subscription_id text not null check(subscription_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  customer_id text not null,
  base_price_id uuid not null, base_revision integer not null,
  state text not null check(state in ('active','retrying','ended')),
  paid_until timestamptz not null check(isfinite(paid_until)),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  primary key(environment,subscription_id), unique(environment,subscription_id,account_id),
  foreign key(environment,account_id,customer_id) references editorlm_private.payment_customers(environment,account_id,customer_id),
  foreign key(base_price_id,base_revision) references editorlm_private.sales_price_confirmations(price_id,revision)
);
create unique index payment_personal_subscription on editorlm_private.payment_subscriptions(environment,account_id) where state<>'ended';

create function editorlm_private.guard_subscription_ownership() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_payment_environment(new.environment);
  perform 1 from public.editorlm_accounts where id=new.account_id for update;
  if tg_op='UPDATE' and ((new.environment,new.subscription_id,new.account_id,new.customer_id)
    is distinct from (old.environment,old.subscription_id,old.account_id,old.customer_id)
    or (old.state='ended' and new.state<>'ended')) then raise exception 'purchase_subscription_conflict'; end if;
  if not exists(select 1 from editorlm_private.sales_prices where id=new.base_price_id and environment=new.environment and kind='base')
    then raise exception 'purchase_subscription_invalid'; end if;
  return new;
end $$;
create trigger payment_subscription_ownership before insert or update on editorlm_private.payment_subscriptions
  for each row execute function editorlm_private.guard_subscription_ownership();

create table editorlm_private.private_sales_offers (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  price_id uuid not null, revision integer not null,
  expires_at timestamptz not null check(isfinite(expires_at)),
  primary key(account_id,price_id,revision),
  foreign key(price_id,revision) references editorlm_private.sales_price_versions(price_id,revision)
);
create table editorlm_private.purchase_intents (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  action_id uuid not null,
  environment text not null references editorlm_private.purchase_policies(environment),
  policy_revision integer not null,
  price_id uuid not null, price_revision integer not null,
  kind text not null check(kind in ('base','topup','service')),
  subscription_id text,
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  offer_sha256 text not null check(offer_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null,
  accepted_at timestamptz not null,
  expires_at timestamptz not null,
  state text not null default 'prepared' check(state in ('prepared','dispatching','uncertain','checkout_ready','failed','cancelled','expired','paid')),
  customer_id text, dispatch_id uuid, dispatched_at timestamptz,
  transaction_id text check(transaction_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  unique(account_id,action_id), unique(environment,transaction_id),
  foreign key(price_id,price_revision) references editorlm_private.sales_price_confirmations(price_id,revision),
  foreign key(environment,account_id,customer_id) references editorlm_private.payment_customers(environment,account_id,customer_id),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  check((kind='topup')=(subscription_id is not null)),
  check(isfinite(created_at) and accepted_at=created_at and expires_at>created_at and isfinite(expires_at)),
  check((dispatch_id is null)=(dispatched_at is null) and (dispatch_id is null)=(customer_id is null)),
  check((state in ('prepared','cancelled','expired'))=(dispatch_id is null)),
  check((state in ('checkout_ready','paid'))=(transaction_id is not null))
);
create unique index purchase_personal_in_flight on editorlm_private.purchase_intents(environment,account_id)
  where kind='base' and state in ('prepared','dispatching','uncertain','checkout_ready');
create table editorlm_private.purchase_checkout_receipts (
  intent_id uuid not null references editorlm_private.purchase_intents(id),
  receipt_id uuid not null,
  dispatch_id uuid not null,
  outcome text not null check(outcome in ('created','rejected','unknown')),
  transaction_id text,
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb not null,
  primary key(intent_id,receipt_id)
);
revoke all on editorlm_private.payment_deployment,editorlm_private.purchase_policies,editorlm_private.payment_customers,editorlm_private.payment_subscriptions,
  editorlm_private.private_sales_offers,editorlm_private.purchase_intents,editorlm_private.purchase_checkout_receipts
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.guard_purchase_evidence() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or tg_table_name<>'purchase_intents' then raise exception 'purchase_evidence_immutable'; end if;
  if (to_jsonb(new)-array['state','customer_id','dispatch_id','dispatched_at','transaction_id'])
    is distinct from (to_jsonb(old)-array['state','customer_id','dispatch_id','dispatched_at','transaction_id'])
    then raise exception 'purchase_evidence_immutable'; end if;
  if old.state<>new.state and not (
    (old.state='prepared' and new.state in ('dispatching','cancelled','expired'))
    or (old.state='dispatching' and new.state in ('uncertain','checkout_ready','failed'))
    or (old.state='uncertain' and new.state in ('checkout_ready','failed'))
    or (old.state='checkout_ready' and new.state='paid')) then raise exception 'purchase_state_conflict'; end if;
  if (old.dispatch_id is not null and (new.customer_id,new.dispatch_id,new.dispatched_at) is distinct from (old.customer_id,old.dispatch_id,old.dispatched_at))
    or (old.transaction_id is not null and new.transaction_id is distinct from old.transaction_id)
    then raise exception 'purchase_evidence_immutable'; end if;
  return new;
end $$;
create trigger purchase_identity_immutable before update or delete on editorlm_private.purchase_intents
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger purchase_no_truncate before truncate on editorlm_private.purchase_intents
  for each statement execute function editorlm_private.guard_purchase_evidence();
create trigger purchase_checkout_immutable before update or delete on editorlm_private.purchase_checkout_receipts
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger purchase_checkout_no_truncate before truncate on editorlm_private.purchase_checkout_receipts
  for each statement execute function editorlm_private.guard_purchase_evidence();
create trigger payment_customer_immutable before update or delete on editorlm_private.payment_customers
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger payment_customer_no_truncate before truncate on editorlm_private.payment_customers
  for each statement execute function editorlm_private.guard_purchase_evidence();
create trigger payment_deployment_immutable before update or delete on editorlm_private.payment_deployment
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger payment_deployment_no_truncate before truncate on editorlm_private.payment_deployment
  for each statement execute function editorlm_private.guard_purchase_evidence();

-- Explicit installation action only. No runtime caller receives this privilege.
-- A binding cannot be switched even while checkout is closed, and cannot be
-- introduced after provider/paid records exist. Free trials do not depend on it.
create function editorlm_private.bind_payment_deployment(p_environment text,p_project_ref text,p_account_origin text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare binding editorlm_private.payment_deployment; host text;
begin
  perform 1 from public.embedding_service_config where singleton for update;
  host:=substring(p_account_origin from '^https://([^/]+)$');
  if (p_environment in ('sandbox','live') and p_project_ref ~ '^[a-z]{20}$' and p_project_ref<>'kggaqypblwbpttlovtns'
    and host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+editorlm\.com$' and length(host)<=253
    and host not in ('app.editorlm.com','www.editorlm.com','cloud.editorlm.com','workspaces.editorlm.com','test-cloud.editorlm.com','test-workspaces.editorlm.com')
    and host not like '%.workspaces.editorlm.com' and host not like '%.test-workspaces.editorlm.com') is not true
    then raise exception 'purchase_deployment_invalid'; end if;
  select * into binding from editorlm_private.payment_deployment where singleton;
  if found then
    if (binding.environment,binding.project_ref,binding.account_origin) is distinct from (p_environment,p_project_ref,p_account_origin)
      then raise exception 'purchase_deployment_conflict'; end if;
    return editorlm_private.require_payment_environment(p_environment);
  end if;
  if exists(select 1 from public.embedding_service_config where checkout_enabled)
    or exists(select 1 from editorlm_private.purchase_intents) or exists(select 1 from editorlm_private.payment_customers)
    or exists(select 1 from editorlm_private.payment_subscriptions) or exists(select 1 from editorlm_private.payment_events)
    or exists(select 1 from editorlm_private.paid_credit_allocations)
    then raise exception 'purchase_deployment_not_empty'; end if;
  insert into editorlm_private.payment_deployment(singleton,environment,project_ref,account_origin)
    values(true,p_environment,p_project_ref,p_account_origin);
  return editorlm_private.require_payment_environment(p_environment);
end $$;

create function public.admin_put_editorlm_purchase_policy(p_environment text,p_expected_revision integer,p_quote_seconds integer,
  p_terms_version text,p_privacy_version text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; current integer;
  action text:=editorlm_private.billing_action('purchase_policy',jsonb_build_array(p_environment,p_expected_revision,p_quote_seconds,p_terms_version,p_privacy_version));
  result jsonb;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if (p_environment in ('sandbox','live') and p_expected_revision between 0 and 2147483646 and p_quote_seconds between 1 and 86400
    and p_terms_version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' and p_privacy_version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$') is not true
    then raise exception 'purchase_policy_invalid'; end if;
  select revision into current from editorlm_private.purchase_policies where environment=p_environment for update;
  if coalesce(current,0)<>p_expected_revision then raise exception 'purchase_policy_conflict'; end if;
  insert into editorlm_private.purchase_policies values(p_environment,p_expected_revision+1,p_quote_seconds,p_terms_version,p_privacy_version)
    on conflict(environment) do update set revision=excluded.revision,quote_seconds=excluded.quote_seconds,terms_version=excluded.terms_version,privacy_version=excluded.privacy_version;
  select to_jsonb(p) into result from editorlm_private.purchase_policies p where environment=p_environment;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result);
end $$;

create function public.admin_set_editorlm_private_sales_offer(p_account_id uuid,p_price_id uuid,p_revision integer,p_expires_at timestamptz,
  p_action_id uuid,p_reason text) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('private_sales_offer',jsonb_build_array(p_price_id,p_revision,p_expires_at));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,p_account_id,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  if (p_expires_at is not null and (not isfinite(p_expires_at) or p_expires_at<=clock_timestamp()))
    or not exists(select 1 from editorlm_private.sales_price_versions where price_id=p_price_id and revision=p_revision and not (definition->>'is_public')::boolean)
    then raise exception 'purchase_offer_invalid'; end if;
  if p_expires_at is null then
    delete from editorlm_private.private_sales_offers where account_id=p_account_id and price_id=p_price_id and revision=p_revision;
  else
    insert into editorlm_private.private_sales_offers values(p_account_id,p_price_id,p_revision,p_expires_at)
      on conflict(account_id,price_id,revision) do update set expires_at=excluded.expires_at;
  end if;
  return editorlm_private.billing_admin_finish(p_action_id,actor,p_account_id,action,p_reason,
    jsonb_build_object('price_id',p_price_id,'revision',p_revision,'expires_at',p_expires_at));
end $$;

create function editorlm_private.purchase_owner() returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid();
begin
  if auth.role() is distinct from 'authenticated' or actor is null then raise exception 'request_not_allowed'; end if;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=actor and a.auth_user_id=actor and u.email_confirmed_at is not null and a.status<>'deleted' for update of a;
  if not found then raise exception 'request_not_allowed'; end if;
  return actor;
end $$;

create function editorlm_private.purchase_snapshot(p_id uuid) returns jsonb language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',id,'action_id',action_id,'policy_revision',policy_revision,'environment',environment,'price_id',price_id,'price_revision',price_revision,'kind',kind,
    'offer',offer-array['product_id','provider_price_id','subscription_id'],'offer_sha256',offer_sha256,'state',state,
    'created_at',created_at,'accepted_at',accepted_at,'expires_at',expires_at)
  from editorlm_private.purchase_intents where id=p_id;
$$;

create function editorlm_private.purchase_eligibility(p_account uuid,p_environment text,p_price uuid,p_revision integer)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare item editorlm_private.sales_prices; version editorlm_private.sales_price_versions; confirmation editorlm_private.sales_price_confirmations;
  policy editorlm_private.purchase_policies; base editorlm_private.payment_subscriptions; sampled_at timestamptz;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  select * into item from editorlm_private.sales_prices where id=p_price for share;
  sampled_at:=clock_timestamp();
  if not editorlm_private.active_verified_account(p_account) then raise exception 'account_inactive'; end if;
  if not found or item.environment<>p_environment or not item.enabled or item.published_revision<>p_revision
    then raise exception 'purchase_offer_unavailable'; end if;
  select * into version from editorlm_private.sales_price_versions where price_id=p_price and revision=p_revision;
  select * into confirmation from editorlm_private.sales_price_confirmations where price_id=p_price and revision=p_revision;
  select * into policy from editorlm_private.purchase_policies where environment=p_environment;
  if policy.environment is null or confirmation.price_id is null
    or (version.definition->>'terms_version',version.definition->>'privacy_version') is distinct from (policy.terms_version,policy.privacy_version)
    then raise exception 'purchase_terms_changed'; end if;
  perform editorlm_private.validate_sales_price(version.definition);
  if not (version.definition->>'is_public')::boolean and not exists(select 1 from editorlm_private.private_sales_offers
    where account_id=p_account and price_id=p_price and revision=p_revision and expires_at>sampled_at)
    then raise exception 'purchase_offer_unavailable'; end if;
  select * into base from editorlm_private.payment_subscriptions where environment=p_environment and account_id=p_account and state<>'ended';
  if item.kind='base' and base.subscription_id is not null then raise exception 'purchase_subscription_exists'; end if;
  if item.kind='topup' and (base.subscription_id is null or (base.state<>'retrying' and base.paid_until<=sampled_at)
      or not editorlm_private.subscription_paid_access_allowed(p_environment,base.subscription_id,p_account))
    then raise exception 'purchase_subscription_required'; end if;
  -- Addons need an aligned provider change quote, not a new standalone subscription.
  if item.kind not in ('base','topup','service') then raise exception 'purchase_change_required'; end if;
  return version.definition||jsonb_build_object('currency',version.currency,'tax_mode',version.tax_mode,'quantity',1,
    'credit_units',version.credit_units::text,'product_id',confirmation.product_id,'provider_price_id',confirmation.provider_price_id,
    'definition_sha256',version.definition_sha256,'subscription_id',case when item.kind='topup' then base.subscription_id end);
end $$;

create function public.get_editorlm_purchase_offer(p_price_id uuid,p_revision integer) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; selected_environment text; offer jsonb; policy integer;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select d.environment into selected_environment from editorlm_private.payment_deployment d where singleton;
  perform editorlm_private.require_payment_environment(selected_environment);
  offer:=editorlm_private.purchase_eligibility(actor,selected_environment,p_price_id,p_revision);
  select p.revision into policy from editorlm_private.purchase_policies p where p.environment=selected_environment;
  return jsonb_build_object('environment',selected_environment,'price_id',p_price_id,'price_revision',p_revision,'policy_revision',policy,
    'offer',offer-array['product_id','provider_price_id','subscription_id'],
    'offer_sha256',encode(sha256(convert_to(offer::text,'UTF8')),'hex'));
end $$;

-- Bounded owner-visible published catalog. Eligibility is checked again when
-- selecting and accepting a particular offer. No drafts or other private offers.
create function public.list_editorlm_purchase_offers(p_after uuid default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; selected_environment text; rows jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select d.environment into selected_environment from editorlm_private.payment_deployment d where singleton;
  perform editorlm_private.require_payment_environment(selected_environment);
  if not editorlm_private.active_verified_account(actor) then raise exception 'account_inactive'; end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.price_id),'[]'::jsonb) into rows from (
    select s.id as price_id,s.published_revision as price_revision,v.definition->>'name' as name,s.kind,
      v.definition->>'amount_minor' as amount_minor,v.definition->>'billing_cycle' as billing_cycle,v.credit_units::text as credit_units
    from editorlm_private.sales_prices s join editorlm_private.sales_price_versions v on v.price_id=s.id and v.revision=s.published_revision
    join editorlm_private.sales_price_confirmations c on c.price_id=s.id and c.revision=s.published_revision
    join editorlm_private.purchase_policies p on p.environment=s.environment
    where s.environment=selected_environment and s.enabled and s.kind in ('base','topup','service') and (p_after is null or s.id>p_after)
      and (v.definition->>'terms_version',v.definition->>'privacy_version')=(p.terms_version,p.privacy_version)
      and ((v.definition->>'is_public')::boolean or exists(select 1 from editorlm_private.private_sales_offers o
        where o.account_id=actor and o.price_id=s.id and o.revision=s.published_revision and o.expires_at>clock_timestamp()))
    order by s.id limit 51
  ) r;
  return rows;
end $$;

create function public.prepare_editorlm_purchase_intent(p_environment text,p_price_id uuid,p_revision integer,p_action_id uuid,
  p_terms_version text,p_privacy_version text,p_offer_sha256 text,p_policy_revision integer) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; enabled boolean; previous editorlm_private.purchase_intents; policy editorlm_private.purchase_policies;
  offer jsonb; sampled_at timestamptz; created uuid;
begin
  select checkout_enabled into enabled from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  if (p_environment in ('sandbox','live') and p_price_id is not null and p_revision>0 and p_action_id is not null
    and p_terms_version is not null and p_privacy_version is not null and p_offer_sha256 ~ '^[a-f0-9]{64}$'
    and p_policy_revision>0) is not true then raise exception 'purchase_invalid'; end if;
  perform editorlm_private.require_payment_environment(p_environment);
  select * into previous from editorlm_private.purchase_intents where account_id=actor and action_id=p_action_id;
  if found then
    if (previous.environment,previous.price_id,previous.price_revision,previous.offer->>'terms_version',previous.offer->>'privacy_version',previous.offer_sha256,previous.policy_revision)
      is distinct from (p_environment,p_price_id,p_revision,p_terms_version,p_privacy_version,p_offer_sha256,p_policy_revision) then raise exception 'purchase_action_conflict'; end if;
    return editorlm_private.purchase_snapshot(previous.id);
  end if;
  if not enabled then raise exception 'purchase_checkout_closed'; end if;
  select * into policy from editorlm_private.purchase_policies where environment=p_environment;
  offer:=editorlm_private.purchase_eligibility(actor,p_environment,p_price_id,p_revision);
  sampled_at:=clock_timestamp();
  if (offer->>'terms_version',offer->>'privacy_version') is distinct from (p_terms_version,p_privacy_version)
    then raise exception 'purchase_terms_changed'; end if;
  -- Compare the exact displayed offer before recording consent. In particular,
  -- an identically priced topup cannot silently move to a replacement base.
  if policy.revision<>p_policy_revision or encode(sha256(convert_to(offer::text,'UTF8')),'hex')<>p_offer_sha256
    then raise exception 'purchase_terms_changed'; end if;
  update editorlm_private.purchase_intents set state='expired' where account_id=actor and state='prepared' and expires_at<=sampled_at;
  if offer->>'kind'='base' and exists(select 1 from editorlm_private.purchase_intents where account_id=actor and environment=p_environment
    and kind='base' and state in ('prepared','dispatching','uncertain','checkout_ready')) then raise exception 'purchase_in_progress'; end if;
  insert into editorlm_private.purchase_intents(account_id,action_id,environment,policy_revision,price_id,price_revision,kind,subscription_id,offer,offer_sha256,created_at,accepted_at,expires_at)
    values(actor,p_action_id,p_environment,policy.revision,p_price_id,p_revision,offer->>'kind',offer->>'subscription_id',offer,
      encode(sha256(convert_to(offer::text,'UTF8')),'hex'),sampled_at,sampled_at,sampled_at+make_interval(secs=>policy.quote_seconds)) returning id into created;
  return editorlm_private.purchase_snapshot(created);
end $$;

create function public.get_editorlm_purchase_by_action(p_action_id uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.purchase_owner(); item editorlm_private.purchase_intents;
begin
  select * into item from editorlm_private.purchase_intents where account_id=actor and action_id=p_action_id;
  if not found then return null; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  return editorlm_private.purchase_snapshot(item.id);
end $$;

create function public.get_editorlm_purchase_intent(p_id uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.purchase_owner(); environment text;
begin
  select i.environment into environment from editorlm_private.purchase_intents i where i.id=p_id and i.account_id=actor;
  if not found then raise exception 'purchase_missing'; end if;
  perform editorlm_private.require_payment_environment(environment);
  return editorlm_private.purchase_snapshot(p_id);
end $$;

create function public.cancel_editorlm_purchase_intent(p_id uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.purchase_owner(); item editorlm_private.purchase_intents;
begin
  select * into item from editorlm_private.purchase_intents where id=p_id and account_id=actor for update;
  if not found then raise exception 'purchase_missing'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if item.state='prepared' then update editorlm_private.purchase_intents set state='cancelled' where id=p_id;
  elsif item.state not in ('cancelled','expired') then raise exception 'purchase_already_sent'; end if;
  return editorlm_private.purchase_snapshot(p_id);
end $$;

create function editorlm_private.bind_payment_customer(p_account uuid,p_environment text,p_customer text,p_evidence_sha256 text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare previous editorlm_private.payment_customers;
begin
  if (p_environment in ('sandbox','live') and p_customer ~ '^[A-Za-z0-9_-]{1,128}$' and p_evidence_sha256 ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'purchase_customer_invalid'; end if;
  perform editorlm_private.require_payment_environment(p_environment);
  perform 1 from public.editorlm_accounts where id=p_account for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into previous from editorlm_private.payment_customers where environment=p_environment and account_id=p_account;
  if found then
    if (previous.customer_id,previous.evidence_sha256) is distinct from (p_customer,p_evidence_sha256) then raise exception 'purchase_customer_conflict'; end if;
    return to_jsonb(previous);
  end if;
  insert into editorlm_private.payment_customers(environment,account_id,customer_id,evidence_sha256) values(p_environment,p_account,p_customer,p_evidence_sha256)
    returning * into previous;
  return to_jsonb(previous);
end $$;

create function editorlm_private.begin_purchase_checkout(p_id uuid,p_dispatch_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.purchase_intents; account uuid; enabled boolean; customer text; offer jsonb; policy integer; sampled_at timestamptz;
begin
  select checkout_enabled into enabled from public.embedding_service_config where singleton for share;
  select account_id into account from editorlm_private.purchase_intents where id=p_id;
  perform 1 from public.editorlm_accounts where id=account for update;
  select * into item from editorlm_private.purchase_intents where id=p_id for update;
  if not found or p_dispatch_id is null then raise exception 'purchase_missing'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  if item.dispatch_id is not null then
    if item.dispatch_id<>p_dispatch_id then raise exception 'purchase_dispatch_conflict'; end if;
    return jsonb_build_object('id',p_id,'dispatch_id',p_dispatch_id,'send_authorized',false,'state',item.state);
  end if;
  if item.state<>'prepared' then raise exception 'purchase_state_conflict'; end if;
  if not enabled then raise exception 'purchase_checkout_closed'; end if;
  sampled_at:=clock_timestamp();
  if item.expires_at<=sampled_at then raise exception 'purchase_quote_expired'; end if;
  select revision into policy from editorlm_private.purchase_policies where environment=item.environment;
  offer:=editorlm_private.purchase_eligibility(account,item.environment,item.price_id,item.price_revision);
  sampled_at:=clock_timestamp();
  if item.expires_at<=sampled_at then raise exception 'purchase_quote_expired'; end if;
  if offer is distinct from item.offer or policy<>item.policy_revision then raise exception 'purchase_terms_changed'; end if;
  select customer_id into customer from editorlm_private.payment_customers where environment=item.environment and account_id=account;
  if customer is null then raise exception 'purchase_customer_required'; end if;
  update editorlm_private.purchase_intents set state='dispatching',customer_id=customer,dispatch_id=p_dispatch_id,dispatched_at=sampled_at where id=p_id;
  return jsonb_build_object('id',p_id,'dispatch_id',p_dispatch_id,'send_authorized',true,'state','dispatching',
    'environment',item.environment,'customer_id',customer,'offer',item.offer);
end $$;

create function editorlm_private.finish_purchase_checkout(p_id uuid,p_dispatch_id uuid,p_receipt_id uuid,p_outcome text,
  p_transaction_id text,p_evidence_sha256 text) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.purchase_intents; previous editorlm_private.purchase_checkout_receipts; account uuid; result jsonb;
begin
  if (p_dispatch_id is not null and p_receipt_id is not null and p_outcome in ('created','rejected','unknown')
    and p_evidence_sha256 ~ '^[a-f0-9]{64}$' and (case when p_outcome='created' then p_transaction_id ~ '^[A-Za-z0-9_-]{1,128}$'
      else p_transaction_id is null end)) is not true then raise exception 'purchase_receipt_invalid'; end if;
  select account_id into account from editorlm_private.purchase_intents where id=p_id;
  perform 1 from public.editorlm_accounts where id=account for update;
  select * into item from editorlm_private.purchase_intents where id=p_id for update;
  if not found or item.dispatch_id is distinct from p_dispatch_id then raise exception 'purchase_dispatch_conflict'; end if;
  perform editorlm_private.require_payment_environment(item.environment);
  select * into previous from editorlm_private.purchase_checkout_receipts where intent_id=p_id and receipt_id=p_receipt_id;
  if found then
    if (previous.dispatch_id,previous.outcome,previous.transaction_id,previous.evidence_sha256)
      is distinct from (p_dispatch_id,p_outcome,p_transaction_id,p_evidence_sha256) then raise exception 'purchase_receipt_conflict'; end if;
    return previous.result;
  end if;
  if item.state not in ('dispatching','uncertain') or (item.state='uncertain' and p_outcome='unknown') then raise exception 'purchase_state_conflict'; end if;
  -- A definitive rejection after uncertainty requires a future adapter's
  -- authoritative reconciliation, never a timeout or missing search result.
  update editorlm_private.purchase_intents set state=case p_outcome when 'created' then 'checkout_ready' when 'rejected' then 'failed' else 'uncertain' end,
    transaction_id=p_transaction_id where id=p_id;
  result:=editorlm_private.purchase_snapshot(p_id);
  insert into editorlm_private.purchase_checkout_receipts values(p_id,p_receipt_id,p_dispatch_id,p_outcome,p_transaction_id,p_evidence_sha256,result);
  return result;
end $$;

create function public.get_editorlm_purchase_context() returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; enabled boolean; selected_environment text; binding jsonb; policy jsonb;
begin
  select checkout_enabled into enabled from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select d.environment into selected_environment from editorlm_private.payment_deployment d where singleton;
  binding:=editorlm_private.require_payment_environment(selected_environment);
  select jsonb_build_object('revision',p.revision,'quote_seconds',p.quote_seconds,'terms_version',p.terms_version,'privacy_version',p.privacy_version)
    into policy from editorlm_private.purchase_policies p where p.environment=selected_environment;
  return jsonb_build_object('deployment',binding,'checkout_enabled',enabled,'policy',policy);
end $$;

revoke all on function editorlm_private.guard_purchase_evidence(),editorlm_private.guard_subscription_ownership(),editorlm_private.purchase_owner(),editorlm_private.purchase_snapshot(uuid),
  editorlm_private.require_payment_environment(text),editorlm_private.bind_payment_deployment(text,text,text),
  editorlm_private.purchase_eligibility(uuid,text,uuid,integer),editorlm_private.bind_payment_customer(uuid,text,text,text),
  editorlm_private.begin_purchase_checkout(uuid,uuid),editorlm_private.finish_purchase_checkout(uuid,uuid,uuid,text,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.admin_put_editorlm_purchase_policy(text,integer,integer,text,text,uuid,text),
  public.admin_set_editorlm_private_sales_offer(uuid,uuid,integer,timestamptz,uuid,text),
  public.prepare_editorlm_purchase_intent(text,uuid,integer,uuid,text,text,text,integer),public.get_editorlm_purchase_intent(uuid),public.cancel_editorlm_purchase_intent(uuid),public.get_editorlm_purchase_context(),
  public.get_editorlm_purchase_offer(uuid,integer),public.list_editorlm_purchase_offers(uuid),public.get_editorlm_purchase_by_action(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_put_editorlm_purchase_policy(text,integer,integer,text,text,uuid,text),
  public.admin_set_editorlm_private_sales_offer(uuid,uuid,integer,timestamptz,uuid,text),
  public.prepare_editorlm_purchase_intent(text,uuid,integer,uuid,text,text,text,integer),public.get_editorlm_purchase_intent(uuid),public.cancel_editorlm_purchase_intent(uuid),public.get_editorlm_purchase_context(),
  public.get_editorlm_purchase_offer(uuid,integer),public.list_editorlm_purchase_offers(uuid),public.get_editorlm_purchase_by_action(uuid)
  to authenticated;

-- Signature verification belongs to the account service before this narrow
-- writer. No worker, ledger or purchase-dispatch authority is granted here.
create function editorlm_web.receive_paddle_event(p_target jsonb,p_event jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare binding jsonb; receipt jsonb;
begin
  if jsonb_typeof(p_target) is distinct from 'object'
    or jsonb_typeof(p_event) is distinct from 'object'
    or (select array_agg(key order by key) from jsonb_object_keys(p_event) key)
      is distinct from array['body_sha256','event_id','event_sha256','event_type','notification_id','occurred_at','resource_id','resource_kind']::text[]
    or exists(select 1 from jsonb_each(p_event) where jsonb_typeof(value)<>'string')
    then raise exception 'payment_event_invalid'; end if;
  binding:=editorlm_private.require_payment_environment(p_target->>'environment');
  if p_target is distinct from binding then raise exception 'payment_target_mismatch'; end if;
  if (p_event->>'event_type') not like (p_event->>'resource_kind') || '.%'
    or (p_event->>'body_sha256' ~ '^[a-f0-9]{64}$') is not true
    or (p_event->>'notification_id' ~ '^ntf_[a-z0-9]{26}$') is not true
    then raise exception 'payment_event_invalid'; end if;
  receipt:=editorlm_private.receive_payment_event(p_target->>'environment',p_event->>'event_id',
    p_event->>'event_sha256',p_event->>'event_type',p_event->>'resource_kind',p_event->>'resource_id',
    (p_event->>'occurred_at')::timestamptz);
  insert into editorlm_private.payment_deliveries(environment,event_id,notification_id,body_sha256,event_sha256)
    values(p_target->>'environment',p_event->>'event_id',p_event->>'notification_id',p_event->>'body_sha256',p_event->>'event_sha256')
    on conflict do nothing;
  return receipt;
end $$;
revoke all on function editorlm_web.receive_paddle_event(jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.receive_paddle_event(jsonb,jsonb) to editorlm_account_web;
