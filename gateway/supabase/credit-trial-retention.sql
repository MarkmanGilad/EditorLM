-- Fresh-only trial-document retention journal. No legacy conversion and no
-- resource deletion occurs in SQL. Provider delivery and controller proofs
-- must be connected before granting any executor access to these functions.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.cloud_retention_policy_at(timestamptz)') is null
    then raise exception 'trial_retention_requires_fresh_installation'; end if;
end $$;

-- Server-owned statement time. Executors never supply a cleanup clock.
create function editorlm_private.trial_retention_now() returns timestamptz
language sql stable set search_path=pg_catalog as $$ select statement_timestamp() $$;

-- Only verified controller evidence may populate this journal. Missing or
-- incomplete history cannot authorize the shorter empty-trial retention.
create table editorlm_private.trial_workspace_history (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  controller_id uuid not null,
  workspace_id uuid not null,
  instance_id uuid not null,
  project_created boolean not null,
  source_added boolean not null,
  complete_history boolean not null,
  observed_at timestamptz not null check(isfinite(observed_at)),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
create index trial_history_scope_time on editorlm_private.trial_workspace_history
  (account_id,controller_id,workspace_id,instance_id,observed_at desc,recorded_at desc,id desc);
create index trial_history_protected_accounts on editorlm_private.trial_workspace_history(account_id)
  where project_created or source_added or not complete_history;

create table editorlm_private.trial_retention_cases (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  controller_id uuid not null,
  workspace_id uuid not null,
  instance_id uuid not null,
  trial_end timestamptz not null check(isfinite(trial_end)),
  policy_revision integer not null references editorlm_private.cloud_retention_policy_versions(revision),
  mode text not null check(mode in ('standard','empty')),
  history_id uuid references editorlm_private.trial_workspace_history(id),
  nominal_delete_at timestamptz not null check(isfinite(nominal_delete_at)),
  delete_not_before timestamptz not null check(isfinite(delete_not_before)),
  state text not null default 'planned' check(state in ('planned','cancelled','deleting','deleted')),
  cancellation_reason text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check(delete_not_before>=nominal_delete_at and nominal_delete_at>trial_end),
  check((state='cancelled')=(cancellation_reason is not null)),
  check(mode<>'empty' or history_id is not null)
);
create unique index trial_retention_one_active on editorlm_private.trial_retention_cases(account_id)
  where state in ('planned','deleting');

create table editorlm_private.trial_retention_notices (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references editorlm_private.trial_retention_cases(id) on delete restrict,
  stage integer not null check(stage in (1,2)),
  lead_days integer not null check(lead_days>0),
  announced_not_before timestamptz not null check(isfinite(announced_not_before)),
  state text not null default 'pending' check(state in ('pending','dispatching','uncertain','sent','cancelled')),
  route_sha256 text check(route_sha256 ~ '^[a-f0-9]{64}$'),
  dispatch_started_at timestamptz check(isfinite(dispatch_started_at)),
  provider_id text check(length(provider_id) between 1 and 200),
  accepted_at timestamptz check(isfinite(accepted_at)),
  created_at timestamptz not null default clock_timestamp(),
  unique(case_id,stage),
  check((state='sent')=(accepted_at is not null and provider_id is not null)),
  check(state not in ('dispatching','uncertain','sent') or route_sha256 is not null and dispatch_started_at is not null)
);

create function editorlm_private.guard_trial_history() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'trial_history_immutable'; end $$;
create trigger trial_history_immutable before update or delete on editorlm_private.trial_workspace_history
  for each row execute function editorlm_private.guard_trial_history();
create trigger trial_history_no_truncate before truncate on editorlm_private.trial_workspace_history
  for each statement execute function editorlm_private.guard_trial_history();

create function editorlm_private.trial_retention_state(p_account uuid) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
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
end $$;

-- Positive activity and a known coverage gap are permanent history facts.
-- A later empty directory or a successful reader cannot erase either one.
create function editorlm_private.trial_history_protected(p_account uuid) returns boolean
language sql stable set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.trial_workspace_history
    where account_id=p_account and (project_created or source_added or not complete_history))
$$;
create function editorlm_private.trial_empty_history_current(p_account uuid,p_controller uuid,p_workspace uuid,p_instance uuid)
returns boolean language sql stable set search_path=pg_catalog as $$
  select not editorlm_private.trial_history_protected(p_account)
    and exists(select 1 from editorlm_private.trial_workspace_history
      where (account_id,controller_id,workspace_id,instance_id)=(p_account,p_controller,p_workspace,p_instance)
        and complete_history and not project_created and not source_added
        and observed_at between editorlm_private.trial_retention_now()-interval '90 seconds'
          and editorlm_private.trial_retention_now())
$$;
revoke all on function editorlm_private.trial_history_protected(uuid),
  editorlm_private.trial_empty_history_current(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.plan_trial_retention(p_account uuid,p_history uuid default null) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare snapshot jsonb; selected jsonb; current_ editorlm_private.trial_retention_cases%rowtype;
  history editorlm_private.trial_workspace_history%rowtype; mode_ text:='standard'; end_ timestamptz;
  days_ integer; nominal timestamptz; sampled timestamptz:=editorlm_private.trial_retention_now();
begin
  -- Account lock serializes this decision with ordinary grants and purchases.
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  if not found then raise exception 'trial_retention_account_invalid'; end if;
  snapshot:=editorlm_private.trial_retention_state(p_account);
  if p_history is null then
    select id into p_history from editorlm_private.trial_workspace_history
      where account_id=p_account and (controller_id,workspace_id,instance_id)=
        ((snapshot->>'controller_id')::uuid,(snapshot->>'workspace_id')::uuid,(snapshot->>'instance_id')::uuid)
        and observed_at between sampled-interval '90 seconds' and sampled
      order by observed_at desc,recorded_at desc,id desc limit 1;
  end if;
  if p_history is not null then
    select * into history from editorlm_private.trial_workspace_history where id=p_history;
    if not found or history.account_id<>p_account or (history.controller_id,history.workspace_id,history.instance_id) is distinct from
      ((snapshot->>'controller_id')::uuid,(snapshot->>'workspace_id')::uuid,(snapshot->>'instance_id')::uuid)
      or history.observed_at>sampled or history.observed_at<sampled-interval '90 seconds'
      then raise exception 'trial_history_invalid'; end if;
    if history.complete_history and not history.project_created and not history.source_added
      and not editorlm_private.trial_history_protected(p_account) then mode_:='empty'; end if;
  end if;
  select * into current_ from editorlm_private.trial_retention_cases
    where account_id=p_account and state in ('planned','deleting') for update;
  if current_.state='deleting' then return jsonb_build_object('state','deletion_pending','case_id',current_.id); end if;
  if current_.id is not null and (not (snapshot->>'eligible')::boolean
    or current_.trial_end is distinct from (snapshot->>'trial_end')::timestamptz
    or current_.mode='empty' and editorlm_private.trial_history_protected(p_account)
    or current_.mode='standard' and mode_='empty'
    or (current_.controller_id,current_.workspace_id,current_.instance_id) is distinct from
       ((snapshot->>'controller_id')::uuid,(snapshot->>'workspace_id')::uuid,(snapshot->>'instance_id')::uuid)) then
    update editorlm_private.trial_retention_cases set state='cancelled',cancellation_reason='eligibility_changed',updated_at=sampled where id=current_.id;
    update editorlm_private.trial_retention_notices set state='cancelled' where case_id=current_.id and state='pending';
    current_:=null;
  end if;
  if not (snapshot->>'eligible')::boolean then return jsonb_build_object('state','protected','blockers',snapshot->'blockers'); end if;
  if current_.id is not null then return jsonb_build_object('state','planned','case',to_jsonb(current_)); end if;
  end_:=(snapshot->>'trial_end')::timestamptz;
  selected:=editorlm_private.cloud_retention_policy_at(end_);
  days_:=(selected->'definition'->>case when mode_='empty' then 'empty_trial_retention_days' else 'trial_retention_days' end)::integer;
  nominal:=end_+make_interval(days=>days_);
  insert into editorlm_private.trial_retention_cases(account_id,controller_id,workspace_id,instance_id,trial_end,
    policy_revision,mode,history_id,nominal_delete_at,delete_not_before)
    values(p_account,(snapshot->>'controller_id')::uuid,(snapshot->>'workspace_id')::uuid,(snapshot->>'instance_id')::uuid,
      end_,(selected->>'revision')::integer,mode_,p_history,nominal,nominal) returning * into current_;
  return jsonb_build_object('state','planned','case',to_jsonb(current_));
end $$;

create function editorlm_private.advance_trial_retention(p_case uuid) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare current_ editorlm_private.trial_retention_cases%rowtype; snapshot jsonb; selected jsonb;
  notice editorlm_private.trial_retention_notices%rowtype; stage_ integer; lead_ integer; sampled timestamptz:=editorlm_private.trial_retention_now();
begin
  select * into current_ from editorlm_private.trial_retention_cases where id=p_case;
  if not found then raise exception 'trial_retention_case_invalid'; end if;
  perform editorlm_private.plan_trial_retention(current_.account_id);
  select * into current_ from editorlm_private.trial_retention_cases where id=p_case for update;
  if current_.state<>'planned' then return jsonb_build_object('state',current_.state,'case_id',p_case); end if;
  select definition into selected from editorlm_private.cloud_retention_policy_versions where revision=current_.policy_revision;
  stage_:=case when current_.mode='empty' or not exists(select 1 from editorlm_private.trial_retention_notices
    where case_id=p_case and stage=1 and state='sent') then 1 else 2 end;
  lead_:=(selected->>case when current_.mode='empty' then 'empty_trial_notice_days'
    when stage_=1 then 'trial_first_notice_days' else 'trial_final_notice_days' end)::integer;
  select * into notice from editorlm_private.trial_retention_notices where case_id=p_case and stage=stage_;
  if notice.id is not null then
    if notice.state='sent' and sampled>=current_.delete_not_before then
      return jsonb_build_object('state','ready_for_resource_verification','case_id',p_case);
    end if;
    return jsonb_build_object('state',case when notice.state='sent' then 'waiting' else 'notice_pending' end,'case_id',p_case,'notice',to_jsonb(notice));
  end if;
  if sampled<current_.delete_not_before-make_interval(days=>lead_) then
    return jsonb_build_object('state','waiting','case_id',p_case); end if;
  insert into editorlm_private.trial_retention_notices(case_id,stage,lead_days,announced_not_before)
    values(p_case,stage_,lead_,greatest(current_.delete_not_before,sampled+make_interval(days=>lead_))) returning * into notice;
  return jsonb_build_object('state','notice_pending','case_id',p_case,'notice',to_jsonb(notice));
end $$;

create function editorlm_private.claim_trial_retention_notice(p_notice uuid,p_route_sha256 text) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare notice editorlm_private.trial_retention_notices%rowtype; case_ editorlm_private.trial_retention_cases%rowtype;
begin
  if p_route_sha256 is null or p_route_sha256 !~ '^[a-f0-9]{64}$' then raise exception 'trial_retention_notice_invalid'; end if;
  select * into notice from editorlm_private.trial_retention_notices where id=p_notice;
  if not found then raise exception 'trial_retention_notice_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=notice.case_id;
  perform editorlm_private.plan_trial_retention(case_.account_id);
  select * into case_ from editorlm_private.trial_retention_cases where id=notice.case_id for update;
  select * into notice from editorlm_private.trial_retention_notices where id=p_notice for update;
  if case_.state<>'planned' or notice.state='cancelled' then
    return jsonb_build_object('send_allowed',false,'state','cancelled','notice',to_jsonb(notice)); end if;
  if notice.state<>'pending' then
    if notice.route_sha256<>p_route_sha256 then raise exception 'trial_retention_notice_conflict'; end if;
    -- Lost replies require provider reconciliation of this same notice ID,
    -- not another send or a new countdown. Only a new claim may transmit.
    return jsonb_build_object('send_allowed',false,'state',notice.state,'notice',to_jsonb(notice));
  end if;
  update editorlm_private.trial_retention_notices set state='dispatching',route_sha256=p_route_sha256,
    dispatch_started_at=editorlm_private.trial_retention_now() where id=p_notice returning * into notice;
  return jsonb_build_object('send_allowed',true,'state','dispatching','notice',to_jsonb(notice));
end $$;

create function editorlm_private.mark_trial_notice_uncertain(p_notice uuid,p_route_sha256 text) returns void
language plpgsql set search_path=pg_catalog as $$
begin
  perform 1 from editorlm_private.trial_retention_notices where id=p_notice
    and route_sha256=p_route_sha256 and state in ('dispatching','uncertain','sent') for update;
  if not found then raise exception 'trial_retention_notice_invalid'; end if;
  update editorlm_private.trial_retention_notices set state='uncertain' where id=p_notice and state='dispatching';
end $$;

create function editorlm_private.accept_trial_retention_notice(p_notice uuid,p_route_sha256 text,p_provider_id text) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare notice editorlm_private.trial_retention_notices%rowtype; case_ editorlm_private.trial_retention_cases%rowtype;
  accepted timestamptz:=editorlm_private.trial_retention_now();
begin
  select * into notice from editorlm_private.trial_retention_notices where id=p_notice;
  if not found then raise exception 'trial_retention_notice_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=notice.case_id;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  perform 1 from editorlm_private.trial_retention_cases where id=case_.id for update;
  select * into notice from editorlm_private.trial_retention_notices where id=p_notice for update;
  if p_route_sha256 is null or p_route_sha256 !~ '^[a-f0-9]{64}$' or p_provider_id is null or length(p_provider_id) not between 1 and 200
    or notice.route_sha256 is distinct from p_route_sha256 or notice.state not in ('dispatching','uncertain','sent')
    or accepted<notice.dispatch_started_at
    then raise exception 'trial_retention_notice_invalid'; end if;
  if notice.state='sent' then
    if notice.provider_id<>p_provider_id then raise exception 'trial_retention_notice_conflict'; end if;
    return to_jsonb(notice);
  end if;
  -- A receipt acknowledges provider acceptance, not inbox delivery. Late
  -- acceptance extends the minimum retention; it never backdates notice.
  update editorlm_private.trial_retention_notices set state='sent',provider_id=p_provider_id,accepted_at=accepted
    where id=p_notice returning * into notice;
  update editorlm_private.trial_retention_cases set delete_not_before=greatest(delete_not_before,
    notice.announced_not_before,accepted+make_interval(days=>notice.lead_days)),updated_at=accepted
    where id=case_.id and state='planned';
  return to_jsonb(notice);
end $$;

revoke all on editorlm_private.trial_workspace_history,editorlm_private.trial_retention_cases,editorlm_private.trial_retention_notices
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function editorlm_private.trial_retention_now(),editorlm_private.guard_trial_history(),editorlm_private.trial_retention_state(uuid),
  editorlm_private.plan_trial_retention(uuid,uuid),editorlm_private.advance_trial_retention(uuid),
  editorlm_private.claim_trial_retention_notice(uuid,text),editorlm_private.mark_trial_notice_uncertain(uuid,text),
  editorlm_private.accept_trial_retention_notice(uuid,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
