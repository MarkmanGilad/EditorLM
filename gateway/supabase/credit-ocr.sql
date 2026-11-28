-- Fresh credit installation only. Private financial primitives, no OCR service
-- activation, document transport, provider credentials or legacy-data migration.
do $$ begin
  if not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    or exists(select 1 from public.editorlm_accounts) then
    raise exception 'ocr_credit_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.ocr_credit_jobs (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  payload_sha256 text not null check(payload_sha256 ~ '^[a-f0-9]{64}$'),
  pages integer not null check(pages between 1 and 16),
  resource text not null,
  locale text not null check(locale ~ '^[A-Za-z][A-Za-z-]{1,31}$'),
  consent_version text not null,
  region text not null,
  rate_kind text not null default 'ocr' check(rate_kind='ocr'),
  rate_revision integer not null,
  unmetered boolean not null default false,
  reserved_units bigint not null check(reserved_units>=0),
  constraint ocr_unmetered_reservation check(unmetered or reserved_units>0),
  state text not null default 'reserved' check(state in ('reserved','dispatched','uncertain','settled','released')),
  measured_pages integer check(measured_pages between 0 and pages),
  charged_units bigint check(charged_units between 0 and reserved_units),
  outcome text check(outcome in ('delivered','not_submitted','provider_failed','reconciled_failure')),
  receipt_sha256 text check(receipt_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(account_id,id),
  foreign key(rate_kind,resource,rate_revision) references editorlm_private.credit_rate_versions(kind,resource,revision),
  check((state in ('reserved','dispatched','uncertain') and measured_pages is null and charged_units is null
      and outcome is null and receipt_sha256 is null and completed_at is null)
    or (state='settled' and measured_pages>0 and charged_units is not null and outcome='delivered'
      and receipt_sha256 is not null and completed_at is not null)
    or (state='released' and measured_pages=0 and charged_units=0 and outcome in ('not_submitted','provider_failed','reconciled_failure')
      and (outcome='not_submitted' or receipt_sha256 is not null) and completed_at is not null))
);
create index ocr_credit_jobs_account on editorlm_private.ocr_credit_jobs(account_id,created_at desc,id);
create table editorlm_private.ocr_credit_allocations (
  account_id uuid not null,
  reservation_id uuid not null,
  allocation_id uuid not null,
  reserved_units bigint not null check(reserved_units>0),
  charged_units bigint check(charged_units between 0 and reserved_units),
  primary key(reservation_id,allocation_id),
  foreign key(account_id,reservation_id) references editorlm_private.ocr_credit_jobs(account_id,id) on delete restrict,
  foreign key(account_id,allocation_id) references public.editorlm_free_allocations(account_id,id) on delete restrict
);
revoke all on editorlm_private.ocr_credit_jobs,editorlm_private.ocr_credit_allocations
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.ocr_credit_receipt(p_id uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
    'reservation_id',id,'account_id',account_id,'payload_sha256',payload_sha256,'pages',pages,
    'resource',resource,'locale',locale,'consent_version',consent_version,'region',region,'rate_revision',rate_revision,
    'reserved_credit_units',reserved_units::text,'charged_credit_units',charged_units::text,
    'measured_pages',measured_pages,'state',state,'outcome',outcome,'receipt_sha256',receipt_sha256)
    ||case when unmetered then jsonb_build_object('unmetered',true) else '{}'::jsonb end
  from editorlm_private.ocr_credit_jobs where id=p_id
$$;

create function editorlm_private.reserve_ocr_credit(
  p_id uuid,p_account_id uuid,p_sha256 text,p_pages integer,p_resource text,p_consent_version text,p_region text,p_locale text
) returns jsonb language plpgsql set search_path='' as $$
declare existing editorlm_private.ocr_credit_jobs%rowtype; entitlement public.embedding_entitlements%rowtype;
  rate jsonb; hold bigint; remaining bigint; amount bigint; lot public.editorlm_free_allocations%rowtype; free_access boolean;
begin
  if p_id is null or p_account_id is null or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or p_pages is null or p_pages not between 1 and 16 or p_resource is null
    or p_locale is null or p_locale !~ '^[A-Za-z][A-Za-z-]{1,31}$'
    or p_consent_version is null or p_consent_version !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or p_region is null or p_region !~ '^[a-z][a-z0-9-]{0,63}$' then raise exception 'invalid_ocr_reservation'; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into existing from editorlm_private.ocr_credit_jobs where id=p_id;
  if found then
    if (existing.account_id,existing.payload_sha256,existing.pages,existing.resource,existing.consent_version,existing.region,existing.locale)
      is distinct from (p_account_id,p_sha256,p_pages,p_resource,p_consent_version,p_region,p_locale)
      then raise exception 'ocr_reservation_conflict'; end if;
    return editorlm_private.ocr_credit_receipt(p_id);
  end if;
  perform editorlm_private.active_account(p_account_id);
  perform editorlm_private.expire_free_allocations(p_account_id);
  select * into entitlement from public.embedding_entitlements where account_id=p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error','entitlement_required'); end if;
  rate:=editorlm_private.active_credit_rate('ocr',p_resource);
  hold:=editorlm_private.credit_usage_delta(0,p_pages,(rate->>'rate_units')::bigint,(rate->>'basis_quantity')::bigint);
  free_access:=editorlm_private.desktop_unmetered(p_account_id);
  if free_access then hold:=0; end if;
  if entitlement.allowance_tokens-entitlement.used_tokens-entitlement.reserved_tokens<hold then
    return jsonb_build_object('error','allowance_exhausted'); end if;
  update public.embedding_entitlements set reserved_tokens=reserved_tokens+hold,updated_at=now() where account_id=p_account_id;
  insert into editorlm_private.ocr_credit_jobs(id,account_id,payload_sha256,pages,resource,consent_version,region,locale,rate_revision,reserved_units,unmetered)
    values(p_id,p_account_id,p_sha256,p_pages,p_resource,p_consent_version,p_region,p_locale,(rate->>'revision')::integer,hold,free_access);
  remaining:=hold;
  for lot in select * from public.editorlm_free_allocations where account_id=p_account_id and expires_at>now()
    and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
    exit when amount=0;
    update public.editorlm_free_allocations set reserved_tokens=reserved_tokens+amount where id=lot.id;
    insert into editorlm_private.ocr_credit_allocations(account_id,reservation_id,allocation_id,reserved_units)
      values(p_account_id,p_id,lot.id,amount);
    remaining:=remaining-amount;
  end loop;
  remaining:=editorlm_private.reserve_paid_funding(p_account_id,'ocr',p_id,p_id,remaining);
  perform editorlm_private.assert_credit_funding(p_account_id);
  return editorlm_private.ocr_credit_receipt(p_id);
end;
$$;

create function editorlm_private.dispatch_ocr_credit(p_account_id uuid,p_id uuid,p_uncertain boolean default false)
returns jsonb language plpgsql set search_path='' as $$
declare entry editorlm_private.ocr_credit_jobs%rowtype;
begin
  if p_account_id is null or p_id is null or p_uncertain is null then raise exception 'invalid_ocr_reservation'; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into entry from editorlm_private.ocr_credit_jobs where id=p_id and account_id=p_account_id for update;
  if not found then raise exception 'ocr_reservation_missing'; end if;
  if p_uncertain then
    if entry.state not in ('dispatched','uncertain') then raise exception 'ocr_dispatch_conflict'; end if;
    update editorlm_private.ocr_credit_jobs set state='uncertain' where id=p_id;
  elsif entry.state='reserved' then
    perform editorlm_private.active_account(p_account_id);
    if entry.unmetered and not editorlm_private.desktop_unmetered(p_account_id) then raise exception 'entitlement_required'; end if;
    if not editorlm_private.plan_access_allowed(p_account_id) then raise exception 'entitlement_required'; end if;
    if exists(select 1 from editorlm_private.ocr_credit_allocations f
      join public.editorlm_free_allocations a on a.id=f.allocation_id
      where f.reservation_id=p_id and a.expires_at<=now())
      or not editorlm_private.paid_funding_allowed(p_account_id,'ocr',p_id,p_id)
      then raise exception 'ocr_funding_expired'; end if;
    update editorlm_private.ocr_credit_jobs set state='dispatched' where id=p_id;
    return editorlm_private.ocr_credit_receipt(p_id)||jsonb_build_object('dispatch_permitted',true);
  end if;
  -- A reply lost after this transition must be investigated, never reposted.
  return editorlm_private.ocr_credit_receipt(p_id)||jsonb_build_object('dispatch_permitted',false);
end;
$$;

create function editorlm_private.finish_ocr_credit(
  p_account_id uuid,p_id uuid,p_pages integer,p_outcome text,p_receipt_sha256 text default null
) returns jsonb language plpgsql set search_path='' as $$
declare entry editorlm_private.ocr_credit_jobs%rowtype; charge bigint:=0; remaining bigint; amount bigint; source record;
begin
  if p_account_id is null or p_id is null or p_pages is null or p_pages not between 0 and 16
    or p_outcome is null or p_outcome not in ('delivered','not_submitted','provider_failed','reconciled_failure')
    or (p_outcome='delivered')<>(p_pages>0)
    or (p_outcome='not_submitted' and p_receipt_sha256 is not null)
    or (p_outcome<>'not_submitted' and (p_receipt_sha256 is null or p_receipt_sha256 !~ '^[a-f0-9]{64}$'))
    then raise exception 'invalid_ocr_settlement'; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  select * into entry from editorlm_private.ocr_credit_jobs where id=p_id and account_id=p_account_id for update;
  if not found then raise exception 'ocr_reservation_missing'; end if;
  if entry.state in ('settled','released') then
    if (entry.measured_pages,entry.outcome,entry.receipt_sha256) is distinct from (p_pages,p_outcome,p_receipt_sha256)
      then raise exception 'ocr_settlement_conflict'; end if;
    return editorlm_private.ocr_credit_receipt(p_id);
  end if;
  if p_pages>entry.pages or (p_outcome='not_submitted' and entry.state<>'reserved')
    or (p_outcome='delivered' and entry.state not in ('dispatched','uncertain'))
    or (p_outcome='provider_failed' and entry.state<>'dispatched')
    or (p_outcome='reconciled_failure' and entry.state<>'uncertain')
    then raise exception 'ocr_settlement_conflict'; end if;
  -- Only the future authenticated policy/reconciliation adapter may attest a
  -- saved result or a definitive failure receipt. No public role can call this.
  update public.embedding_entitlements set reserved_tokens=reserved_tokens-entry.reserved_units,updated_at=now()
    where account_id=p_account_id;
  if p_outcome='delivered' and not entry.unmetered then
    charge:=editorlm_private.charge_credit_quantity(p_account_id,'ocr',entry.resource,entry.rate_revision,p_pages);
    if charge>entry.reserved_units then raise exception 'credit_reservation_mismatch'; end if;
    if charge>0 then perform editorlm_private.post_credit(p_account_id,'ocr_usage',-charge,
      'ocr-usage:'||p_id::text,'OCR page usage'); end if;
  end if;
  remaining:=charge;
  for source in select f.*,a.expires_at,a.created_at from editorlm_private.ocr_credit_allocations f
    join public.editorlm_free_allocations a on a.id=f.allocation_id
    where f.account_id=p_account_id and f.reservation_id=p_id and f.charged_units is null
    order by a.expires_at,a.created_at,a.id for update of f,a loop
    amount:=least(remaining,source.reserved_units);
    update public.editorlm_free_allocations set reserved_tokens=reserved_tokens-source.reserved_units,used_tokens=used_tokens+amount
      where id=source.allocation_id;
    update editorlm_private.ocr_credit_allocations set charged_units=amount where reservation_id=p_id and allocation_id=source.allocation_id;
    remaining:=remaining-amount;
  end loop;
  remaining:=editorlm_private.finish_paid_funding(p_account_id,'ocr',p_id,p_id,remaining);
  update editorlm_private.ocr_credit_jobs set state=case when p_outcome='delivered' then 'settled' else 'released' end,
    measured_pages=p_pages,charged_units=charge,outcome=p_outcome,receipt_sha256=p_receipt_sha256,completed_at=now() where id=p_id;
  perform editorlm_private.expire_free_allocations(p_account_id);
  return editorlm_private.ocr_credit_receipt(p_id);
end;
$$;
revoke all on function editorlm_private.ocr_credit_receipt(uuid),
  editorlm_private.reserve_ocr_credit(uuid,uuid,text,integer,text,text,text,text),
  editorlm_private.dispatch_ocr_credit(uuid,uuid,boolean),
  editorlm_private.finish_ocr_credit(uuid,uuid,integer,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;

create or replace function public.reconcile_editorlm_credit() returns table(account_id uuid, ledger_balance numeric, cached_balance bigint, recorded_holds numeric, cached_holds bigint)
language plpgsql security definer set search_path='' stable as $$
begin
  perform editorlm_private.require_worker();
  return query select e.account_id,coalesce(l.balance,0),e.allowance_tokens-e.used_tokens,coalesce(r.holds,0)::numeric,e.reserved_tokens
    from public.embedding_entitlements e
    left join (select x.account_id,sum(x.delta_tokens) balance from public.credit_ledger x group by x.account_id) l on l.account_id=e.account_id
    left join (select holds.account_id,sum(holds.units) holds from (
      select x.account_id,x.reserved_credit_units units from public.embedding_requests x
        where x.charged_to_account and x.state in ('reserved','dispatched','reconciliation_pending')
      union all select m.account_id,m.reserved_units from editorlm_private.machine_credit_hours m where m.state='reserved'
      union all select t.account_id,t.reserved_units from editorlm_private.transcription_credit_jobs t where t.state in ('reserved','dispatched','uncertain')
      union all select o.account_id,o.reserved_units from editorlm_private.ocr_credit_jobs o where o.state in ('reserved','dispatched','uncertain')
    ) holds group by holds.account_id) r on r.account_id=e.account_id
    where coalesce(l.balance,0)<>e.allowance_tokens-e.used_tokens or coalesce(r.holds,0)<>e.reserved_tokens;
end;
$$;
