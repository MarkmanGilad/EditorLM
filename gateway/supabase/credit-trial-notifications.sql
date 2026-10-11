-- Fresh installation only. This role can schedule/acknowledge notices, never
-- grant credits, inspect project content or authorize resource deletion.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null or exists(select 1 from auth.users)
    or exists(select 1 from public.editorlm_accounts)
    then raise exception 'trial_notifications_require_fresh_installation'; end if;
  if not exists(select 1 from pg_roles where rolname='editorlm_trial_notifier') then
    create role editorlm_trial_notifier nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists(select 1 from pg_roles where rolname='editorlm_trial_notifier' and not rolcanlogin
    and not rolsuper and not rolcreatedb and not rolcreaterole and not rolreplication and not rolbypassrls)
    or exists(select 1 from pg_roles where rolname<>'editorlm_trial_notifier' and pg_has_role('editorlm_trial_notifier',oid,'MEMBER'))
    then raise exception 'trial_notifier_group_invalid'; end if;
end $$;
create schema editorlm_retention;
revoke all on schema editorlm_retention from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant usage on schema editorlm_retention to editorlm_trial_notifier;
alter default privileges in schema editorlm_retention revoke execute on functions from public;

create table editorlm_private.trial_notice_sweep (
  singleton boolean primary key default true check(singleton), after_account uuid
);
insert into editorlm_private.trial_notice_sweep(singleton) values(true);
create table editorlm_private.trial_notice_results (
  notice_id uuid primary key references editorlm_private.trial_retention_notices(id),
  route_sha256 text not null check(route_sha256 ~ '^[a-f0-9]{64}$'),
  outcome text not null check(outcome in ('accepted','rejected','unknown')),
  provider_id uuid, recorded_at timestamptz not null default clock_timestamp(),
  check((outcome='accepted')=(provider_id is not null))
);
create trigger trial_notice_result_immutable before update or delete or truncate on editorlm_private.trial_notice_results
  for each statement execute function editorlm_private.guard_trial_history();
-- Manual evidence is separate from immutable transport results.
create table editorlm_private.trial_notice_resolutions (
  notice_id uuid primary key references editorlm_private.trial_retention_notices(id),
  action_id uuid not null unique,
  actor_id uuid not null references public.editorlm_accounts(id),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  route_sha256 text not null check(route_sha256 ~ '^[a-f0-9]{64}$'),
  outcome text not null check(outcome in ('accepted','not_accepted')),
  provider_id uuid,
  evidence_reference text not null check(length(btrim(evidence_reference)) between 1 and 200),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  resolved_at timestamptz not null,
  check((outcome='accepted')=(provider_id is not null))
);
create trigger trial_notice_resolution_immutable before update or delete or truncate on editorlm_private.trial_notice_resolutions
  for each statement execute function editorlm_private.guard_trial_history();
revoke all on editorlm_private.trial_notice_resolutions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;
revoke all on editorlm_private.trial_notice_sweep,editorlm_private.trial_notice_results
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

create function editorlm_retention.contract(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin return editorlm_payments.contract(p_target); end $$;

-- Independent of paid workers: free-trial notice availability has its own
-- completion clock and must remain observable while checkout is disabled.
create table editorlm_private.trial_notifier_health (
  environment text primary key check(environment in ('sandbox','live')),
  run_id uuid not null, started_at timestamptz not null,
  completed_run uuid, completed_at timestamptz, healthy boolean not null default false,
  check((completed_run is null)=(completed_at is null))
);
revoke all on editorlm_private.trial_notifier_health from public,anon,authenticated,service_role,
  editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

create function editorlm_retention.heartbeat(p_target jsonb,p_run uuid,p_complete boolean,p_healthy boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare row_ editorlm_private.trial_notifier_health; now_ timestamptz:=clock_timestamp();
begin
  perform editorlm_retention.contract(p_target);
  if p_run is null or p_complete is null or p_healthy is null or (not p_complete and p_healthy)
    then raise exception 'trial_heartbeat_invalid'; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:trial-heartbeat:'||(p_target->>'environment')));
  select * into row_ from editorlm_private.trial_notifier_health where environment=p_target->>'environment' for update;
  if not p_complete then
    if row_.run_id is distinct from p_run then
      insert into editorlm_private.trial_notifier_health(environment,run_id,started_at)
        values(p_target->>'environment',p_run,now_) on conflict(environment) do update
        set run_id=excluded.run_id,started_at=excluded.started_at;
    end if;
  else
    if row_.run_id is distinct from p_run then return jsonb_build_object('recorded',false); end if;
    if row_.completed_run=p_run then
      if row_.healthy is distinct from p_healthy then raise exception 'trial_heartbeat_conflict'; end if;
    else
      update editorlm_private.trial_notifier_health set completed_run=p_run,completed_at=now_,healthy=p_healthy
        where environment=p_target->>'environment';
    end if;
  end if;
  return jsonb_build_object('recorded',true);
end $$;
revoke all on function editorlm_retention.heartbeat(jsonb,uuid,boolean,boolean)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_retention.heartbeat(jsonb,uuid,boolean,boolean) to editorlm_trial_notifier;

create function editorlm_web.trial_notifier_health(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare row_ editorlm_private.trial_notifier_health; now_ timestamptz:=clock_timestamp();
begin
  perform editorlm_retention.contract(p_target);
  select * into row_ from editorlm_private.trial_notifier_health where environment=p_target->>'environment';
  return jsonb_build_object('healthy',coalesce(row_.healthy and row_.completed_at<=now_
    and row_.completed_at>now_-interval '10 minutes' and row_.started_at<=now_,false));
end $$;
revoke all on function editorlm_web.trial_notifier_health(jsonb)
  from public,anon,authenticated,service_role,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;
grant execute on function editorlm_web.trial_notifier_health(jsonb) to editorlm_account_web;

create function editorlm_retention.status(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare unresolved_ integer; pending_ integer;
begin
  perform editorlm_retention.contract(p_target);
  select count(*) filter(where (r.notice_id is null and (n.state='uncertain' or n.state='dispatching'
    and n.dispatch_started_at<=editorlm_private.trial_retention_now()-interval '30 seconds'))
    or (r.outcome='not_accepted' and n.state='sent')),
    count(*) filter(where n.state='pending') into unresolved_,pending_
    from editorlm_private.trial_retention_notices n
    left join editorlm_private.trial_notice_resolutions r on r.notice_id=n.id;
  return jsonb_build_object('unresolved',unresolved_,'pending',pending_);
end $$;

create function editorlm_private.trial_notice_job(p_target jsonb,p_notice uuid) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('recipient',u.email,'notice',jsonb_build_object(
    'id',n.id,'case_id',c.id,'account_id',c.account_id,'environment',p_target->>'environment',
    'mode',c.mode,'stage',n.stage,'lead_days',n.lead_days,
    'announced_not_before',to_char(n.announced_not_before at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))
  from editorlm_private.trial_retention_notices n join editorlm_private.trial_retention_cases c on c.id=n.case_id
  join public.editorlm_accounts a on a.id=c.account_id
  join auth.users u on u.id=a.auth_user_id and u.id=a.id and u.email_confirmed_at is not null
  where n.id=p_notice and c.state='planned' and n.state='pending'
$$;

create function editorlm_retention.prepare_notice(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare cursor_ uuid; owner_ uuid; proof_ uuid; result_ jsonb; notice_ uuid; seen_ integer:=0;
begin
  perform editorlm_retention.contract(p_target);
  -- Durable bounded round-robin scan: waiting/protected accounts cannot
  -- starve later users and a crash cannot lose the last successful cursor.
  select after_account into cursor_ from editorlm_private.trial_notice_sweep where singleton for update;
  for owner_ in select id from public.editorlm_accounts where cursor_ is null or id>cursor_ order by id limit 50 loop
    seen_:=seen_+1;
    select h.id into proof_ from editorlm_private.trial_workspace_history h
      join editorlm_private.machine_billing_bindings b on b.account_id=h.account_id
        and (b.controller_id,b.workspace_id,b.instance_id)=(h.controller_id,h.workspace_id,h.instance_id)
      where h.account_id=owner_ and h.observed_at between editorlm_private.trial_retention_now()-interval '90 seconds'
        and editorlm_private.trial_retention_now() order by h.observed_at desc,h.id desc limit 1;
    result_:=editorlm_private.plan_trial_retention(owner_,proof_);
    if result_->>'state'='planned' then
      perform editorlm_private.advance_trial_retention((result_->'case'->>'id')::uuid);
    end if;
    cursor_:=owner_;
  end loop;
  update editorlm_private.trial_notice_sweep set after_account=case when seen_<50 then null else cursor_ end where singleton;
  select n.id into notice_ from editorlm_private.trial_retention_notices n
    join editorlm_private.trial_retention_cases c on c.id=n.case_id
    where n.state='pending' and c.state='planned' order by n.created_at,n.id limit 1;
  return editorlm_private.trial_notice_job(p_target,notice_);
end $$;

create function editorlm_retention.claim_notice(p_target jsonb,p_job jsonb,p_route text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare id_ uuid; owner_ uuid; current_ jsonb; result_ jsonb;
begin
  perform editorlm_retention.contract(p_target);
  if jsonb_typeof(p_job) is distinct from 'object' or octet_length(p_job::text)>4096
    then raise exception 'trial_notice_job_invalid'; end if;
  id_:=(p_job->'notice'->>'id')::uuid;
  select c.account_id into owner_ from editorlm_private.trial_retention_notices n
    join editorlm_private.trial_retention_cases c on c.id=n.case_id where n.id=id_;
  if owner_ is null then raise exception 'trial_notice_job_invalid'; end if;
  -- Follow the journal's account -> case -> notice order. Auth address changes
  -- committed before this claim invalidate the prepared recipient.
  perform editorlm_private.plan_trial_retention(owner_);
  current_:=editorlm_private.trial_notice_job(p_target,id_);
  if current_ is null then return jsonb_build_object('send_allowed',false); end if;
  if current_ is distinct from p_job then raise exception 'trial_notice_job_changed'; end if;
  result_:=editorlm_private.claim_trial_retention_notice(id_,p_route);
  return jsonb_build_object('send_allowed',result_->'send_allowed','notice_id',id_,
    'route_sha256',p_route,'valid_for_seconds',30);
end $$;

create function editorlm_retention.finish_notice(p_target jsonb,p_notice uuid,p_route text,p_outcome text,p_provider uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result_ editorlm_private.trial_notice_results%rowtype; owner_ uuid;
begin
  perform editorlm_retention.contract(p_target);
  if (p_outcome in ('accepted','rejected','unknown') and (p_outcome='accepted')=(p_provider is not null)) is not true
    then raise exception 'trial_notice_result_invalid'; end if;
  select c.account_id into owner_ from editorlm_private.trial_retention_notices n
    join editorlm_private.trial_retention_cases c on c.id=n.case_id where n.id=p_notice;
  if owner_ is null then raise exception 'trial_notice_result_invalid'; end if;
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  select * into result_ from editorlm_private.trial_notice_results where notice_id=p_notice;
  if found then
    if row(result_.route_sha256,result_.outcome,result_.provider_id) is distinct from row(p_route,p_outcome,p_provider)
      then raise exception 'trial_notice_result_conflict'; end if;
    return jsonb_build_object('recorded',true,'outcome',result_.outcome);
  end if;
  if p_outcome='accepted' then
    perform editorlm_private.accept_trial_retention_notice(p_notice,p_route,p_provider::text);
  else
    perform editorlm_private.mark_trial_notice_uncertain(p_notice,p_route);
  end if;
  insert into editorlm_private.trial_notice_results(notice_id,route_sha256,outcome,provider_id)
    values(p_notice,p_route,p_outcome,p_provider);
  return jsonb_build_object('recorded',true,'outcome',p_outcome);
end $$;

revoke all on function editorlm_private.trial_notice_job(jsonb,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;
revoke all on function editorlm_retention.contract(jsonb),editorlm_retention.status(jsonb),editorlm_retention.prepare_notice(jsonb),
  editorlm_retention.claim_notice(jsonb,jsonb,text),editorlm_retention.finish_notice(jsonb,uuid,text,text,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_retention.contract(jsonb),editorlm_retention.status(jsonb),editorlm_retention.prepare_notice(jsonb),
  editorlm_retention.claim_notice(jsonb,jsonb,text),editorlm_retention.finish_notice(jsonb,uuid,text,text,uuid)
  to editorlm_trial_notifier;

-- MFA-only evidence review; no provider call, resend or deletion. The operator
-- retains authoritative provider evidence bound to the exact notice and its
-- idempotency key. A timeout or empty search is not proof of non-acceptance.
create function public.admin_get_editorlm_trial_notice_queue(p_reviewed boolean default false,
  p_offset integer default 0,p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); rows_ jsonb; total_ bigint;
begin
  if (p_reviewed is not null and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'trial_notice_review_invalid'; end if;
  select count(*) into total_ from editorlm_private.trial_retention_notices n
    left join editorlm_private.trial_notice_resolutions r on r.notice_id=n.id
    where (r.notice_id is not null and p_reviewed) or (not p_reviewed and r.notice_id is null
      and n.state in ('dispatching','uncertain') and n.dispatch_started_at<=editorlm_private.trial_retention_now()-interval '30 seconds');
  select coalesce(jsonb_agg(x.item order by x.id),'[]') into rows_ from (
    select n.id,jsonb_build_object('id',n.id,'case_id',n.case_id,'account_id',c.account_id,
      'mode',c.mode,'stage',n.stage,'case_state',c.state,'notice_state',n.state,'route_sha256',n.route_sha256,
      'dispatch_started_at',n.dispatch_started_at,'announced_not_before',n.announced_not_before,
      'resolution',case when r.notice_id is null then null else to_jsonb(r) end) item
    from editorlm_private.trial_retention_notices n join editorlm_private.trial_retention_cases c on c.id=n.case_id
    left join editorlm_private.trial_notice_resolutions r on r.notice_id=n.id
    where (r.notice_id is not null and p_reviewed) or (not p_reviewed and r.notice_id is null
      and n.state in ('dispatching','uncertain') and n.dispatch_started_at<=editorlm_private.trial_retention_now()-interval '30 seconds')
    order by n.id offset p_offset limit p_limit) x;
  return jsonb_build_object('rows',rows_,'total',total_,'offset',p_offset,'limit',p_limit);
end $$;

create function public.admin_resolve_editorlm_trial_notice(p_notice uuid,p_action_id uuid,p_reason text,
  p_route text,p_outcome text,p_provider uuid,p_reference text,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; result jsonb;
  notice editorlm_private.trial_retention_notices%rowtype; owner_ uuid; case_state_ text;
  action text:=editorlm_private.billing_action('resolve_trial_notice',
    jsonb_build_array(p_notice,p_route,p_outcome,p_provider,p_reference,p_evidence));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if (p_notice is not null and p_route ~ '^[a-f0-9]{64}$' and p_outcome in ('accepted','not_accepted')
    and (p_outcome='accepted')=(p_provider is not null) and length(btrim(p_reference)) between 1 and 200
    and p_reference=btrim(p_reference) and p_evidence ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'trial_notice_review_invalid'; end if;
  select c.account_id into owner_ from editorlm_private.trial_retention_notices n
    join editorlm_private.trial_retention_cases c on c.id=n.case_id where n.id=p_notice;
  if owner_ is null then raise exception 'trial_notice_review_invalid'; end if;
  -- Account -> case -> notice, matching grants, scheduling and completion.
  perform editorlm_private.plan_trial_retention(owner_);
  select c.state into case_state_ from editorlm_private.trial_retention_cases c
    join editorlm_private.trial_retention_notices n on n.case_id=c.id where n.id=p_notice for update of c;
  select * into notice from editorlm_private.trial_retention_notices where id=p_notice for update;
  if exists(select 1 from editorlm_private.trial_notice_resolutions where notice_id=p_notice)
    then raise exception 'trial_notice_already_resolved'; end if;
  if notice.state not in ('dispatching','uncertain') or notice.route_sha256 is distinct from p_route
    or notice.dispatch_started_at>editorlm_private.trial_retention_now()-interval '30 seconds'
    or case_state_ not in ('planned','cancelled') then raise exception 'trial_notice_review_changed'; end if;
  if p_outcome='accepted' then
    perform pg_advisory_xact_lock(hashtextextended('trial-mail-provider:'||p_provider::text,0));
    if exists(select 1 from editorlm_private.trial_retention_notices where provider_id=p_provider::text and id<>p_notice)
      then raise exception 'trial_notice_provider_conflict'; end if;
    -- Full lead interval from NOW; a cancelled case cannot be revived.
    perform editorlm_private.accept_trial_retention_notice(p_notice,p_route,p_provider::text);
  elsif case_state_='planned' then
    -- Preserve the old attempt. The scheduler may create a new case only
    -- after normal eligibility checks, with all required notice intervals.
    update editorlm_private.trial_retention_cases set state='cancelled',cancellation_reason='notice_not_accepted',
      updated_at=editorlm_private.trial_retention_now() where id=notice.case_id;
    update editorlm_private.trial_retention_notices set state='cancelled' where case_id=notice.case_id and state='pending';
  end if;
  insert into editorlm_private.trial_notice_resolutions(notice_id,action_id,actor_id,reason,route_sha256,
    outcome,provider_id,evidence_reference,evidence_sha256,resolved_at)
    values(p_notice,p_action_id,actor,btrim(p_reason),p_route,p_outcome,p_provider,p_reference,p_evidence,
      editorlm_private.trial_retention_now()) returning to_jsonb(trial_notice_resolutions.*) into result;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result);
end $$;

create function public.admin_get_editorlm_trial_notice_operation(p_notice uuid,p_action_id uuid,p_reason text,
  p_route text,p_outcome text,p_provider uuid,p_reference text,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action text:=editorlm_private.billing_action('resolve_trial_notice',
    jsonb_build_array(p_notice,p_route,p_outcome,p_provider,p_reference,p_evidence));
begin
  if p_notice is null or p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    then raise exception 'invalid_admin_action'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;
revoke all on function public.admin_get_editorlm_trial_notice_queue(boolean,integer,integer),
  public.admin_resolve_editorlm_trial_notice(uuid,uuid,text,text,text,uuid,text,text),
  public.admin_get_editorlm_trial_notice_operation(uuid,uuid,text,text,text,uuid,text,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;
grant execute on function public.admin_get_editorlm_trial_notice_queue(boolean,integer,integer),
  public.admin_resolve_editorlm_trial_notice(uuid,uuid,text,text,text,uuid,text,text),
  public.admin_get_editorlm_trial_notice_operation(uuid,uuid,text,text,text,uuid,text,text) to authenticated;
