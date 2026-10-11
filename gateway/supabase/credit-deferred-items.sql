-- Fresh-install only. Retained provider items are immutable consent terms;
-- changing them never truncates already-paid addon entitlement periods.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.addon_nonpayment_resolutions') is null
    then raise exception 'deferred_items_require_fresh_installation'; end if;
end $$;

-- A later confirmed deferred request replaces the entire addon configuration.
-- A later paid addition, in turn, carries the entire already-updated item set.
alter function editorlm_private.provider_subscription_terms(uuid) rename to prior_deferred_provider_terms;
create function editorlm_private.provider_subscription_terms(p_intent uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations; changed_ timestamptz; added_ timestamptz;
begin
  result_:=editorlm_private.prior_deferred_provider_terms(p_intent);
  if result_ is null or result_->>'renewal_change_id' is null then return result_; end if;
  select * into item from editorlm_private.renewal_change_preparations where id=(result_->>'renewal_change_id')::uuid;
  select authorized_at into changed_ from editorlm_private.renewal_change_sends where preparation_id=item.id;
  select authorized_at into added_ from editorlm_private.subscription_addon_sends where preparation_id=(result_->>'addon_change_id')::uuid;
  if added_ is null or changed_>=added_ then
    result_:=result_||jsonb_build_object('addon_offers',item.retained_addon_offers);
  end if;
  return result_;
end $$;

alter function editorlm_private.subscription_invoice_terms(uuid,timestamptz,uuid) rename to prior_deferred_invoice_terms;
create function editorlm_private.subscription_invoice_terms(p_intent uuid,p_at timestamptz,p_change uuid default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations; changed_ timestamptz; added_ timestamptz;
begin
  result_:=editorlm_private.prior_deferred_invoice_terms(p_intent,p_at,p_change);
  if result_ is null or result_->>'renewal_change_id' is null then return result_; end if;
  select * into item from editorlm_private.renewal_change_preparations where id=(result_->>'renewal_change_id')::uuid;
  select authorized_at into changed_ from editorlm_private.renewal_change_sends where preparation_id=item.id;
  select authorized_at into added_ from editorlm_private.subscription_addon_sends where preparation_id=(result_->>'addon_change_id')::uuid;
  if added_ is null or changed_>=added_ or coalesce((result_->>'renewal_terms_review')::boolean,false) then
    result_:=result_||jsonb_build_object('addon_offers',item.retained_addon_offers);
  end if;
  return result_;
end $$;
revoke all on function editorlm_private.provider_subscription_terms(uuid),editorlm_private.prior_deferred_provider_terms(uuid),
  editorlm_private.subscription_invoice_terms(uuid,timestamptz,uuid),editorlm_private.prior_deferred_invoice_terms(uuid,timestamptz,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

alter table editorlm_private.renewal_change_preparations
  add column current_provider_terms jsonb not null,
  add column retained_addon_offers jsonb not null check(jsonb_typeof(retained_addon_offers)='array'),
  add column removal_price_ids uuid[] not null default '{}';

create function editorlm_private.capture_deferred_items() returns trigger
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
  if exists(select 1 from jsonb_array_elements(new.retained_addon_offers) x
    where x->>'billing_cycle' is distinct from new.offer->>'billing_cycle')
    then raise exception 'renewal_change_items_cadence'; end if;
  return new;
end $$;
create trigger renewal_capture_items before insert on editorlm_private.renewal_change_preparations
  for each row execute function editorlm_private.capture_deferred_items();
revoke all on function editorlm_private.capture_deferred_items()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

alter function editorlm_private.renewal_preparation_offer(editorlm_private.renewal_change_preparations)
  rename to base_renewal_preparation_offer;
create function editorlm_private.renewal_preparation_offer(p_item editorlm_private.renewal_change_preparations) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare policy editorlm_private.purchase_policies;
begin
  if cardinality(p_item.removal_price_ids)=0 then
    return editorlm_private.base_renewal_preparation_offer(p_item);
  end if;
  select * into policy from editorlm_private.purchase_policies where environment=p_item.environment for share;
  if p_item.consent_terms is distinct from jsonb_build_object('terms_version',policy.terms_version,'privacy_version',policy.privacy_version)
    then raise exception 'renewal_change_offer_changed'; end if;
  return editorlm_private.renewal_replacement_offer(p_item.account_id,p_item.environment,p_item.paid_purchase_id,p_item.price_id,p_item.price_revision);
end $$;

alter function editorlm_private.renewal_change_context(uuid,uuid) rename to base_deferred_change_context;
create function editorlm_private.renewal_change_context(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations; current_ jsonb;
begin
  result_:=editorlm_private.base_deferred_change_context(p_owner,p_id);
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  current_:=editorlm_private.provider_subscription_terms((result_#>>'{intent,id}')::uuid);
  if current_ is distinct from item.current_provider_terms then raise exception 'renewal_change_subscription_changed'; end if;
  result_:=jsonb_set(result_,'{intent}',(result_->'intent')||jsonb_build_object(
    'offer',current_->'offer','addon_offers',coalesce(current_->'addon_offers','[]'::jsonb),
    'provider_custom_data',current_->'provider_custom_data'));
  return result_||jsonb_build_object('retained_addon_offers',item.retained_addon_offers);
end $$;
revoke all on function editorlm_private.renewal_preparation_offer(editorlm_private.renewal_change_preparations),
  editorlm_private.base_renewal_preparation_offer(editorlm_private.renewal_change_preparations),
  editorlm_private.renewal_change_context(uuid,uuid),editorlm_private.base_deferred_change_context(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;


create function public.prepare_editorlm_renewal_items(p_price_id uuid,p_revision integer,p_action_id uuid,p_remove_prices uuid[]) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; item editorlm_private.renewal_change_preparations; sub editorlm_private.payment_subscriptions;
  payment editorlm_private.settled_purchases; offer jsonb; at_ timestamptz; expiry timestamptz; removed_ uuid[]; policy editorlm_private.purchase_policies;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  perform 1 from public.editorlm_accounts where id=actor for update;
  if p_remove_prices is null or coalesce(array_ndims(p_remove_prices),1)<>1
    or cardinality(p_remove_prices)>99 or array_position(p_remove_prices,null) is not null
    then raise exception 'renewal_change_items_invalid'; end if;
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into removed_ from unnest(p_remove_prices) x;
  if cardinality(removed_)<>cardinality(p_remove_prices) then raise exception 'renewal_change_items_invalid'; end if;
  select * into item from editorlm_private.renewal_change_preparations where id=p_action_id;
  if found then
    if item.account_id<>actor then raise exception 'renewal_change_not_found'; end if;
    if (item.price_id,item.price_revision,item.environment,item.removal_price_ids) is distinct from (p_price_id,p_revision,env,removed_)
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
  if cardinality(removed_)>0 then
    offer:=editorlm_private.renewal_replacement_offer(actor,env,payment.id,p_price_id,p_revision);
  else
    offer:=editorlm_private.upgrade_offer(actor,env,p_price_id,p_revision);
  end if;
  select * into policy from editorlm_private.purchase_policies where environment=env for share;
  -- Allocation decrease or a cheaper cadence-normalized offer follows the
  -- deferred path. Exact integer products avoid rounding annual/monthly USD.
  if ((sub.base_price_id,sub.base_revision)=(p_price_id,p_revision) and cardinality(removed_)=0)
    or ((sub.base_price_id,sub.base_revision) is distinct from (p_price_id,p_revision) and not ((offer->>'credit_units')::bigint<(payment.offer->>'credit_units')::bigint
      or (offer->>'amount_minor')::numeric * case payment.offer->>'billing_cycle' when 'year' then 12 else 1 end
        <(payment.offer->>'amount_minor')::numeric * case offer->>'billing_cycle' when 'year' then 12 else 1 end))
    then raise exception 'renewal_change_requires_downgrade'; end if;
  update editorlm_private.renewal_change_preparations set state='expired' where account_id=actor
    and state in ('waiting','quoted','accepted') and expires_at<=at_;
  if exists(select 1 from editorlm_private.renewal_change_preparations where account_id=actor and environment=env
    and subscription_id=sub.subscription_id and state in ('waiting','quoted','accepted','dispatching','uncertain','observed','scheduled'))
    then raise exception 'subscription_change_already_pending'; end if;
  expiry:=least(sub.paid_until-interval '30 minutes',at_+make_interval(secs=>(offer->>'quote_seconds')::integer));
  insert into editorlm_private.renewal_change_preparations(id,account_id,environment,subscription_id,subscription_revision,
    paid_purchase_id,price_id,price_revision,policy_revision,offer,created_at,expires_at,effective_at,removal_price_ids,consent_terms)
    values(p_action_id,actor,env,sub.subscription_id,sub.lifecycle_revision,payment.id,p_price_id,p_revision,
      (offer->>'policy_revision')::integer,offer,at_,expiry,payment.paid_end,removed_,
      case when cardinality(removed_)>0 then jsonb_build_object('terms_version',policy.terms_version,'privacy_version',policy.privacy_version) else null end);
  perform editorlm_private.renewal_change_context(actor,p_action_id);
  return editorlm_private.renewal_change_snapshot(actor,p_action_id);
end $$;

create or replace function public.prepare_editorlm_renewal_change(p_price_id uuid,p_revision integer,p_action_id uuid) returns jsonb
language sql security definer set search_path=pg_catalog as $$
  select public.prepare_editorlm_renewal_items(p_price_id,p_revision,p_action_id,'{}'::uuid[]);
$$;
revoke all on function public.prepare_editorlm_renewal_items(uuid,integer,uuid,uuid[])
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.prepare_editorlm_renewal_items(uuid,integer,uuid,uuid[]) to authenticated;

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
    item.offer,item.consent_terms,item.effective_at,item.current_provider_terms,item.retained_addon_offers,item.removal_price_ids,p_projection)::text,'UTF8')),'hex');
  insert into editorlm_private.renewal_change_offers(preparation_id,projection,evidence_sha256,quote_sha256)
    values(p_id,p_projection,p_evidence,hash) returning * into prior;
  update editorlm_private.renewal_change_preparations set state='quoted' where id=p_id;
  return to_jsonb(prior);
end $$;

create or replace function editorlm_private.authorize_renewal_change(p_owner uuid,p_id uuid,p_worker uuid,p_dispatch uuid,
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
  body:=jsonb_build_object('items',(select jsonb_agg(jsonb_build_object('price_id',x->>'provider_price_id','quantity',1) order by ordinal)
    from jsonb_array_elements(jsonb_build_array(item.offer)||item.retained_addon_offers) with ordinality entry(x,ordinal)),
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

create function editorlm_private.deferred_visible_addon(p_offer jsonb) returns jsonb
language sql immutable set search_path=pg_catalog as $$
  select jsonb_build_object('price_id',p_offer->>'id','price_revision',p_offer->'revision',
    'offer',(p_offer-array['id','revision','current_revision','published_revision','enabled','is_published',
      'quantity_min','quantity_max','provider_confirmed','product_id','provider_price_id','policy_revision','quote_seconds'])
      ||jsonb_build_object('quantity',1));
$$;
alter function editorlm_private.renewal_change_snapshot(uuid,uuid) rename to base_deferred_change_snapshot;
create function editorlm_private.renewal_change_snapshot(p_owner uuid,p_id uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare result_ jsonb; item editorlm_private.renewal_change_preparations; retained_ jsonb; removed_ jsonb;
begin
  result_:=editorlm_private.base_deferred_change_snapshot(p_owner,p_id);
  if result_ is null then return null; end if;
  select * into item from editorlm_private.renewal_change_preparations where id=p_id and account_id=p_owner;
  if jsonb_array_length(coalesce(item.current_provider_terms->'addon_offers','[]'::jsonb))=0 then return result_; end if;
  select coalesce(jsonb_agg(editorlm_private.deferred_visible_addon(x) order by x->>'id'),'[]'::jsonb)
    into retained_ from jsonb_array_elements(item.retained_addon_offers) x;
  select coalesce(jsonb_agg(editorlm_private.deferred_visible_addon(x) order by x->>'id'),'[]'::jsonb)
    into removed_ from jsonb_array_elements(item.current_provider_terms->'addon_offers') x
    where (x->>'id')::uuid=any(item.removal_price_ids);
  return result_||jsonb_build_object('addon_changes',jsonb_build_object('retained',retained_,'removed',removed_));
end $$;
revoke all on function editorlm_private.deferred_visible_addon(jsonb),editorlm_private.renewal_change_snapshot(uuid,uuid),
  editorlm_private.base_deferred_change_snapshot(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Public inventory contains owned local commercial IDs, never provider IDs.
create function public.get_editorlm_subscription_items() returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid; env text; sub editorlm_private.payment_subscriptions;
  payment editorlm_private.settled_purchases; terms_ jsonb; provider_ jsonb; addons_ jsonb;
begin
  actor:=editorlm_private.purchase_owner();
  select environment into env from editorlm_private.payment_deployment where singleton;
  perform editorlm_private.require_payment_environment(env);
  select * into sub from editorlm_private.payment_subscriptions
    where account_id=actor and environment=env and state<>'ended';
  if not found then return null; end if;
  select p.* into payment from editorlm_private.settled_purchases p
    where p.account_id=actor and p.environment=env and p.subscription_id=sub.subscription_id
      and p.kind='base' and p.disposition='settled' and p.paid_start<=statement_timestamp() and p.paid_end>statement_timestamp()
      and not exists(select 1 from editorlm_private.paid_purchase_replacements r where r.old_purchase_id=p.id)
    order by p.paid_start desc,p.id desc limit 1;
  if not found then return null; end if;
  terms_:=editorlm_private.subscription_terms(payment.intent_id,payment.paid_start);
  provider_:=editorlm_private.provider_subscription_terms(payment.intent_id);
  select coalesce(jsonb_agg(editorlm_private.deferred_visible_addon(x) order by x->>'id'),'[]'::jsonb)
    into addons_ from jsonb_array_elements(coalesce(provider_->'addon_offers','[]'::jsonb)) x;
  return jsonb_build_object('base_price_id',terms_->>'price_id','base_price_revision',terms_->'price_revision',
    'billing_cycle',provider_#>>'{offer,billing_cycle}','effective_at',payment.paid_end,'addons',addons_);
end $$;
revoke all on function public.get_editorlm_subscription_items()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_editorlm_subscription_items() to authenticated;
