-- Fresh-install only. Restore the original complete next-renewal contract
-- through a new consent and send, without rewriting any paid entitlement.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('public.get_editorlm_subscription_items()') is null
    then raise exception 'deferred_restore_requires_fresh_installation'; end if;
end $$;

alter table editorlm_private.renewal_change_preparations
  add column restore_items boolean not null default false,
  add column restorable_addon_offers jsonb not null default '[]' check(jsonb_typeof(restorable_addon_offers)='array');

create function editorlm_private.original_deferred_addons(p_owner uuid,p_parent uuid,p_payment uuid,p_effective timestamptz)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare item editorlm_private.renewal_change_preparations; selected_ uuid:=p_parent; visited_ uuid[]:='{}';
begin
  loop
    if selected_ is null or selected_=any(visited_) then raise exception 'renewal_replacement_parent_changed'; end if;
    visited_:=array_append(visited_,selected_);
    select * into item from editorlm_private.renewal_change_preparations
      where id=selected_ and account_id=p_owner and paid_purchase_id=p_payment and effective_at=p_effective;
    if not found or item.state not in ('scheduled','superseded')
      or not exists(select 1 from editorlm_private.renewal_change_confirmations where preparation_id=item.id)
      then raise exception 'renewal_replacement_parent_changed'; end if;
    if item.replaces_id is null then
      return coalesce(item.current_provider_terms->'addon_offers','[]'::jsonb);
    end if;
    selected_:=item.replaces_id;
  end loop;
end $$;
revoke all on function editorlm_private.original_deferred_addons(uuid,uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;


create or replace function editorlm_private.capture_deferred_items() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare intent_ uuid; items_ jsonb; removed_ uuid[]; available_ uuid[];
begin
  perform 1 from public.editorlm_accounts where id=new.account_id for update;
  select intent_id into intent_ from editorlm_private.settled_purchases
    where id=new.paid_purchase_id and account_id=new.account_id and environment=new.environment;
  if intent_ is null then raise exception 'renewal_change_not_found'; end if;
  new.current_provider_terms:=editorlm_private.provider_subscription_terms(intent_);
  if new.current_provider_terms is null then raise exception 'renewal_change_subscription_changed'; end if;
  items_:=coalesce(new.current_provider_terms->'addon_offers','[]'::jsonb);
  if new.removal_price_ids is null or coalesce(array_ndims(new.removal_price_ids),1)<>1
    or cardinality(new.removal_price_ids)>99 or array_position(new.removal_price_ids,null) is not null
    then raise exception 'renewal_change_items_invalid'; end if;
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into removed_ from unnest(new.removal_price_ids) x;
  select coalesce(array_agg((x->>'id')::uuid),'{}'::uuid[]) into available_ from jsonb_array_elements(items_) x;
  if cardinality(removed_)<>cardinality(new.removal_price_ids) or not removed_<@available_
    then raise exception 'renewal_change_items_invalid'; end if;
  new.removal_price_ids:=removed_;
  select coalesce(jsonb_agg(x order by ordinal),'[]'::jsonb) into new.retained_addon_offers
    from jsonb_array_elements(items_) with ordinality as entry(x,ordinal)
    where not (x->>'id')::uuid=any(removed_);
  new.restorable_addon_offers:='[]'::jsonb;
  if new.replaces_id is not null then
    new.restorable_addon_offers:=editorlm_private.original_deferred_addons(new.account_id,new.replaces_id,new.paid_purchase_id,new.effective_at);
  end if;
  if new.restore_items then
    if new.replaces_id is null or cardinality(new.removal_price_ids)<>0 then raise exception 'renewal_change_items_invalid'; end if;
    new.retained_addon_offers:=new.restorable_addon_offers;
  end if;
  if exists(select 1 from jsonb_array_elements(new.retained_addon_offers) x
    where x->>'billing_cycle' is distinct from new.offer->>'billing_cycle')
    then raise exception 'renewal_change_items_cadence'; end if;
  return new;
end $$;

create function editorlm_private.prepare_deferred_replacement(p_parent uuid,p_price_id uuid,p_revision integer,p_action_id uuid,p_restore boolean)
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
  if p_restore is null or p_parent is null or p_action_id is null or p_price_id is null or (p_revision>0) is not true
    then raise exception 'renewal_change_invalid'; end if;
  select * into prior from editorlm_private.renewal_change_preparations where id=p_action_id;
  if found then
    if prior.account_id<>actor then raise exception 'renewal_change_not_found'; end if;
    if (prior.environment,prior.replaces_id,prior.price_id,prior.price_revision)
      is distinct from (env,p_parent,p_price_id,p_revision)
      or prior.retained_addon_offers is distinct from (case when p_restore then prior.restorable_addon_offers
        else coalesce(prior.current_provider_terms->'addon_offers','[]'::jsonb) end)
      then raise exception 'renewal_change_action_conflict'; end if;
    return jsonb_build_object('item',editorlm_private.renewal_change_snapshot(actor,p_action_id),'replaces_id',p_parent);
  end if;
  if p_restore is null or p_action_id is null or p_parent is null or p_price_id is null or (p_revision>0) is not true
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
  if (parent.price_id,parent.price_revision)=(p_price_id,p_revision)
    and (not p_restore or parent.retained_addon_offers=editorlm_private.original_deferred_addons(actor,parent.id,payment.id,parent.effective_at))
    then raise exception 'renewal_replacement_unchanged'; end if;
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
    paid_purchase_id,price_id,price_revision,policy_revision,offer,created_at,expires_at,effective_at,replaces_id,consent_terms,restore_items)
    values(p_action_id,actor,env,parent.subscription_id,sub.lifecycle_revision,payment.id,p_price_id,p_revision,
      (offer_->>'policy_revision')::integer,offer_,at_,expiry,parent.effective_at,parent.id,
      jsonb_build_object('terms_version',policy.terms_version,'privacy_version',policy.privacy_version),p_restore);
  perform editorlm_private.renewal_change_context(actor,p_action_id);
  return jsonb_build_object('item',editorlm_private.renewal_change_snapshot(actor,p_action_id),'replaces_id',p_parent);
end $$;

create or replace function public.prepare_editorlm_renewal_restore(p_parent uuid,p_action_id uuid) returns jsonb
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
  return editorlm_private.prepare_deferred_replacement(parent.id,(terms_->>'price_id')::uuid,(terms_->>'price_revision')::integer,p_action_id,true);
end $$;

create or replace function editorlm_private.record_renewal_change_offer(p_owner uuid,p_id uuid,p_projection jsonb,p_evidence text) returns jsonb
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
  price:=(item.offer->>'amount_minor')::bigint+(select coalesce(sum((x->>'amount_minor')::bigint),0) from jsonb_array_elements(item.retained_addon_offers) x); credit:=(p_projection->>'existing_credit_applied_minor')::bigint;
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
    item.offer,item.consent_terms,item.effective_at,item.current_provider_terms,item.retained_addon_offers,item.removal_price_ids,item.restore_items,item.restorable_addon_offers,p_projection)::text,'UTF8')),'hex');
  insert into editorlm_private.renewal_change_offers(preparation_id,projection,evidence_sha256,quote_sha256)
    values(p_id,p_projection,p_evidence,hash) returning * into prior;
  update editorlm_private.renewal_change_preparations set state='quoted' where id=p_id;
  return to_jsonb(prior);
end $$;

create or replace function editorlm_private.renewal_change_snapshot(p_owner uuid,p_id uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations; retained_ jsonb; removed_ jsonb;
begin
  result_:=editorlm_private.base_deferred_change_snapshot(p_owner,p_id);
  if result_ is null then return null; end if;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if jsonb_array_length(coalesce(item.current_provider_terms->'addon_offers','[]'::jsonb))+jsonb_array_length(item.retained_addon_offers)=0 then return result_; end if;
  select coalesce(jsonb_agg(editorlm_private.deferred_visible_addon(x) order by x->>'id'),'[]'::jsonb)
    into retained_ from jsonb_array_elements(item.retained_addon_offers) x;
  select coalesce(jsonb_agg(editorlm_private.deferred_visible_addon(x) order by x->>'id'),'[]'::jsonb)
    into removed_ from jsonb_array_elements(item.current_provider_terms->'addon_offers') x
    where (x->>'id')::uuid=any(item.removal_price_ids);
  return result_||jsonb_build_object('addon_changes',jsonb_build_object('retained',retained_,'removed',removed_));
end $$;


alter function editorlm_private.renewal_change_context(uuid,uuid) rename to prior_restore_change_context;
create function editorlm_private.renewal_change_context(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations;
begin
  result_:=editorlm_private.prior_restore_change_context(p_owner,p_id);
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if item.restore_items then
    if item.restorable_addon_offers is distinct from editorlm_private.original_deferred_addons(p_owner,item.replaces_id,item.paid_purchase_id,item.effective_at)
      then raise exception 'renewal_replacement_parent_changed'; end if;
    return result_||jsonb_build_object('restorable_addon_offers',item.restorable_addon_offers);
  end if;
  return result_;
end $$;
create or replace function public.prepare_editorlm_renewal_replacement(p_parent uuid,p_price_id uuid,p_revision integer,p_action_id uuid)
returns jsonb language sql security definer set search_path=pg_catalog as $$
  select editorlm_private.prepare_deferred_replacement(p_parent,p_price_id,p_revision,p_action_id,false);
$$;
revoke all on function editorlm_private.prepare_deferred_replacement(uuid,uuid,integer,uuid,boolean),
  editorlm_private.renewal_change_context(uuid,uuid),editorlm_private.prior_restore_change_context(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

