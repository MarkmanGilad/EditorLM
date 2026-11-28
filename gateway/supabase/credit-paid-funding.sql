-- Fresh-only paid source attribution in the existing credit ledger. There is
-- deliberately no grant API: the verified-payment writer is a separate gate.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'paid_funding_requires_fresh_installation'; end if;
end $$;

-- Every boundary is derived from the original anchor, never from an already
-- clipped February/30-day boundary. All arithmetic is on a UTC timestamp.
create function editorlm_private.credit_month_boundary(p_anchor timestamptz,p_month integer)
returns timestamptz language plpgsql immutable set search_path=pg_catalog as $$
declare anchor_utc timestamp; month_start timestamp; last_day integer;
begin
  if (p_anchor is not null and isfinite(p_anchor) and p_month is not null and p_month>=0
    and extract(year from p_anchor at time zone 'UTC')>=1) is not true
    then raise exception 'credit_calendar_invalid'; end if;
  anchor_utc:=p_anchor at time zone 'UTC';
  month_start:=date_trunc('month',anchor_utc)+make_interval(months=>p_month);
  last_day:=extract(day from month_start+interval '1 month'-interval '1 day')::integer;
  return (month_start+make_interval(days=>least(extract(day from anchor_utc)::integer,last_day)-1)
    +(anchor_utc-date_trunc('day',anchor_utc))) at time zone 'UTC';
exception when datetime_field_overflow or interval_field_overflow or numeric_value_out_of_range then
  raise exception 'credit_calendar_invalid';
end $$;

-- Pure selection, not a grant or proof of payment. A future verified-payment
-- writer must supply the original anchor and the exact confirmed paid window,
-- then record only this current period atomically with its business receipt.
create function editorlm_private.current_subscription_credit_period(
  p_anchor timestamptz,p_paid_start timestamptz,p_paid_end timestamptz,p_cycle text,p_at timestamptz
) returns table(period_start timestamptz,period_end timestamptz,anchor_month integer,paid_month integer)
language plpgsql immutable set search_path=pg_catalog as $$
declare anchor_utc timestamp; paid_utc timestamp; at_utc timestamp; start_month integer; current_month integer;
  span integer; boundary timestamptz;
begin
  if (p_anchor is not null and isfinite(p_anchor) and p_paid_start is not null and isfinite(p_paid_start)
    and p_paid_end is not null and isfinite(p_paid_end) and p_at is not null and isfinite(p_at)
    and p_cycle in ('month','year') and p_paid_start>=p_anchor and p_paid_end>p_paid_start) is not true
    then raise exception 'subscription_paid_window_invalid'; end if;
  anchor_utc:=p_anchor at time zone 'UTC';
  paid_utc:=p_paid_start at time zone 'UTC';
  start_month:=(extract(year from paid_utc)::integer-extract(year from anchor_utc)::integer)*12
    +extract(month from paid_utc)::integer-extract(month from anchor_utc)::integer;
  span:=case p_cycle when 'year' then 12 else 1 end;
  if p_paid_start is distinct from editorlm_private.credit_month_boundary(p_anchor,start_month)
    or p_paid_end is distinct from editorlm_private.credit_month_boundary(p_anchor,start_month+span)
    then raise exception 'subscription_paid_window_invalid'; end if;
  -- No historic catch-up, advance grant or new month starting on delivery day.
  if p_at<p_paid_start or p_at>=p_paid_end then return; end if;
  at_utc:=p_at at time zone 'UTC';
  current_month:=(extract(year from at_utc)::integer-extract(year from anchor_utc)::integer)*12
    +extract(month from at_utc)::integer-extract(month from anchor_utc)::integer;
  boundary:=editorlm_private.credit_month_boundary(p_anchor,current_month);
  if boundary>p_at then
    current_month:=current_month-1;
    boundary:=editorlm_private.credit_month_boundary(p_anchor,current_month);
  end if;
  return query select boundary,editorlm_private.credit_month_boundary(p_anchor,current_month+1),
    current_month,current_month-start_month+1;
end $$;

create table editorlm_private.paid_credit_allocations (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  grant_entry_id bigint not null unique references public.credit_ledger(id) on delete restrict,
  environment text not null check(environment in ('sandbox','live')),
  transaction_id text not null check(transaction_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  line_id text not null check(line_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  subscription_id text not null check(subscription_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  kind text not null check(kind in ('subscription','topup')),
  credit_units bigint not null check(credit_units between 1 and 1000000000000),
  used_units bigint not null default 0 check(used_units>=0),
  reserved_units bigint not null default 0 check(reserved_units>=0),
  cancelled_units bigint not null default 0 check(cancelled_units>=0),
  period_start timestamptz,
  period_end timestamptz,
  purchased_at timestamptz not null check(isfinite(purchased_at)),
  expires_at timestamptz check(isfinite(expires_at)),
  unique(account_id,id),
  check(used_units+reserved_units+cancelled_units<=credit_units),
  check((kind='subscription' and period_start is not null and period_end is not null
      and isfinite(period_start) and isfinite(period_end) and period_start<period_end
      and expires_at is not null and expires_at<=period_end)
    or (kind='topup' and period_start is null and period_end is null))
);
create unique index paid_subscription_period on editorlm_private.paid_credit_allocations(environment,subscription_id,period_start)
  where kind='subscription';
create unique index paid_topup_line on editorlm_private.paid_credit_allocations(environment,transaction_id,line_id)
  where kind='topup';
create index paid_funding_order on editorlm_private.paid_credit_allocations(account_id,kind,period_start,purchased_at,id);

create table editorlm_private.paid_credit_holds (
  account_id uuid not null,
  kind text not null check(kind in ('embedding','machine','ocr','transcription')),
  operation_id uuid not null,
  attempt_id uuid not null,
  allocation_id uuid not null,
  request_id uuid,
  machine_id uuid,
  ocr_id uuid,
  transcription_id uuid,
  reserved_units bigint not null check(reserved_units>0),
  charged_units bigint check(charged_units between 0 and reserved_units),
  primary key(account_id,kind,operation_id,attempt_id,allocation_id),
  foreign key(account_id,allocation_id) references editorlm_private.paid_credit_allocations(account_id,id) on delete restrict,
  foreign key(account_id,request_id) references public.embedding_requests(account_id,request_id) on delete restrict,
  foreign key(account_id,machine_id) references editorlm_private.machine_credit_hours(account_id,id) on delete restrict,
  foreign key(account_id,transcription_id) references editorlm_private.transcription_credit_jobs(account_id,id) on delete restrict,
  foreign key(account_id,ocr_id) references editorlm_private.ocr_credit_jobs(account_id,id) on delete restrict,
  check((kind='embedding' and request_id is not null and request_id=operation_id and machine_id is null and ocr_id is null and transcription_id is null)
    or (kind='machine' and machine_id is not null and machine_id=operation_id and attempt_id=operation_id and request_id is null and ocr_id is null and transcription_id is null)
    or (kind='transcription' and transcription_id is not null and transcription_id=operation_id and attempt_id=operation_id and request_id is null and machine_id is null and ocr_id is null)
    or (kind='ocr' and ocr_id is not null and transcription_id is null and ocr_id=operation_id and attempt_id=operation_id and request_id is null and machine_id is null))
);
revoke all on editorlm_private.paid_credit_allocations,editorlm_private.paid_credit_holds
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.guard_paid_allocation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='DELETE' then raise exception 'paid_source_immutable'; end if;
  if tg_op='UPDATE' and row(new.id,new.account_id,new.grant_entry_id,new.environment,new.transaction_id,
      new.line_id,new.subscription_id,new.kind,new.credit_units,new.period_start,new.period_end,new.purchased_at)
    is distinct from row(old.id,old.account_id,old.grant_entry_id,old.environment,old.transaction_id,
      old.line_id,old.subscription_id,old.kind,old.credit_units,old.period_start,old.period_end,old.purchased_at)
    then raise exception 'paid_source_immutable'; end if;
  if not exists(select 1 from public.credit_ledger l where l.id=new.grant_entry_id
    and l.account_id=new.account_id and l.delta_tokens=new.credit_units
    and l.kind=case when new.kind='subscription' then 'monthly_subscription_grant'::public.editorlm_credit_kind
      else 'paid_topup'::public.editorlm_credit_kind end)
    then raise exception 'paid_source_ledger_mismatch'; end if;
  return new;
end $$;
create trigger paid_source_identity before insert or update or delete on editorlm_private.paid_credit_allocations
  for each row execute function editorlm_private.guard_paid_allocation();

create function editorlm_private.reserve_paid_funding(p_account uuid,p_kind text,p_operation uuid,p_attempt uuid,p_remaining bigint)
returns bigint language plpgsql security definer set search_path=pg_catalog as $$
declare lot editorlm_private.paid_credit_allocations; amount bigint; expected bigint;
begin
  if p_account is null or p_operation is null or p_attempt is null or p_remaining is null or p_remaining<0
    or p_kind is null or p_kind not in ('embedding','machine','ocr','transcription') then raise exception 'paid_funding_invalid'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  perform 1 from public.embedding_entitlements where account_id=p_account for update;
  if p_kind='embedding' then
    select r.reserved_credit_units-coalesce((select sum(f.tokens) from public.editorlm_request_allocations f
      where f.account_id=p_account and f.request_id=p_operation and f.attempt_id=p_attempt),0)
      into expected from public.embedding_requests r where r.account_id=p_account and r.request_id=p_operation
        and r.attempt_id=p_attempt and r.state='reserved' and r.charged_to_account;
  elsif p_kind='machine' and p_attempt=p_operation then
    select r.reserved_units-coalesce((select sum(f.reserved_units) from editorlm_private.machine_credit_allocations f
      where f.account_id=p_account and f.reservation_id=p_operation),0)
      into expected from editorlm_private.machine_credit_hours r where r.account_id=p_account and r.id=p_operation and r.state='reserved';
  elsif p_kind='ocr' and p_attempt=p_operation then
    select r.reserved_units-coalesce((select sum(f.reserved_units) from editorlm_private.ocr_credit_allocations f
      where f.account_id=p_account and f.reservation_id=p_operation),0)
      into expected from editorlm_private.ocr_credit_jobs r where r.account_id=p_account and r.id=p_operation and r.state='reserved';
  elsif p_kind='transcription' and p_attempt=p_operation then
    select r.reserved_units-coalesce((select sum(f.reserved_units) from editorlm_private.transcription_credit_allocations f
      where f.account_id=p_account and f.reservation_id=p_operation),0)
      into expected from editorlm_private.transcription_credit_jobs r where r.account_id=p_account and r.id=p_operation and r.state='reserved';
  end if;
  if expected is distinct from p_remaining then raise exception 'paid_funding_reservation_mismatch'; end if;
  for lot in select * from editorlm_private.paid_credit_allocations where account_id=p_account
    and (expires_at is null or expires_at>clock_timestamp()) and (period_start is null or period_start<=clock_timestamp())
    and credit_units>used_units+reserved_units+cancelled_units
    order by case kind when 'subscription' then 0 else 1 end,period_start,purchased_at,id for update loop
    amount:=least(p_remaining,lot.credit_units-lot.used_units-lot.reserved_units-lot.cancelled_units);
    exit when amount=0;
    if exists(select 1 from editorlm_private.subscription_upgrade_preparations where
      (allocation_id=lot.id and state in ('waiting','quoted','accepted') and expires_at>clock_timestamp())
      or (lot.kind='subscription' and environment=lot.environment and subscription_id=lot.subscription_id
        and state in ('dispatching','uncertain','observed'))) then raise exception 'subscription_change_pending'; end if;
    if exists(select 1 from editorlm_private.refund_credit_work w join editorlm_private.settled_purchases p on p.id=w.purchase_id
      where w.state<>'done' and p.account_id=p_account and (p.environment,p.transaction_id,p.line_id)=(lot.environment,lot.transaction_id,lot.line_id)
        and exists(select 1 from editorlm_private.refund_credit_decisions d where d.purchase_id=p.id and d.choice='cancel_unused' and editorlm_private.refund_effective_minor(d.action_id)>0))
      then raise exception 'refund_credit_pending'; end if;
    update editorlm_private.paid_credit_allocations set reserved_units=reserved_units+amount where id=lot.id;
    insert into editorlm_private.paid_credit_holds(account_id,kind,operation_id,attempt_id,allocation_id,
      request_id,machine_id,ocr_id,transcription_id,reserved_units)
      values(p_account,p_kind,p_operation,p_attempt,lot.id,
        case when p_kind='embedding' then p_operation end,case when p_kind='machine' then p_operation end,
        case when p_kind='ocr' then p_operation end,case when p_kind='transcription' then p_operation end,amount);
    p_remaining:=p_remaining-amount;
  end loop;
  return p_remaining;
end $$;

create function editorlm_private.finish_paid_funding(p_account uuid,p_kind text,p_operation uuid,p_attempt uuid,p_remaining bigint)
returns bigint language plpgsql security definer set search_path=pg_catalog as $$
declare source record; amount bigint;
begin
  if p_remaining is null or p_remaining<0 then raise exception 'paid_funding_invalid'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  perform 1 from public.embedding_entitlements where account_id=p_account for update;
  for source in select h.* from editorlm_private.paid_credit_holds h join editorlm_private.paid_credit_allocations a
      on a.account_id=h.account_id and a.id=h.allocation_id
    where h.account_id=p_account and h.kind=p_kind and h.operation_id=p_operation and h.attempt_id=p_attempt
      and h.charged_units is null
    order by case a.kind when 'subscription' then 0 else 1 end,a.period_start,a.purchased_at,a.id for update of h,a loop
    amount:=least(p_remaining,source.reserved_units);
    update editorlm_private.paid_credit_allocations set reserved_units=reserved_units-source.reserved_units,
      used_units=used_units+amount where id=source.allocation_id;
    update editorlm_private.paid_credit_holds set charged_units=amount where account_id=p_account and kind=p_kind
      and operation_id=p_operation and attempt_id=p_attempt and allocation_id=source.allocation_id;
    p_remaining:=p_remaining-amount;
  end loop;
  return p_remaining;
end $$;

create function editorlm_private.paid_funding_allowed(p_account uuid,p_kind text,p_operation uuid,p_attempt uuid)
returns boolean language sql volatile security definer set search_path=pg_catalog as $$
  select not exists(select 1 from editorlm_private.paid_credit_holds h join editorlm_private.paid_credit_allocations a
    on a.account_id=h.account_id and a.id=h.allocation_id
    where h.account_id=p_account and h.kind=p_kind and h.operation_id=p_operation and h.attempt_id=p_attempt
      and (h.charged_units is not null or a.expires_at<=clock_timestamp() or a.period_start>clock_timestamp()));
$$;

create function editorlm_private.assert_credit_funding(p_account uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if (select allowance_tokens-used_tokens-reserved_tokens from public.embedding_entitlements where account_id=p_account)
    <coalesce((select sum(tokens-used_tokens-reserved_tokens-cancelled_tokens) from public.editorlm_free_allocations
      where account_id=p_account),0)
    +coalesce((select sum(credit_units-used_units-reserved_units-cancelled_units) from editorlm_private.paid_credit_allocations
      where account_id=p_account),0) then raise exception 'free_allocation_mismatch'; end if;
end $$;

create function editorlm_private.expire_paid_allocations(p_account uuid) returns bigint
language plpgsql security definer set search_path=pg_catalog as $$
declare lot editorlm_private.paid_credit_allocations; amount bigint; total bigint:=0;
begin
  perform 1 from public.editorlm_accounts where id=p_account for update;
  if not exists(select 1 from public.editorlm_accounts where id=p_account and status not in ('closing','deleted')) then return 0; end if;
  perform 1 from public.embedding_entitlements where account_id=p_account for update;
  for lot in select * from editorlm_private.paid_credit_allocations where account_id=p_account and expires_at<=clock_timestamp()
    and credit_units>used_units+reserved_units+cancelled_units order by expires_at,id for update loop
    amount:=lot.credit_units-lot.used_units-lot.reserved_units-lot.cancelled_units;
    update editorlm_private.paid_credit_allocations set cancelled_units=cancelled_units+amount where id=lot.id;
    perform editorlm_private.post_credit(p_account,'adjustment',-amount,
      'paid-expiry:'||lot.id::text||':'||(lot.cancelled_units+amount)::text,'Expired paid allocation',null,lot.grant_entry_id);
    total:=total+amount;
  end loop;
  return total;
end $$;

-- Preserve the existing caller contract while expiring both source types.
create or replace function editorlm_private.expire_free_allocations(p_account_id uuid) returns bigint
language plpgsql security definer set search_path=pg_catalog as $$
declare lot public.editorlm_free_allocations; amount bigint; total bigint:=0; state public.editorlm_account_status;
begin
  select status into state from public.editorlm_accounts where id=p_account_id for update;
  if state is null or state in ('closing','deleted') then return 0; end if;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  for lot in select * from public.editorlm_free_allocations where account_id=p_account_id
    and expires_at<=now() and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens;
    update public.editorlm_free_allocations set cancelled_tokens=cancelled_tokens+amount where id=lot.id;
    perform editorlm_private.post_credit(p_account_id,'adjustment',-amount,
      'free-expiry:'||lot.id::text||':'||(lot.cancelled_tokens+amount)::text,'Expired free allocation',null,lot.grant_entry_id);
    total:=total+amount;
  end loop;
  return total+editorlm_private.expire_paid_allocations(p_account_id);
end $$;

create or replace function editorlm_private.adjust_free_allocations() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare lot record; remaining bigint:=-new.delta_tokens; amount bigint;
begin
  if new.kind<>'adjustment' or new.delta_tokens>=0 or new.operation_key like 'free-expiry:%'
    or new.operation_key like 'paid-expiry:%' or new.operation_key like 'upgrade-retire:%'
    or new.operation_key like 'paid-refund:%' then return new; end if;
  -- Expiry and upgrade retirement attribute their debit to the exact source
  -- before posting. Applying generic removal again would consume gifts/topups.
  for lot in select * from public.editorlm_free_allocations where account_id=new.account_id
    and (new.operation_key not like 'admin-credit-removal:%' or expires_at>clock_timestamp())
    and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
    exit when amount=0;
    update public.editorlm_free_allocations set cancelled_tokens=cancelled_tokens+amount where id=lot.id;
    remaining:=remaining-amount;
  end loop;
  for lot in select * from editorlm_private.paid_credit_allocations where account_id=new.account_id
    and (new.operation_key not like 'admin-credit-removal:%' or
      (coalesce(period_start<=clock_timestamp(),true) and coalesce(expires_at>clock_timestamp(),true)))
    and credit_units>used_units+reserved_units+cancelled_units
    order by case kind when 'subscription' then 0 else 1 end,period_start,purchased_at,id for update loop
    amount:=least(remaining,lot.credit_units-lot.used_units-lot.reserved_units-lot.cancelled_units);
    exit when amount=0;
    update editorlm_private.paid_credit_allocations set cancelled_units=cancelled_units+amount where id=lot.id;
    remaining:=remaining-amount;
  end loop;
  return new;
end $$;

create or replace function editorlm_private.free_allocation_dispatch_allowed(p_account_id uuid,p_request_id uuid,p_attempt_id uuid)
returns boolean language sql security definer set search_path=pg_catalog volatile as $$
  select not exists(select 1 from public.editorlm_request_allocations f join public.editorlm_free_allocations a on a.id=f.allocation_id
    where f.account_id=p_account_id and f.request_id=p_request_id and f.attempt_id=p_attempt_id
      and f.charged_tokens is null and a.expires_at<=now())
    and editorlm_private.paid_funding_allowed(p_account_id,'embedding',p_request_id,p_attempt_id)
    and not exists(select 1 from public.embedding_requests r where r.account_id=p_account_id
      and r.request_id=p_request_id and r.attempt_id=p_attempt_id and r.unmetered
      and not editorlm_private.desktop_unmetered(p_account_id));
$$;

create or replace function editorlm_private.free_credit_snapshot(p_account_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare result jsonb;
begin
  with lots as (
    select id,kind,tokens,used_tokens,reserved_tokens,cancelled_tokens,expires_at,
      null::timestamptz starts_at,0 priority,expires_at sort_at,created_at
      from public.editorlm_free_allocations where account_id=p_account_id
    union all select id,kind,credit_units,used_units,reserved_units,cancelled_units,expires_at,
      period_start,case kind when 'subscription' then 1 else 2 end,coalesce(period_start,purchased_at),purchased_at
      from editorlm_private.paid_credit_allocations where account_id=p_account_id
  )
  select jsonb_build_object('available_tokens',e.allowance_tokens-e.used_tokens-e.reserved_tokens
      -coalesce((select sum(tokens-used_tokens-reserved_tokens-cancelled_tokens) from lots
        where expires_at<=now() or starts_at>now()),0),
    'used_tokens',e.used_tokens,'reserved_tokens',e.reserved_tokens,
    'allocations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'tokens',tokens,'used_tokens',used_tokens,
      'reserved_tokens',reserved_tokens,'available_tokens',case when expires_at<=now() or starts_at>now() then 0
        else tokens-used_tokens-reserved_tokens-cancelled_tokens end,'expires_at',expires_at)
      order by priority,sort_at,created_at,id) from lots),'[]'::jsonb))
    into result from public.embedding_entitlements e where e.account_id=p_account_id;
  if result is null then raise exception 'account_not_found'; end if;
  return result;
end $$;

create or replace function public.get_current_editorlm_credit_billing() returns jsonb
language plpgsql security definer set search_path=pg_catalog volatile as $$
declare snapshot jsonb; boundary timestamptz;
begin
  snapshot:=public.get_current_editorlm_billing_v2();
  select min(t) into boundary from (
    select (snapshot->>'next_change_at')::timestamptz t
    union all select expires_at from editorlm_private.paid_credit_allocations where account_id=auth.uid()
      and credit_units>used_units+reserved_units+cancelled_units
    union all select period_start from editorlm_private.paid_credit_allocations where account_id=auth.uid()
      and credit_units>used_units+reserved_units+cancelled_units
  ) boundaries where t>now();
  return editorlm_private.credit_snapshot_labels(snapshot||jsonb_build_object('next_change_at',boundary))
    ||jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000');
end $$;

create or replace function public.expire_editorlm_free_allocations(p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare target record; removed bigint:=0; failures integer:=0;
begin
  perform editorlm_private.require_worker();
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'invalid_page_size'; end if;
  for target in select a.id from public.editorlm_accounts a where a.status not in ('closing','deleted')
    and (exists(select 1 from public.editorlm_free_allocations f where f.account_id=a.id and f.expires_at<=now()
      and f.tokens>f.used_tokens+f.reserved_tokens+f.cancelled_tokens)
    or exists(select 1 from editorlm_private.paid_credit_allocations f where f.account_id=a.id and f.expires_at<=now()
      and f.credit_units>f.used_units+f.reserved_units+f.cancelled_units))
    order by a.id limit p_limit for update of a skip locked loop
    begin
      removed:=removed+editorlm_private.expire_free_allocations(target.id);
    exception when others then
      failures:=failures+1;
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('free-expiry:'||target.id::text,target.id,'free_allocation_expiry_failed')
        on conflict(operation_key) do update set resolved_at=null;
    end;
  end loop;
  return jsonb_build_object('cancelled_tokens',removed,'failed_accounts',failures);
end $$;

revoke all on function editorlm_private.guard_paid_allocation(),
  editorlm_private.credit_month_boundary(timestamptz,integer),
  editorlm_private.current_subscription_credit_period(timestamptz,timestamptz,timestamptz,text,timestamptz),
  editorlm_private.reserve_paid_funding(uuid,text,uuid,uuid,bigint),
  editorlm_private.finish_paid_funding(uuid,text,uuid,uuid,bigint),
  editorlm_private.paid_funding_allowed(uuid,text,uuid,uuid),
  editorlm_private.assert_credit_funding(uuid),editorlm_private.expire_paid_allocations(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web;
