-- Fresh-only invoice evidence. The invoice retains aggregate cash/credit and
-- every gross item; recording it does not allocate credits or extend access.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.addon_event_receipts') is null
    then raise exception 'recurring_invoices_require_fresh_installation'; end if;
end $$;

create function editorlm_private.subscription_invoice_terms(p_intent uuid,p_at timestamptz,p_change uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare base jsonb; addition record; base_sent timestamptz; custom_ jsonb;
begin
  if p_at is null or not isfinite(p_at) then raise exception 'recurring_invoice_period_invalid'; end if;
  base:=editorlm_private.subscription_payment_terms(p_intent,p_at,p_change);
  if base is null then return null; end if;
  select a.id,a.offer,s.context,s.request,s.authorized_at into addition
    from editorlm_private.subscription_addon_payments p
    join editorlm_private.subscription_addon_preparations a on a.id=p.preparation_id
    join editorlm_private.subscription_addon_sends s on s.preparation_id=a.id
    where s.context#>>'{intent,id}'=p_intent::text and s.authorized_at<=p_at
    order by s.authorized_at desc,a.id desc limit 1;
  if not found then return base||jsonb_build_object('addon_offers','[]'::jsonb); end if;
  custom_:=base->'provider_custom_data';
  if custom_ ? 'editorlm_renewal_change_id' then
    select authorized_at into base_sent from editorlm_private.renewal_change_sends
      where preparation_id=(custom_->>'editorlm_renewal_change_id')::uuid;
  elsif custom_ ? 'editorlm_upgrade_id' then
    select authorized_at into base_sent from editorlm_private.subscription_upgrade_sends
      where preparation_id=(custom_->>'editorlm_upgrade_id')::uuid;
  end if;
  if base_sent is null or addition.authorized_at>base_sent then custom_:=addition.request->'custom_data'; end if;
  return base||jsonb_build_object('addon_offers',
    coalesce(addition.context#>'{intent,addon_offers}','[]'::jsonb)||jsonb_build_array(addition.offer),
    'provider_custom_data',custom_,'addon_change_id',addition.id);
end $$;

create function editorlm_private.recurring_invoice_context(p_owner uuid,p_intent uuid,p_start timestamptz,p_change uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare intent editorlm_private.purchase_intents; original editorlm_private.settled_purchases;
  terms jsonb; current_ jsonb; identity_ jsonb;
begin
  select * into intent from editorlm_private.purchase_intents where id=p_intent and account_id=p_owner and kind='base';
  if not found then raise exception 'recurring_invoice_owner_invalid'; end if;
  select * into original from editorlm_private.settled_purchases where intent_id=p_intent and charge_kind='initial' and kind='base';
  if not found then raise exception 'recurring_invoice_base_required'; end if;
  terms:=editorlm_private.subscription_invoice_terms(p_intent,p_start,p_change);
  current_:=editorlm_private.provider_subscription_terms(p_intent);
  identity_:=jsonb_build_object('id',intent.id,'account_id',intent.account_id,'environment',intent.environment,
    'dispatch_id',intent.dispatch_id,'transaction_id',intent.transaction_id,'customer_id',intent.customer_id,
    'subscription_id',original.subscription_id);
  return identity_||jsonb_build_object('offer',terms->'offer','addon_offers',terms->'addon_offers',
    'anchor',terms->'anchor','provider_anchor',original.anchor,'provider_custom_data',terms->'provider_custom_data',
    'subscription_context',identity_||jsonb_build_object('offer',current_->'offer',
      'addon_offers',coalesce(current_->'addon_offers','[]'::jsonb),'anchor',original.anchor,
      'provider_custom_data',current_->'provider_custom_data'));
end $$;

create table editorlm_private.subscription_renewal_invoices (
  environment text not null check(environment in ('sandbox','live')),
  transaction_id text not null check(transaction_id ~ '^txn_[a-z0-9]{26}$'),
  intent_id uuid not null references editorlm_private.purchase_intents(id),
  account_id uuid not null references public.editorlm_accounts(id),
  subscription_id text not null,
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  evidence_sha256 jsonb not null check(jsonb_typeof(evidence_sha256)='array'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,transaction_id),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id)
);
revoke all on editorlm_private.subscription_renewal_invoices
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger recurring_invoice_immutable before update or delete or truncate on editorlm_private.subscription_renewal_invoices
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.record_recurring_invoice(p_owner uuid,p_intent uuid,p_projection jsonb,p_evidence jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare intent editorlm_private.purchase_intents; prior editorlm_private.subscription_renewal_invoices;
  key_ text; line_ jsonb; offer_ jsonb; context_ jsonb; terms_ jsonb; expected_ jsonb;
  starts_ timestamptz; ends_ timestamptz; anchor_ timestamptz; provider_anchor_ timestamptz; paid_ timestamptz;
  total_ bigint:=0; subtotal_ bigint:=0; tax_ bigint:=0; prices_ text[]:='{}'; lines_ text[]:='{}'; change_ uuid;
begin
  if (jsonb_typeof(p_projection)='object' and jsonb_typeof(p_evidence)='array') is not true then raise exception 'recurring_invoice_invalid'; end if;
  if jsonb_array_length(p_evidence)<>2 or exists(select 1 from jsonb_array_elements(p_evidence) h
    where jsonb_typeof(h)<>'string' or (h#>>'{}' ~ '^[a-f0-9]{64}$') is not true) then raise exception 'recurring_invoice_invalid'; end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p_projection) k) is distinct from
    (select array_agg(k order by k) from unnest(array['intent_id','transaction_id','customer_id','subscription_id','invoice_id','currency',
      'amount_minor','cash_minor','credit_minor','subtotal_minor','tax_minor','paid_at','paid_start','paid_end','anchor','provider_anchor',
      'subscription_state','correlation','items']) k) then raise exception 'recurring_invoice_invalid'; end if;
  foreach key_ in array array['amount_minor','cash_minor','credit_minor','subtotal_minor','tax_minor'] loop
    if (jsonb_typeof(p_projection->key_)='string' and p_projection->>key_ ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'recurring_invoice_invalid'; end if;
  end loop;
  foreach key_ in array array['paid_at','paid_start','paid_end','anchor','provider_anchor'] loop
    if (jsonb_typeof(p_projection->key_)='string' and p_projection->>key_ ~
      '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
      then raise exception 'recurring_invoice_invalid'; end if;
  end loop;
  if (p_projection->>'intent_id'=p_intent::text and p_projection->>'currency'='USD'
    and p_projection->>'transaction_id' ~ '^txn_[a-z0-9]{26}$' and p_projection->>'customer_id' ~ '^ctm_[a-z0-9]{26}$'
    and p_projection->>'subscription_id' ~ '^sub_[a-z0-9]{26}$' and p_projection->>'invoice_id' ~ '^[A-Za-z0-9_-]{1,128}$'
    and p_projection->>'subscription_state' in ('active','retrying','ended') and jsonb_typeof(p_projection->'correlation')='object'
    and jsonb_typeof(p_projection->'items')='array') is not true then raise exception 'recurring_invoice_invalid'; end if;
  if jsonb_array_length(p_projection->'items') not between 2 and 100 then raise exception 'recurring_invoice_invalid'; end if;
  foreach key_ in array array['intent_id','transaction_id','customer_id','subscription_id','invoice_id'] loop
    if jsonb_typeof(p_projection->key_) is distinct from 'string' then raise exception 'recurring_invoice_invalid'; end if;
  end loop;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into intent from editorlm_private.purchase_intents where id=p_intent and account_id=p_owner and kind='base';
  if not found then raise exception 'recurring_invoice_owner_invalid'; end if;
  perform editorlm_private.require_payment_environment(intent.environment);
  select * into prior from editorlm_private.subscription_renewal_invoices
    where environment=intent.environment and transaction_id=p_projection->>'transaction_id';
  if found then
    if prior.intent_id<>p_intent or prior.account_id<>p_owner or prior.projection-'subscription_state' is distinct from p_projection-'subscription_state'
      then raise exception 'recurring_invoice_conflict'; end if;
    return to_jsonb(prior);
  end if;
  begin
    starts_:=(p_projection->>'paid_start')::timestamptz; ends_:=(p_projection->>'paid_end')::timestamptz;
    anchor_:=(p_projection->>'anchor')::timestamptz; provider_anchor_:=(p_projection->>'provider_anchor')::timestamptz;
    paid_:=(p_projection->>'paid_at')::timestamptz; change_:=(p_projection#>>'{correlation,editorlm_renewal_change_id}')::uuid;
  exception when others then raise exception 'recurring_invoice_invalid'; end;
  if not (isfinite(starts_) and isfinite(ends_) and isfinite(anchor_) and isfinite(provider_anchor_) and isfinite(paid_))
    or paid_>clock_timestamp()+interval '5 seconds' then raise exception 'recurring_invoice_invalid'; end if;
  context_:=editorlm_private.recurring_invoice_context(p_owner,p_intent,starts_,change_);
  terms_:=editorlm_private.subscription_invoice_terms(p_intent,starts_,change_);
  if p_projection->>'transaction_id'=intent.transaction_id or p_projection->>'customer_id'<>intent.customer_id
    or p_projection->>'subscription_id'<>context_->>'subscription_id' or p_projection->'correlation'<>context_->'provider_custom_data'
    or anchor_<>(context_->>'anchor')::timestamptz or provider_anchor_<>(context_->>'provider_anchor')::timestamptz
    or starts_<(terms_->>'initial_paid_end')::timestamptz then raise exception 'recurring_invoice_terms_changed'; end if;
  perform 1 from editorlm_private.current_subscription_credit_period(anchor_,starts_,ends_,context_#>>'{offer,billing_cycle}',starts_);
  expected_:=jsonb_build_array(context_->'offer')||(context_->'addon_offers');
  if jsonb_array_length(expected_)<>jsonb_array_length(p_projection->'items') then raise exception 'recurring_invoice_items_changed'; end if;
  for line_ in select value from jsonb_array_elements(p_projection->'items') loop
    if jsonb_typeof(line_)<>'object' or (select array_agg(k order by k) from jsonb_object_keys(line_) k) is distinct from
      array['amount_minor','kind','line_id','product_id','provider_price_id','subtotal_minor','tax_minor']::text[]
      then raise exception 'recurring_invoice_invalid'; end if;
    foreach key_ in array array['amount_minor','subtotal_minor','tax_minor'] loop
      if (jsonb_typeof(line_->key_)='string' and line_->>key_ ~ '^(0|[1-9][0-9]{0,11})$') is not true
        then raise exception 'recurring_invoice_invalid'; end if;
    end loop;
    if (line_->>'line_id' ~ '^txnitm_[a-z0-9]{26}$') is not true or line_->>'line_id'=any(lines_)
      or line_->>'provider_price_id'=any(prices_) then raise exception 'recurring_invoice_items_changed'; end if;
    select value into offer_ from jsonb_array_elements(expected_) where value->>'provider_price_id'=line_->>'provider_price_id';
    if not found or (line_->'kind',line_->'product_id',line_->'amount_minor') is distinct from
      (offer_->'kind',offer_->'product_id',offer_->'amount_minor') then raise exception 'recurring_invoice_items_changed'; end if;
    if (line_->>'subtotal_minor')::bigint+(line_->>'tax_minor')::bigint<>(line_->>'amount_minor')::bigint
      then raise exception 'recurring_invoice_invalid'; end if;
    prices_:=array_append(prices_,line_->>'provider_price_id');lines_:=array_append(lines_,line_->>'line_id');
    total_:=total_+(line_->>'amount_minor')::bigint;subtotal_:=subtotal_+(line_->>'subtotal_minor')::bigint;tax_:=tax_+(line_->>'tax_minor')::bigint;
  end loop;
  if total_<>(p_projection->>'amount_minor')::bigint or subtotal_<>(p_projection->>'subtotal_minor')::bigint
    or tax_<>(p_projection->>'tax_minor')::bigint or total_<>(p_projection->>'cash_minor')::bigint+(p_projection->>'credit_minor')::bigint
    then raise exception 'recurring_invoice_invalid'; end if;
  if exists(select 1 from editorlm_private.settled_purchases where environment=intent.environment and transaction_id=p_projection->>'transaction_id')
    or exists(select 1 from editorlm_private.subscription_addon_payments where environment=intent.environment and transaction_id=p_projection->>'transaction_id')
    then raise exception 'recurring_invoice_transaction_used'; end if;
  insert into editorlm_private.subscription_renewal_invoices(environment,transaction_id,intent_id,account_id,subscription_id,projection,evidence_sha256)
    values(intent.environment,p_projection->>'transaction_id',p_intent,p_owner,p_projection->>'subscription_id',p_projection,p_evidence) returning * into prior;
  return to_jsonb(prior);
end $$;
revoke all on function editorlm_private.subscription_invoice_terms(uuid,timestamptz,uuid),
  editorlm_private.recurring_invoice_context(uuid,uuid,timestamptz,uuid),editorlm_private.record_recurring_invoice(uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.recurring_invoice_base_observation(p_environment text,p_intent uuid,p_transaction text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare invoice_ jsonb; base_ jsonb; result_ jsonb;
begin
  select projection into invoice_ from editorlm_private.subscription_renewal_invoices
    where environment=p_environment and intent_id=p_intent and transaction_id=p_transaction;
  if not found then raise exception 'recurring_invoice_required'; end if;
  select value into strict base_ from jsonb_array_elements(invoice_->'items') where value->>'kind'='base';
  result_:=jsonb_build_object('status','paid','currency','USD','tax_mode','included','quantity',1,
    'line_count',jsonb_array_length(invoice_->'items'),'invoice_reference',p_transaction,
    'transaction_id',p_transaction,'customer_id',invoice_->'customer_id','subscription_id',invoice_->'subscription_id',
    'subscription_state',invoice_->'subscription_state','invoice_id',invoice_->'invoice_id',
    'line_id',base_->'line_id','product_id',base_->'product_id','provider_price_id',base_->'provider_price_id',
    'amount_minor',base_->'amount_minor','paid_at',invoice_->'paid_at','paid_start',invoice_->'paid_start',
    'paid_end',invoice_->'paid_end','anchor',invoice_->'anchor');
  if invoice_#>>'{correlation,editorlm_renewal_change_id}' is not null then
    result_:=result_||jsonb_build_object('renewal_change_id',invoice_#>'{correlation,editorlm_renewal_change_id}');
  end if;
  return result_;
end $$;

-- One immutable paid period for each addon line, tied to the same base posting.
-- The stored amount is gross for this line; funding belongs to its invoice.
create table editorlm_private.subscription_addon_renewals (
  environment text not null,
  transaction_id text not null,
  line_id text not null,
  preparation_id uuid not null references editorlm_private.subscription_addon_preparations(id),
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  account_id uuid not null references public.editorlm_accounts(id),
  subscription_id text not null,
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  paid_start timestamptz not null,
  paid_end timestamptz not null check(paid_end>paid_start),
  disposition text not null check(disposition in ('settled','account_review','subscription_review')),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,transaction_id,line_id),
  unique(environment,transaction_id,preparation_id),
  foreign key(environment,transaction_id) references editorlm_private.subscription_renewal_invoices(environment,transaction_id),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id)
);
revoke all on editorlm_private.subscription_addon_renewals
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_renewal_immutable before update or delete or truncate on editorlm_private.subscription_addon_renewals
  for each statement execute function editorlm_private.guard_payment_event();

create or replace function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
language sql stable security definer set search_path=pg_catalog as $$
  with paid as (
    select a.id,a.account_id,a.environment,a.subscription_id,a.offer,
      (p.projection->>'paid_start')::timestamptz starts_at,(p.projection->>'paid_end')::timestamptz ends_at
    from editorlm_private.subscription_addon_preparations a
    join editorlm_private.subscription_addon_payments p on p.preparation_id=a.id
    join editorlm_private.subscription_addon_settlements r on r.preparation_id=a.id and r.disposition='settled'
    where a.account_id=p_owner
    union all
    select r.preparation_id,r.account_id,r.environment,r.subscription_id,r.offer,r.paid_start,r.paid_end
    from editorlm_private.subscription_addon_renewals r
    join editorlm_private.settled_purchases b on b.id=r.purchase_id and b.disposition='settled'
    where r.account_id=p_owner and r.disposition='settled'
  )
  select distinct on (p.id) p.id,p.offer->>'kind',p.offer,p.ends_at,
    s.state='retrying' and s.cancel_at is null and s.paid_until=p.ends_at
  from paid p join editorlm_private.payment_subscriptions s
    on (s.environment,s.subscription_id,s.account_id)=(p.environment,p.subscription_id,p.account_id)
  where editorlm_private.active_verified_account(p_owner)
    and s.state in ('active','retrying') and s.ended_at is null and (s.cancel_at is null or s.cancel_at>p_at)
    and p.starts_at<=p_at and (p.ends_at>p_at or (s.state='retrying' and s.paid_until=p.ends_at and s.cancel_at is null))
    and exists(select 1 from editorlm_private.settled_purchases b
      where b.account_id=p_owner and (b.environment,b.subscription_id)=(p.environment,p.subscription_id)
        and b.kind='base' and b.disposition='settled' and editorlm_private.assignment_access_allowed(b.assignment_id,p_at))
    and not exists(select 1 from editorlm_private.payment_dispute_holds h where h.account_id=p_owner and h.resolved_at is null)
  order by p.id,p.ends_at desc
$$;

create function editorlm_private.settle_recurring_invoice(p_environment text,p_event text,p_worker uuid,p_token uuid,
  p_intent uuid,p_projection jsonb,p_evidence jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare owner_ uuid; receipt_ jsonb; invoice_ jsonb; result_ jsonb; base_ editorlm_private.settled_purchases;
  line_ jsonb; addition_ editorlm_private.subscription_addon_preparations; disposition_ text;
  count_ integer:=0; inserted_ integer; deadline_ timestamptz;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform editorlm_private.require_payment_environment(p_environment);
  select account_id into owner_ from editorlm_private.purchase_intents where id=p_intent and environment=p_environment;
  if not found then raise exception 'payment_purchase_missing'; end if;
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  select lease_until into deadline_ from editorlm_private.payment_events
    where environment=p_environment and event_id=p_event for update;
  receipt_:=editorlm_private.record_recurring_invoice(owner_,p_intent,p_projection,p_evidence);
  invoice_:=receipt_->'projection';
  result_:=editorlm_private.settle_purchase_payment(p_environment,p_event,p_worker,p_token,p_intent,
    editorlm_private.recurring_invoice_base_observation(p_environment,p_intent,invoice_->>'transaction_id'),
    encode(sha256(convert_to(p_evidence::text,'UTF8')),'hex'),true);
  select * into strict base_ from editorlm_private.settled_purchases where id=(result_->>'purchase_id')::uuid;
  disposition_:=base_.disposition;
  if not editorlm_private.active_verified_account(owner_) then disposition_:='account_review'; end if;
  for line_ in select value from jsonb_array_elements(invoice_->'items') where value->>'kind'<>'base' loop
    -- Link the renewal to a previously authorized and financially verified item.
    select a.* into addition_ from editorlm_private.subscription_addon_preparations a
      join editorlm_private.subscription_addon_payments p on p.preparation_id=a.id
      join editorlm_private.subscription_addon_sends s on s.preparation_id=a.id
      where (a.account_id,a.environment,a.subscription_id)=(owner_,p_environment,base_.subscription_id)
        and a.offer->>'provider_price_id'=line_->>'provider_price_id'
        and s.authorized_at<=base_.paid_start order by s.authorized_at desc,a.id desc limit 1;
    if not found then raise exception 'recurring_invoice_addon_missing'; end if;
    insert into editorlm_private.subscription_addon_renewals(environment,transaction_id,line_id,preparation_id,purchase_id,
      account_id,subscription_id,offer,paid_start,paid_end,disposition)
      values(p_environment,base_.transaction_id,line_->>'line_id',addition_.id,base_.id,
        owner_,base_.subscription_id,addition_.offer,base_.paid_start,base_.paid_end,disposition_)
      on conflict(environment,transaction_id,line_id) do nothing;
    get diagnostics inserted_=row_count;
    if inserted_>0 and disposition_<>'settled' then
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('addon-payment-review:'||base_.id::text||':'||(line_->>'line_id'),owner_,'paid_addon_'||disposition_)
        on conflict(operation_key) do nothing;
    end if;
    count_:=count_+1;
  end loop;
  -- This is in the same transaction as the base posting and event receipt.
  -- A late failure rolls all of them back, including event completion.
  perform editorlm_private.sync_plan_capabilities(owner_);
  if deadline_ is not null and deadline_<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  return result_||jsonb_build_object('addon_lines',count_);
end $$;
revoke all on function editorlm_private.recurring_invoice_base_observation(text,uuid,text),
  editorlm_private.settle_recurring_invoice(text,text,uuid,uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_payments.settle_invoice(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_intent uuid,p_projection jsonb,p_evidence jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_payments.contract(p_target);
  return editorlm_private.settle_recurring_invoice(p_target->>'environment',p_event,p_worker,p_token,p_intent,p_projection,p_evidence);
end $$;
revoke all on function editorlm_payments.settle_invoice(jsonb,uuid,text,uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.settle_invoice(jsonb,uuid,text,uuid,uuid,jsonb,jsonb) to editorlm_payment_worker;
