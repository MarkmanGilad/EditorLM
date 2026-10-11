-- Fresh-only complete upgrade invoices. Never apply to an existing installation.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.upgrade_paid_items_credit(jsonb,jsonb,timestamptz)') is null
    then raise exception 'upgrade_invoices_require_fresh_installation'; end if;
end $$;

create function editorlm_private.validate_upgrade_invoice(p_permission jsonb,p_projection jsonb,p_evidence jsonb)
returns void language plpgsql stable security definer set search_path=pg_catalog as $$
declare context_ jsonb:=p_permission->'context'; preview_ jsonb:=p_permission->'preview_projection';
  offers_ jsonb; sources_ jsonb; item_ jsonb; offer_ jsonb; source_ jsonb; credit_ jsonb;
  positive_ text[]:='{}';negative_ text[]:='{}';lines_ text[]:='{}';adjustments_ text[]:='{}';transactions_ text[]:='{}';
  quantity_ integer; amount_ bigint; subtotal_ bigint; tax_ bigint; new_ bigint:=0; old_ bigint:=0; expected_ bigint;
  sources_count_ integer; price_ text;
begin
  sources_:=context_->'paid_items';
  offers_:=jsonb_build_array(context_->'offer')||(context_#>'{intent,addon_offers}');
  if jsonb_typeof(sources_) is distinct from 'array' or jsonb_array_length(sources_)<2
    or jsonb_typeof(offers_) is distinct from 'array' or jsonb_array_length(offers_)<>jsonb_array_length(sources_)
    or jsonb_typeof(p_projection->'invoice_lines') is distinct from 'array'
    or jsonb_typeof(p_projection->'credit_adjustments') is distinct from 'array'
    then raise exception 'upgrade_invoice_invalid'; end if;
  expected_:=editorlm_private.upgrade_paid_items_credit(sources_,preview_->'paid_item_credits',
    (context_#>>'{quote,calculated_at}')::timestamptz);
  if expected_ is distinct from (p_projection->>'old_credit_minor')::bigint
    or exists(select 1 from jsonb_array_elements(sources_) x where x->>'transaction_id'=p_projection->>'transaction_id')
    then raise exception 'upgrade_invoice_invalid'; end if;
  select count(distinct x->>'transaction_id') into sources_count_ from jsonb_array_elements(sources_) x;
  if jsonb_array_length(p_evidence) not between 3+sources_count_ and 2+100*(1+sources_count_)
    or jsonb_array_length(p_projection->'invoice_lines') not between jsonb_array_length(offers_) and 2*jsonb_array_length(offers_)
    then raise exception 'upgrade_invoice_invalid'; end if;
  for item_ in select value from jsonb_array_elements(p_projection->'invoice_lines') loop
    if jsonb_typeof(item_) is distinct from 'object' or not (item_ ?& array['line_id','provider_price_id','product_id','kind',
        'quantity','amount_minor','subtotal_minor','tax_minor'])
      or item_-array['line_id','provider_price_id','product_id','kind','quantity','amount_minor','subtotal_minor','tax_minor']<>'{}'
      or jsonb_typeof(item_->'quantity') is distinct from 'number' or item_->>'quantity' not in ('1','-1')
      or (jsonb_typeof(item_->'line_id')='string' and item_->>'line_id' ~ '^txnitm_[a-z0-9]{26}$') is not true
      or item_->>'line_id'=any(lines_)
      or exists(select 1 from unnest(array['amount_minor','subtotal_minor','tax_minor']) k
        where jsonb_typeof(item_->k) is distinct from 'string' or (item_->>k ~ '^-?(0|[1-9][0-9]{0,11})$') is not true)
      then raise exception 'upgrade_invoice_invalid'; end if;
    lines_:=array_append(lines_,item_->>'line_id');quantity_:=(item_->>'quantity')::integer;
    price_:=item_->>'provider_price_id';amount_:=(item_->>'amount_minor')::bigint;
    subtotal_:=(item_->>'subtotal_minor')::bigint;tax_:=(item_->>'tax_minor')::bigint;
    if amount_<>subtotal_+tax_ or quantity_*amount_<0 or quantity_*subtotal_<0 or quantity_*tax_<0
      then raise exception 'upgrade_invoice_invalid'; end if;
    if quantity_=1 then
      select x into offer_ from jsonb_array_elements(offers_) x where x->>'provider_price_id'=price_;
      if offer_ is null or price_=any(positive_) or amount_ is distinct from (offer_->>'amount_minor')::bigint
        then raise exception 'upgrade_invoice_invalid'; end if;
      positive_:=array_append(positive_,price_);new_:=new_+amount_;
      if offer_->>'kind'='base' and item_->>'line_id' is distinct from p_projection->>'line_id'
        then raise exception 'upgrade_invoice_invalid'; end if;
    else
      select x into source_ from jsonb_array_elements(sources_) x where x#>>'{offer,provider_price_id}'=price_;
      select x into credit_ from jsonb_array_elements(preview_->'paid_item_credits') x where x->>'provider_price_id'=price_;
      offer_:=source_->'offer';
      if offer_ is null or price_=any(negative_) or amount_ is distinct from -(credit_->>'credit_minor')::bigint
        then raise exception 'upgrade_invoice_invalid'; end if;
      negative_:=array_append(negative_,price_);old_:=old_-amount_;
    end if;
    if item_->'product_id' is distinct from offer_->'product_id' or item_->'kind' is distinct from offer_->'kind'
      then raise exception 'upgrade_invoice_invalid'; end if;
  end loop;
  if cardinality(positive_)<>jsonb_array_length(offers_) or new_ is distinct from (p_projection->>'new_cycle_amount_minor')::bigint
    then raise exception 'upgrade_invoice_invalid'; end if;
  if cardinality(negative_)>0 then
    if p_projection->'credit_adjustments'<>'[]' or old_<>expected_
      or exists(select 1 from jsonb_array_elements(preview_->'paid_item_credits') x
        where (x->>'credit_minor')::bigint>0 and not (x->>'provider_price_id'=any(negative_)))
      then raise exception 'upgrade_invoice_invalid'; end if;
  else
    for item_ in select value from jsonb_array_elements(p_projection->'credit_adjustments') loop
      if jsonb_typeof(item_) is distinct from 'object' or not (item_ ?& array['transaction_id','adjustment_id'])
        or item_-array['transaction_id','adjustment_id']<>'{}'
        or (jsonb_typeof(item_->'adjustment_id')='string' and item_->>'adjustment_id' ~ '^adj_[a-z0-9]{26}$') is not true
        or item_->>'adjustment_id'=any(adjustments_)
        or not exists(select 1 from jsonb_array_elements(preview_->'paid_item_credits') x
          where x->'transaction_id'=item_->'transaction_id' and (x->>'credit_minor')::bigint>0)
        then raise exception 'upgrade_invoice_invalid'; end if;
      adjustments_:=array_append(adjustments_,item_->>'adjustment_id');
      transactions_:=array_append(transactions_,item_->>'transaction_id');
    end loop;
    if exists(select 1 from jsonb_array_elements(preview_->'paid_item_credits') x
      where (x->>'credit_minor')::bigint>0 and not (x->>'transaction_id'=any(transactions_)))
      then raise exception 'upgrade_invoice_invalid'; end if;
  end if;
end $$;

-- Preserve aggregate funding in subscription_upgrade_payments. The base
-- purchase contains only its own gross line value, as required by refunds.
-- No invoice cash or customer credit is assigned to a particular item.
create function editorlm_private.upgrade_purchase_facts(p_projection jsonb) returns jsonb
language plpgsql immutable set search_path=pg_catalog as $$
declare line_ jsonb; count_ integer;
begin
  if not (p_projection ? 'invoice_lines') then return p_projection; end if;
  select x into strict line_ from jsonb_array_elements(p_projection->'invoice_lines') x
    where x->>'quantity'='1' and x->>'kind'='base' and x->'line_id'=p_projection->'line_id';
  select count(*) into count_ from jsonb_array_elements(p_projection->'invoice_lines') x where x->>'quantity'='1';
  return (p_projection-array['invoice_lines','credit_adjustments','old_credit_minor','existing_credit_applied_minor',
    'due_minor','future_credit_minor'])||jsonb_build_object('new_cycle_amount_minor',line_->'amount_minor',
      'invoice_reference',p_projection->'transaction_id','line_count',count_);
end $$;

create table editorlm_private.subscription_addon_upgrades (
  environment text not null,
  transaction_id text not null,
  line_id text not null,
  upgrade_id uuid not null references editorlm_private.subscription_upgrade_payments(preparation_id),
  preparation_id uuid not null references editorlm_private.subscription_addon_preparations(id),
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  account_id uuid not null references public.editorlm_accounts(id),
  subscription_id text not null,
  offer jsonb not null check(jsonb_typeof(offer)='object'),
  paid_start timestamptz not null,
  paid_end timestamptz not null check(paid_end>paid_start and isfinite(paid_start) and isfinite(paid_end)),
  source_transaction_id text not null,
  source_line_id text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,transaction_id,line_id),
  unique(environment,transaction_id,preparation_id),
  unique(environment,source_transaction_id,source_line_id),
  foreign key(environment,transaction_id) references editorlm_private.subscription_upgrade_payments(environment,transaction_id),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id)
);
revoke all on editorlm_private.subscription_addon_upgrades
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_upgrade_immutable before update or delete or truncate on editorlm_private.subscription_addon_upgrades
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.capture_upgrade_addon_periods() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare proof_ editorlm_private.subscription_upgrade_payments; preparation_ editorlm_private.subscription_upgrade_preparations;
  source_ jsonb; line_ jsonb; original_ uuid;
begin
  if new.kind<>'base' or new.charge_kind<>'upgrade' or not (new.facts ? 'invoice_reference') then return new; end if;
  select * into strict proof_ from editorlm_private.subscription_upgrade_payments
    where (environment,transaction_id)=(new.environment,new.transaction_id);
  select * into strict preparation_ from editorlm_private.subscription_upgrade_preparations where id=proof_.preparation_id;
  if preparation_.paid_items='[]' then return new; end if;
  if new.disposition<>'settled' or preparation_.account_id<>new.account_id
    then raise exception 'upgrade_invoice_account_invalid'; end if;
  for source_ in select value from jsonb_array_elements(preparation_.paid_items) where value#>>'{offer,kind}'<>'base' loop
    select x into strict line_ from jsonb_array_elements(proof_.projection->'invoice_lines') x
      where x->>'quantity'='1' and x->>'provider_price_id'=source_#>>'{offer,provider_price_id}';
    select id into strict original_ from (
      select p.addon_preparation_id id from editorlm_private.settled_purchases p
        where p.account_id=new.account_id and p.environment=new.environment and p.subscription_id=new.subscription_id
          and p.kind='addon' and p.disposition='settled' and p.offer=source_->'offer'
          and p.transaction_id=source_->>'transaction_id' and p.line_id=source_->>'line_id'
      union all
      select r.preparation_id from editorlm_private.subscription_addon_renewals r
        where r.account_id=new.account_id and r.environment=new.environment and r.subscription_id=new.subscription_id
          and r.disposition='settled' and r.offer=source_->'offer'
          and r.transaction_id=source_->>'transaction_id' and r.line_id=source_->>'line_id'
      union all
      select r.preparation_id from editorlm_private.subscription_addon_upgrades r
        where r.account_id=new.account_id and r.environment=new.environment and r.subscription_id=new.subscription_id
          and r.offer=source_->'offer' and r.transaction_id=source_->>'transaction_id' and r.line_id=source_->>'line_id'
    ) owned;
    insert into editorlm_private.subscription_addon_upgrades(environment,transaction_id,line_id,upgrade_id,preparation_id,
      purchase_id,account_id,subscription_id,offer,paid_start,paid_end,source_transaction_id,source_line_id)
      values(new.environment,new.transaction_id,line_->>'line_id',proof_.preparation_id,original_,new.id,new.account_id,
        new.subscription_id,source_->'offer',new.paid_start,new.paid_end,source_->>'transaction_id',source_->>'line_id');
  end loop;
  return new;
end $$;
create trigger capture_upgrade_addon_periods after insert on editorlm_private.settled_purchases
  for each row execute function editorlm_private.capture_upgrade_addon_periods();

alter function editorlm_private.invoice_payment_lines(text,text) rename to pre_upgrade_invoice_payment_lines;
create function editorlm_private.invoice_payment_lines(p_environment text,p_transaction text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb; proof_ jsonb; lines_ jsonb;
begin
  result_:=editorlm_private.pre_upgrade_invoice_payment_lines(p_environment,p_transaction);
  select projection into proof_ from editorlm_private.subscription_upgrade_payments
    where environment=p_environment and transaction_id=p_transaction;
  if proof_ ? 'invoice_lines' and result_ is not null then
    select jsonb_agg(jsonb_build_object('line_id',x->'line_id','kind',x->'kind','amount_minor',x->'amount_minor')
      order by x->>'line_id') into lines_ from jsonb_array_elements(proof_->'invoice_lines') x where x->>'quantity'='1';
    result_:=jsonb_set(result_,'{lines}',lines_);
  end if;
  return result_;
end $$;

revoke all on function editorlm_private.validate_upgrade_invoice(jsonb,jsonb,jsonb),
  editorlm_private.upgrade_purchase_facts(jsonb),editorlm_private.capture_upgrade_addon_periods(),
  editorlm_private.pre_upgrade_invoice_payment_lines(text,text),editorlm_private.invoice_payment_lines(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Existing account locks, consent, event receipts and allocation rules remain
-- the authority. Only invoice admission, line facts and addon periods expand.

create or replace function editorlm_private.record_subscription_upgrade_payment(p_owner uuid,p_action uuid,p_projection jsonb,p_evidence jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare preparation editorlm_private.subscription_upgrade_preparations; permission editorlm_private.subscription_upgrade_sends;
  previous editorlm_private.subscription_upgrade_payments; expected jsonb; key_ text;
  paid timestamptz; starts timestamptz; ends timestamptz; anchor_ timestamptz; original_anchor timestamptz;
begin
  if (jsonb_typeof(p_projection)='object' and jsonb_typeof(p_evidence)='array') is not true
    then raise exception 'upgrade_payment_invalid'; end if;
  if jsonb_array_length(p_evidence) not between 4 and (case when p_projection ? 'invoice_lines' then 10102 else 202 end) or exists(
    select 1 from jsonb_array_elements(p_evidence) value where jsonb_typeof(value)<>'string'
      or (value#>>'{}' ~ '^[a-f0-9]{64}$') is not true)
    then raise exception 'upgrade_payment_invalid'; end if;
  if (select array_agg(key order by key) from jsonb_object_keys(p_projection) key) is distinct from
    (select array_agg(key order by key) from unnest(array['preparation_id','dispatch_id','quote_sha256',
      'transaction_id','subscription_id','customer_id','invoice_id','line_id','provider_price_id',
      'product_id','currency','new_cycle_amount_minor','old_credit_minor','existing_credit_applied_minor',
      'due_minor','future_credit_minor','paid_at','provider_first_billed_at','credit_anchor','paid_start','paid_end']||
      case when p_projection ? 'invoice_lines' then array['invoice_lines','credit_adjustments'] else array['adjustment_id'] end) key)
    then raise exception 'upgrade_payment_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into preparation from editorlm_private.subscription_upgrade_preparations where id=p_action and account_id=p_owner;
  if not found then raise exception 'upgrade_not_found'; end if;
  select * into permission from editorlm_private.subscription_upgrade_sends where preparation_id=p_action;
  if not found then raise exception 'upgrade_send_not_authorized'; end if;
  if (preparation.paid_items<>'[]') is distinct from (p_projection ? 'invoice_lines')
    then raise exception 'upgrade_invoice_invalid'; end if;
  if p_projection ? 'invoice_lines' then
    if permission.context->'paid_items' is distinct from preparation.paid_items
      then raise exception 'upgrade_invoice_invalid'; end if;
    perform editorlm_private.validate_upgrade_invoice(to_jsonb(permission),p_projection,p_evidence);
  end if;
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
    and (p_projection ? 'invoice_lines' or p_projection->'adjustment_id'='null'::jsonb or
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

create or replace function editorlm_private.settle_subscription_upgrade(p_owner uuid,p_action uuid) returns jsonb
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
  facts:=editorlm_private.upgrade_purchase_facts(proof.projection); anchor_:=(facts->>'credit_anchor')::timestamptz; end_:=(facts->>'paid_end')::timestamptz;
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

create or replace function editorlm_private.base_items_authorize_upgrade_send(p_owner uuid,p_action uuid,p_worker uuid,p_dispatch uuid,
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
  body:=jsonb_build_object('items',jsonb_build_array(jsonb_build_object('price_id',preparation.offer->>'provider_price_id','quantity',1))||
    coalesce((select jsonb_agg(jsonb_build_object('price_id',value->>'provider_price_id','quantity',1) order by ordinal)
      from jsonb_array_elements(coalesce(context_#>'{intent,addon_offers}','[]')) with ordinality as items(value,ordinal)),'[]'),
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

create or replace function editorlm_payments.save_upgrade_nonpayment(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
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
    and jsonb_typeof(p_hashes)='array' and jsonb_array_length(p_hashes)=3+(case when jsonb_array_length(coalesce(permission.context->'paid_items','[]'))>0
      then (select count(distinct x->>'transaction_id') from jsonb_array_elements(permission.context->'paid_items') x) else 1 end)
    and not exists(select 1 from jsonb_array_elements(p_hashes) v where jsonb_typeof(v)<>'string' or v#>>'{}' !~ '^[a-f0-9]{64}$')) is not true
    then raise exception 'upgrade_nonpayment_invalid'; end if;
  insert into editorlm_private.upgrade_nonpayment_reads(environment,event_id,lease_token,worker_id,preparation_id,request_sha256,projection,responses_sha256,result)
    values(p_target->>'environment',p_event,p_token,p_worker,scan_.preparation_id,hash_,p_projection,p_hashes,result_);
  return result_;
end $$;

create or replace function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
language sql stable security definer set search_path=pg_catalog as $$
  with paid as (
    select a.id,a.account_id,a.environment,a.subscription_id,a.offer,
      (p.projection->>'paid_start')::timestamptz starts_at,(p.projection->>'paid_end')::timestamptz ends_at,p.transaction_id,original.line_id
    from editorlm_private.subscription_addon_preparations a
    join editorlm_private.subscription_addon_payments p on p.preparation_id=a.id
    join editorlm_private.subscription_addon_settlements r on r.preparation_id=a.id and r.disposition='settled'
    join editorlm_private.settled_purchases original on original.addon_preparation_id=a.id
      and original.kind='addon' and original.disposition='settled'
    where a.account_id=p_owner and editorlm_private.purchase_rights_allowed(original.id)
    union all
    select r.preparation_id,r.account_id,r.environment,r.subscription_id,r.offer,r.paid_start,r.paid_end,r.transaction_id,r.line_id
    from editorlm_private.subscription_addon_renewals r
    join editorlm_private.settled_purchases b on b.id=r.purchase_id and b.disposition='settled'
    where r.account_id=p_owner and r.disposition='settled' and exists(
      select 1 from jsonb_array_elements(editorlm_private.invoice_refund_coverage(r.environment,r.transaction_id)) c
      where c->>'line_id'=r.line_id and c->>'disposition' in ('existing_rights_unchanged','retained_partial_payment'))
    union all
    select r.preparation_id,r.account_id,r.environment,r.subscription_id,r.offer,r.paid_start,r.paid_end,r.transaction_id,r.line_id
    from editorlm_private.subscription_addon_upgrades r
    join editorlm_private.settled_purchases b on b.id=r.purchase_id and b.disposition='settled'
    where r.account_id=p_owner and exists(
      select 1 from jsonb_array_elements(editorlm_private.invoice_refund_coverage(r.environment,r.transaction_id)) c
      where c->>'line_id'=r.line_id and c->>'disposition' in ('existing_rights_unchanged','retained_partial_payment'))
  )
  select distinct on (p.id) p.id,p.offer->>'kind',p.offer,p.ends_at,
    s.state='retrying' and s.cancel_at is null and s.paid_until=p.ends_at
  from paid p join editorlm_private.payment_subscriptions s
    on (s.environment,s.subscription_id,s.account_id)=(p.environment,p.subscription_id,p.account_id)
  where not exists(select 1 from editorlm_private.subscription_addon_upgrades replacement
      where (replacement.environment,replacement.source_transaction_id,replacement.source_line_id)=(p.environment,p.transaction_id,p.line_id)
        and replacement.paid_start<=p_at)
    and editorlm_private.active_verified_account(p_owner)
    and s.state in ('active','retrying') and s.ended_at is null and (s.cancel_at is null or s.cancel_at>p_at)
    and p.starts_at<=p_at and (p.ends_at>p_at or (s.state='retrying' and s.paid_until=p.ends_at and s.cancel_at is null))
    and exists(select 1 from editorlm_private.settled_purchases b
      where b.account_id=p_owner and (b.environment,b.subscription_id)=(p.environment,p.subscription_id)
        and b.kind='base' and b.disposition='settled' and editorlm_private.assignment_access_allowed(b.assignment_id,p_at))
    and not exists(select 1 from editorlm_private.payment_dispute_holds h where h.account_id=p_owner and h.resolved_at is null)
  order by p.id,p.ends_at desc
$$;

create or replace function editorlm_private.upgrade_paid_item_sources(p_owner uuid,p_purchase uuid,p_at timestamptz)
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
      union all
      select a.offer,a.transaction_id,a.line_id,a.paid_start,a.paid_end,item->>'amount_minor'
      from editorlm_private.subscription_addon_upgrades a
      join editorlm_private.settled_purchases b on b.id=a.purchase_id and b.disposition='settled'
      join editorlm_private.subscription_upgrade_payments i on (i.environment,i.transaction_id)=(a.environment,a.transaction_id)
      cross join lateral jsonb_array_elements(i.projection->'invoice_lines') item
      where a.account_id=p_owner and a.environment=base_.environment and a.subscription_id=base_.subscription_id
        and a.offer=offer_ and a.paid_start<=p_at and a.paid_end>p_at and item->>'quantity'='1' and item->>'line_id'=a.line_id
    ) p where not exists(select 1 from editorlm_private.subscription_addon_upgrades replacement
      where replacement.environment=base_.environment and replacement.source_transaction_id=p.transaction_id
        and replacement.source_line_id=p.line_id and replacement.paid_start<=p_at);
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

-- Full invoice admission and atomic addon period creation are now installed.
-- Keep the existing consent, current-quote and one-use send guards.
create or replace function editorlm_private.authorize_subscription_upgrade_send(p_owner uuid,p_action uuid,p_worker uuid,p_dispatch uuid,
  p_projection jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  return editorlm_private.base_items_authorize_upgrade_send(p_owner,p_action,p_worker,p_dispatch,p_projection,p_evidence);
end $$;
