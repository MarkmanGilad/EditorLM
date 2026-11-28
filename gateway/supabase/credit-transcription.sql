-- Fresh microcredit deployment. These private operations reserve from the shared
-- account and charge the pinned provider rate once on durable delivery.
create table editorlm_private.transcription_recording_totals (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  recording_id uuid not null,
  resource text not null check(resource in ('openai','azure')),
  revision integer not null check(revision>0),
  elapsed_ms bigint not null default 0 check(elapsed_ms>=0),
  primary key(account_id,recording_id,resource,revision)
);
revoke all on editorlm_private.transcription_recording_totals from public,anon,authenticated,service_role,editorlm_account_web;

create table editorlm_private.transcription_credit_jobs (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  recording_id uuid not null,
  payload_sha256 text not null check(payload_sha256 ~ '^[a-f0-9]{64}$'),
  duration_ms integer not null check(duration_ms between 1 and 3600000),
  resource text not null check(resource in ('openai','azure')),
  locale text not null check(locale ~ '^[A-Za-z][A-Za-z-]{1,31}$'),
  consent_version text not null,
  region text not null,
  rate_kind text not null default 'transcription' check(rate_kind='transcription'),
  rate_revision integer not null,
  unmetered boolean not null default false,
  reserved_units bigint not null check(reserved_units>=0),
  constraint transcription_unmetered_reservation check(unmetered or reserved_units>0),
  state text not null default 'reserved' check(state in ('reserved','dispatched','uncertain','settled','released')),
  measured_ms integer check(measured_ms between 0 and duration_ms),
  charged_units bigint check(charged_units between 0 and reserved_units),
  outcome text check(outcome in ('delivered','not_submitted','provider_failed','reconciled_failure')),
  receipt_sha256 text check(receipt_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(account_id,id),
  foreign key(rate_kind,resource,rate_revision) references editorlm_private.credit_rate_versions(kind,resource,revision),
  check((state in ('reserved','dispatched','uncertain') and measured_ms is null and charged_units is null
      and outcome is null and receipt_sha256 is null and completed_at is null)
    or (state='settled' and measured_ms>0 and charged_units is not null and outcome='delivered'
      and receipt_sha256 is not null and completed_at is not null)
    or (state='released' and measured_ms=0 and charged_units=0 and outcome in ('not_submitted','provider_failed','reconciled_failure')
      and (outcome='not_submitted' or receipt_sha256 is not null) and completed_at is not null))
);
create index transcription_credit_jobs_account on editorlm_private.transcription_credit_jobs(account_id,created_at desc,id);
create table editorlm_private.transcription_credit_allocations (
  account_id uuid not null,
  reservation_id uuid not null,
  allocation_id uuid not null,
  reserved_units bigint not null check(reserved_units>0),
  charged_units bigint check(charged_units between 0 and reserved_units),
  primary key(reservation_id,allocation_id),
  foreign key(account_id,reservation_id) references editorlm_private.transcription_credit_jobs(account_id,id) on delete restrict,
  foreign key(account_id,allocation_id) references public.editorlm_free_allocations(account_id,id) on delete restrict
);
revoke all on editorlm_private.transcription_credit_jobs,editorlm_private.transcription_credit_allocations
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.transcription_credit_receipt(p_id uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
    'reservation_id',id,'account_id',account_id,'recording_id',recording_id,'payload_sha256',payload_sha256,'duration_ms',duration_ms,
    'resource',resource,'locale',locale,'consent_version',consent_version,'region',region,'rate_revision',rate_revision,
    'reserved_credit_units',reserved_units::text,'charged_credit_units',charged_units::text,
    'measured_ms',measured_ms,'state',state,'outcome',outcome,'receipt_sha256',receipt_sha256)
    ||case when unmetered then jsonb_build_object('unmetered',true) else '{}'::jsonb end
  from editorlm_private.transcription_credit_jobs where id=p_id
$$;

create function editorlm_private.reserve_transcription_credit(
  p_id uuid,p_account_id uuid,p_recording_id uuid,p_sha256 text,p_duration_ms integer,p_resource text,p_consent_version text,p_region text,p_locale text
) returns jsonb language plpgsql set search_path='' as $$
declare existing editorlm_private.transcription_credit_jobs%rowtype; entitlement public.embedding_entitlements%rowtype;
  rate jsonb; hold bigint; remaining bigint; amount bigint; lot public.editorlm_free_allocations%rowtype; free_access boolean;
begin
  if p_id is null or p_account_id is null or p_recording_id is null or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or p_duration_ms is null or p_duration_ms not between 1 and 3600000 or p_resource is null or p_resource not in ('openai','azure')
    or (p_resource='openai' and p_duration_ms>1800000)
    or p_locale is null or p_locale !~ '^[A-Za-z][A-Za-z-]{1,31}$'
    or p_consent_version is null or p_consent_version !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or p_region is null or p_region !~ '^[a-z][a-z0-9-]{0,63}$' then raise exception 'invalid_transcription_reservation'; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into existing from editorlm_private.transcription_credit_jobs where id=p_id;
  if found then
    if (existing.account_id,existing.recording_id,existing.payload_sha256,existing.duration_ms,existing.resource,existing.consent_version,existing.region,existing.locale)
      is distinct from (p_account_id,p_recording_id,p_sha256,p_duration_ms,p_resource,p_consent_version,p_region,p_locale)
      then raise exception 'transcription_reservation_conflict'; end if;
    return editorlm_private.transcription_credit_receipt(p_id);
  end if;
  perform editorlm_private.active_account(p_account_id);
  perform editorlm_private.expire_free_allocations(p_account_id);
  select * into entitlement from public.embedding_entitlements where account_id=p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error','entitlement_required'); end if;
  rate:=editorlm_private.active_credit_rate('transcription',p_resource);
  hold:=editorlm_private.credit_usage_delta(0,p_duration_ms,(rate->>'rate_units')::bigint,(rate->>'basis_quantity')::bigint);
  free_access:=editorlm_private.desktop_unmetered(p_account_id);
  if free_access then hold:=0; end if;
  if entitlement.allowance_tokens-entitlement.used_tokens-entitlement.reserved_tokens<hold then
    return jsonb_build_object('error','allowance_exhausted'); end if;
  update public.embedding_entitlements set reserved_tokens=reserved_tokens+hold,updated_at=now() where account_id=p_account_id;
  insert into editorlm_private.transcription_credit_jobs(id,account_id,recording_id,payload_sha256,duration_ms,resource,consent_version,region,locale,rate_revision,reserved_units,unmetered)
    values(p_id,p_account_id,p_recording_id,p_sha256,p_duration_ms,p_resource,p_consent_version,p_region,p_locale,(rate->>'revision')::integer,hold,free_access);
  remaining:=hold;
  for lot in select * from public.editorlm_free_allocations where account_id=p_account_id and expires_at>now()
    and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
    exit when amount=0;
    update public.editorlm_free_allocations set reserved_tokens=reserved_tokens+amount where id=lot.id;
    insert into editorlm_private.transcription_credit_allocations(account_id,reservation_id,allocation_id,reserved_units)
      values(p_account_id,p_id,lot.id,amount);
    remaining:=remaining-amount;
  end loop;
  remaining:=editorlm_private.reserve_paid_funding(p_account_id,'transcription',p_id,p_id,remaining);
  perform editorlm_private.assert_credit_funding(p_account_id);
  return editorlm_private.transcription_credit_receipt(p_id);
end;
$$;

create function editorlm_private.dispatch_transcription_credit(p_account_id uuid,p_id uuid,p_uncertain boolean default false)
returns jsonb language plpgsql set search_path='' as $$
declare entry editorlm_private.transcription_credit_jobs%rowtype;
begin
  if p_account_id is null or p_id is null or p_uncertain is null then raise exception 'invalid_transcription_reservation'; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into entry from editorlm_private.transcription_credit_jobs where id=p_id and account_id=p_account_id for update;
  if not found then raise exception 'transcription_reservation_missing'; end if;
  if p_uncertain then
    if entry.state not in ('dispatched','uncertain') then raise exception 'transcription_dispatch_conflict'; end if;
    update editorlm_private.transcription_credit_jobs set state='uncertain' where id=p_id;
  elsif entry.state='reserved' then
    perform editorlm_private.active_account(p_account_id);
    if entry.unmetered and not editorlm_private.desktop_unmetered(p_account_id) then raise exception 'entitlement_required'; end if;
    if not editorlm_private.plan_access_allowed(p_account_id) then raise exception 'entitlement_required'; end if;
    if exists(select 1 from editorlm_private.transcription_credit_allocations f
      join public.editorlm_free_allocations a on a.id=f.allocation_id
      where f.reservation_id=p_id and a.expires_at<=now())
      or not editorlm_private.paid_funding_allowed(p_account_id,'transcription',p_id,p_id)
      then raise exception 'transcription_funding_expired'; end if;
    update editorlm_private.transcription_credit_jobs set state='dispatched' where id=p_id;
    return editorlm_private.transcription_credit_receipt(p_id)||jsonb_build_object('dispatch_permitted',true);
  end if;
  -- A reply lost after this transition must be investigated, never reposted.
  return editorlm_private.transcription_credit_receipt(p_id)||jsonb_build_object('dispatch_permitted',false);
end;
$$;

create function editorlm_private.finish_transcription_credit(
  p_account_id uuid,p_id uuid,p_duration_ms integer,p_outcome text,p_receipt_sha256 text default null
) returns jsonb language plpgsql set search_path='' as $$
declare entry editorlm_private.transcription_credit_jobs%rowtype; charge bigint:=0; after_ms bigint; remaining bigint; amount bigint; source record;
begin
  if p_account_id is null or p_id is null or p_duration_ms is null or p_duration_ms not between 0 and 3600000
    or p_outcome is null or p_outcome not in ('delivered','not_submitted','provider_failed','reconciled_failure')
    or (p_outcome='delivered')<>(p_duration_ms>0)
    or (p_outcome='not_submitted' and p_receipt_sha256 is not null)
    or (p_outcome<>'not_submitted' and (p_receipt_sha256 is null or p_receipt_sha256 !~ '^[a-f0-9]{64}$'))
    then raise exception 'invalid_transcription_settlement'; end if;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  select * into entry from editorlm_private.transcription_credit_jobs where id=p_id and account_id=p_account_id for update;
  if not found then raise exception 'transcription_reservation_missing'; end if;
  if entry.state in ('settled','released') then
    if (entry.measured_ms,entry.outcome,entry.receipt_sha256) is distinct from (p_duration_ms,p_outcome,p_receipt_sha256)
      then raise exception 'transcription_settlement_conflict'; end if;
    return editorlm_private.transcription_credit_receipt(p_id);
  end if;
  if (p_outcome='delivered' and p_duration_ms<>entry.duration_ms) or (p_outcome='not_submitted' and entry.state<>'reserved')
    or (p_outcome='delivered' and entry.state not in ('dispatched','uncertain'))
    or (p_outcome='provider_failed' and entry.state<>'dispatched')
    or (p_outcome='reconciled_failure' and entry.state<>'uncertain')
    then raise exception 'transcription_settlement_conflict'; end if;
  -- Only the account-service policy adapter may attest a
  -- saved result or a definitive failure receipt. No public role can call this.
  update public.embedding_entitlements set reserved_tokens=reserved_tokens-entry.reserved_units,updated_at=now()
    where account_id=p_account_id;
  if p_outcome='delivered' and not entry.unmetered then
    insert into editorlm_private.transcription_recording_totals(account_id,recording_id,resource,revision)
      values(p_account_id,entry.recording_id,entry.resource,entry.rate_revision) on conflict do nothing;
    update editorlm_private.transcription_recording_totals set elapsed_ms=elapsed_ms+p_duration_ms
      where account_id=p_account_id and recording_id=entry.recording_id and resource=entry.resource
        and revision=entry.rate_revision returning elapsed_ms into after_ms;
    select editorlm_private.credit_usage_delta(after_ms-p_duration_ms,after_ms,rate_units,basis_quantity)
      into strict charge from editorlm_private.credit_rate_versions
      where kind='transcription' and resource=entry.resource and revision=entry.rate_revision;
    if charge>entry.reserved_units then raise exception 'credit_reservation_mismatch'; end if;
    if charge>0 then perform editorlm_private.post_credit(p_account_id,'transcription_usage',-charge,
      'transcription-usage:'||p_id::text,'Audio transcription usage'); end if;
  end if;
  remaining:=charge;
  for source in select f.*,a.expires_at,a.created_at from editorlm_private.transcription_credit_allocations f
    join public.editorlm_free_allocations a on a.id=f.allocation_id
    where f.account_id=p_account_id and f.reservation_id=p_id and f.charged_units is null
    order by a.expires_at,a.created_at,a.id for update of f,a loop
    amount:=least(remaining,source.reserved_units);
    update public.editorlm_free_allocations set reserved_tokens=reserved_tokens-source.reserved_units,used_tokens=used_tokens+amount
      where id=source.allocation_id;
    update editorlm_private.transcription_credit_allocations set charged_units=amount where reservation_id=p_id and allocation_id=source.allocation_id;
    remaining:=remaining-amount;
  end loop;
  remaining:=editorlm_private.finish_paid_funding(p_account_id,'transcription',p_id,p_id,remaining);
  update editorlm_private.transcription_credit_jobs set state=case when p_outcome='delivered' then 'settled' else 'released' end,
    measured_ms=p_duration_ms,charged_units=charge,outcome=p_outcome,receipt_sha256=p_receipt_sha256,completed_at=now() where id=p_id;
  perform editorlm_private.expire_free_allocations(p_account_id);
  return editorlm_private.transcription_credit_receipt(p_id);
end;
$$;
revoke all on function editorlm_private.transcription_credit_receipt(uuid),
  editorlm_private.reserve_transcription_credit(uuid,uuid,uuid,text,integer,text,text,text,text),
  editorlm_private.dispatch_transcription_credit(uuid,uuid,boolean),
  editorlm_private.finish_transcription_credit(uuid,uuid,integer,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
