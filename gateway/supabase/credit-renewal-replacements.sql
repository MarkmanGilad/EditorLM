-- Fresh baseline only. Replacement is a new, consented provider operation;
-- the prior scheduled change remains authoritative until read-back confirms it.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.renewal_change_preparations') is null
    then raise exception 'renewal_replacements_require_fresh_installation'; end if;
end $$;

alter table editorlm_private.renewal_change_preparations
  add column replaces_id uuid references editorlm_private.renewal_change_preparations(id),
  add constraint renewal_replacement_not_self check(replaces_id is null or replaces_id<>id);
alter table editorlm_private.renewal_change_preparations drop constraint renewal_change_preparations_state_check;
alter table editorlm_private.renewal_change_preparations add constraint renewal_change_preparations_state_check
  check(state in ('waiting','quoted','accepted','cancelled','expired','dispatching','uncertain','observed','rejected','scheduled','applied','superseded'));
drop index editorlm_private.one_renewal_change_preparation;
create unique index one_renewal_change_preparation on editorlm_private.renewal_change_preparations(environment,subscription_id)
  where state in ('waiting','quoted','accepted','dispatching','uncertain','observed');
create unique index one_scheduled_renewal_change on editorlm_private.renewal_change_preparations(environment,subscription_id)
  where state='scheduled';

create or replace function editorlm_private.guard_renewal_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'state') is distinct from (to_jsonb(old)-'state')
    or (new.state<>old.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('cancelled','expired','dispatching'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected'))
      or (old.state in ('dispatching','uncertain','observed') and new.state='scheduled')
      or (old.state='scheduled' and new.state in ('applied','superseded'))))
    then raise exception 'renewal_preparation_immutable'; end if;
  return new;
end $$;

create or replace function editorlm_private.guard_subscription_change_exclusion() returns trigger
language plpgsql set search_path=pg_catalog as $$
declare parent editorlm_private.renewal_change_preparations;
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
    if new.replaces_id is not null then
      select * into parent from editorlm_private.renewal_change_preparations where id=new.replaces_id;
      if not found or (parent.account_id,parent.environment,parent.subscription_id,parent.effective_at,parent.paid_purchase_id)
        is distinct from (new.account_id,new.environment,new.subscription_id,new.effective_at,new.paid_purchase_id)
        or parent.state<>'scheduled' then raise exception 'renewal_replacement_parent_changed'; end if;
    end if;
    if exists(select 1 from editorlm_private.renewal_change_preparations p where p.account_id=new.account_id
      and p.environment=new.environment and p.subscription_id=new.subscription_id
      and p.id is distinct from new.replaces_id
      and (p.state in ('dispatching','uncertain','observed','scheduled') or
        p.state in ('waiting','quoted','accepted') and p.expires_at>clock_timestamp()))
      then raise exception 'subscription_change_already_pending'; end if;
  end if;
  return new;
end $$;

-- Returning to the paid contract is not a new sale of that price. Preserve its
-- immutable commercial definition (including its original definition hash),
-- and capture current legal consent separately instead of rewriting history.
create function editorlm_private.renewal_replacement_offer(p_owner uuid,p_environment text,p_purchase uuid,p_price uuid,p_revision integer)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare payment editorlm_private.settled_purchases; terms_ jsonb; offer_ jsonb; policy editorlm_private.purchase_policies;
begin
  perform editorlm_private.require_payment_environment(p_environment);
  select * into payment from editorlm_private.settled_purchases where id=p_purchase and account_id=p_owner and environment=p_environment;
  if not found then raise exception 'renewal_change_not_found'; end if;
  terms_:=editorlm_private.subscription_terms(payment.intent_id,payment.paid_start);
  if (terms_->>'price_id',(terms_->>'price_revision')::integer) is distinct from (p_price::text,p_revision) then
    return editorlm_private.upgrade_offer(p_owner,p_environment,p_price,p_revision);
  end if;
  offer_:=editorlm_private.sales_price_snapshot(p_price,p_revision);
  if offer_ is null or offer_->>'kind'<>'base' or offer_->>'environment'<>p_environment
    or offer_->>'definition_sha256' is distinct from payment.offer->>'definition_sha256'
    or offer_->>'provider_price_id' is distinct from payment.offer->>'provider_price_id'
    then raise exception 'renewal_replacement_contract_changed'; end if;
  select * into policy from editorlm_private.purchase_policies where environment=p_environment for share;
  if not found then raise exception 'purchase_offer_unavailable'; end if;
  return offer_||jsonb_build_object('policy_revision',policy.revision,'quote_seconds',policy.quote_seconds);
end $$;

create or replace function editorlm_private.renewal_preparation_offer(p_item editorlm_private.renewal_change_preparations) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare policy editorlm_private.purchase_policies;
begin
  if p_item.replaces_id is null then
    return editorlm_private.upgrade_offer(p_item.account_id,p_item.environment,p_item.price_id,p_item.price_revision);
  end if;
  select * into policy from editorlm_private.purchase_policies where environment=p_item.environment for share;
  if p_item.consent_terms is distinct from jsonb_build_object('terms_version',policy.terms_version,'privacy_version',policy.privacy_version)
    then raise exception 'renewal_change_offer_changed'; end if;
  return editorlm_private.renewal_replacement_offer(p_item.account_id,p_item.environment,p_item.paid_purchase_id,p_item.price_id,p_item.price_revision);
end $$;

alter function editorlm_private.renewal_change_context(uuid,uuid) rename to original_renewal_change_context;
create function editorlm_private.renewal_change_context(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations;
  parent editorlm_private.renewal_change_preparations; provider_ jsonb;
begin
  result_:=editorlm_private.original_renewal_change_context(p_owner,p_id);
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if item.replaces_id is null then return result_; end if;
  select * into parent from editorlm_private.renewal_change_preparations where id=item.replaces_id;
  if parent.state<>'scheduled' or parent.effective_at<>item.effective_at
    then raise exception 'renewal_replacement_parent_changed'; end if;
  provider_:=editorlm_private.provider_subscription_terms((result_#>>'{intent,id}')::uuid);
  if provider_->>'renewal_change_id' is distinct from parent.id::text then raise exception 'renewal_replacement_parent_changed'; end if;
  -- The provider already holds the preceding future price, while the current
  -- paid period/rights still come from the unchanged paid purchase.
  return jsonb_set(result_,'{intent}',(result_->'intent')||jsonb_build_object('offer',provider_->'offer',
    'provider_custom_data',provider_->'provider_custom_data'));
end $$;

create function public.prepare_editorlm_renewal_replacement(p_parent uuid,p_price_id uuid,p_revision integer,p_action_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; parent editorlm_private.renewal_change_preparations; prior editorlm_private.renewal_change_preparations;
  sub editorlm_private.payment_subscriptions; payment editorlm_private.settled_purchases; offer_ jsonb; at_ timestamptz; expiry timestamptz;
  policy editorlm_private.purchase_policies;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into prior from editorlm_private.renewal_change_preparations where id=p_action_id;
  if found then
    if prior.account_id<>actor then raise exception 'renewal_change_not_found'; end if;
    if (prior.environment,prior.replaces_id,prior.price_id,prior.price_revision)
      is distinct from (env,p_parent,p_price_id,p_revision) then raise exception 'renewal_change_action_conflict'; end if;
    return jsonb_build_object('item',editorlm_private.renewal_change_snapshot(actor,p_action_id),'replaces_id',p_parent);
  end if;
  if p_action_id is null or p_parent is null or p_price_id is null or (p_revision>0) is not true
    then raise exception 'renewal_change_invalid'; end if;
  if not editorlm_private.active_verified_account(actor) then raise exception 'account_inactive'; end if;
  if not (select checkout_enabled from public.embedding_service_config where singleton) then raise exception 'checkout_closed'; end if;
  select * into parent from editorlm_private.renewal_change_preparations where id=p_parent and account_id=actor and environment=env;
  if not found then raise exception 'renewal_change_not_found'; end if;
  if parent.state<>'scheduled' then raise exception 'renewal_replacement_parent_changed'; end if;
  at_:=clock_timestamp();
  select * into sub from editorlm_private.payment_subscriptions where environment=env and subscription_id=parent.subscription_id;
  select * into payment from editorlm_private.settled_purchases where id=parent.paid_purchase_id;
  if sub.state<>'active' or sub.cancel_at is not null or sub.ended_at is not null
    or sub.paid_until<>parent.effective_at or parent.effective_at<=at_+interval '30 minutes'
    or payment.paid_end<>parent.effective_at or not editorlm_private.purchase_rights_allowed(payment.id)
    or exists(select 1 from editorlm_private.settled_purchases where environment=env and subscription_id=parent.subscription_id
      and kind='base' and paid_start>=parent.effective_at)
    then raise exception 'renewal_replacement_paid_period_changed'; end if;
  offer_:=editorlm_private.renewal_replacement_offer(actor,env,payment.id,p_price_id,p_revision);
  select * into policy from editorlm_private.purchase_policies where environment=env for share;
  if (parent.price_id,parent.price_revision)=(p_price_id,p_revision) then raise exception 'renewal_replacement_unchanged'; end if;
  -- Restoring the current paid plan or selecting another qualifying deferred
  -- offer never turns a paid upgrade into a free immediate increase.
  if (sub.base_price_id,sub.base_revision) is distinct from (p_price_id,p_revision)
    and not ((offer_->>'credit_units')::bigint<(payment.offer->>'credit_units')::bigint
      or (offer_->>'amount_minor')::numeric*case payment.offer->>'billing_cycle' when 'year' then 12 else 1 end
        <(payment.offer->>'amount_minor')::numeric*case offer_->>'billing_cycle' when 'year' then 12 else 1 end)
    then raise exception 'renewal_change_requires_downgrade'; end if;
  update editorlm_private.renewal_change_preparations set state='expired' where account_id=actor
    and state in ('waiting','quoted','accepted') and expires_at<=at_;
  expiry:=least(parent.effective_at-interval '30 minutes',at_+make_interval(secs=>(offer_->>'quote_seconds')::integer));
  insert into editorlm_private.renewal_change_preparations(id,account_id,environment,subscription_id,subscription_revision,
    paid_purchase_id,price_id,price_revision,policy_revision,offer,created_at,expires_at,effective_at,replaces_id,consent_terms)
    values(p_action_id,actor,env,parent.subscription_id,sub.lifecycle_revision,payment.id,p_price_id,p_revision,
      (offer_->>'policy_revision')::integer,offer_,at_,expiry,parent.effective_at,parent.id,
      jsonb_build_object('terms_version',policy.terms_version,'privacy_version',policy.privacy_version));
  perform editorlm_private.renewal_change_context(actor,p_action_id);
  return jsonb_build_object('item',editorlm_private.renewal_change_snapshot(actor,p_action_id),'replaces_id',p_parent);
end $$;

create function public.prepare_editorlm_renewal_restore(p_parent uuid,p_action_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; parent editorlm_private.renewal_change_preparations; payment editorlm_private.settled_purchases; terms_ jsonb;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  perform 1 from public.editorlm_accounts where id=actor for update;
  select * into parent from editorlm_private.renewal_change_preparations where id=p_parent and account_id=actor and environment=env;
  if not found then raise exception 'renewal_change_not_found'; end if;
  select * into payment from editorlm_private.settled_purchases where id=parent.paid_purchase_id;
  terms_:=editorlm_private.subscription_terms(payment.intent_id,payment.paid_start);
  return public.prepare_editorlm_renewal_replacement(parent.id,(terms_->>'price_id')::uuid,(terms_->>'price_revision')::integer,p_action_id);
end $$;

-- Superseding the parent and confirming the child's provider evidence must
-- commit together. Parent history is retained, never cancelled or overwritten.
alter function editorlm_payments.confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text) rename to original_confirm_renewal_change;
create function editorlm_payments.confirm_renewal_change(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_id uuid,p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.renewal_change_preparations; parent editorlm_private.renewal_change_preparations; result_ jsonb;
begin
  perform editorlm_payments.contract(p_target);
  perform 1 from public.embedding_service_config where singleton for share;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and environment=p_target->>'environment';
  if not found then raise exception 'renewal_change_not_found'; end if;
  perform 1 from public.editorlm_accounts where id=item.account_id for update;
  if item.replaces_id is not null then
    select * into parent from editorlm_private.renewal_change_preparations where id=item.replaces_id for update;
    if exists(select 1 from editorlm_private.settled_purchases where environment=item.environment and subscription_id=item.subscription_id
        and kind='base' and paid_start>=item.effective_at)
      and not exists(select 1 from editorlm_private.renewal_change_confirmations where preparation_id=item.id)
      then raise exception 'renewal_replacement_paid_period_changed'; end if;
    if parent.state='scheduled' then
      update editorlm_private.renewal_change_preparations set state='superseded' where id=parent.id;
    elsif parent.state<>'superseded' or not exists(select 1 from editorlm_private.renewal_change_confirmations where preparation_id=item.id)
      then raise exception 'renewal_replacement_parent_changed'; end if;
  end if;
  result_:=editorlm_payments.original_confirm_renewal_change(p_target,p_worker,p_event,p_token,p_id,p_projection,p_evidence);
  return result_;
end $$;
revoke all on function editorlm_private.original_renewal_change_context(uuid,uuid),editorlm_private.renewal_change_context(uuid,uuid),
  editorlm_private.renewal_replacement_offer(uuid,text,uuid,uuid,integer),
  editorlm_payments.original_confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.prepare_editorlm_renewal_replacement(uuid,uuid,integer,uuid),public.prepare_editorlm_renewal_restore(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.prepare_editorlm_renewal_replacement(uuid,uuid,integer,uuid),public.prepare_editorlm_renewal_restore(uuid,uuid) to authenticated;
revoke all on function editorlm_payments.confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_payments.confirm_renewal_change(jsonb,uuid,text,uuid,uuid,jsonb,text) to editorlm_payment_worker;

-- A provider invoice may retain the superseded configuration. Resolve its
-- immutable commercial terms, but never turn that money into new rights.
create function editorlm_private.subscription_payment_terms(p_intent uuid,p_at timestamptz,p_change uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations; sent editorlm_private.renewal_change_sends;
begin
  result_:=editorlm_private.subscription_terms(p_intent,p_at);
  if p_change is null then return result_; end if;
  select p.* into item from editorlm_private.renewal_change_preparations p
    join editorlm_private.renewal_change_confirmations c on c.preparation_id=p.id
    join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
    where p.id=p_change and s.context#>>'{intent,id}'=p_intent::text and p.effective_at<=p_at;
  if not found then raise exception 'payment_renewal_terms_invalid'; end if;
  if item.state<>'superseded' then
    if result_->>'renewal_change_id' is distinct from p_change::text then raise exception 'payment_renewal_terms_invalid'; end if;
    return result_;
  end if;
  select * into sent from editorlm_private.renewal_change_sends where preparation_id=p_change;
  return result_||jsonb_build_object('offer',item.offer,'price_id',item.price_id,'price_revision',item.price_revision,
    'anchor',item.effective_at,'initial_paid_end',item.effective_at,'provider_custom_data',sent.request->'custom_data',
    'renewal_change_id',item.id,'renewal_terms_review',true);
end $$;
revoke all on function editorlm_private.subscription_payment_terms(uuid,timestamptz,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
