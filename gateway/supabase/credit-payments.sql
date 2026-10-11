-- Fresh credit installations only. Internal normalized payment inbox, not a
-- webhook endpoint. The account-service adapter verifies the original signed
-- body before the target-bound wrapper in credit-purchases.sql calls this
-- private writer. No runtime role can call this writer or the worker methods.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users)
    or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract
      where unit='microcredits' and units_per_credit=1000000)
    then raise exception 'payment_events_require_fresh_installation'; end if;
end $$;

create table editorlm_private.payment_events (
  environment text not null check(environment in ('sandbox','live')),
  event_id text not null check(event_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  provider text not null default 'paddle' check(provider='paddle'),
  event_sha256 text not null check(event_sha256 ~ '^[a-f0-9]{64}$'),
  event_type text not null check(event_type ~ '^[a-z][a-z0-9_.]{0,127}$'),
  resource_kind text not null check(resource_kind in ('transaction','subscription','adjustment','customer')),
  resource_id text not null check(resource_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  occurred_at timestamptz not null check(isfinite(occurred_at)),
  first_received_at timestamptz not null default clock_timestamp(),
  last_received_at timestamptz not null default clock_timestamp(),
  deliveries bigint not null default 1 check(deliveries>0),
  state text not null default 'queued' check(state in ('queued','processing','processed','attention')),
  available_at timestamptz not null default clock_timestamp() check(isfinite(available_at)),
  attempts bigint not null default 0 check(attempts>=0),
  lease_owner uuid,
  lease_token uuid,
  lease_until timestamptz,
  error_code text check(error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  primary key(environment,event_id),
  check((state='processing' and lease_owner is not null and lease_token is not null
      and lease_until is not null and isfinite(lease_until))
    or (state<>'processing' and lease_owner is null and lease_token is null and lease_until is null))
);
create index payment_events_ready on editorlm_private.payment_events(environment,available_at,first_received_at)
  where state='queued';
create index payment_events_expired on editorlm_private.payment_events(environment,lease_until)
  where state='processing';

-- Contradictory deliveries retain only normalized scope and a fingerprint.
-- No raw body, customer details, credentials or arbitrary provider JSON.
create table editorlm_private.payment_event_conflicts (
  environment text not null,
  event_id text not null,
  event_sha256 text not null,
  event_type text not null,
  resource_kind text not null,
  resource_id text not null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  primary key(environment,event_id,event_sha256,event_type,resource_kind,resource_id,occurred_at),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id) on delete restrict
);
-- Preserve signed delivery evidence independently of canonical event identity.
-- Repeated identical bytes do not create unlimited duplicate evidence rows.
create table editorlm_private.payment_deliveries (
  environment text not null,
  event_id text not null,
  notification_id text not null check(notification_id ~ '^ntf_[a-z0-9]{26}$'),
  body_sha256 text not null check(body_sha256 ~ '^[a-f0-9]{64}$'),
  event_sha256 text not null check(event_sha256 ~ '^[a-f0-9]{64}$'),
  received_at timestamptz not null default clock_timestamp(),
  primary key(environment,event_id,notification_id,body_sha256),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id) on delete restrict
);
create table editorlm_private.payment_event_results (
  environment text not null,
  event_id text not null,
  lease_token uuid not null,
  worker_id uuid not null,
  outcome text not null check(outcome in ('processed','retry','attention')),
  error_code text check(error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  retry_at timestamptz,
  completed_at timestamptz not null,
  primary key(environment,event_id,lease_token),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id) on delete restrict,
  check((outcome='processed' and error_code is null and retry_at is null)
    or (outcome='retry' and error_code is not null and retry_at is not null and isfinite(retry_at))
    or (outcome='attention' and error_code is not null and retry_at is null))
);
revoke all on editorlm_private.payment_events,editorlm_private.payment_event_conflicts,editorlm_private.payment_deliveries,
  editorlm_private.payment_event_results from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.guard_payment_event() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or tg_table_name<>'payment_events' then
    raise exception 'payment_evidence_immutable';
  end if;
  if row(new.environment,new.event_id,new.provider,new.event_sha256,new.event_type,new.resource_kind,
      new.resource_id,new.occurred_at,new.first_received_at)
    is distinct from row(old.environment,old.event_id,old.provider,old.event_sha256,old.event_type,
      old.resource_kind,old.resource_id,old.occurred_at,old.first_received_at)
    then raise exception 'payment_evidence_immutable'; end if;
  return new;
end $$;
create trigger payment_event_identity before update or delete on editorlm_private.payment_events
  for each row execute function editorlm_private.guard_payment_event();
create trigger payment_conflict_immutable before update or delete on editorlm_private.payment_event_conflicts
  for each row execute function editorlm_private.guard_payment_event();
create trigger payment_result_immutable before update or delete on editorlm_private.payment_event_results
  for each row execute function editorlm_private.guard_payment_event();
create trigger payment_delivery_immutable before update or delete on editorlm_private.payment_deliveries
  for each row execute function editorlm_private.guard_payment_event();
create trigger payment_delivery_no_truncate before truncate on editorlm_private.payment_deliveries
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.receive_payment_event(
  p_environment text,p_event text,p_sha256 text,p_type text,p_kind text,p_resource text,p_occurred timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.payment_events; inserted boolean; conflicting boolean;
begin
  if (p_environment in ('sandbox','live') and p_event ~ '^[A-Za-z0-9_-]{1,128}$'
    and p_sha256 ~ '^[a-f0-9]{64}$' and p_type ~ '^[a-z][a-z0-9_.]{0,127}$'
    and p_kind in ('transaction','subscription','adjustment','customer')
    and p_resource ~ '^[A-Za-z0-9_-]{1,128}$' and isfinite(p_occurred)) is not true
    then raise exception 'payment_event_invalid'; end if;
  insert into editorlm_private.payment_events(environment,event_id,event_sha256,event_type,resource_kind,resource_id,occurred_at)
    values(p_environment,p_event,p_sha256,p_type,p_kind,p_resource,p_occurred)
    on conflict(environment,event_id) do nothing;
  inserted:=found;
  select * into strict item from editorlm_private.payment_events
    where environment=p_environment and event_id=p_event for update;
  conflicting:=row(item.event_sha256,item.event_type,item.resource_kind,item.resource_id,item.occurred_at)
    is distinct from row(p_sha256,p_type,p_kind,p_resource,p_occurred);
  if not inserted then
    update editorlm_private.payment_events set deliveries=deliveries+1,last_received_at=clock_timestamp()
      where environment=p_environment and event_id=p_event;
  end if;
  if conflicting then
    insert into editorlm_private.payment_event_conflicts
      (environment,event_id,event_sha256,event_type,resource_kind,resource_id,occurred_at)
      values(p_environment,p_event,p_sha256,p_type,p_kind,p_resource,p_occurred) on conflict do nothing;
    -- Revoke outstanding processing. A later monetary writer must validate this
    -- lease under the same row lock and transaction as the ledger operation.
    update editorlm_private.payment_events set state='attention',error_code='conflicting_delivery',
      lease_owner=null,lease_token=null,lease_until=null
      where environment=p_environment and event_id=p_event;
  end if;
  return jsonb_build_object('environment',p_environment,'event_id',p_event,
    'duplicate',not inserted,'conflict',conflicting,'state',case when conflicting then 'attention' else item.state end);
end $$;

create function editorlm_private.claim_payment_events(p_environment text,p_worker uuid,p_limit integer,p_lease_seconds integer)
returns setof editorlm_private.payment_events
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if (p_environment in ('sandbox','live') and p_worker is not null and p_limit between 1 and 100
    and p_lease_seconds between 1 and 300) is not true then raise exception 'payment_claim_invalid'; end if;
  return query
    with eligible as (
      select environment,event_id from editorlm_private.payment_events
      where environment=p_environment and ((state='queued' and available_at<=clock_timestamp())
        or (state='processing' and lease_until<=clock_timestamp()))
      order by first_received_at,event_id limit p_limit for update skip locked
    )
    update editorlm_private.payment_events e set state='processing',attempts=e.attempts+1,
      lease_owner=p_worker,lease_token=gen_random_uuid(),
      lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds)
    from eligible q where e.environment=q.environment and e.event_id=q.event_id returning e.*;
end $$;

create function editorlm_private.complete_payment_event(p_environment text,p_event text,p_worker uuid,p_token uuid,
  p_outcome text,p_error text,p_retry_at timestamptz) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.payment_events; receipt editorlm_private.payment_event_results; current_time_ timestamptz;
begin
  if (p_environment in ('sandbox','live') and p_event ~ '^[A-Za-z0-9_-]{1,128}$'
    and p_worker is not null and p_token is not null and (
      (p_outcome='processed' and p_error is null and p_retry_at is null)
      or (p_outcome='retry' and p_error ~ '^[a-z][a-z0-9_]{0,63}$' and p_retry_at is not null and isfinite(p_retry_at))
      or (p_outcome='attention' and p_error ~ '^[a-z][a-z0-9_]{0,63}$' and p_retry_at is null))) is not true
    then raise exception 'payment_completion_invalid'; end if;
  select * into item from editorlm_private.payment_events
    where environment=p_environment and event_id=p_event for update;
  if not found then raise exception 'payment_event_missing'; end if;
  -- Inspect a prior receipt after locking the parent, so a concurrent replay
  -- cannot insert a second result or reinterpret the earlier outcome.
  select * into receipt from editorlm_private.payment_event_results
    where environment=p_environment and event_id=p_event and lease_token=p_token;
  if found then
    if row(receipt.worker_id,receipt.outcome,receipt.error_code,receipt.retry_at)
      is distinct from row(p_worker,p_outcome,p_error,p_retry_at)
      then raise exception 'payment_completion_conflict'; end if;
    return to_jsonb(receipt);
  end if;
  current_time_:=clock_timestamp(); -- after acquiring the row lock, never transaction start time
  if item.state<>'processing' or item.lease_owner is distinct from p_worker
    or item.lease_token is distinct from p_token or item.lease_until<=current_time_
    then raise exception 'payment_lease_lost'; end if;
  if p_outcome='retry' and p_retry_at<=current_time_ then raise exception 'payment_retry_invalid'; end if;
  insert into editorlm_private.payment_event_results
    (environment,event_id,lease_token,worker_id,outcome,error_code,retry_at,completed_at)
    values(p_environment,p_event,p_token,p_worker,p_outcome,p_error,p_retry_at,current_time_) returning * into receipt;
  update editorlm_private.payment_events set state=case when p_outcome='retry' then 'queued' else p_outcome end,
    error_code=p_error,available_at=coalesce(p_retry_at,available_at),lease_owner=null,lease_token=null,lease_until=null
    where environment=p_environment and event_id=p_event;
  return to_jsonb(receipt);
end $$;

revoke all on function editorlm_private.guard_payment_event(),
  editorlm_private.receive_payment_event(text,text,text,text,text,text,timestamptz),
  editorlm_private.claim_payment_events(text,uuid,integer,integer),
  editorlm_private.complete_payment_event(text,text,uuid,uuid,text,text,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web;
