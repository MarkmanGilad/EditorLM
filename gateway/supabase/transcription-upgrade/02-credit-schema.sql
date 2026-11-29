begin isolation level repeatable read;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $$ begin if md5(pg_get_functiondef(to_regprocedure('editorlm_private.credit_admin_accounts()'))) is distinct from '8faf0997e5c735d3247964f776c24c61' or
md5(pg_get_functiondef(to_regprocedure('editorlm_private.credit_closure_status(uuid)'))) is distinct from '900b833aab9d9d52f8e4e0d1686f10c8' or
md5(pg_get_functiondef(to_regprocedure('editorlm_private.post_credit(uuid,public.editorlm_credit_kind,bigint,text,text,uuid,bigint)'))) is distinct from 'd3dffb3d485b8639e87fdf472b511535' or
md5(pg_get_functiondef(to_regprocedure('editorlm_private.reserve_paid_funding(uuid,text,uuid,uuid,bigint)'))) is distinct from '20cc515b2049628b02c1a92f4e3471e9' or
md5(pg_get_functiondef(to_regprocedure('editorlm_private.trial_retention_state(uuid)'))) is distinct from '6439fdf20ff4bd318df823d8b2e601ff' or
md5(pg_get_functiondef(to_regprocedure('public.admin_get_editorlm_cost_estimate_inputs(uuid,integer)'))) is distinct from 'fd73b279c1689331b55dab739eb9713b' or
md5(pg_get_functiondef(to_regprocedure('public.admin_get_editorlm_credit_rates(integer,integer)'))) is distinct from '5e823007a080085bbe0ac246d937aa19' or
md5(pg_get_functiondef(to_regprocedure('public.admin_get_editorlm_credit_user_summary()'))) is distinct from '98d81e6501b5853eab3138d5d64c0eb3' or
md5(pg_get_functiondef(to_regprocedure('public.admin_put_editorlm_credit_rate(text,text,text,boolean,integer,uuid,text)'))) is distinct from 'b551467d1817b0ae23faefdf712c080e' or
md5(pg_get_functiondef(to_regprocedure('public.reconcile_editorlm_credit()'))) is distinct from '71fe8f8ada541177511311e74b71cb45' or
(select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='editorlm_private.credit_rate_versions'::regclass and conname='credit_rate_versions_check') is distinct from '62cdc075c5976fe567bd99a067340508' or
(select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='editorlm_private.credit_rate_versions'::regclass and conname='credit_rate_versions_kind_check') is distinct from 'c1ccc5ecd31fafeced9157a3b1aa2429' or
(select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='editorlm_private.credit_rate_versions'::regclass and conname='credit_rate_versions_measure_check') is distinct from '9a4df0d7cfec82a18f598848c7edd6cc' or
(select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='editorlm_private.paid_credit_holds'::regclass and conname='paid_credit_holds_check1') is distinct from '4060e65ad1de7232531dd4f4e44a6abd' or
(select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='editorlm_private.paid_credit_holds'::regclass and conname='paid_credit_holds_kind_check') is distinct from 'c1ccc5ecd31fafeced9157a3b1aa2429' or
(select md5(pg_get_constraintdef(oid)) from pg_constraint where conrelid='public.credit_ledger'::regclass and conname='credit_ledger_check') is distinct from 'befdc499436d18c3fc57a7681997a850' then raise exception 'transcription_upgrade_base_mismatch'; end if; end $$;
create temporary table transcription_balance_check on commit drop as select array[(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t))::text) h from public.embedding_entitlements t) rows),
(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t))::text) h from public.credit_ledger t) rows),
(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t))::text) h from public.editorlm_free_allocations t) rows),
(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t)-'transcription_id')::text) h from editorlm_private.paid_credit_holds t) rows)] as hashes;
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

alter table editorlm_private.paid_credit_holds add column transcription_id uuid;
alter table editorlm_private.credit_rate_versions drop constraint "credit_rate_versions_check";
alter table editorlm_private.credit_rate_versions add constraint "credit_rate_versions_check" CHECK ((((kind = 'embedding'::text) AND (measure = 'tokens'::text) AND (basis_quantity = 1000000)) OR ((kind = 'machine'::text) AND (measure = 'microseconds'::text) AND (basis_quantity = '3600000000'::bigint)) OR ((kind = 'ocr'::text) AND (measure = 'pages'::text) AND (basis_quantity = 1000)) OR ((kind = 'transcription'::text) AND (resource = ANY (ARRAY['azure'::text, 'openai'::text])) AND (measure = 'milliseconds'::text) AND (basis_quantity = 60000))));
alter table editorlm_private.credit_rate_versions drop constraint "credit_rate_versions_kind_check";
alter table editorlm_private.credit_rate_versions add constraint "credit_rate_versions_kind_check" CHECK ((kind = ANY (ARRAY['embedding'::text, 'machine'::text, 'ocr'::text, 'transcription'::text])));
alter table editorlm_private.credit_rate_versions drop constraint "credit_rate_versions_measure_check";
alter table editorlm_private.credit_rate_versions add constraint "credit_rate_versions_measure_check" CHECK ((measure = ANY (ARRAY['tokens'::text, 'microseconds'::text, 'pages'::text, 'milliseconds'::text])));
alter table editorlm_private.paid_credit_holds add constraint "paid_credit_holds_account_id_transcription_id_fkey" FOREIGN KEY (account_id, transcription_id) REFERENCES editorlm_private.transcription_credit_jobs(account_id, id) ON DELETE RESTRICT;
alter table editorlm_private.paid_credit_holds drop constraint "paid_credit_holds_check1";
alter table editorlm_private.paid_credit_holds add constraint "paid_credit_holds_check1" CHECK ((((kind = 'embedding'::text) AND (request_id IS NOT NULL) AND (request_id = operation_id) AND (machine_id IS NULL) AND (ocr_id IS NULL) AND (transcription_id IS NULL)) OR ((kind = 'machine'::text) AND (machine_id IS NOT NULL) AND (machine_id = operation_id) AND (attempt_id = operation_id) AND (request_id IS NULL) AND (ocr_id IS NULL) AND (transcription_id IS NULL)) OR ((kind = 'transcription'::text) AND (transcription_id IS NOT NULL) AND (transcription_id = operation_id) AND (attempt_id = operation_id) AND (request_id IS NULL) AND (machine_id IS NULL) AND (ocr_id IS NULL)) OR ((kind = 'ocr'::text) AND (ocr_id IS NOT NULL) AND (transcription_id IS NULL) AND (ocr_id = operation_id) AND (attempt_id = operation_id) AND (request_id IS NULL) AND (machine_id IS NULL))));
alter table editorlm_private.paid_credit_holds drop constraint "paid_credit_holds_kind_check";
alter table editorlm_private.paid_credit_holds add constraint "paid_credit_holds_kind_check" CHECK ((kind = ANY (ARRAY['embedding'::text, 'machine'::text, 'ocr'::text, 'transcription'::text])));
alter table public.credit_ledger drop constraint "credit_ledger_check";
alter table public.credit_ledger add constraint "credit_ledger_check" CHECK ((((kind = ANY (ARRAY['embedding_usage'::public.editorlm_credit_kind, 'machine_usage'::public.editorlm_credit_kind, 'ocr_usage'::public.editorlm_credit_kind, 'transcription_usage'::public.editorlm_credit_kind])) AND (delta_tokens < 0)) OR (kind = 'adjustment'::public.editorlm_credit_kind) OR ((kind <> ALL (ARRAY['embedding_usage'::public.editorlm_credit_kind, 'machine_usage'::public.editorlm_credit_kind, 'ocr_usage'::public.editorlm_credit_kind, 'transcription_usage'::public.editorlm_credit_kind, 'adjustment'::public.editorlm_credit_kind])) AND (delta_tokens > 0))));
CREATE OR REPLACE FUNCTION editorlm_private.credit_admin_accounts()
 RETURNS TABLE(id uuid, email text, status text, created_at timestamp with time zone, administrator boolean, available_credit_units bigint, used_credit_units bigint, reserved_credit_units bigint, plan_name text, plan_kind text, track_id uuid, track_name text, plan_ends_at timestamp with time zone, plan_status text, used_7d_credit_units numeric, embedding_cost_microusd numeric, last_used_at timestamp with time zone, pending_request boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  select a.id,u.email::text,a.status::text,a.created_at,
    exists(select 1 from public.editorlm_admins r where r.account_id=a.id and r.enabled),
    (editorlm_private.free_credit_snapshot(a.id)->>'available_tokens')::bigint,e.used_tokens,e.reserved_tokens,
    p.plan_name,p.plan_kind,p.track_id,p.track_name,p.plan_ends_at,p.plan_status,
    coalesce(charges.used_7d,0),coalesce(embedding.cost_microusd,0),
    greatest(a.last_request_at,charges.last_used_at,embedding.last_used_at,other.last_used_at),
    (exists(select 1 from public.editorlm_trial_access_requests q where q.account_id=a.id and q.status='pending')
      or exists(select 1 from public.editorlm_credit_requests q where q.account_id=a.id and q.status='pending'))
  from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id
  left join auth.users u on u.id=a.auth_user_id
  left join lateral (
    select v.name::text plan_name,v.kind::text plan_kind,t.id track_id,t.name::text track_name,pa.ends_at plan_ends_at,
      case when pa.revoked_at is not null or not editorlm_private.assignment_payment_allowed(pa.id) then 'revoked'
        when editorlm_private.assignment_retrying(pa.id) then 'retrying'
        when pa.ends_at<=now() then 'expired' when pa.starts_at>now() then 'scheduled' else 'active' end plan_status
    from public.editorlm_plan_assignments pa
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision)
    join public.editorlm_plans pl on pl.id=pa.plan_id join public.editorlm_tracks t on t.id=pl.track_id
    where pa.account_id=a.id and not exists(select 1 from public.editorlm_admins r where r.account_id=a.id and r.enabled)
    order by editorlm_private.assignment_access_allowed(pa.id) desc,pa.created_at desc,pa.id limit 1
  ) p on true
  left join lateral (
    select sum(-l.delta_tokens::numeric) filter(where l.created_at>now()-interval '7 days') used_7d,max(l.created_at) last_used_at
    from public.credit_ledger l where l.account_id=a.id and l.kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage')
  ) charges on true
  left join lateral (
    select round(sum(r.provider_cost_microusd)) cost_microusd,max(r.completed_at) last_used_at
    from public.embedding_requests r where r.account_id=a.id and r.state='completed'
  ) embedding on true
  left join lateral (
    select max(finished_at) last_used_at from (
      select completed_at finished_at from editorlm_private.machine_credit_hours
        where account_id=a.id and state='settled' and measured_microseconds>0
      union all select completed_at from editorlm_private.ocr_credit_jobs where account_id=a.id and state='settled'
    ) work
  ) other on true
$function$
;
CREATE OR REPLACE FUNCTION editorlm_private.credit_closure_status(p_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET "TimeZone" TO 'UTC'
AS $function$
declare closure public.editorlm_account_closures; detail editorlm_private.credit_closure_details;
  final editorlm_private.credit_closure_results; blockers text[]:='{}';
begin
  select * into closure from public.editorlm_account_closures where account_id=p_account;
  if not found then return null; end if;
  select * into detail from editorlm_private.credit_closure_details where account_id=p_account;
  if not found then raise exception 'closure_contract_invalid'; end if;
  if closure.closed_at is not null then
    select * into final from editorlm_private.credit_closure_results where account_id=p_account;
    if not found then raise exception 'closure_contract_invalid'; end if;
    return jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
      'state',case when closure.auth_cleanup_pending then 'closed_auth_cleanup_pending' else 'closed' end,
      'action_id',closure.action_id,'scope',detail.scope,'confirmed_credit_units',closure.confirmed_balance::text,
      'cancelled_credit_units',final.cancelled_credit_units::text,'closed_at',final.closed_at,
      'retention_until',(select retention_until from public.editorlm_accounts where id=p_account),'blockers','[]'::jsonb);
  end if;
  if exists(select 1 from public.editorlm_admins where account_id=p_account and enabled)
    then blockers:=array_append(blockers,'administrator_coordination_required'); end if;
  if exists(select 1 from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
    on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision) where a.account_id=p_account and a.revoked_at is null and v.kind='company')
    then blockers:=array_append(blockers,'company_coordination_required'); end if;
  if exists(select 1 from public.embedding_entitlements where account_id=p_account and reserved_tokens<>0)
    or exists(select 1 from public.embedding_requests where account_id=p_account and state in ('reserved','dispatched','reconciliation_pending'))
    or exists(select 1 from editorlm_private.machine_credit_hours where account_id=p_account and state='reserved')
    or exists(select 1 from editorlm_private.ocr_credit_jobs where account_id=p_account and state in ('reserved','dispatched','uncertain'))
    or exists(select 1 from editorlm_private.transcription_credit_jobs where account_id=p_account and state in ('reserved','dispatched','uncertain'))
    then blockers:=array_append(blockers,'unsettled_work'); end if;
  if exists(select 1 from editorlm_private.payment_subscriptions where account_id=p_account and (state<>'ended' or ended_at is null))
    then blockers:=array_append(blockers,'subscription_cancellation_pending'); end if;
  if exists(select 1 from editorlm_private.purchase_intents where account_id=p_account and state in ('dispatching','uncertain','checkout_ready'))
    or exists(select 1 from editorlm_private.subscription_upgrade_preparations where account_id=p_account
      and state in ('dispatching','uncertain','observed'))
    or exists(select 1 from editorlm_private.renewal_change_preparations where account_id=p_account
      and state in ('dispatching','uncertain','observed'))
    or exists(select 1 from editorlm_private.subscription_addon_preparations where account_id=p_account
      and state in ('dispatching','uncertain','observed'))
    or exists(select 1 from editorlm_private.payment_events e where e.state<>'processed' and (
      (e.resource_kind='transaction' and (exists(select 1 from editorlm_private.purchase_intents p where p.account_id=p_account and (p.environment,p.transaction_id)=(e.environment,e.resource_id))
        or exists(select 1 from editorlm_private.settled_purchases p where p.account_id=p_account and (p.environment,p.transaction_id)=(e.environment,e.resource_id))))
      or (e.resource_kind='subscription' and exists(select 1 from editorlm_private.payment_subscriptions s where s.account_id=p_account and (s.environment,s.subscription_id)=(e.environment,e.resource_id)))
      or (e.resource_kind='customer' and exists(select 1 from editorlm_private.payment_customers c where c.account_id=p_account and (c.environment,c.customer_id)=(e.environment,e.resource_id)))))
    then blockers:=array_append(blockers,'payment_reconciliation_pending'); end if;
  -- Unknown or conflicting ownership still holds every account in that
  -- environment. Proven ownership and a completed refund decision are narrower.
  if exists(select 1 from editorlm_private.payment_events e where e.resource_kind='adjustment' and e.state<>'processed'
    and exists(select 1 from editorlm_private.payment_customers c where c.account_id=p_account and c.environment=e.environment)
    and not (e.state='attention' and e.error_code='payment_adjustment_review_required'
      and editorlm_private.refund_decision_resolved(e.environment,e.resource_id))
    and not (e.state='attention' and e.error_code='payment_adjustment_observation_conflict'
      and editorlm_private.adjustment_conflict_reviewed(e.environment,e.event_id))
    and (e.error_code in ('payment_adjustment_owner_mismatch','payment_adjustment_observation_conflict')
      or not exists(select 1 from editorlm_private.payment_adjustment_observations o where o.environment=e.environment and o.adjustment_id=e.resource_id)
      or exists(select 1 from editorlm_private.payment_adjustment_observations o join editorlm_private.settled_purchases p on p.id=o.purchase_id
        where o.environment=e.environment and o.adjustment_id=e.resource_id and p.account_id=p_account)))
    then blockers:=array_append(blockers,'adjustment_reconciliation_pending'); end if;
  if exists(select 1 from public.editorlm_incidents where (account_id=p_account or trigger_account_id=p_account)
    and resolved_at is null and operation_key<>'credit-closure:'||closure.action_id::text)
    then blockers:=array_append(blockers,'financial_review_pending'); end if;
  if detail.scope='delete_documents' and exists(select 1 from public.editorlm_legal_holds where account_id=p_account and released_at is null)
    then blockers:=array_append(blockers,'legal_hold'); end if;
  if not exists(select 1 from editorlm_private.credit_closure_resources r
    join editorlm_private.credit_closure_inventories i on (i.account_id,i.id)=(r.account_id,r.inventory_id)
    where r.account_id=p_account and i.binding=editorlm_private.credit_closure_binding(p_account))
    then blockers:=array_append(blockers,'resource_confirmation_pending'); end if;
  return jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000','state','closing',
    'action_id',closure.action_id,'scope',detail.scope,'confirmed_credit_units',closure.confirmed_balance::text,
    'confirmed_at',closure.confirmed_at,'inventory_id',detail.inventory_id,'blockers',blockers);
end $function$
;
CREATE OR REPLACE FUNCTION editorlm_private.post_credit(p_account_id uuid, p_kind public.editorlm_credit_kind, p_delta bigint, p_operation_key text, p_reason text, p_actor_id uuid DEFAULT NULL::uuid, p_related_entry_id bigint DEFAULT NULL::bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  account_row public.editorlm_accounts%rowtype;
  entitlement public.embedding_entitlements%rowtype;
  existing public.credit_ledger%rowtype;
  entry_id bigint;
begin
  if p_account_id is null or p_kind is null or p_delta is null or p_delta = 0
     or p_operation_key is null or length(p_operation_key) not between 3 and 200
     or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then
    raise exception 'invalid_credit_operation';
  end if;
  select * into account_row from public.editorlm_accounts where id = p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into entitlement from public.embedding_entitlements where account_id = p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  select * into existing from public.credit_ledger where operation_key = p_operation_key;
  if found then
    if existing.account_id <> p_account_id or existing.kind <> p_kind or existing.delta_tokens <> p_delta
      or existing.related_entry_id is distinct from p_related_entry_id
      or (p_actor_id is not null and (existing.actor_id is distinct from p_actor_id or existing.reason <> btrim(p_reason))) then
      raise exception 'credit_operation_conflict';
    end if;
    return existing.id;
  end if;
  if account_row.status = 'deleted' then raise exception 'account_closed'; end if;
  if account_row.status = 'closing' and p_kind not in ('embedding_usage','machine_usage','ocr_usage','transcription_usage')
    and p_operation_key <> 'account-closure:' || p_account_id::text
    and not (p_kind='adjustment' and p_delta<0 and p_operation_key like 'paid-refund:%')
    then raise exception 'account_closing'; end if;
  if p_kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage') then
    if p_delta >= 0 or entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens < -p_delta then
      raise exception 'insufficient_available_credit';
    end if;
    update public.embedding_entitlements set used_tokens = used_tokens - p_delta, updated_at = now() where account_id = p_account_id;
  else
    if entitlement.allowance_tokens + p_delta < entitlement.used_tokens + entitlement.reserved_tokens then
      raise exception 'insufficient_available_credit';
    end if;
    update public.embedding_entitlements set allowance_tokens = allowance_tokens + p_delta, updated_at = now() where account_id = p_account_id;
  end if;
  insert into public.credit_ledger(account_id, kind, delta_tokens, operation_key, reason, actor_id, related_entry_id)
    values (p_account_id, p_kind, p_delta, p_operation_key, btrim(p_reason), p_actor_id, p_related_entry_id)
    returning id into entry_id;
  return entry_id;
exception when unique_violation then
  -- A globally reused operation key may race across different account locks.
  -- The subtransaction rolls back the cache update before returning the conflict.
  raise exception 'credit_operation_conflict';
end;
$function$
;
CREATE OR REPLACE FUNCTION editorlm_private.reserve_paid_funding(p_account uuid, p_kind text, p_operation uuid, p_attempt uuid, p_remaining bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
end $function$
;
CREATE OR REPLACE FUNCTION editorlm_private.trial_retention_state(p_account uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
declare a public.editorlm_accounts%rowtype; binding editorlm_private.machine_billing_bindings%rowtype;
  end_ timestamptz; sampled timestamptz:=editorlm_private.trial_retention_now(); blockers text[]:='{}';
begin
  select * into a from public.editorlm_accounts where id=p_account;
  if not found then raise exception 'trial_retention_account_invalid'; end if;
  select max(pa.ends_at) into end_ from public.editorlm_plan_assignments pa
    join public.editorlm_plan_versions pv on (pv.plan_id,pv.revision)=(pa.plan_id,pa.plan_revision)
    where pa.account_id=p_account and pv.kind='trial' and pv.deployment='cloud';
  if end_ is null or not isfinite(end_) then blockers:=array_append(blockers,'trial_end_unknown');
  elsif end_>sampled then blockers:=array_append(blockers,'trial_active'); end if;
  if a.status not in ('active','suspended') then blockers:=array_append(blockers,'account_lifecycle'); end if;
  if a.auth_user_id is distinct from p_account or not exists(select 1 from auth.users where id=p_account and email_confirmed_at is not null)
    then blockers:=array_append(blockers,'identity_unverified'); end if;
  if a.ever_paid or exists(select 1 from editorlm_private.settled_purchases where account_id=p_account)
    then blockers:=array_append(blockers,'paid_account'); end if;
  if exists(select 1 from public.editorlm_admins where account_id=p_account and enabled)
    then blockers:=array_append(blockers,'administrator'); end if;
  if exists(select 1 from public.editorlm_plan_assignments pa
    join public.editorlm_plan_versions pv on (pv.plan_id,pv.revision)=(pa.plan_id,pa.plan_revision)
    where pa.account_id=p_account and pa.revoked_at is null and pa.ends_at>sampled and pv.kind<>'trial')
    then blockers:=array_append(blockers,'nontrial_entitlement'); end if;
  if exists(select 1 from public.editorlm_legal_holds where account_id=p_account and released_at is null)
    then blockers:=array_append(blockers,'legal_hold'); end if;
  if exists(select 1 from public.embedding_entitlements where account_id=p_account and reserved_tokens<>0)
    or exists(select 1 from public.embedding_requests where account_id=p_account and state in ('reserved','dispatched','reconciliation_pending'))
    or exists(select 1 from editorlm_private.machine_credit_hours where account_id=p_account and state='reserved')
    or exists(select 1 from editorlm_private.ocr_credit_jobs where account_id=p_account and state in ('reserved','dispatched','uncertain'))
    or exists(select 1 from editorlm_private.transcription_credit_jobs where account_id=p_account and state in ('reserved','dispatched','uncertain'))
    then blockers:=array_append(blockers,'unsettled_work'); end if;
  if exists(select 1 from editorlm_private.purchase_intents where account_id=p_account and state in ('prepared','dispatching','uncertain','checkout_ready'))
    or exists(select 1 from editorlm_private.payment_subscriptions where account_id=p_account and state<>'ended')
    then blockers:=array_append(blockers,'payment_pending'); end if;
  if exists(select 1 from public.editorlm_incidents where (account_id=p_account or trigger_account_id=p_account) and resolved_at is null)
    then blockers:=array_append(blockers,'review_pending'); end if;
  select * into binding from editorlm_private.machine_billing_bindings where account_id=p_account and target='dedicated-test';
  if not found then blockers:=array_append(blockers,'workspace_unknown'); end if;
  if exists(select 1 from editorlm_private.trial_retention_cases c where c.account_id=p_account and c.state='deleted'
    and c.workspace_id=binding.workspace_id and c.instance_id=binding.instance_id)
    then blockers:=array_append(blockers,'documents_already_removed'); end if;
  return jsonb_build_object('account_id',p_account,'controller_id',binding.controller_id,
    'workspace_id',binding.workspace_id,'instance_id',binding.instance_id,'trial_end',end_,
    'eligible',cardinality(blockers)=0,'blockers',blockers);
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_get_editorlm_cost_estimate_inputs(p_price_id uuid, p_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare actor uuid:=editorlm_private.require_admin(); offer_ jsonb; plan_ jsonb; rates_ jsonb; quotes_ jsonb;
begin
  if p_price_id is null or p_revision is null or p_revision<1 then raise exception 'cost_quote_invalid'; end if;
  offer_:=editorlm_private.sales_price_snapshot(p_price_id,p_revision);
  if offer_ is null then raise exception 'sales_price_missing'; end if;
  if offer_->>'kind'='base' then
    select jsonb_build_object('id',v.plan_id,'revision',v.revision,'deployment',v.deployment,
      'machine_resource',v.machine_resource,'disk_gib',v.disk_gib) into plan_
      from public.editorlm_plan_versions v
      where (v.plan_id,v.revision)=((offer_->>'plan_id')::uuid,(offer_->>'plan_revision')::integer);
  end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.kind,r.resource),'[]'::jsonb) into rates_ from (
    select r.kind,r.resource,r.revision,r.enabled,editorlm_private.credit_text(v.rate_units) credits,
      case r.kind when 'embedding' then 'million_tokens' when 'ocr' then 'thousand_pages' when 'transcription' then 'audio_minute' else 'hour' end per
    from editorlm_private.credit_rates r join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    order by r.kind,r.resource limit 1000) r;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.quote_id),'[]'::jsonb) into quotes_ from (
    select v.* from editorlm_private.cost_quotes q join editorlm_private.cost_quote_versions v
      on (v.quote_id,v.revision)=(q.id,q.revision) order by q.id limit 1000) v;
  return jsonb_build_object('as_of',statement_timestamp(),'sale',offer_,'plan',plan_,
    'credit_rates',rates_,'cost_quotes',quotes_,
    'complete',(select count(*)<=1000 from editorlm_private.credit_rates)
      and (select count(*)<=1000 from editorlm_private.cost_quotes));
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_get_editorlm_credit_rates(p_offset integer DEFAULT 0, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=editorlm_private.require_admin(); rows jsonb; total bigint;
begin
  if p_offset is null or p_offset not between 0 and 1000000
    or p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid_credit_rate'; end if;
  select count(*) into total from editorlm_private.credit_rates;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.kind collate "C",t.resource collate "C"),'[]'::jsonb) into rows from (
    select r.kind,r.resource,r.revision,r.enabled,editorlm_private.credit_text(v.rate_units) credits,
      case r.kind when 'embedding' then 'million_tokens' when 'ocr' then 'thousand_pages' when 'transcription' then 'audio_minute' else 'hour' end per
    from editorlm_private.credit_rates r join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    order by r.kind collate "C",r.resource collate "C" offset p_offset limit p_limit
  ) t;
  return jsonb_build_object('rows',rows,'total',total,'offset',p_offset,'limit',p_limit);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.admin_get_editorlm_credit_user_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare actor uuid:=editorlm_private.require_admin(); month_start timestamptz;
begin
  month_start:=date_trunc('month',now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem';
  return (with customers as materialized (select * from editorlm_private.credit_admin_accounts() where status<>'deleted' and not administrator)
    select jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
      'registered',(select count(*) from customers),
      'registered_7d',(select count(*) from customers where created_at>now()-interval '7 days'),
      'trial_started',(select count(*) from customers c where exists(select 1 from public.editorlm_plan_assignments pa
        join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision) where pa.account_id=c.id and v.kind='trial')),
      'used_once',(select count(*) from customers where last_used_at is not null),
      'active_7d',(select count(*) from customers where last_used_at>now()-interval '7 days'),
      'trials_ending_7d',(select count(*) from customers where plan_kind='trial' and plan_status='active' and plan_ends_at<=now()+interval '7 days'),
      'retrying',(select count(*) from customers where plan_status='retrying'),
      'pending_requests',(select count(*) from customers where pending_request),
      'month_start',month_start,
      'month_credit_units',(select coalesce(sum(-l.delta_tokens::numeric),0)::text from public.credit_ledger l
        join customers c on c.id=l.account_id where l.kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage') and l.created_at>=month_start),
      'month_embedding_cost_microusd',(select coalesce(round(sum(r.provider_cost_microusd)),0)::text
        from public.embedding_requests r join customers c on c.id=r.account_id where r.state='completed' and r.completed_at>=month_start),
      'as_of',now()));
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_put_editorlm_credit_rate(p_kind text, p_resource text, p_credits text, p_enabled boolean, p_expected_revision integer, p_action_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason);
  previous text; current_revision integer; units bigint; result jsonb;
  action text:=editorlm_private.billing_action('put_credit_rate',jsonb_build_array(
    p_kind,p_resource,p_credits,p_enabled,p_expected_revision));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_kind is null or p_kind not in ('embedding','machine','ocr','transcription') or p_resource is null
    or (p_kind='transcription' and p_resource not in ('openai','azure'))
    or length(p_resource)>80 or p_resource !~ '^[a-z0-9][a-z0-9._-]{0,79}$'
    or p_enabled is null or p_expected_revision is null
    or p_expected_revision<0 or p_expected_revision>=2147483647
    then raise exception 'invalid_credit_rate'; end if;
  units:=editorlm_private.credit_units(p_credits);
  if units=0 then raise exception 'invalid_credit_rate'; end if;
  select revision into current_revision from editorlm_private.credit_rates
    where kind=p_kind and resource=p_resource for update;
  if coalesce(current_revision,0)<>p_expected_revision then raise exception 'credit_rate_revision_conflict'; end if;
  insert into editorlm_private.credit_rate_versions(kind,resource,revision,rate_units,basis_quantity,measure)
    values(p_kind,p_resource,p_expected_revision+1,units,
      case p_kind when 'embedding' then 1000000 when 'ocr' then 1000 when 'transcription' then 60000 else 3600000000 end,
      case p_kind when 'embedding' then 'tokens' when 'ocr' then 'pages' when 'transcription' then 'milliseconds' else 'microseconds' end);
  insert into editorlm_private.credit_rates(kind,resource,revision,enabled)
    values(p_kind,p_resource,p_expected_revision+1,p_enabled)
    on conflict(kind,resource) do update set revision=excluded.revision,enabled=excluded.enabled;
  result:=jsonb_build_object('kind',p_kind,'resource',p_resource,'revision',p_expected_revision+1,
    'credits',editorlm_private.credit_text(units),'enabled',p_enabled,
    'per',case p_kind when 'embedding' then 'million_tokens' when 'ocr' then 'thousand_pages' when 'transcription' then 'audio_minute' else 'hour' end);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.reconcile_editorlm_credit()
 RETURNS TABLE(account_id uuid, ledger_balance numeric, cached_balance bigint, recorded_holds numeric, cached_holds bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
CREATE TRIGGER trial_resource_transcription_fence BEFORE INSERT ON editorlm_private.transcription_credit_jobs FOR EACH ROW EXECUTE FUNCTION editorlm_private.guard_trial_resource_use();
do $$ begin if (select hashes from pg_temp.transcription_balance_check) is distinct from (select array[(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t))::text) h from public.embedding_entitlements t) rows),
(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t))::text) h from public.credit_ledger t) rows),
(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t))::text) h from public.editorlm_free_allocations t) rows),
(select md5(coalesce(string_agg(h,'' order by h),'')) from (select md5((to_jsonb(t)-'transcription_id')::text) h from editorlm_private.paid_credit_holds t) rows)]) then raise exception 'existing_financial_rows_changed'; end if; end $$;
commit;
