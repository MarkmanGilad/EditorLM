-- Fresh-only integration of standalone addon payments into the existing
-- purchase/refund journal. An addon has its own preparation, never a fake base
-- checkout intent, base allocation or subscription period grant.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or exists(select 1 from editorlm_private.settled_purchases)
    or to_regprocedure('editorlm_private.invoice_refund_coverage(text,text)') is null
    then raise exception 'addon_purchases_require_fresh_installation'; end if;
end $$;

alter table editorlm_private.settled_purchases alter column intent_id drop not null;
alter table editorlm_private.settled_purchases add column addon_preparation_id uuid unique
  references editorlm_private.subscription_addon_preparations(id);
alter table editorlm_private.settled_purchases drop constraint settled_purchases_kind_check;
alter table editorlm_private.settled_purchases add constraint settled_purchases_kind_check check(kind in ('base','topup','service','addon'));
alter table editorlm_private.settled_purchases drop constraint settled_purchases_charge_kind_check;
alter table editorlm_private.settled_purchases add constraint settled_purchases_charge_kind_check check(charge_kind in ('initial','renewal','upgrade','addon'));
alter table editorlm_private.settled_purchases drop constraint settled_purchase_period_shape;
alter table editorlm_private.settled_purchases add constraint settled_purchase_period_shape
  check((kind in ('base','addon') and anchor is not null and paid_start is not null and paid_end is not null and paid_start>=anchor and paid_end>paid_start
    and isfinite(anchor) and isfinite(paid_end)) or (kind not in ('base','addon') and anchor is null and paid_start is null and paid_end is null));
alter table editorlm_private.settled_purchases drop constraint settled_purchase_charge_kind_shape;
alter table editorlm_private.settled_purchases add constraint settled_purchase_charge_kind_shape
  check(charge_kind='initial' or kind='base' or (kind='addon' and charge_kind='addon'));
alter table editorlm_private.settled_purchases add constraint settled_purchase_owned_source
  check((kind='addon' and charge_kind='addon' and intent_id is null and addon_preparation_id is not null
      and coalesce(offer->>'kind','') in ('capability','compute','storage') and coalesce((offer->>'credit_units')::bigint,-1)=0)
    or (kind<>'addon' and charge_kind<>'addon' and intent_id is not null and addon_preparation_id is null));

alter function editorlm_private.settle_addon_payment(uuid,uuid) rename to admit_addon_payment;
create function editorlm_private.settle_addon_payment(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item_ editorlm_private.subscription_addon_preparations; proof_ editorlm_private.subscription_addon_payments;
  prior_ editorlm_private.settled_purchases; result_ jsonb; facts_ jsonb; hash_ text;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item_ from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  select * into proof_ from editorlm_private.subscription_addon_payments where preparation_id=p_id;
  if not found then raise exception 'addon_payment_required'; end if;
  perform editorlm_private.require_payment_environment(item_.environment);
  result_:=editorlm_private.admit_addon_payment(p_owner,p_id);
  facts_:=proof_.projection||jsonb_build_object('status','paid','quantity',1,'line_count',1,'tax_mode','included',
    'amount_minor',proof_.projection->'charge_minor','anchor',proof_.projection->'provider_first_billed_at',
    'payment_funding',jsonb_build_object('cash_minor',proof_.projection->'due_minor',
      'credit_minor',proof_.projection->'existing_credit_applied_minor'));
  hash_:=encode(sha256(convert_to(facts_::text,'UTF8')),'hex');
  select * into prior_ from editorlm_private.settled_purchases where addon_preparation_id=p_id;
  if found then
    if (prior_.account_id,prior_.environment,prior_.transaction_id,prior_.facts_sha256,prior_.disposition)
      is distinct from (p_owner,item_.environment,proof_.transaction_id,hash_,result_->>'disposition')
      then raise exception 'addon_purchase_conflict'; end if;
    return result_;
  end if;
  insert into editorlm_private.settled_purchases(id,intent_id,addon_preparation_id,charge_kind,offer,account_id,environment,
    transaction_id,line_id,invoice_id,kind,subscription_id,facts,facts_sha256,evidence_sha256,
    paid_at,anchor,paid_start,paid_end,disposition)
    values(gen_random_uuid(),null,p_id,'addon',item_.offer,p_owner,item_.environment,proof_.transaction_id,
      proof_.projection->>'line_id',proof_.projection->>'invoice_id','addon',item_.subscription_id,facts_,hash_,
      encode(sha256(convert_to(proof_.evidence_sha256::text,'UTF8')),'hex'),
      (proof_.projection->>'paid_at')::timestamptz,(proof_.projection->>'provider_first_billed_at')::timestamptz,
      (proof_.projection->>'paid_start')::timestamptz,(proof_.projection->>'paid_end')::timestamptz,result_->>'disposition');
  -- Admission and the financial purchase remain in one transaction. A late
  -- purchase or capability failure rolls back the addon and event receipts too.
  perform editorlm_private.sync_plan_capabilities(p_owner);
  return result_;
end $$;

alter function editorlm_private.invoice_payment_lines(text,text) rename to base_invoice_payment_lines;
create function editorlm_private.invoice_payment_lines(p_environment text,p_transaction text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result_ jsonb; purchase_ editorlm_private.settled_purchases;
begin
  result_:=editorlm_private.base_invoice_payment_lines(p_environment,p_transaction);
  select * into purchase_ from editorlm_private.settled_purchases
    where environment=p_environment and transaction_id=p_transaction and kind='addon';
  if found then
    result_:=result_||jsonb_build_object('addon_preparation_id',purchase_.addon_preparation_id,
      'lines',jsonb_build_array(jsonb_build_object('line_id',purchase_.line_id,'kind',purchase_.offer->'kind',
        'amount_minor',purchase_.facts->'amount_minor')));
  end if;
  return result_;
end $$;
revoke all on function editorlm_private.settle_addon_payment(uuid,uuid),editorlm_private.invoice_payment_lines(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create or replace function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
language sql stable security definer set search_path=pg_catalog as $$
  with paid as (
    select a.id,a.account_id,a.environment,a.subscription_id,a.offer,
      (p.projection->>'paid_start')::timestamptz starts_at,(p.projection->>'paid_end')::timestamptz ends_at
    from editorlm_private.subscription_addon_preparations a
    join editorlm_private.subscription_addon_payments p on p.preparation_id=a.id
    join editorlm_private.subscription_addon_settlements r on r.preparation_id=a.id and r.disposition='settled'
    join editorlm_private.settled_purchases original on original.addon_preparation_id=a.id
      and original.kind='addon' and original.disposition='settled'
    where a.account_id=p_owner and editorlm_private.purchase_rights_allowed(original.id)
    union all
    select r.preparation_id,r.account_id,r.environment,r.subscription_id,r.offer,r.paid_start,r.paid_end
    from editorlm_private.subscription_addon_renewals r
    join editorlm_private.settled_purchases b on b.id=r.purchase_id and b.disposition='settled'
    where r.account_id=p_owner and r.disposition='settled' and exists(
      select 1 from jsonb_array_elements(editorlm_private.invoice_refund_coverage(r.environment,r.transaction_id)) c
      where c->>'line_id'=r.line_id and c->>'disposition' in ('existing_rights_unchanged','retained_partial_payment'))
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

-- Refund processing can refresh capabilities while the account is suspended.
-- Reviewed reactivation must refresh the derived cache after dispute guards
-- have accepted the status change; it never changes the underlying grants.
create function editorlm_private.refresh_reactivated_capabilities() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.status='active' and old.status is distinct from new.status then
    perform editorlm_private.sync_plan_capabilities(new.id);
  end if;
  return new;
end $$;
create trigger refresh_reactivated_capabilities after update of status on public.editorlm_accounts
  for each row execute function editorlm_private.refresh_reactivated_capabilities();
revoke all on function editorlm_private.refresh_reactivated_capabilities()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
