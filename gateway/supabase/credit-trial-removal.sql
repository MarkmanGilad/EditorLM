-- Fresh installation only. Private journal for the controller's shared
-- physical-resource executor; no runtime grant or automatic Auth deletion.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null or exists(select 1 from auth.users)
    or exists(select 1 from public.editorlm_accounts)
    then raise exception 'trial_removal_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.trial_resource_removals (
  action_id uuid primary key,
  case_id uuid not null unique references editorlm_private.trial_retention_cases(id),
  inventory_id uuid not null references editorlm_private.credit_closure_inventories(id),
  plan_sha256 text not null check(plan_sha256 ~ '^[a-f0-9]{64}$'),
  started_at timestamptz not null default clock_timestamp(),
  completion jsonb,
  completed_at timestamptz,
  check((completion is null)=(completed_at is null))
);
create table editorlm_private.trial_resource_permits (
  action_id uuid not null references editorlm_private.trial_resource_removals(action_id),
  request_id uuid not null unique,
  resource_id text not null check(length(resource_id) between 1 and 2048),
  issued_at timestamptz not null,
  primary key(action_id,request_id)
);
create trigger trial_resource_permit_immutable before update or delete or truncate on editorlm_private.trial_resource_permits
  for each statement execute function editorlm_private.guard_trial_history();

-- An abort receipt also fences a delayed begin that has not reached SQL yet.
-- Without this tombstone, observing "no removal row" cannot prove cancellation.
create table editorlm_private.trial_resource_aborts (
  action_id uuid primary key,
  case_id uuid not null references editorlm_private.trial_retention_cases(id),
  inventory_id uuid not null,
  plan_sha256 text not null check(plan_sha256 ~ '^[a-f0-9]{64}$'),
  binding jsonb not null check(jsonb_typeof(binding)='object'),
  aborted_at timestamptz not null default clock_timestamp()
);
create trigger trial_resource_abort_immutable before update or delete or truncate on editorlm_private.trial_resource_aborts
  for each statement execute function editorlm_private.guard_trial_history();
revoke all on editorlm_private.trial_resource_aborts from public,anon,authenticated,service_role,
  editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

-- The trusted controller may attest that a particular attempt never reached
-- the provider. This is evidence from its pre-dispatch path, not a timeout.
create table editorlm_private.trial_resource_non_dispatch (
  request_id uuid primary key,
  action_id uuid not null references editorlm_private.trial_resource_removals(action_id),
  resource_id text not null,
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
create trigger trial_resource_non_dispatch_immutable before update or delete or truncate on editorlm_private.trial_resource_non_dispatch
  for each statement execute function editorlm_private.guard_trial_history();
revoke all on editorlm_private.trial_resource_non_dispatch from public,anon,authenticated,service_role,
  editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

-- The journal's account lock is also taken by these competing writers. A
-- grant/checkout admitted first prevents begin; after begin it must wait for
-- verified completion, never silently revive the resource being removed.
create function editorlm_private.guard_trial_resource_use() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare owner_ uuid; prior_ uuid;
begin
  if tg_op<>'DELETE' then owner_:=(to_jsonb(new)->>'account_id')::uuid; end if;
  if tg_op<>'INSERT' then prior_:=(to_jsonb(old)->>'account_id')::uuid; end if;
  if owner_ is not null and prior_ is not null and owner_<>prior_ then
    raise exception 'trial_resource_owner_change_invalid'; end if;
  owner_:=coalesce(owner_,prior_);
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  if exists(select 1 from editorlm_private.trial_retention_cases where account_id=owner_ and state='deleting')
    then raise exception 'trial_resource_removal_pending'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger trial_resource_plan_fence before insert or update or delete on public.editorlm_plan_assignments
  for each row execute function editorlm_private.guard_trial_resource_use();
create trigger trial_resource_binding_fence before insert or update or delete on editorlm_private.machine_billing_bindings
  for each row execute function editorlm_private.guard_trial_resource_use();
create trigger trial_resource_purchase_fence before insert on editorlm_private.purchase_intents
  for each row execute function editorlm_private.guard_trial_resource_use();
create trigger trial_resource_machine_fence before insert on editorlm_private.machine_credit_hours
  for each row execute function editorlm_private.guard_trial_resource_use();
create trigger trial_resource_embedding_fence before insert on public.embedding_requests
  for each row execute function editorlm_private.guard_trial_resource_use();
create trigger trial_resource_transcription_fence before insert on editorlm_private.transcription_credit_jobs
  for each row execute function editorlm_private.guard_trial_resource_use();
create trigger trial_resource_ocr_fence before insert on editorlm_private.ocr_credit_jobs
  for each row execute function editorlm_private.guard_trial_resource_use();

create function editorlm_private.begin_trial_resource_removal(p_case uuid,p_action uuid,p_inventory uuid,p_plan_sha256 text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare case_ editorlm_private.trial_retention_cases%rowtype;
  saved editorlm_private.trial_resource_removals%rowtype;
  inventory editorlm_private.credit_closure_inventories%rowtype; status_ jsonb;
  sampled timestamptz:=editorlm_private.trial_retention_now();
begin
  if p_action is null or p_inventory is null or p_plan_sha256 is null or p_plan_sha256 !~ '^[a-f0-9]{64}$'
    then raise exception 'trial_removal_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=p_case;
  if not found then raise exception 'trial_removal_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  if exists(select 1 from editorlm_private.trial_resource_aborts where action_id=p_action)
    then raise exception 'trial_removal_aborted'; end if;
  select * into saved from editorlm_private.trial_resource_removals where case_id=p_case;
  if found then
    if row(saved.action_id,saved.inventory_id,saved.plan_sha256) is distinct from row(p_action,p_inventory,p_plan_sha256)
      then raise exception 'trial_removal_conflict'; end if;
    -- Recovery of a saved intent is not permission for a provider mutation.
    return to_jsonb(saved);
  end if;
  status_:=editorlm_private.advance_trial_retention(p_case);
  if status_->>'state' is distinct from 'ready_for_resource_verification'
    then raise exception 'trial_removal_not_ready'; end if;
  select * into inventory from editorlm_private.credit_closure_inventories where id=p_inventory;
  if not found or inventory.account_id<>case_.account_id
    or inventory.binding is distinct from editorlm_private.credit_closure_binding(case_.account_id)
    or inventory.manifest->>'controller_id' is distinct from case_.controller_id::text
    or inventory.manifest->>'workspace_id' is distinct from case_.workspace_id::text
    or inventory.observed_at>sampled or inventory.observed_at<sampled-interval '90 seconds'
    or inventory.expires_at<=sampled
    or not exists(select 1 from jsonb_array_elements(inventory.manifest->'resources') r where r->>'kind'='documents_disk')
    then raise exception 'trial_removal_inventory_invalid'; end if;
  if case_.mode='empty' and not editorlm_private.trial_empty_history_current(
    case_.account_id,case_.controller_id,case_.workspace_id,case_.instance_id)
    then raise exception 'trial_history_unavailable'; end if;
  insert into editorlm_private.trial_resource_removals(action_id,case_id,inventory_id,plan_sha256,started_at)
    values(p_action,p_case,p_inventory,p_plan_sha256,sampled) returning * into saved;
  update editorlm_private.trial_retention_cases set state='deleting',updated_at=sampled where id=p_case;
  return to_jsonb(saved);
end $$;

create function editorlm_private.claim_trial_resource_removal(p_action uuid,p_request uuid,p_resource text) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare saved editorlm_private.trial_resource_removals%rowtype; case_ editorlm_private.trial_retention_cases%rowtype;
  snapshot jsonb; prior_ editorlm_private.trial_resource_permits%rowtype;
  inventory editorlm_private.credit_closure_inventories%rowtype; sampled timestamptz:=editorlm_private.trial_retention_now();
begin
  if p_request is null or p_resource is null then raise exception 'trial_removal_invalid'; end if;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action;
  if not found then raise exception 'trial_removal_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action for update;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id for update;
  if exists(select 1 from editorlm_private.trial_resource_non_dispatch where request_id=p_request) then
    if not exists(select 1 from editorlm_private.trial_resource_non_dispatch
      where request_id=p_request and action_id=p_action and resource_id=p_resource) then raise exception 'trial_removal_conflict'; end if;
    return jsonb_build_object('send_allowed',false,'request_id',p_request);
  end if;
  select * into prior_ from editorlm_private.trial_resource_permits where request_id=p_request;
  if found then
    if row(prior_.action_id,prior_.resource_id) is distinct from row(p_action,p_resource)
      then raise exception 'trial_removal_conflict'; end if;
    return jsonb_build_object('send_allowed',false,'request_id',p_request);
  end if;
  if saved.completed_at is not null or case_.state<>'deleting'
    then return jsonb_build_object('send_allowed',false,'state','complete'); end if;
  snapshot:=editorlm_private.trial_retention_state(case_.account_id);
  if not (snapshot->>'eligible')::boolean or (snapshot->>'trial_end')::timestamptz is distinct from case_.trial_end
    or row(snapshot->>'controller_id',snapshot->>'workspace_id',snapshot->>'instance_id') is distinct from
      row(case_.controller_id::text,case_.workspace_id::text,case_.instance_id::text)
    or case_.mode='empty' and not editorlm_private.trial_empty_history_current(
      case_.account_id,case_.controller_id,case_.workspace_id,case_.instance_id)
    then return jsonb_build_object('send_allowed',false,'state','protected'); end if;
  select * into inventory from editorlm_private.credit_closure_inventories where id=saved.inventory_id;
  if inventory.binding is distinct from editorlm_private.credit_closure_binding(case_.account_id)
    or not exists(select 1 from jsonb_array_elements(inventory.manifest->'resources') r where r->>'id'=p_resource)
    then raise exception 'trial_removal_resource_invalid'; end if;
  -- Physical-incarnation checks and verified terminal-failure evidence for
  -- any retry belong to the trusted controller's shared resource executor.
  insert into editorlm_private.trial_resource_permits(action_id,request_id,resource_id,issued_at)
    values(p_action,p_request,p_resource,sampled);
  return jsonb_build_object('send_allowed',true,'action_id',p_action,'request_id',p_request,
    'resource_id',p_resource,'plan_sha256',saved.plan_sha256,'valid_for_seconds',30);
end $$;

create function editorlm_private.cancel_unused_trial_resource_removal(p_action uuid) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare saved editorlm_private.trial_resource_removals%rowtype; case_ editorlm_private.trial_retention_cases%rowtype;
begin
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action;
  if not found then raise exception 'trial_removal_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id for update;
  if case_.state='cancelled' and case_.cancellation_reason='removal_aborted_before_dispatch'
    then return jsonb_build_object('cancelled',true); end if;
  -- A lost permit reply remains a possible provider attempt. Absence of a
  -- receipt or elapsed time cannot release this financial/resource barrier.
  if case_.state<>'deleting' or exists(select 1 from editorlm_private.trial_resource_permits p where p.action_id=p_action
      and not exists(select 1 from editorlm_private.trial_resource_non_dispatch n where n.request_id=p.request_id))
    then return jsonb_build_object('cancelled',false); end if;
  update editorlm_private.trial_retention_cases set state='cancelled',cancellation_reason='removal_aborted_before_dispatch',
    updated_at=editorlm_private.trial_retention_now() where id=saved.case_id;
  return jsonb_build_object('cancelled',true);
end $$;

create function editorlm_private.record_trial_resource_non_dispatch(p_action uuid,p_request uuid,p_resource text,p_plan text,p_evidence text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare saved editorlm_private.trial_resource_removals%rowtype;
  case_ editorlm_private.trial_retention_cases%rowtype;
  prior editorlm_private.trial_resource_non_dispatch%rowtype; result_ jsonb;
begin
  if p_request is null or p_resource is null or p_evidence is null or p_evidence !~ '^[a-f0-9]{64}$'
    then raise exception 'trial_removal_invalid'; end if;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action;
  if not found or saved.plan_sha256 is distinct from p_plan then raise exception 'trial_removal_conflict'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id;
  result_:=jsonb_build_object('recorded',true,'action_id',p_action,'request_id',p_request,'resource_id',p_resource,
    'plan_sha256',p_plan,'evidence_sha256',p_evidence);
  select * into prior from editorlm_private.trial_resource_non_dispatch where request_id=p_request;
  if found then
    if row(prior.action_id,prior.resource_id,prior.evidence_sha256) is distinct from row(p_action,p_resource,p_evidence)
      then raise exception 'trial_removal_conflict'; end if;
    return result_;
  end if;
  if case_.state<>'deleting' or saved.completed_at is not null
    or not exists(select 1 from editorlm_private.credit_closure_inventories i,
      lateral jsonb_array_elements(i.manifest->'resources') r where i.id=saved.inventory_id and r->>'id'=p_resource)
    or exists(select 1 from editorlm_private.trial_resource_permits where request_id=p_request
      and (action_id<>p_action or resource_id<>p_resource)) then raise exception 'trial_removal_conflict'; end if;
  insert into editorlm_private.trial_resource_non_dispatch(request_id,action_id,resource_id,evidence_sha256)
    values(p_request,p_action,p_resource,p_evidence);
  return result_;
end $$;

create function editorlm_private.abort_trial_resource_preparation(p_case uuid,p_action uuid,p_inventory uuid,p_plan_sha256 text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare case_ editorlm_private.trial_retention_cases%rowtype;
  saved editorlm_private.trial_resource_removals%rowtype;
  prior editorlm_private.trial_resource_aborts%rowtype;
  binding_ jsonb; result_ jsonb; sampled timestamptz:=editorlm_private.trial_retention_now();
begin
  if p_case is null or p_action is null or p_inventory is null or p_plan_sha256 is null
    or p_plan_sha256 !~ '^[a-f0-9]{64}$' then raise exception 'trial_removal_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=p_case;
  if not found then raise exception 'trial_removal_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  select * into case_ from editorlm_private.trial_retention_cases where id=p_case for update;
  result_:=jsonb_build_object('action_id',p_action,'case_id',p_case,'inventory_id',p_inventory,'plan_sha256',p_plan_sha256);
  select * into prior from editorlm_private.trial_resource_aborts where action_id=p_action;
  if found then
    if row(prior.case_id,prior.inventory_id,prior.plan_sha256) is distinct from row(p_case,p_inventory,p_plan_sha256)
      then raise exception 'trial_removal_conflict'; end if;
    return result_||jsonb_build_object('aborted',true);
  end if;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action or case_id=p_case;
  if found then
    if row(saved.case_id,saved.action_id,saved.inventory_id,saved.plan_sha256)
      is distinct from row(p_case,p_action,p_inventory,p_plan_sha256) then raise exception 'trial_removal_conflict'; end if;
    if (editorlm_private.cancel_unused_trial_resource_removal(p_action)->>'cancelled')::boolean is not true
      then return result_||jsonb_build_object('aborted',false); end if;
    select binding into binding_ from editorlm_private.credit_closure_inventories where id=p_inventory;
  else
    if case_.state not in ('planned','cancelled') then return result_||jsonb_build_object('aborted',false); end if;
    binding_:=editorlm_private.credit_closure_binding(case_.account_id);
    if binding_='null'::jsonb or binding_ is null then raise exception 'trial_resource_scope_invalid'; end if;
  end if;
  insert into editorlm_private.trial_resource_aborts(action_id,case_id,inventory_id,plan_sha256,binding,aborted_at)
    values(p_action,p_case,p_inventory,p_plan_sha256,binding_,sampled);
  update editorlm_private.trial_retention_cases set state='cancelled',cancellation_reason='removal_aborted_before_dispatch',
    updated_at=sampled where id=p_case and state='planned';
  return result_||jsonb_build_object('aborted',true);
end $$;

create function editorlm_private.finish_trial_resource_removal(p_action uuid,p_plan_sha256 text,p_results jsonb,p_evidence_sha256 text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare saved editorlm_private.trial_resource_removals%rowtype; case_ editorlm_private.trial_retention_cases%rowtype;
  inventory editorlm_private.credit_closure_inventories%rowtype; receipt jsonb; item jsonb;
begin
  if p_plan_sha256 is null or p_evidence_sha256 is null or p_evidence_sha256 !~ '^[a-f0-9]{64}$'
    or jsonb_typeof(p_results) is distinct from 'array' or octet_length(p_results::text)>32768
    then raise exception 'trial_removal_completion_invalid'; end if;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action;
  if not found then raise exception 'trial_removal_completion_invalid'; end if;
  select * into case_ from editorlm_private.trial_retention_cases where id=saved.case_id;
  perform 1 from public.editorlm_accounts where id=case_.account_id for update;
  select * into saved from editorlm_private.trial_resource_removals where action_id=p_action for update;
  if saved.plan_sha256<>p_plan_sha256 then raise exception 'trial_removal_conflict'; end if;
  receipt:=jsonb_build_object('results',p_results,'evidence_sha256',p_evidence_sha256,'plan_sha256',p_plan_sha256);
  if saved.completion is not null then
    if saved.completion<>receipt then raise exception 'trial_removal_conflict'; end if;
    return jsonb_build_object('recorded',true,'action_id',p_action,'case_id',saved.case_id);
  end if;
  if (select state from editorlm_private.trial_retention_cases where id=saved.case_id) is distinct from 'deleting'
    then raise exception 'trial_removal_completion_invalid'; end if;
  select * into inventory from editorlm_private.credit_closure_inventories where id=saved.inventory_id;
  if jsonb_array_length(p_results)<>jsonb_array_length(inventory.manifest->'resources')
    or (select count(distinct value->>'id') from jsonb_array_elements(p_results))<>jsonb_array_length(p_results)
    then raise exception 'trial_removal_completion_invalid'; end if;
  for item in select value from jsonb_array_elements(p_results) loop
    if jsonb_typeof(item) is distinct from 'object' or item->>'state' is distinct from 'deleted'
      or not exists(select 1 from jsonb_array_elements(inventory.manifest->'resources') r where r=item-'state')
      then raise exception 'trial_removal_completion_invalid'; end if;
  end loop;
  -- Truthful physical completion may arrive after a legal hold or account
  -- change. Preserve it; never invent another delete, account closure or grant.
  update editorlm_private.trial_resource_removals set completion=receipt,completed_at=editorlm_private.trial_retention_now()
    where action_id=p_action;
  update editorlm_private.trial_retention_cases set state='deleted',updated_at=editorlm_private.trial_retention_now()
    where id=saved.case_id;
  return jsonb_build_object('recorded',true,'action_id',p_action,'case_id',saved.case_id);
end $$;

revoke all on editorlm_private.trial_resource_removals,editorlm_private.trial_resource_permits
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

-- Used only by the existing dual-authenticated bind gate. A completed removal
-- can replace its exact original binding once; no entitlement is granted here.
create function editorlm_private.trial_reentry_allowed(p_account uuid,p_controller uuid,p_action uuid,p_binding jsonb)
returns boolean language sql stable set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.trial_resource_removals r
    join editorlm_private.trial_retention_cases c on c.id=r.case_id
    join editorlm_private.credit_closure_inventories i on i.id=r.inventory_id
    where r.action_id=p_action and r.completed_at is not null and c.state='deleted'
      and c.account_id=p_account and c.controller_id=p_controller and i.account_id=p_account
      and i.binding=p_binding and not exists(select 1 from editorlm_private.trial_resource_aborts a where a.action_id=p_action))
$$;
revoke all on function editorlm_private.trial_reentry_allowed(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

-- Called only after the signed controller scope has matched its current
-- binding. This is an immutable receipt, not a file list or a cleanup permit.
create function editorlm_private.record_trial_workspace_history(p_account uuid,p_controller uuid,p_workspace uuid,p_instance uuid,p_request jsonb)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare saved editorlm_private.trial_workspace_history%rowtype; identity_ uuid;
  observed_ timestamptz; sampled timestamptz:=editorlm_private.trial_retention_now();
begin
  if jsonb_typeof(p_request->'project_created') is distinct from 'boolean'
    or jsonb_typeof(p_request->'source_added') is distinct from 'boolean'
    or jsonb_typeof(p_request->'complete_history') is distinct from 'boolean'
    or (p_request->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or (p_request->>'observed_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$') is not true
    then raise exception 'trial_resource_request_invalid'; end if;
  identity_:=(p_request->>'history_id')::uuid; observed_:=(p_request->>'observed_at')::timestamptz;
  if identity_ is null or not isfinite(observed_) then raise exception 'trial_resource_request_invalid'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  select * into saved from editorlm_private.trial_workspace_history where id=identity_;
  if found then
    if (saved.account_id,saved.controller_id,saved.workspace_id,saved.instance_id,saved.project_created,
        saved.source_added,saved.complete_history,saved.observed_at,saved.evidence_sha256) is distinct from
       (p_account,p_controller,p_workspace,p_instance,(p_request->>'project_created')::boolean,
        (p_request->>'source_added')::boolean,(p_request->>'complete_history')::boolean,observed_,p_request->>'evidence_sha256')
      then raise exception 'trial_resource_scope_invalid'; end if;
  else
    if observed_>sampled or observed_<sampled-interval '90 seconds' then raise exception 'trial_resource_request_invalid'; end if;
    insert into editorlm_private.trial_workspace_history(id,account_id,controller_id,workspace_id,instance_id,
      project_created,source_added,complete_history,observed_at,evidence_sha256)
      values(identity_,p_account,p_controller,p_workspace,p_instance,(p_request->>'project_created')::boolean,
        (p_request->>'source_added')::boolean,(p_request->>'complete_history')::boolean,observed_,p_request->>'evidence_sha256');
  end if;
  return jsonb_build_object('recorded',true)
    || (p_request - array['operation','workspace_id','instance_id','binding_revision']);
end $$;
revoke all on function editorlm_private.record_trial_workspace_history(uuid,uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;

-- The website role cannot mint this proof. Controller bearer authentication
-- is followed by a distinct signed purpose; owner provisioning proofs cannot
-- be repurposed for automated retention, and no caller clock is accepted.
create function editorlm_web.trial_resource_operation(p_proof text,p_signature text,p_document text) returns jsonb
language plpgsql security definer set search_path=pg_catalog set timezone='UTC' as $$
declare claims jsonb:=editorlm_private.verify_provisioning_proof(p_proof,p_signature,'trial-resource');
  account_ uuid:=(claims->>'account_id')::uuid; controller_ uuid:=(claims->>'controller_id')::uuid;
  request_ jsonb:=claims->'request'; operation_ text:=request_->>'operation'; required_ text[];
  keys_ text[]; actual_ text[]; binding_ jsonb; result_ jsonb; case_ editorlm_private.trial_retention_cases%rowtype;
  saved_ editorlm_private.trial_resource_removals%rowtype; aborted_ editorlm_private.trial_resource_aborts%rowtype;
  snapshot_ jsonb; document_ jsonb;
  workspace_ uuid; instance_ uuid; revision_ integer;
begin
  if (operation_ in ('status','history','inventory','begin','claim','cancel','abort','unsent','finish')) is not true
    then raise exception 'trial_resource_request_invalid'; end if;
  required_:=array['operation','workspace_id','instance_id','binding_revision'] || case operation_
    when 'status' then array[]::text[]
    when 'history' then array['history_id','project_created','source_added','complete_history','observed_at','evidence_sha256']
    when 'inventory' then array['inventory_id','document_sha256','evidence_sha256','observed_at']
    when 'begin' then array['case_id','action_id','inventory_id','plan_sha256']
    when 'abort' then array['case_id','action_id','inventory_id','plan_sha256']
    when 'claim' then array['action_id','request_id','resource_id']
    when 'unsent' then array['action_id','request_id','resource_id','plan_sha256','evidence_sha256']
    when 'cancel' then array['action_id']
    when 'finish' then array['action_id','plan_sha256','document_sha256','evidence_sha256'] end;
  select array_agg(x order by x) into keys_ from unnest(required_) x;
  select array_agg(x order by x) into actual_ from jsonb_object_keys(request_) x;
  if actual_ is distinct from keys_ or jsonb_typeof(request_->'binding_revision') is distinct from 'number'
    or (request_->>'binding_revision' ~ '^[1-9][0-9]{0,9}$') is not true
    then raise exception 'trial_resource_request_invalid'; end if;
  workspace_:=(request_->>'workspace_id')::uuid; instance_:=(request_->>'instance_id')::uuid;
  revision_:=(request_->>'binding_revision')::integer;
  if workspace_ is null or instance_ is null then raise exception 'trial_resource_scope_invalid'; end if;
  if operation_ in ('inventory','finish') then
    if p_document is null or octet_length(p_document)>32768
      or encode(sha256(convert_to(p_document,'UTF8')),'hex') is distinct from request_->>'document_sha256'
      then raise exception 'trial_resource_document_invalid'; end if;
    document_:=p_document::jsonb;
    if jsonb_typeof(document_) is distinct from 'array' then raise exception 'trial_resource_document_invalid'; end if;
  elsif p_document is not null then raise exception 'trial_resource_document_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=account_ for update;
  if not found then raise exception 'trial_resource_scope_invalid'; end if;
  binding_:=editorlm_private.credit_closure_binding(account_);
  if operation_ in ('begin','claim','cancel','abort','unsent','finish') then
    select * into saved_ from editorlm_private.trial_resource_removals where action_id=(request_->>'action_id')::uuid;
    if found then
      select * into case_ from editorlm_private.trial_retention_cases where id=saved_.case_id;
      if case_.account_id<>account_ or case_.controller_id<>controller_
        or case_.workspace_id<>workspace_ or case_.instance_id<>instance_
        then raise exception 'trial_resource_scope_invalid'; end if;
      -- Exact saved receipt recovery remains possible after a later rebind.
      -- New dispatch still rechecks the current binding in the private gate.
      select binding into binding_ from editorlm_private.credit_closure_inventories where id=saved_.inventory_id;
    elsif operation_ in ('begin','abort') then
      select * into aborted_ from editorlm_private.trial_resource_aborts where action_id=(request_->>'action_id')::uuid;
      if found then
        select * into case_ from editorlm_private.trial_retention_cases where id=aborted_.case_id;
        if row(case_.account_id,case_.controller_id,case_.workspace_id,case_.instance_id)
          is distinct from row(account_,controller_,workspace_,instance_) then raise exception 'trial_resource_scope_invalid'; end if;
        binding_:=aborted_.binding;
      end if;
    else raise exception 'trial_resource_scope_invalid'; end if;
  end if;
  if binding_='null'::jsonb or row(binding_->>'account_id',binding_->>'controller_id',binding_->>'workspace_id',
      binding_->>'instance_id',binding_->>'target',(binding_->>'revision')::integer)
    is distinct from row(account_::text,controller_::text,workspace_::text,instance_::text,'dedicated-test',revision_)
    then raise exception 'trial_resource_scope_invalid'; end if;
  if operation_='status' then
    snapshot_:=editorlm_private.plan_trial_retention(account_);
    if snapshot_->>'state'='protected' then result_:=snapshot_;
    else
      select * into case_ from editorlm_private.trial_retention_cases
        where id=coalesce(snapshot_->>'case_id',snapshot_->'case'->>'id')::uuid;
      if case_.id is null then raise exception 'trial_resource_scope_invalid'; end if;
      if snapshot_->>'state'='planned' then snapshot_:=editorlm_private.advance_trial_retention(case_.id); end if;
      result_:=jsonb_build_object('state',snapshot_->>'state','case_id',case_.id,'mode',case_.mode,
        'policy_revision',case_.policy_revision,'trial_end',case_.trial_end,'delete_not_before',case_.delete_not_before);
    end if;
  elsif operation_='history' then
    result_:=editorlm_private.record_trial_workspace_history(account_,controller_,workspace_,instance_,request_);
  elsif operation_='inventory' then
    result_:=editorlm_private.record_credit_closure_inventory((request_->>'inventory_id')::uuid,account_,
      jsonb_build_object('controller_id',controller_,'workspace_id',workspace_,'resources',document_),
      request_->>'evidence_sha256',(request_->>'observed_at')::timestamptz);
  elsif operation_ in ('begin','abort') then
    select * into case_ from editorlm_private.trial_retention_cases where id=(request_->>'case_id')::uuid;
    if case_.id is null or row(case_.account_id,case_.controller_id,case_.workspace_id,case_.instance_id)
      is distinct from row(account_,controller_,workspace_,instance_) then raise exception 'trial_resource_scope_invalid'; end if;
    if operation_='abort' then
      result_:=editorlm_private.abort_trial_resource_preparation(case_.id,(request_->>'action_id')::uuid,
        (request_->>'inventory_id')::uuid,request_->>'plan_sha256');
    else
      snapshot_:=editorlm_private.begin_trial_resource_removal(case_.id,(request_->>'action_id')::uuid,
      (request_->>'inventory_id')::uuid,request_->>'plan_sha256');
      result_:=jsonb_build_object('action_id',snapshot_->'action_id','case_id',snapshot_->'case_id',
      'inventory_id',snapshot_->'inventory_id','plan_sha256',snapshot_->'plan_sha256','started_at',snapshot_->'started_at',
      'completed',snapshot_->'completed_at'<>'null'::jsonb);
    end if;
  elsif operation_='claim' then
    result_:=editorlm_private.claim_trial_resource_removal((request_->>'action_id')::uuid,
      (request_->>'request_id')::uuid,request_->>'resource_id');
  elsif operation_='cancel' then
    result_:=editorlm_private.cancel_unused_trial_resource_removal((request_->>'action_id')::uuid);
  elsif operation_='unsent' then
    result_:=editorlm_private.record_trial_resource_non_dispatch((request_->>'action_id')::uuid,
      (request_->>'request_id')::uuid,request_->>'resource_id',request_->>'plan_sha256',request_->>'evidence_sha256');
  else
    result_:=editorlm_private.finish_trial_resource_removal((request_->>'action_id')::uuid,
      request_->>'plan_sha256',document_,request_->>'evidence_sha256');
  end if;
  return jsonb_build_object('operation',operation_,'controller_id',controller_,'account_id',account_,
    'workspace_id',workspace_,'instance_id',instance_,'binding_revision',revision_,'result',result_);
end $$;
revoke all on function editorlm_web.trial_resource_operation(text,text,text)
  from public,anon,authenticated,service_role,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;
grant execute on function editorlm_web.trial_resource_operation(text,text,text) to editorlm_account_web;
revoke all on function editorlm_private.guard_trial_resource_use(),
  editorlm_private.begin_trial_resource_removal(uuid,uuid,uuid,text),
  editorlm_private.claim_trial_resource_removal(uuid,uuid,text),
  editorlm_private.cancel_unused_trial_resource_removal(uuid),
  editorlm_private.abort_trial_resource_preparation(uuid,uuid,uuid,text),
  editorlm_private.record_trial_resource_non_dispatch(uuid,uuid,text,text,text),
  editorlm_private.finish_trial_resource_removal(uuid,text,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor,editorlm_trial_notifier;
