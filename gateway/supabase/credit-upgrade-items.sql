-- Fresh installation only. Immutable paid item sources for upgrade consent.
-- Full-item financial posting remains a separate gate before sending.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.original_deferred_addons(uuid,uuid,uuid,timestamptz)') is null
    then raise exception 'upgrade_items_require_fresh_installation'; end if;
end $$;

alter table editorlm_private.subscription_upgrade_preparations
  add column provider_terms jsonb not null check(jsonb_typeof(provider_terms)='object'),
  add column paid_items jsonb not null check(jsonb_typeof(paid_items)='array');

create function editorlm_private.upgrade_paid_item_sources(p_owner uuid,p_purchase uuid,p_at timestamptz)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare base_ editorlm_private.settled_purchases; terms_ jsonb; offer_ jsonb; records_ jsonb;
  result_ jsonb; selected_ jsonb;
begin
  select * into base_ from editorlm_private.settled_purchases where id=p_purchase and account_id=p_owner and kind='base';
  if not found or p_at is null or not isfinite(p_at) or base_.disposition<>'settled'
    or not (base_.paid_start<=p_at and p_at<base_.paid_end)
    or not editorlm_private.purchase_rights_allowed(base_.id)
    or exists(select 1 from editorlm_private.paid_purchase_replacements where old_purchase_id=base_.id)
    then raise exception 'upgrade_paid_items_unavailable'; end if;
  terms_:=editorlm_private.provider_subscription_terms(base_.intent_id);
  if terms_#>>'{offer,provider_price_id}' is distinct from base_.offer->>'provider_price_id'
    then raise exception 'upgrade_paid_items_unavailable'; end if;
  result_:=jsonb_build_array(jsonb_build_object('offer',base_.offer,'transaction_id',base_.transaction_id,
    'line_id',base_.line_id,'paid_start',base_.paid_start,'paid_end',base_.paid_end,'amount_minor',base_.offer->>'amount_minor'));
  for offer_ in select value from jsonb_array_elements(coalesce(terms_->'addon_offers','[]')) loop
    if not exists(select 1 from editorlm_private.paid_addon_rights(p_owner,p_at) r where r.offer=offer_ and r.paid_end=base_.paid_end)
      then raise exception 'upgrade_paid_items_unavailable'; end if;
    select jsonb_agg(jsonb_build_object('offer',p.offer,'transaction_id',p.transaction_id,'line_id',p.line_id,
      'paid_start',p.paid_start,'paid_end',p.paid_end,'amount_minor',p.amount_minor)) into records_
    from (
      select a.offer,a.transaction_id,a.line_id,a.paid_start,a.paid_end,a.facts->>'amount_minor' amount_minor
      from editorlm_private.settled_purchases a
      where a.account_id=p_owner and a.environment=base_.environment and a.subscription_id=base_.subscription_id
        and a.kind='addon' and a.disposition='settled' and a.offer=offer_
        and a.paid_start<=p_at and a.paid_end>p_at and editorlm_private.purchase_rights_allowed(a.id)
      union all
      select a.offer,a.transaction_id,a.line_id,a.paid_start,a.paid_end,item->>'amount_minor'
      from editorlm_private.subscription_addon_renewals a
      join editorlm_private.settled_purchases b on b.id=a.purchase_id and b.disposition='settled'
      join editorlm_private.subscription_renewal_invoices i on (i.environment,i.transaction_id)=(a.environment,a.transaction_id)
      cross join lateral jsonb_array_elements(i.projection->'items') item
      where a.account_id=p_owner and a.environment=base_.environment and a.subscription_id=base_.subscription_id
        and a.disposition='settled' and a.offer=offer_ and a.paid_start<=p_at and a.paid_end>p_at
        and item->>'line_id'=a.line_id
    ) p;
    if jsonb_array_length(records_) is distinct from 1 then raise exception 'upgrade_paid_items_unavailable'; end if;
    selected_:=records_->0;
    if (selected_->>'paid_end')::timestamptz<>base_.paid_end or (selected_->>'paid_start')::timestamptz<base_.paid_start
      or (selected_->>'amount_minor' ~ '^[1-9][0-9]{0,11}$') is not true
      or (selected_->>'amount_minor')::bigint>(offer_->>'amount_minor')::bigint
      then raise exception 'upgrade_paid_items_unavailable'; end if;
    result_:=result_||jsonb_build_array(selected_);
  end loop;
  return result_;
end $$;

create function editorlm_private.capture_upgrade_items() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare purchase_ editorlm_private.settled_purchases;
begin
  select p.* into purchase_ from editorlm_private.settled_purchases p
    join editorlm_private.paid_period_receipts r on r.purchase_id=p.id where r.id=new.old_period_id and p.account_id=new.account_id;
  new.provider_terms:=editorlm_private.provider_subscription_terms(purchase_.intent_id);
  if new.provider_terms is null then raise exception 'upgrade_paid_items_unavailable'; end if;
  new.paid_items:='[]';
  if jsonb_array_length(coalesce(new.provider_terms->'addon_offers','[]'))>0 then
    new.paid_items:=editorlm_private.upgrade_paid_item_sources(new.account_id,purchase_.id,new.created_at);
    if exists(select 1 from jsonb_array_elements(new.provider_terms->'addon_offers') x
      where x->>'billing_cycle' is distinct from new.offer->>'billing_cycle')
      then raise exception 'upgrade_items_cadence'; end if;
  end if;
  return new;
end $$;
create trigger capture_upgrade_items before insert on editorlm_private.subscription_upgrade_preparations
  for each row execute function editorlm_private.capture_upgrade_items();

alter function editorlm_private.subscription_upgrade_preview_context(uuid,uuid) rename to base_items_upgrade_preview_context;
create function editorlm_private.subscription_upgrade_preview_context(p_owner uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result_ jsonb; preparation_ editorlm_private.subscription_upgrade_preparations; payment_ uuid;
begin
  result_:=editorlm_private.base_items_upgrade_preview_context(p_owner,p_action);
  select * into preparation_ from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found or preparation_.paid_items='[]' or result_->>'state' not in ('quoted','accepted') then return result_; end if;
  select purchase_id into payment_ from editorlm_private.paid_period_receipts where id=preparation_.old_period_id;
  if editorlm_private.provider_subscription_terms((result_#>>'{intent,id}')::uuid) is distinct from preparation_.provider_terms
    or editorlm_private.upgrade_paid_item_sources(p_owner,payment_,(preparation_.quote->>'calculated_at')::timestamptz)
      is distinct from preparation_.paid_items then raise exception 'upgrade_paid_items_changed'; end if;
  return result_||jsonb_build_object('paid_items',preparation_.paid_items,'intent',(result_->'intent')||jsonb_build_object(
    'addon_offers',preparation_.provider_terms->'addon_offers','provider_custom_data',preparation_.provider_terms->'provider_custom_data'));
end $$;

create function editorlm_private.upgrade_paid_items_credit(p_items jsonb,p_credits jsonb,p_at timestamptz) returns bigint
language plpgsql immutable set search_path=pg_catalog as $$
declare source_ jsonb; item_ jsonb; seen_ text[]:='{}'; keys_ text[]; price_ text; total_ bigint:=0;
  amount_ bigint; paid_ bigint; duration_ numeric; remaining_ numeric; expected_ numeric; tolerance_ numeric;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_typeof(p_credits) is distinct from 'array'
    or jsonb_array_length(p_credits)<>jsonb_array_length(p_items) or p_at is null or not isfinite(p_at)
    then raise exception 'upgrade_paid_items_credit_invalid'; end if;
  for item_ in select value from jsonb_array_elements(p_credits) loop
    if jsonb_typeof(item_) is distinct from 'object' then raise exception 'upgrade_paid_items_credit_invalid'; end if;
    select array_agg(k order by k) into keys_ from jsonb_object_keys(item_) k;
    if keys_ is distinct from array['credit_minor','line_id','provider_price_id','transaction_id']
      or jsonb_typeof(item_->'credit_minor') is distinct from 'string'
      or (item_->>'credit_minor' ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'upgrade_paid_items_credit_invalid'; end if;
    price_:=item_->>'provider_price_id';
    if price_ is null or price_=any(seen_) then raise exception 'upgrade_paid_items_credit_invalid'; end if;
    seen_:=array_append(seen_,price_);
    select value into source_ from jsonb_array_elements(p_items) where value#>>'{offer,provider_price_id}'=price_;
    if not found or (item_->>'transaction_id',item_->>'line_id') is distinct from (source_->>'transaction_id',source_->>'line_id')
      or not ((source_->>'paid_start')::timestamptz<=p_at and p_at<(source_->>'paid_end')::timestamptz)
      then raise exception 'upgrade_paid_items_credit_invalid'; end if;
    amount_:=(item_->>'credit_minor')::bigint;paid_:=(source_->>'amount_minor')::bigint;
    duration_:=extract(epoch from (source_->>'paid_end')::timestamptz-(source_->>'paid_start')::timestamptz)*1000000;
    remaining_:=extract(epoch from (source_->>'paid_end')::timestamptz-p_at)*1000000;
    expected_:=floor(paid_*remaining_/duration_);tolerance_:=ceil(paid_*60000000/duration_)+1;
    if amount_>paid_ or abs(amount_-expected_)>tolerance_ then raise exception 'upgrade_paid_items_credit_invalid'; end if;
    total_:=total_+amount_;
  end loop;
  return total_;
end $$;

-- Existing base-only record/quote semantics remain unchanged. The full quote
-- binds the complete immutable paid sources and current addon configuration.
alter function editorlm_private.record_subscription_upgrade_offer(uuid,uuid,jsonb,text) rename to base_items_record_upgrade_offer;
create function editorlm_private.record_subscription_upgrade_offer(p_owner uuid,p_action uuid,p_projection jsonb,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare context_ jsonb; preparation_ editorlm_private.subscription_upgrade_preparations; keys_ text[]; key_ text;
  previous_ editorlm_private.subscription_upgrade_offers; price_ bigint; credit_ bigint; used_ bigint; due_ bigint; digest_ text; at_ timestamptz;
begin
  select * into preparation_ from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  if preparation_.paid_items='[]' then return editorlm_private.base_items_record_upgrade_offer(p_owner,p_action,p_projection,p_evidence); end if;
  context_:=editorlm_private.subscription_upgrade_preview_context(p_owner,p_action);
  if context_->>'state' not in ('quoted','accepted') then raise exception 'upgrade_not_ready'; end if;
  if (jsonb_typeof(p_projection)='object' and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'upgrade_preview_invalid'; end if;
  select array_agg(k order by k) into keys_ from jsonb_object_keys(p_projection) k;
  if keys_ is distinct from array['currency','customer_id','due_minor','effective_at','existing_credit_applied_minor',
    'future_credit_minor','new_cycle_amount_minor','new_price_id','next_billed_at','old_credit_minor','old_line_id',
    'old_transaction_id','paid_item_credits','recurring_amount_minor','subscription_id'] then raise exception 'upgrade_preview_invalid'; end if;
  foreach key_ in array array['due_minor','existing_credit_applied_minor','future_credit_minor','new_cycle_amount_minor','old_credit_minor','recurring_amount_minor'] loop
    if jsonb_typeof(p_projection->key_) is distinct from 'string' or (p_projection->>key_ ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'upgrade_preview_invalid'; end if;
  end loop;
  if (p_projection->>'subscription_id',p_projection->>'customer_id',p_projection->>'new_price_id',p_projection->>'currency',
      p_projection->>'old_transaction_id',p_projection->>'old_line_id') is distinct from
    (context_#>>'{intent,subscription_id}',context_#>>'{intent,customer_id}',context_#>>'{offer,provider_price_id}',
      'USD',context_->>'old_transaction_id',context_->>'old_line_id') then raise exception 'upgrade_preview_mismatch'; end if;
  at_:=(p_projection->>'effective_at')::timestamptz;
  if not isfinite(at_) or at_<(context_#>>'{quote,calculated_at}')::timestamptz
    or at_>=least((context_#>>'{quote,calculated_at}')::timestamptz+interval '60 seconds',preparation_.expires_at)
    then raise exception 'upgrade_preview_mismatch'; end if;
  select (context_#>>'{offer,amount_minor}')::bigint+coalesce(sum((x->>'amount_minor')::bigint),0)
    into price_ from jsonb_array_elements(preparation_.provider_terms->'addon_offers') x;
  credit_:=editorlm_private.upgrade_paid_items_credit(preparation_.paid_items,p_projection->'paid_item_credits',at_);
  used_:=(p_projection->>'existing_credit_applied_minor')::bigint;due_:=(p_projection->>'due_minor')::bigint;
  if (p_projection->>'new_cycle_amount_minor')::bigint<>price_ or (p_projection->>'recurring_amount_minor')::bigint<>price_
    or (p_projection->>'old_credit_minor')::bigint<>credit_ or due_<>greatest(0,price_-credit_)-used_
    or (p_projection->>'future_credit_minor')::bigint<>greatest(0,credit_-price_)
    or (p_projection->>'next_billed_at')::timestamptz is distinct from (context_->>'next_billed_at')::timestamptz
    then raise exception 'upgrade_preview_mismatch'; end if;
  select * into previous_ from editorlm_private.subscription_upgrade_offers where preparation_id=p_action;
  if found then
    if previous_.projection<>p_projection then raise exception 'upgrade_preview_conflict'; end if;
    return to_jsonb(previous_);
  end if;
  digest_:=encode(sha256(convert_to(jsonb_build_array(p_owner,p_action,preparation_.quote,preparation_.offer,
    preparation_.provider_terms,preparation_.paid_items,p_projection)::text,'UTF8')),'hex');
  insert into editorlm_private.subscription_upgrade_offers(preparation_id,projection,provider_evidence_sha256,quote_sha256)
    values(p_action,p_projection,p_evidence,digest_) returning * into previous_;
  return to_jsonb(previous_);
end $$;

alter function editorlm_private.subscription_upgrade_owner_snapshot(uuid,uuid) rename to base_items_upgrade_owner_snapshot;
create function editorlm_private.subscription_upgrade_owner_snapshot(p_owner uuid,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb; preparation_ editorlm_private.subscription_upgrade_preparations; offers_ jsonb;
begin
  result_:=editorlm_private.base_items_upgrade_owner_snapshot(p_owner,p_id);
  select * into preparation_ from editorlm_private.subscription_upgrade_preparations where id=p_id and account_id=p_owner;
  if not found or preparation_.paid_items='[]' then return result_; end if;
  if result_->'money_quote'<>'null'::jsonb then
    result_:=jsonb_set(result_,'{money_quote}',(result_->'money_quote')-'paid_item_credits');
  end if;
  select jsonb_agg(editorlm_private.deferred_visible_addon(value) order by ordinal) into offers_
    from jsonb_array_elements(preparation_.provider_terms->'addon_offers') with ordinality as entry(value,ordinal);
  return result_||jsonb_build_object('retained_addons',offers_);
end $$;

alter function editorlm_private.authorize_subscription_upgrade_send(uuid,uuid,uuid,uuid,jsonb,text) rename to base_items_authorize_upgrade_send;
create function editorlm_private.authorize_subscription_upgrade_send(p_owner uuid,p_action uuid,p_worker uuid,p_dispatch uuid,
  p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if exists(select 1 from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner and paid_items<>'[]')
    then raise exception 'upgrade_items_settlement_required'; end if;
  return editorlm_private.base_items_authorize_upgrade_send(p_owner,p_action,p_worker,p_dispatch,p_projection,p_evidence);
end $$;

revoke all on function editorlm_private.upgrade_paid_item_sources(uuid,uuid,timestamptz),editorlm_private.capture_upgrade_items(),
  editorlm_private.subscription_upgrade_preview_context(uuid,uuid),editorlm_private.base_items_upgrade_preview_context(uuid,uuid),
  editorlm_private.upgrade_paid_items_credit(jsonb,jsonb,timestamptz),editorlm_private.record_subscription_upgrade_offer(uuid,uuid,jsonb,text),
  editorlm_private.base_items_record_upgrade_offer(uuid,uuid,jsonb,text),editorlm_private.subscription_upgrade_owner_snapshot(uuid,uuid),
  editorlm_private.base_items_upgrade_owner_snapshot(uuid,uuid),editorlm_private.authorize_subscription_upgrade_send(uuid,uuid,uuid,uuid,jsonb,text),
  editorlm_private.base_items_authorize_upgrade_send(uuid,uuid,uuid,uuid,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
