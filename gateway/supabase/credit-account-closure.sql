-- Fresh credits only. Resource inventory is a trusted-controller contract,
-- submitted through the dual-authenticated controller gate. Azure observation
-- and completeness must be established by the controller, not by these hashes.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'credit_closure_requires_fresh_installation'; end if;
end $$;

-- Included only in a fresh isolated credits installation. Uncertain owner
-- commands are encrypted and retained for exact replay across browser sessions.
alter table editorlm_web.records drop constraint records_purpose_check;
alter table editorlm_web.records add constraint records_purpose_check check (purpose in (
  'email_signin','email_view','desktop_handoff','browser_flow','browser_candidate',
  'browser_session','mfa_setup','website_signin','website_trial','desktop_signin','desktop_candidate','credit_closure'));
alter table editorlm_web.records drop constraint records_check;
alter table editorlm_web.records add constraint records_check
  check (expires_at is not null or purpose in ('browser_session','credit_closure'));

alter table public.editorlm_account_closures drop constraint editorlm_account_closures_warning_version_check;
alter table public.editorlm_account_closures add check(warning_version in ('credit-cancellation-v1','credit-cloud-closure-v1'));

create table editorlm_private.credit_closure_inventories (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id),
  binding jsonb not null,
  manifest jsonb not null,
  manifest_sha256 text not null check(manifest_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz not null,
  expires_at timestamptz not null,
  unique(account_id,id),
  check(expires_at=observed_at+interval '10 minutes')
);
create table editorlm_private.credit_closure_details (
  account_id uuid primary key references public.editorlm_account_closures(account_id),
  inventory_id uuid not null,
  scope text not null check(scope in ('retain_documents','delete_documents')),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  foreign key(account_id,inventory_id) references editorlm_private.credit_closure_inventories(account_id,id)
);
create table editorlm_private.closure_subscription_tasks (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references editorlm_private.credit_closure_details(account_id),
  environment text not null,
  subscription_id text not null,
  initial_revision bigint not null,
  requested_at timestamptz not null default clock_timestamp(),
  unique(environment,subscription_id,account_id),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id)
);
create table editorlm_private.credit_closure_resources (
  account_id uuid primary key references editorlm_private.credit_closure_details(account_id),
  action_id uuid not null unique references public.editorlm_account_closures(action_id),
  inventory_id uuid not null,
  controller_id uuid not null,
  observed_at timestamptz not null check(isfinite(observed_at)),
  results jsonb not null,
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  foreign key(account_id,inventory_id) references editorlm_private.credit_closure_inventories(account_id,id)
);
create table editorlm_private.credit_closure_results (
  account_id uuid primary key references editorlm_private.credit_closure_details(account_id),
  action_id uuid not null unique references public.editorlm_account_closures(action_id),
  cancelled_credit_units bigint not null check(cancelled_credit_units>=0),
  ledger_entry_id bigint references public.credit_ledger(id),
  closed_at timestamptz not null check(isfinite(closed_at)),
  retention_at_close timestamptz not null check(isfinite(retention_at_close)),
  check((cancelled_credit_units=0)=(ledger_entry_id is null))
);
revoke all on editorlm_private.credit_closure_inventories,editorlm_private.credit_closure_details,editorlm_private.closure_subscription_tasks
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on editorlm_private.credit_closure_resources,editorlm_private.credit_closure_results
  from public,anon,authenticated,service_role,editorlm_account_web;
do $$ declare item text; begin
  foreach item in array array['credit_closure_inventories','credit_closure_details','closure_subscription_tasks','credit_closure_resources','credit_closure_results'] loop
    execute format('create trigger closure_evidence_immutable before update or delete on editorlm_private.%I for each row execute function editorlm_private.guard_purchase_evidence()',item);
    execute format('create trigger closure_evidence_no_truncate before truncate on editorlm_private.%I for each statement execute function editorlm_private.guard_purchase_evidence()',item);
  end loop;
end $$;

create function editorlm_private.credit_closure_binding(p_account uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select to_jsonb(b)-'created_at' from editorlm_private.machine_billing_bindings b where account_id=p_account),'null'::jsonb)
$$;

create function editorlm_private.record_credit_closure_inventory(p_id uuid,p_account uuid,p_manifest jsonb,p_evidence_sha256 text,p_observed_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare binding jsonb; previous editorlm_private.credit_closure_inventories; keys text[]; resource jsonb; digest text; sampled_at timestamptz;
begin
  if (p_id is not null and p_account is not null and jsonb_typeof(p_manifest)='object'
    and p_evidence_sha256 ~ '^[a-f0-9]{64}$') is not true then raise exception 'closure_inventory_invalid'; end if;
  select array_agg(k order by k) into keys from jsonb_object_keys(p_manifest) k;
  if keys is distinct from array['controller_id','resources','workspace_id']
    or jsonb_typeof(p_manifest->'controller_id') is distinct from 'string'
    or (p_manifest->>'controller_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true
    or (p_manifest->'workspace_id'<>'null'::jsonb and
      (jsonb_typeof(p_manifest->'workspace_id') is distinct from 'string'
       or (p_manifest->>'workspace_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true))
    or jsonb_typeof(p_manifest->'resources') is distinct from 'array'
    then raise exception 'closure_inventory_invalid'; end if;
  if jsonb_array_length(p_manifest->'resources')>32 or octet_length(p_manifest::text)>32768
    then raise exception 'closure_inventory_invalid'; end if;
  for resource in select value from jsonb_array_elements(p_manifest->'resources') loop
    if jsonb_typeof(resource)<>'object' then raise exception 'closure_inventory_invalid'; end if;
    select array_agg(k order by k) into keys from jsonb_object_keys(resource) k;
    if keys is distinct from array['id','kind'] or (resource->>'kind' in ('workspace','vm','os_disk','documents_disk','network')) is not true
      or jsonb_typeof(resource->'id') is distinct from 'string' or length(resource->>'id') not between 1 and 2048
      or p_manifest->'workspace_id'='null'::jsonb
      or (resource->>'kind'='workspace' and resource->>'id' is distinct from p_manifest->>'workspace_id')
      or (resource->>'kind'<>'workspace' and (resource->>'id' ~ '^/subscriptions/[a-fA-F0-9-]{36}/resourceGroups/[^/[:cntrl:]]+/providers/Microsoft\.(Compute|Network)/[^/[:cntrl:]]+/[^/[:cntrl:]]+$') is not true)
      or (resource->>'kind'='vm' and resource->>'id' !~ '/providers/Microsoft\.Compute/virtualMachines/[^/]+$')
      or (resource->>'kind' in ('os_disk','documents_disk') and resource->>'id' !~ '/providers/Microsoft\.Compute/disks/[^/]+$')
      or (resource->>'kind'='network' and resource->>'id' !~ '/providers/Microsoft\.Network/(networkInterfaces|publicIPAddresses|networkSecurityGroups)/[^/]+$')
      then raise exception 'closure_inventory_invalid'; end if;
  end loop;
  if (select count(*) from jsonb_array_elements(p_manifest->'resources')) <>
     (select count(distinct lower(value->>'id')) from jsonb_array_elements(p_manifest->'resources'))
    then raise exception 'closure_inventory_invalid'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  if not found then raise exception 'account_not_found'; end if;
  binding:=editorlm_private.credit_closure_binding(p_account);
  if binding<>'null'::jsonb and (binding->>'controller_id',binding->>'workspace_id')
    is distinct from (p_manifest->>'controller_id',p_manifest->>'workspace_id') then raise exception 'closure_inventory_mismatch'; end if;
  digest:=encode(sha256(convert_to(p_manifest::text,'UTF8')),'hex');
  select * into previous from editorlm_private.credit_closure_inventories where id=p_id;
  if found then
    if (previous.account_id,previous.manifest,previous.evidence_sha256,previous.binding)
      is distinct from (p_account,p_manifest,p_evidence_sha256,binding)
      or (p_observed_at is not null and previous.observed_at is distinct from p_observed_at)
      then raise exception 'closure_inventory_conflict'; end if;
    return jsonb_build_object('id',previous.id,'manifest_sha256',previous.manifest_sha256,'expires_at',previous.expires_at);
  end if;
  -- The nullable default is only for private DB-owner fixtures. The signed
  -- runtime wrapper always supplies the original controller observation time.
  sampled_at:=coalesce(p_observed_at,clock_timestamp());
  if not isfinite(sampled_at) or sampled_at>clock_timestamp()+interval '5 seconds'
    or sampled_at<=clock_timestamp()-interval '10 minutes' then raise exception 'closure_inventory_invalid'; end if;
  insert into editorlm_private.credit_closure_inventories values(p_id,p_account,binding,p_manifest,digest,p_evidence_sha256,sampled_at,sampled_at+interval '10 minutes');
  return jsonb_build_object('id',p_id,'manifest_sha256',digest,'expires_at',sampled_at+interval '10 minutes');
end $$;

-- The web role can only submit a short-lived proof minted AFTER controller and
-- live owner authentication. It cannot choose identities or read the signing key.
create function editorlm_web.record_credit_closure_inventory(p_proof text,p_signature text,p_manifest_text text)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' as $$
declare claims jsonb:=editorlm_private.verify_provisioning_proof(p_proof,p_signature,'closure-inventory');
  intent jsonb:=claims->'request'; fields text[]; manifest jsonb; binding jsonb; result jsonb;
  account uuid:=(claims->>'account_id')::uuid; controller uuid:=(claims->>'controller_id')::uuid;
  inventory uuid; expected integer; account_state text;
begin
  select array_agg(k order by k) into fields from jsonb_object_keys(intent) k;
  if fields is distinct from array['binding_revision','evidence_sha256','inventory_id','manifest_transport_sha256','observed_at']
    or jsonb_typeof(intent->'observed_at') is distinct from 'string'
    or (intent->>'observed_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$') is not true
    or jsonb_typeof(intent->'inventory_id') is distinct from 'string'
    or (intent->>'inventory_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is not true
    or jsonb_typeof(intent->'binding_revision') is distinct from 'number'
    or (intent->>'binding_revision' ~ '^(0|[1-9][0-9]{0,9})$') is not true
    or jsonb_typeof(intent->'evidence_sha256') is distinct from 'string'
    or (intent->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or jsonb_typeof(intent->'manifest_transport_sha256') is distinct from 'string'
    or (intent->>'manifest_transport_sha256' ~ '^[a-f0-9]{64}$') is not true
    or p_manifest_text is null or octet_length(p_manifest_text)>32768
    then raise exception 'closure_inventory_invalid'; end if;
  if encode(sha256(convert_to(p_manifest_text,'UTF8')),'hex') is distinct from intent->>'manifest_transport_sha256'
    then raise exception 'closure_inventory_mismatch'; end if;
  manifest:=p_manifest_text::jsonb;
  if manifest->>'controller_id' is distinct from controller::text then raise exception 'closure_inventory_mismatch'; end if;
  inventory:=(intent->>'inventory_id')::uuid;
  if (intent->>'binding_revision')::bigint>2147483647 then raise exception 'closure_inventory_invalid'; end if;
  expected:=(intent->>'binding_revision')::integer;
  select status into account_state from public.editorlm_accounts where id=account for update;
  -- A lost response may be recovered after the owner confirms closure, but
  -- closing accounts cannot create another inventory or extend the first TTL.
  if account_state='closing' and exists(select 1 from editorlm_private.credit_closure_inventories where id=inventory and account_id=account) then
    if not exists(select 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
      where a.id=account and u.email_confirmed_at is not null) then raise exception 'account_unverified'; end if;
  else
    perform editorlm_private.active_account(account);
  end if;
  binding:=editorlm_private.credit_closure_binding(account);
  if binding='null'::jsonb then
    -- A signed controller may attest an exact Coder-only partial setup before
    -- any machine binding exists. It cannot attest VM/disk deletion here.
    if expected<>0 or not (
      (manifest->'workspace_id'='null'::jsonb and manifest->'resources'='[]'::jsonb)
      or (jsonb_typeof(manifest->'workspace_id')='string' and manifest->'resources'=
        jsonb_build_array(jsonb_build_object('id',manifest->>'workspace_id','kind','workspace'))))
      then raise exception 'closure_inventory_mismatch'; end if;
  elsif (binding->>'controller_id',binding->>'workspace_id',binding->>'target',(binding->>'revision')::integer)
    is distinct from (controller::text,manifest->>'workspace_id','dedicated-test'::text,expected) then
    raise exception 'closure_inventory_mismatch';
  end if;
  result:=editorlm_private.record_credit_closure_inventory(inventory,account,manifest,intent->>'evidence_sha256',(intent->>'observed_at')::timestamptz);
  return result||jsonb_build_object('account_id',account,'controller_id',controller,
    'workspace_id',manifest->'workspace_id','binding_revision',expected);
end $$;
revoke all on function editorlm_web.record_credit_closure_inventory(text,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.record_credit_closure_inventory(text,text,text) to editorlm_account_web;

create function editorlm_private.queue_closure_subscription(p_account uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
  insert into editorlm_private.closure_subscription_tasks(account_id,environment,subscription_id,initial_revision)
    select s.account_id,s.environment,s.subscription_id,s.lifecycle_revision from editorlm_private.payment_subscriptions s
    where s.account_id=p_account and exists(select 1 from editorlm_private.credit_closure_details where account_id=p_account)
      and (s.state<>'ended' or s.ended_at is null)
    on conflict(environment,subscription_id,account_id) do nothing;
end $$;
create function editorlm_private.queue_late_closure_subscription() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.queue_closure_subscription(new.account_id);
  return new;
end $$;
create trigger closure_subscription_outbox after insert or update on editorlm_private.payment_subscriptions
  for each row execute function editorlm_private.queue_late_closure_subscription();

-- An ordinary cancellation retains paid coverage. Only the owner's recorded
-- account closure permits an earlier end, observed through a fresh provider
-- read begun after that consent. This predicate is not provider verification.
create function editorlm_private.closure_allows_subscription_end(
  p_account uuid,p_environment text,p_subscription text,p_read_begun timestamptz,p_end timestamptz
) returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from public.editorlm_account_closures c
    join editorlm_private.credit_closure_details d on d.account_id=c.account_id
    join public.editorlm_accounts a on a.id=c.account_id
    join editorlm_private.closure_subscription_tasks t on t.account_id=c.account_id
    where c.account_id=p_account and a.status='closing' and c.closed_at is null
      and t.environment=p_environment and t.subscription_id=p_subscription
      and c.warning_version='credit-cloud-closure-v1'
      and p_read_begun>=c.confirmed_at and p_end>=c.confirmed_at)
$$;

create function editorlm_private.credit_closure_status(p_account uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog set timezone='UTC' as $$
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
end $$;

create function public.get_current_editorlm_credit_closure() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare owner uuid; state jsonb; inventory editorlm_private.credit_closure_inventories; balance bigint; reserved bigint;
begin
  select id into owner from public.editorlm_accounts where id=auth.uid() and auth_user_id=auth.uid();
  if owner is null then raise exception 'account_not_found'; end if;
  state:=editorlm_private.credit_closure_status(owner);
  if state is not null then return state; end if;
  select * into inventory from editorlm_private.credit_closure_inventories where account_id=owner
    and expires_at>now() and binding=editorlm_private.credit_closure_binding(owner) order by observed_at desc,id limit 1;
  if not found then raise exception 'closure_inventory_required'; end if;
  select allowance_tokens-used_tokens,reserved_tokens into balance,reserved from public.embedding_entitlements where account_id=owner;
  return jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000','state','confirmation_required',
    'notice_version','credit-cloud-closure-v1','inventory_id',inventory.id,'manifest',inventory.manifest,'manifest_sha256',inventory.manifest_sha256,
    'expires_at',inventory.expires_at,'remaining_credit_units',balance::text,'reserved_credit_units',reserved::text);
end $$;

create function public.request_editorlm_credit_account_closure(p_action_id uuid,p_inventory_id uuid,p_manifest_sha256 text,
  p_scope text,p_reason text,p_confirmed_credit_units text,p_notice_version text,p_confirm_close boolean,p_confirm_delete_documents boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare owner uuid:=auth.uid(); account public.editorlm_accounts; inventory editorlm_private.credit_closure_inventories;
  previous public.editorlm_account_closures; detail editorlm_private.credit_closure_details; units bigint; amount bigint; digest text;
begin
  if (owner is not null and p_action_id is not null and p_inventory_id is not null and p_manifest_sha256 ~ '^[a-f0-9]{64}$'
    and p_scope in ('retain_documents','delete_documents') and p_reason is not null and length(btrim(p_reason)) between 1 and 300
    and p_confirmed_credit_units ~ '^(0|[1-9][0-9]{0,18})$' and p_notice_version='credit-cloud-closure-v1'
    and p_confirm_close and p_confirm_delete_documents=(p_scope='delete_documents')) is not true
    then raise exception 'closure_consent_invalid'; end if;
  begin units:=p_confirmed_credit_units::bigint; exception when numeric_value_out_of_range then raise exception 'closure_consent_invalid'; end;
  digest:=encode(sha256(convert_to(jsonb_build_array(p_inventory_id,p_manifest_sha256,p_scope,btrim(p_reason),units,p_notice_version)::text,'UTF8')),'hex');
  perform 1 from public.embedding_service_config where singleton for share;
  select * into account from public.editorlm_accounts where id=owner and auth_user_id=owner for update;
  if not found then raise exception 'account_not_found'; end if;
  perform editorlm_private.record_authenticated_request();
  perform 1 from public.embedding_entitlements where account_id=owner for update;
  select * into previous from public.editorlm_account_closures where account_id=owner for update;
  if found then
    select * into detail from editorlm_private.credit_closure_details where account_id=owner;
    if not found or previous.action_id<>p_action_id or detail.request_sha256<>digest then raise exception 'action_conflict'; end if;
    return editorlm_private.credit_closure_status(owner);
  end if;
  if account.status<>'active' then raise exception 'account_inactive'; end if;
  if not exists(select 1 from auth.users where id=owner and email_confirmed_at is not null) then raise exception 'account_unverified'; end if;
  if exists(select 1 from public.editorlm_admins where account_id=owner and enabled)
    then raise exception 'administrator_closure_coordination_required'; end if;
  if exists(select 1 from public.editorlm_plan_assignments a join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=owner and a.revoked_at is null and v.kind='company') then raise exception 'company_closure_coordination_required'; end if;
  select * into inventory from editorlm_private.credit_closure_inventories where id=p_inventory_id and account_id=owner;
  if not found or inventory.expires_at<=clock_timestamp() or inventory.manifest_sha256<>p_manifest_sha256
    or inventory.binding<>editorlm_private.credit_closure_binding(owner) then raise exception 'closure_inventory_changed'; end if;
  select allowance_tokens-used_tokens into amount from public.embedding_entitlements where account_id=owner;
  if amount is distinct from units then raise exception 'closure_balance_changed'; end if;
  if p_scope='delete_documents' and exists(select 1 from public.editorlm_legal_holds where account_id=owner and released_at is null)
    then raise exception 'closure_legal_hold'; end if;
  insert into public.editorlm_account_closures(account_id,action_id,warning_version,confirmed_balance,confirmed_at)
    values(owner,p_action_id,p_notice_version,amount,clock_timestamp());
  insert into editorlm_private.credit_closure_details values(owner,p_inventory_id,p_scope,btrim(p_reason),digest);
  update public.editorlm_accounts set status='closing',updated_at=clock_timestamp() where id=owner;
  -- Prepared means no provider send was permitted. Unknown/dispatched checkouts
  -- remain as reconciliation blockers and retain their immutable identities.
  update editorlm_private.purchase_intents set state='cancelled' where account_id=owner and state='prepared';
  perform editorlm_private.queue_closure_subscription(owner);
  insert into public.editorlm_incidents(operation_key,account_id,code)
    values('credit-closure:'||p_action_id::text,owner,'account_closure_pending');
  return editorlm_private.credit_closure_status(owner);
end $$;

-- Normalized trusted-controller receipt; no runtime writer is authorized yet.
-- A digest or a syntactically valid manifest is not proof of Azure ownership.
create function editorlm_private.record_credit_closure_resources(p_account uuid,p_action uuid,p_inventory uuid,p_controller uuid,
  p_manifest_sha256 text,p_results jsonb,p_observed_at timestamptz,p_evidence_sha256 text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare closure public.editorlm_account_closures; detail editorlm_private.credit_closure_details;
  inventory editorlm_private.credit_closure_inventories; previous editorlm_private.credit_closure_resources;
  digest text; result jsonb; keys text[]; status jsonb;
begin
  if (p_account is not null and p_action is not null and p_inventory is not null and p_controller is not null
    and p_manifest_sha256 ~ '^[a-f0-9]{64}$' and p_evidence_sha256 ~ '^[a-f0-9]{64}$'
    and p_observed_at is not null and isfinite(p_observed_at) and jsonb_typeof(p_results)='array') is not true
    then raise exception 'closure_resource_receipt_invalid'; end if;
  if jsonb_array_length(p_results)>32 or octet_length(p_results::text)>32768 then raise exception 'closure_resource_receipt_invalid'; end if;
  digest:=encode(sha256(convert_to(jsonb_build_array(p_account,p_action,p_inventory,p_controller,p_manifest_sha256,p_results,
    to_char(p_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),p_evidence_sha256)::text,'UTF8')),'hex');
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  select * into previous from editorlm_private.credit_closure_resources where account_id=p_account;
  if found then
    if previous.request_sha256<>digest then raise exception 'closure_resource_receipt_conflict'; end if;
    return jsonb_build_object('recorded',true,'action_id',previous.action_id,'inventory_id',previous.inventory_id);
  end if;
  select * into closure from public.editorlm_account_closures where account_id=p_account;
  if not found or closure.action_id<>p_action or closure.closed_at is not null
    or not exists(select 1 from public.editorlm_accounts a where a.id=p_account and a.status='closing') then raise exception 'closure_not_pending'; end if;
  select * into detail from editorlm_private.credit_closure_details where account_id=p_account;
  select * into inventory from editorlm_private.credit_closure_inventories where account_id=p_account and id=p_inventory;
  if not found or detail.inventory_id is distinct from p_inventory or inventory.manifest_sha256<>p_manifest_sha256
    or inventory.manifest->>'controller_id'<>p_controller::text or inventory.binding<>editorlm_private.credit_closure_binding(p_account)
    then raise exception 'closure_inventory_changed'; end if;
  if p_observed_at<closure.confirmed_at or p_observed_at>clock_timestamp() then raise exception 'closure_resource_receipt_invalid'; end if;
  status:=editorlm_private.credit_closure_status(p_account);
  if status->'blockers' ? 'unsettled_work' then raise exception 'closure_unsettled_work'; end if;
  if status->'blockers' ? 'legal_hold' then raise exception 'closure_legal_hold'; end if;
  if jsonb_array_length(p_results)<>jsonb_array_length(inventory.manifest->'resources') then raise exception 'closure_resource_receipt_invalid'; end if;
  for result in select value from jsonb_array_elements(p_results) loop
    if jsonb_typeof(result)<>'object' then raise exception 'closure_resource_receipt_invalid'; end if;
    select array_agg(k order by k) into keys from jsonb_object_keys(result) k;
    if keys is distinct from array['id','kind','state']
      or not exists(select 1 from jsonb_array_elements(inventory.manifest->'resources') r where r=result-'state')
      or (result->>'state'=case when detail.scope='retain_documents' and result->>'kind'='documents_disk'
        then 'preserved' else 'deleted' end) is not true
      then raise exception 'closure_resource_receipt_invalid'; end if;
  end loop;
  if (select count(distinct lower(value->>'id')) from jsonb_array_elements(p_results))<>jsonb_array_length(p_results)
    then raise exception 'closure_resource_receipt_invalid'; end if;
  insert into editorlm_private.credit_closure_resources values(p_account,p_action,p_inventory,p_controller,p_observed_at,p_results,p_evidence_sha256,digest);
  return jsonb_build_object('recorded',true,'action_id',p_action,'inventory_id',p_inventory);
end $$;

-- A late payment retains financial records without reopening a closed account.
-- Every later financial write to ever_paid advances the seven-year minimum;
-- repeated evidence recovery that performs no write does not change it.
create function editorlm_private.preserve_paid_closure_retention() returns trigger
language plpgsql set search_path=pg_catalog set timezone='UTC' as $$
begin
  if new.status='deleted' and new.ever_paid then
    new.retention_until:=greatest(new.retention_until,new.deleted_at+interval '7 years',clock_timestamp()+interval '7 years');
  end if;
  return new;
end $$;
create trigger credit_paid_closure_retention before update of ever_paid,deleted_at on public.editorlm_accounts
  for each row execute function editorlm_private.preserve_paid_closure_retention();

create function editorlm_private.finalize_credit_account_closure(p_account uuid,p_action uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog set timezone='UTC' as $$
declare account public.editorlm_accounts; closure public.editorlm_account_closures; entitlement public.embedding_entitlements;
  status jsonb; amount bigint; entry bigint; completed_at timestamptz; retention timestamptz;
begin
  if p_account is null or p_action is null then raise exception 'closure_action_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  select * into account from public.editorlm_accounts where id=p_account for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into entitlement from public.embedding_entitlements where account_id=p_account for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  select * into closure from public.editorlm_account_closures where account_id=p_account for update;
  if not found or closure.action_id<>p_action then raise exception 'closure_action_invalid'; end if;
  status:=editorlm_private.credit_closure_status(p_account);
  if closure.closed_at is not null then return status; end if;
  if account.status<>'closing' then raise exception 'closure_not_pending'; end if;
  if jsonb_array_length(status->'blockers')>0 then return status; end if;
  perform editorlm_private.assert_credit_funding(p_account);
  amount:=entitlement.allowance_tokens-entitlement.used_tokens;
  if amount>0 then
    entry:=editorlm_private.post_credit(p_account,'adjustment',-amount,'account-closure:'||p_account::text,'Confirmed account closure');
  end if;
  perform editorlm_private.assert_credit_funding(p_account);
  completed_at:=clock_timestamp();
  update public.editorlm_accounts set status='deleted',deleted_at=completed_at,updated_at=completed_at,
    retention_until=greatest(retention_until,completed_at+case when ever_paid then interval '7 years' else interval '1 year' end)
    where id=p_account returning retention_until into retention;
  update public.editorlm_account_closures set cancelled_tokens=amount,closed_at=completed_at where account_id=p_account;
  update public.skill_entitlements set enabled=false where account_id=p_account;
  update editorlm_private.machine_billing_bindings set enabled=false,revision=revision+1 where account_id=p_account and enabled;
  update public.editorlm_incidents set resolved_at=completed_at where operation_key='credit-closure:'||p_action::text and resolved_at is null;
  insert into editorlm_private.credit_closure_results values(p_account,p_action,amount,entry,completed_at,retention);
  return editorlm_private.credit_closure_status(p_account);
end $$;

-- The historical free-account purge does not know these immutable receipts.
-- Keep its preview truthful until the credit-specific retention executor is
-- implemented; do not let it partially remove a new closure's audit records.
alter function editorlm_private.account_retention_preview(uuid) rename to historical_account_retention_preview;
create function editorlm_private.account_retention_preview(p_account uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  result:=editorlm_private.historical_account_retention_preview(p_account);
  if exists(select 1 from editorlm_private.credit_closure_details where account_id=p_account) then
    result:=result||jsonb_build_object('eligible',false,'blockers',(result->'blockers')||jsonb_build_array('credit_retention_executor_required'));
  end if;
  return result;
end $$;

revoke all on function editorlm_private.credit_closure_binding(uuid),editorlm_private.record_credit_closure_inventory(uuid,uuid,jsonb,text,timestamptz),
  editorlm_private.record_credit_closure_resources(uuid,uuid,uuid,uuid,text,jsonb,timestamptz,text),
  editorlm_private.finalize_credit_account_closure(uuid,uuid),editorlm_private.preserve_paid_closure_retention(),
  editorlm_private.account_retention_preview(uuid),
  editorlm_private.closure_allows_subscription_end(uuid,text,text,timestamptz,timestamptz),
  editorlm_private.queue_closure_subscription(uuid),editorlm_private.queue_late_closure_subscription(),editorlm_private.credit_closure_status(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.get_current_editorlm_credit_closure(),
  public.request_editorlm_credit_account_closure(uuid,uuid,text,text,text,text,text,boolean,boolean)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_current_editorlm_credit_closure(),
  public.request_editorlm_credit_account_closure(uuid,uuid,text,text,text,text,text,boolean,boolean) to authenticated;
