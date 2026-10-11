-- Fresh isolated installation only. Monitoring cannot settle money or read
-- customer/project tables directly. No credentials or recipients live here.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null or exists(select 1 from auth.users)
    or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'payment_monitor_requires_fresh_installation'; end if;
  if not exists(select 1 from pg_roles where rolname='editorlm_payment_monitor') then
    create role editorlm_payment_monitor nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists(select 1 from pg_roles where rolname='editorlm_payment_monitor' and not rolcanlogin
    and not rolsuper and not rolcreatedb and not rolcreaterole and not rolreplication and not rolbypassrls)
    or exists(select 1 from pg_roles where rolname<>'editorlm_payment_monitor' and pg_has_role('editorlm_payment_monitor',oid,'MEMBER'))
    then raise exception 'payment_monitor_group_invalid'; end if;
end $$;
create schema editorlm_monitor;
revoke all on schema editorlm_monitor from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;
grant usage on schema editorlm_monitor to editorlm_payment_monitor;
alter default privileges in schema editorlm_monitor revoke execute on functions from public;

create table editorlm_private.payment_worker_health (
  environment text primary key check(environment in ('sandbox','live')),
  worker_id uuid not null, started_at timestamptz not null, completed_at timestamptz
);
create table editorlm_private.payment_monitor_health (
  environment text primary key check(environment in ('sandbox','live')),
  run_id uuid not null, started_at timestamptz not null,
  completed_run uuid, completed_at timestamptz, healthy boolean not null default false,
  check((completed_run is null)=(completed_at is null))
);
revoke all on editorlm_private.payment_monitor_health
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create table editorlm_private.payment_alert_conditions (
  environment text not null check(environment in ('sandbox','live')),
  code text not null check(code ~ '^[a-z][a-z0-9_]{0,63}$'), scope text not null,
  account_id uuid, active boolean not null, opened_at timestamptz not null, changed_at timestamptz not null,
  primary key(environment,code,scope), check(scope=coalesce(account_id::text,'global'))
);
create table editorlm_private.payment_notice_outbox (
  id uuid primary key default gen_random_uuid(), environment text not null, code text not null, scope text not null,
  account_id uuid, kind text not null check(kind in ('incident','escalation','recovery')), utc_day date not null,
  occurred_at timestamptz not null, created_at timestamptz not null default clock_timestamp(),
  state text not null default 'queued' check(state in ('queued','sending','accepted','failed','cancelled')),
  available_at timestamptz not null default clock_timestamp(), attempts integer not null default 0 check(attempts>=0),
  first_attempt_at timestamptz, route_hash text check(route_hash ~ '^[a-f0-9]{64}$'),
  lease_worker uuid, lease_token uuid, lease_until timestamptz, provider_id uuid, error_code text,
  unique(environment,code,scope,kind,utc_day),
  foreign key(environment,code,scope) references editorlm_private.payment_alert_conditions(environment,code,scope),
  check((first_attempt_at is null)=(route_hash is null)),
  check((state='sending')=(lease_worker is not null and lease_token is not null and lease_until is not null)),
  check((state='accepted')=(provider_id is not null))
);
create table editorlm_private.payment_notice_receipts (
  notice_id uuid not null references editorlm_private.payment_notice_outbox(id), token uuid not null,
  worker_id uuid not null, outcome text not null check(outcome in ('accepted','rejected','unknown')),
  provider_id uuid, completed_at timestamptz not null default clock_timestamp(),
  primary key(notice_id,token), check((outcome='accepted')=(provider_id is not null))
);
create table editorlm_private.payment_notice_reviews (
  notice_id uuid primary key references editorlm_private.payment_notice_outbox(id),
  action_id uuid not null unique, actor_id uuid not null,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  reviewed_at timestamptz not null default clock_timestamp()
);
revoke all on editorlm_private.payment_notice_reviews
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger payment_notice_review_immutable before update or delete or truncate on editorlm_private.payment_notice_reviews
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.payment_worker_health,editorlm_private.payment_alert_conditions,
  editorlm_private.payment_notice_outbox,editorlm_private.payment_notice_receipts
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger payment_notice_receipt_immutable before update or delete or truncate on editorlm_private.payment_notice_receipts
  for each statement execute function editorlm_private.guard_payment_event();
create function editorlm_private.guard_payment_notice() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' then raise exception 'payment_notice_immutable'; end if;
  if (to_jsonb(new)-array['state','available_at','attempts','first_attempt_at','route_hash','lease_worker','lease_token','lease_until','provider_id','error_code'])
    is distinct from (to_jsonb(old)-array['state','available_at','attempts','first_attempt_at','route_hash','lease_worker','lease_token','lease_until','provider_id','error_code'])
    or (old.first_attempt_at is not null and row(new.first_attempt_at,new.route_hash) is distinct from row(old.first_attempt_at,old.route_hash))
    then raise exception 'payment_notice_immutable'; end if;
  return new;
end $$;
revoke all on function editorlm_private.guard_payment_notice() from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger payment_notice_identity before update or delete on editorlm_private.payment_notice_outbox
  for each row execute function editorlm_private.guard_payment_notice();
create trigger payment_notice_no_truncate before truncate on editorlm_private.payment_notice_outbox
  for each statement execute function editorlm_private.guard_payment_notice();

-- Reviewing terminal mail failures records operator treatment only. It cannot
-- confirm delivery, resend mail, close the underlying incident or alter money.
create function public.admin_get_editorlm_failed_notices(p_environment text,p_reviewed boolean default false,
  p_offset integer default 0,p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); rows_ jsonb; total_ bigint;
begin
  if (p_environment in ('sandbox','live') and p_reviewed is not null
    and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'payment_notice_invalid'; end if;
  select count(*) into total_ from editorlm_private.payment_notice_outbox n
    left join editorlm_private.payment_notice_reviews r on r.notice_id=n.id
    where n.environment=p_environment and n.state='failed' and (r.notice_id is not null)=p_reviewed;
  select coalesce(jsonb_agg(x.item order by x.id),'[]') into rows_ from (
    select n.id,jsonb_build_object('id',n.id,'environment',n.environment,'code',n.code,'account_id',n.account_id,
      'kind',n.kind,'occurred_at',n.occurred_at,'attempts',n.attempts,'error_code',n.error_code,
      'review',case when r.notice_id is null then null else to_jsonb(r) end) item
    from editorlm_private.payment_notice_outbox n left join editorlm_private.payment_notice_reviews r on r.notice_id=n.id
    where n.environment=p_environment and n.state='failed' and (r.notice_id is not null)=p_reviewed
    order by n.id offset p_offset limit p_limit) x;
  return jsonb_build_object('rows',rows_,'total',total_,'offset',p_offset,'limit',p_limit);
end $$;

create function public.admin_review_editorlm_failed_notice(p_notice uuid,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; result jsonb; state_ text;
  action text:=editorlm_private.billing_action('review_payment_notice',jsonb_build_array(p_notice));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_notice is null then raise exception 'payment_notice_invalid'; end if;
  select state into state_ from editorlm_private.payment_notice_outbox where id=p_notice for update;
  if state_ is distinct from 'failed' then raise exception 'payment_notice_not_failed'; end if;
  if exists(select 1 from editorlm_private.payment_notice_reviews where notice_id=p_notice)
    then raise exception 'payment_notice_already_reviewed'; end if;
  insert into editorlm_private.payment_notice_reviews(notice_id,action_id,actor_id,reason)
    values(p_notice,p_action_id,actor,btrim(p_reason)) returning to_jsonb(payment_notice_reviews.*) into result;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result);
end $$;

create function public.admin_get_editorlm_notice_review_operation(p_notice uuid,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action text:=editorlm_private.billing_action('review_payment_notice',jsonb_build_array(p_notice));
begin
  if p_notice is null or p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    then raise exception 'invalid_admin_action'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;
revoke all on function public.admin_get_editorlm_failed_notices(text,boolean,integer,integer),
  public.admin_review_editorlm_failed_notice(uuid,uuid,text),public.admin_get_editorlm_notice_review_operation(uuid,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_failed_notices(text,boolean,integer,integer),
  public.admin_review_editorlm_failed_notice(uuid,uuid,text),public.admin_get_editorlm_notice_review_operation(uuid,uuid,text)
  to authenticated;

create function editorlm_payments.heartbeat(p_target jsonb,p_worker uuid,p_complete boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_payments.contract(p_target);
  if p_worker is null or p_complete is null then raise exception 'payment_heartbeat_invalid'; end if;
  if not p_complete then
    insert into editorlm_private.payment_worker_health(environment,worker_id,started_at)
      values(p_target->>'environment',p_worker,clock_timestamp()) on conflict(environment) do update
      set worker_id=excluded.worker_id,started_at=excluded.started_at;
  else
    update editorlm_private.payment_worker_health set completed_at=clock_timestamp()
      where environment=p_target->>'environment' and worker_id=p_worker;
  end if;
  return jsonb_build_object('recorded',found);
end $$;
revoke all on function editorlm_payments.heartbeat(jsonb,uuid,boolean) from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.heartbeat(jsonb,uuid,boolean) to editorlm_payment_worker;

create function editorlm_monitor.contract(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin return editorlm_payments.contract(p_target); end $$;

-- A run starts before refresh/send and completes only after the final refresh.
-- Preserve the previous completion during ordinary execution; a stopped job
-- expires within five minutes. A superseded run cannot overwrite its successor.
create function editorlm_monitor.heartbeat(p_target jsonb,p_run uuid,p_complete boolean,p_healthy boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare row_ editorlm_private.payment_monitor_health; now_ timestamptz:=clock_timestamp();
begin
  perform editorlm_payments.contract(p_target);
  if p_run is null or p_complete is null or p_healthy is null or (not p_complete and p_healthy)
    then raise exception 'payment_heartbeat_invalid'; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:monitor-heartbeat:'||(p_target->>'environment')));
  select * into row_ from editorlm_private.payment_monitor_health where environment=p_target->>'environment' for update;
  if not p_complete then
    if row_.run_id is distinct from p_run then
      insert into editorlm_private.payment_monitor_health(environment,run_id,started_at)
        values(p_target->>'environment',p_run,now_) on conflict(environment) do update
        set run_id=excluded.run_id,started_at=excluded.started_at;
    end if;
  else
    if row_.run_id is distinct from p_run then return jsonb_build_object('recorded',false); end if;
    if row_.completed_run=p_run then
      if row_.healthy is distinct from p_healthy then raise exception 'payment_heartbeat_conflict'; end if;
    else
      update editorlm_private.payment_monitor_health set completed_run=p_run,completed_at=now_,healthy=p_healthy
        where environment=p_target->>'environment';
    end if;
  end if;
  return jsonb_build_object('recorded',true);
end $$;

-- No refresh, mail, recovery or financial mutation is authorized by this read.
create function editorlm_web.payment_monitor_health(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare row_ editorlm_private.payment_monitor_health; now_ timestamptz:=clock_timestamp();
begin
  perform editorlm_payments.contract(p_target);
  select * into row_ from editorlm_private.payment_monitor_health where environment=p_target->>'environment';
  return jsonb_build_object('healthy',coalesce(row_.healthy and row_.completed_at<=now_
    and row_.completed_at>now_-interval '5 minutes' and row_.started_at<=now_,false));
end $$;
revoke all on function editorlm_web.payment_monitor_health(jsonb)
  from public,anon,authenticated,service_role,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.payment_monitor_health(jsonb) to editorlm_account_web;

create function editorlm_monitor.refresh(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare now_ timestamptz:=clock_timestamp(); bound_ timestamptz; worker_ timestamptz; scan_ timestamptz;
  desired jsonb; item jsonb; active_ integer; failed_ integer;
begin
  perform editorlm_monitor.contract(p_target);
  perform pg_advisory_xact_lock(hashtext('editorlm:payment-monitor:'||(p_target->>'environment')));
  select bound_at into bound_ from editorlm_private.payment_deployment where singleton;
  select completed_at into worker_ from editorlm_private.payment_worker_health where environment=p_target->>'environment';
  select last_success_at into scan_ from editorlm_private.payment_scans where environment=p_target->>'environment';
  -- Stop BEFORE the provider's 24-hour idempotency window ends. A stale
  -- unknown send is not evidence of non-delivery and never gets a fresh key.
  update editorlm_private.payment_notice_outbox set state='failed',error_code='retry_window_expired',
    lease_worker=null,lease_token=null,lease_until=null
    where environment=p_target->>'environment' and state in ('queued','sending')
      and first_attempt_at<=now_-interval '23 hours 58 minutes';
  select count(*) into failed_ from editorlm_private.payment_notice_outbox n
    where environment=p_target->>'environment' and state='failed'
      and not exists(select 1 from editorlm_private.payment_notice_reviews r where r.notice_id=n.id);
  with issues as (
    select code,account_id from public.editorlm_incidents where resolved_at is null and
      (operation_key like 'payment-event:%' or operation_key like 'payment-checkout:%' or operation_key like 'payment-upgrade:%'
        or operation_key like 'payment-addon:%' or operation_key like 'addon-payment-review:%'
        or operation_key like 'payment-adjustment:%' or operation_key like 'paid-refund:%' or operation_key like 'payment-dispute:%'
        or operation_key like 'paid-review:%' or operation_key like 'paid-period:%' or operation_key like 'subscription-refresh:%')
    union select 'payment_worker_stale',null::uuid where coalesce(worker_,bound_)<=now_-interval '5 minutes'
    union select 'payment_scan_stale',null::uuid where coalesce(scan_,bound_)<=now_-interval '5 minutes'
    union select 'adjustment_scan_stale',null::uuid where coalesce(
      (select last_success_at from editorlm_private.adjustment_scans where environment=p_target->>'environment'),bound_)<=now_-interval '5 minutes'
    union select 'payment_backlog',null::uuid where exists(select 1 from editorlm_private.payment_events
      where environment=p_target->>'environment' and state in ('queued','processing') and first_received_at<=now_-interval '5 minutes')
    union select 'payment_notifications_failed',null::uuid where failed_>0
    union select 'upgrade_reconciliation_pending',p.account_id from editorlm_private.subscription_upgrade_preparations p
      join editorlm_private.subscription_upgrade_sends s on s.preparation_id=p.id
      where p.environment=p_target->>'environment' and (p.state in ('uncertain','observed')
        or (p.state='dispatching' and s.send_before<=now_))
    union select 'addon_reconciliation_pending',p.account_id from editorlm_private.subscription_addon_preparations p
      join editorlm_private.subscription_addon_sends s on s.preparation_id=p.id
      where p.environment=p_target->>'environment' and (p.state in ('uncertain','observed')
        or (p.state='dispatching' and s.send_before<=now_))
        and not exists(select 1 from editorlm_private.subscription_addon_settlements r where r.preparation_id=p.id)
    union select 'renewal_change_reconciliation_pending',p.account_id from editorlm_private.renewal_change_preparations p
      join editorlm_private.renewal_change_sends s on s.preparation_id=p.id
      where p.environment=p_target->>'environment' and (p.state in ('uncertain','observed')
        or (p.state='dispatching' and s.send_before<=now_))
  ) select coalesce(jsonb_agg(jsonb_build_object('code',code,'account_id',account_id,'scope',coalesce(account_id::text,'global'))),'[]')
    into desired from issues;
  update editorlm_private.payment_alert_conditions c set active=false,changed_at=now_
    where c.environment=p_target->>'environment' and c.active and not exists(
      select 1 from jsonb_array_elements(desired) d where d->>'code'=c.code and d->>'scope'=c.scope);
  for item in select value from jsonb_array_elements(desired) loop
    insert into editorlm_private.payment_alert_conditions(environment,code,scope,account_id,active,opened_at,changed_at)
      values(p_target->>'environment',item->>'code',item->>'scope',(item->>'account_id')::uuid,true,now_,now_)
      on conflict(environment,code,scope) do update set active=true,
        opened_at=case when payment_alert_conditions.active then payment_alert_conditions.opened_at else excluded.opened_at end,
        changed_at=case when payment_alert_conditions.active then payment_alert_conditions.changed_at else excluded.changed_at end;
  end loop;
  insert into editorlm_private.payment_notice_outbox(environment,code,scope,account_id,kind,utc_day,occurred_at)
    select c.environment,c.code,c.scope,c.account_id,k.kind,(now_ at time zone 'UTC')::date,
      case when k.kind='recovery' then c.changed_at else c.opened_at end
    from editorlm_private.payment_alert_conditions c
    cross join (values('incident'),('escalation'),('recovery')) k(kind)
    where c.environment=p_target->>'environment' and (
      (c.active and k.kind='incident')
      or (c.active and k.kind='escalation' and c.opened_at<=now_-interval '1 hour')
      or (not c.active and k.kind='recovery' and (c.changed_at at time zone 'UTC')::date=(now_ at time zone 'UTC')::date
        and exists(select 1 from editorlm_private.payment_notice_outbox n where n.environment=c.environment
          and n.code=c.code and n.scope=c.scope and n.kind<>'recovery' and n.first_attempt_at is not null)))
    on conflict(environment,code,scope,kind,utc_day) do nothing;
  -- Stop stale retries once the condition recovers. Cancellation means no
  -- further attempts, not proof that an earlier unknown send was undelivered.
  -- Keep a live in-flight attempt intact so it can record its own result.
  update editorlm_private.payment_notice_outbox n set state='cancelled',error_code='condition_recovered',
    lease_worker=null,lease_token=null,lease_until=null
    from editorlm_private.payment_alert_conditions c
    where (n.environment,n.code,n.scope)=(c.environment,c.code,c.scope) and c.environment=p_target->>'environment'
      and not c.active and n.kind<>'recovery' and (n.state='queued' or (n.state='sending' and n.lease_until<=now_));
  select count(*) into active_ from editorlm_private.payment_alert_conditions where environment=p_target->>'environment' and active;
  return jsonb_build_object('healthy',active_=0,'conditions',active_,'failed_notices',failed_);
end $$;

create function editorlm_monitor.claim_notice(p_target jsonb,p_worker uuid,p_route text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare notice editorlm_private.payment_notice_outbox; now_ timestamptz:=clock_timestamp();
begin
  perform editorlm_monitor.contract(p_target);
  if p_worker is null or (p_route ~ '^[a-f0-9]{64}$') is not true then raise exception 'payment_notice_claim_invalid'; end if;
  select * into notice from editorlm_private.payment_notice_outbox where environment=p_target->>'environment'
    and (state='queued' or (state='sending' and lease_until<=now_)) and available_at<=now_
    order by created_at,id limit 1 for update skip locked;
  if not found then return null; end if;
  if notice.first_attempt_at is not null and (notice.route_hash<>p_route or notice.first_attempt_at<=clock_timestamp()-interval '23 hours 58 minutes') then
    update editorlm_private.payment_notice_outbox set state='failed',error_code=case when notice.route_hash<>p_route then 'route_changed' else 'retry_window_expired' end,
      lease_worker=null,lease_token=null,lease_until=null where id=notice.id;
    return jsonb_build_object('blocked',true);
  end if;
  now_:=clock_timestamp();
  update editorlm_private.payment_notice_outbox set state='sending',attempts=attempts+1,
    first_attempt_at=coalesce(first_attempt_at,now_),route_hash=coalesce(route_hash,p_route),
    lease_worker=p_worker,lease_token=gen_random_uuid(),lease_until=now_+interval '120 seconds',
    available_at=now_+make_interval(mins=>case attempts when 0 then 1 when 1 then 5 when 2 then 15 else 60 end)
    where id=notice.id returning * into notice;
  return jsonb_build_object('token',notice.lease_token,'valid_for_seconds',110,'notice',jsonb_build_object(
    'id',notice.id,'environment',notice.environment,'kind',notice.kind,'code',notice.code,'account_id',notice.account_id,
    'occurred_at',to_char(notice.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
end $$;

create function editorlm_monitor.finish_notice(p_target jsonb,p_worker uuid,p_id uuid,p_token uuid,p_outcome text,p_provider uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare notice editorlm_private.payment_notice_outbox; receipt editorlm_private.payment_notice_receipts; now_ timestamptz;
begin
  perform editorlm_monitor.contract(p_target);
  if p_worker is null or p_id is null or p_token is null or (p_outcome in ('accepted','rejected','unknown')) is not true
    or ((p_outcome='accepted') is distinct from (p_provider is not null)) then raise exception 'payment_notice_result_invalid'; end if;
  select * into notice from editorlm_private.payment_notice_outbox where id=p_id and environment=p_target->>'environment' for update;
  if not found then raise exception 'payment_notice_missing'; end if;
  select * into receipt from editorlm_private.payment_notice_receipts where notice_id=p_id and token=p_token;
  if found then
    if row(receipt.worker_id,receipt.outcome,receipt.provider_id) is distinct from row(p_worker,p_outcome,p_provider)
      then raise exception 'payment_notice_result_conflict'; end if;
    return jsonb_build_object('outcome',receipt.outcome);
  end if;
  now_:=clock_timestamp();
  if notice.state<>'sending' or notice.lease_worker is distinct from p_worker or notice.lease_token is distinct from p_token
    or notice.lease_until<=now_ then raise exception 'payment_notice_lease_lost'; end if;
  insert into editorlm_private.payment_notice_receipts(notice_id,token,worker_id,outcome,provider_id)
    values(p_id,p_token,p_worker,p_outcome,p_provider);
  update editorlm_private.payment_notice_outbox set state=case when p_outcome='accepted' then 'accepted' else 'queued' end,
    provider_id=p_provider,error_code=case p_outcome when 'accepted' then null when 'rejected' then 'provider_rejected' else 'provider_outcome_unknown' end,
    available_at=now_+make_interval(mins=>case attempts when 1 then 1 when 2 then 5 when 3 then 15 else 60 end),
    lease_worker=null,lease_token=null,lease_until=null where id=p_id;
  return jsonb_build_object('outcome',p_outcome);
end $$;

revoke all on all functions in schema editorlm_monitor from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;
grant execute on all functions in schema editorlm_monitor to editorlm_payment_monitor;
