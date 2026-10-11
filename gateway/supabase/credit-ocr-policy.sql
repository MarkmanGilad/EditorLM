-- Fresh-install, metadata-only OCR admission and delivery attestation.
-- Only the bounded editorlm_web metadata wrapper is granted to the account
-- role. Private policy configuration and accounting primitives remain revoked.
do $$ begin
  if not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    or exists(select 1 from public.editorlm_accounts) then raise exception 'ocr_credit_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.ocr_consent_scopes (
  terms_version text not null,
  privacy_version text not null,
  region text not null check(region ~ '^[a-z][a-z0-9-]{0,63}$'),
  primary key(terms_version,privacy_version)
);
create table editorlm_private.ocr_service_policy_versions (
  service_id uuid not null,
  revision integer not null check(revision>0),
  deployment_id text not null,
  resource text not null check(resource ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  terms_version text not null,
  privacy_version text not null,
  enabled boolean not null,
  primary key(service_id,revision),
  foreign key(terms_version,privacy_version) references editorlm_private.ocr_consent_scopes(terms_version,privacy_version)
);
create table editorlm_private.ocr_service_policies (
  service_id uuid primary key,
  revision integer not null,
  foreign key(service_id,revision) references editorlm_private.ocr_service_policy_versions(service_id,revision)
);
alter table editorlm_private.ocr_credit_jobs
  add column service_id uuid,
  add column policy_revision integer,
  add column consent_action_id uuid,
  add column consent_source text check(consent_source in ('trial_activation','trial_transfer')),
  add foreign key(service_id,policy_revision) references editorlm_private.ocr_service_policy_versions(service_id,revision),
  add check((service_id is null and policy_revision is null and consent_action_id is null and consent_source is null)
    or (service_id is not null and policy_revision is not null and consent_action_id is not null and consent_source is not null));
create table editorlm_private.ocr_dispatch_attempts (
  attempt_id uuid primary key,
  job_id uuid not null references editorlm_private.ocr_credit_jobs(id) on delete restrict,
  state text not null check(state in ('permitted','uncertain','rejected')),
  rejection_sha256 text check(rejection_sha256 ~ '^[a-f0-9]{64}$'),
  provider_status integer,
  created_at timestamptz not null default now(),
  rejected_at timestamptz,
  unique(job_id,attempt_id),
  check((state='rejected' and rejection_sha256 is not null and provider_status is not null and provider_status=429 and rejected_at is not null)
    or (state<>'rejected' and rejection_sha256 is null and provider_status is null and rejected_at is null))
);
alter table editorlm_private.ocr_credit_jobs add column active_attempt_id uuid,
  add foreign key(id,active_attempt_id) references editorlm_private.ocr_dispatch_attempts(job_id,attempt_id);
revoke all on editorlm_private.ocr_dispatch_attempts from public,anon,authenticated,service_role,editorlm_account_web;

create table editorlm_private.ocr_delivery_receipts (
  job_id uuid primary key references editorlm_private.ocr_credit_jobs(id) on delete restrict,
  pages integer not null check(pages between 1 and 16),
  result_sha256 text not null check(result_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default now()
);
revoke all on editorlm_private.ocr_consent_scopes,editorlm_private.ocr_service_policy_versions,
  editorlm_private.ocr_service_policies,editorlm_private.ocr_delivery_receipts
  from public,anon,authenticated,service_role,editorlm_account_web;

-- The account HTTP boundary authenticates the service and supplies its identity
-- and deployment. Only this reviewed, bounded wrapper is granted to its DB role.
-- No policy configuration, document content or arbitrary SQL is accepted.
create function editorlm_web.ocr_credit_operation(p_service uuid,p_deployment text,p_action text,p_request jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare required text[]; account uuid; job_id uuid; receipt jsonb; job editorlm_private.ocr_credit_jobs%rowtype;
begin
  required:=case p_action
    when 'admit' then array['account_id']
    when 'upload' then array['account_id','id']
    when 'reserve' then array['account_id','id','payload_sha256','pages','locale']
    when 'dispatch' then array['account_id','id','attempt_id','uncertain']
    when 'reject' then array['account_id','id','attempt_id','provider_status','rejection_sha256']
    when 'delivery' then array['account_id','id','result_sha256','pages']
    when 'capture' then array['account_id','id','result_sha256']
    when 'release' then array['account_id','id','outcome','receipt_sha256']
    when 'receipt' then array['account_id','id']
  end;
  if required is null or p_service is null or p_deployment is null
    or p_request is null or jsonb_typeof(p_request)<>'object' then raise exception 'ocr_request_invalid'; end if;
  if not p_request ?& required or p_request-required<>'{}'::jsonb then raise exception 'ocr_request_invalid'; end if;
  if jsonb_typeof(p_request->'account_id') is distinct from 'string'
    or p_request->>'account_id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    then raise exception 'ocr_request_invalid'; end if;
  account:=(p_request->>'account_id')::uuid;
  if p_action<>'admit' then
    if jsonb_typeof(p_request->'id') is distinct from 'string'
      or p_request->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      then raise exception 'ocr_request_invalid'; end if;
    job_id:=(p_request->>'id')::uuid;
  end if;
  if p_action in ('reserve','delivery') and (jsonb_typeof(p_request->'pages') is distinct from 'number'
    or p_request->>'pages' !~ '^([1-9]|1[0-6])$') then raise exception 'ocr_request_invalid'; end if;
  if p_action in ('dispatch','reject') and (jsonb_typeof(p_request->'attempt_id') is distinct from 'string'
    or p_request->>'attempt_id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')
    then raise exception 'ocr_request_invalid'; end if;
  if p_action='reserve' then
    if jsonb_typeof(p_request->'payload_sha256') is distinct from 'string'
      or p_request->>'payload_sha256' !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(p_request->'locale') is distinct from 'string'
      or p_request->>'locale' not in ('auto','en','he','fr','ar','ru','es','de','it','pt','uk','pl','nl','tr','el','hi','ja','ko','zh-Hans','zh-Hant')
      then raise exception 'ocr_request_invalid'; end if;
    receipt:=editorlm_private.reserve_ocr_service_job(p_service,p_deployment,account,job_id,
      p_request->>'payload_sha256',(p_request->>'pages')::integer,p_request->>'locale');
  elsif p_action='admit' then
    receipt:=editorlm_private.admit_ocr_service(p_service,p_deployment,account);
  elsif p_action='upload' then
    receipt:=editorlm_private.admit_ocr_service_upload(p_service,p_deployment,account,job_id);
  elsif p_action='dispatch' then
    if jsonb_typeof(p_request->'uncertain') is distinct from 'boolean' then raise exception 'ocr_request_invalid'; end if;
    receipt:=editorlm_private.claim_ocr_service_attempt(p_service,p_deployment,account,job_id,
      (p_request->>'attempt_id')::uuid,(p_request->>'uncertain')::boolean);
  elsif p_action='reject' then
    if jsonb_typeof(p_request->'provider_status') is distinct from 'number' or p_request->>'provider_status'<>'429'
      or jsonb_typeof(p_request->'rejection_sha256') is distinct from 'string'
      or p_request->>'rejection_sha256' !~ '^[a-f0-9]{64}$' then raise exception 'ocr_request_invalid'; end if;
    receipt:=editorlm_private.reject_ocr_service_attempt(p_service,p_deployment,account,job_id,
      (p_request->>'attempt_id')::uuid,p_request->>'rejection_sha256');
  elsif p_action in ('delivery','capture') then
    if jsonb_typeof(p_request->'result_sha256') is distinct from 'string'
      or p_request->>'result_sha256' !~ '^[a-f0-9]{64}$' then raise exception 'ocr_request_invalid'; end if;
    if p_action='delivery' then
      perform editorlm_private.record_ocr_delivery(p_service,p_deployment,account,job_id,(p_request->>'pages')::integer,p_request->>'result_sha256');
      receipt:=jsonb_build_object('recorded',true,'pages',p_request->'pages','result_sha256',p_request->>'result_sha256');
    else receipt:=editorlm_private.capture_ocr_service_job(p_service,p_deployment,account,job_id,p_request->>'result_sha256'); end if;
  elsif p_action='release' then
    if jsonb_typeof(p_request->'outcome') is distinct from 'string'
      or p_request->>'outcome' not in ('not_submitted','provider_failed','reconciled_failure')
      or (p_request->>'outcome'='not_submitted' and p_request->'receipt_sha256'<>'null'::jsonb)
      or (p_request->>'outcome'<>'not_submitted' and (jsonb_typeof(p_request->'receipt_sha256') is distinct from 'string'
        or p_request->>'receipt_sha256' !~ '^[a-f0-9]{64}$')) then raise exception 'ocr_request_invalid'; end if;
    receipt:=editorlm_private.release_ocr_service_job(p_service,p_deployment,account,job_id,p_request->>'outcome',p_request->>'receipt_sha256');
  elsif p_action='receipt' then
    job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,account,job_id);
    receipt:=editorlm_private.ocr_credit_receipt(job_id);
  end if;
  return jsonb_build_object('schema_version',1,'service_id',p_service,'deployment_id',p_deployment,
    'action',p_action,'account_id',account,'id',job_id,'receipt',receipt);
end;
$$;
revoke all on function editorlm_web.ocr_credit_operation(uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function editorlm_web.ocr_credit_operation(uuid,text,text,jsonb) to editorlm_account_web;

create function editorlm_private.guard_ocr_policy() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'ocr_policy_immutable'; end;
$$;
create trigger ocr_scope_immutable before update or delete on editorlm_private.ocr_consent_scopes
  for each row execute function editorlm_private.guard_ocr_policy();
create trigger ocr_scope_no_truncate before truncate on editorlm_private.ocr_consent_scopes
  for each statement execute function editorlm_private.guard_ocr_policy();
create trigger ocr_policy_immutable before update or delete on editorlm_private.ocr_service_policy_versions
  for each row execute function editorlm_private.guard_ocr_policy();
create trigger ocr_policy_no_truncate before truncate on editorlm_private.ocr_service_policy_versions
  for each statement execute function editorlm_private.guard_ocr_policy();
create trigger ocr_receipt_immutable before update or delete on editorlm_private.ocr_delivery_receipts
  for each row execute function editorlm_private.guard_ocr_policy();
create trigger ocr_receipt_no_truncate before truncate on editorlm_private.ocr_delivery_receipts
  for each statement execute function editorlm_private.guard_ocr_policy();

create function editorlm_private.configure_ocr_service(
  p_service uuid,p_revision integer,p_deployment text,p_resource text,p_terms text,p_privacy text,p_region text,p_enabled boolean
) returns void language plpgsql set search_path='' as $$
declare previous editorlm_private.ocr_service_policy_versions%rowtype; current_revision integer; region text;
begin
  if p_service is null or p_revision is null or p_revision<1 or p_deployment is null
    or p_deployment !~ '^credits-new-azure:[a-z]{20}:https://[a-z0-9-]+[.]editorlm[.]com$'
    or p_deployment ~ ':(https://(app|skills|www|cloud|workspaces|test-cloud|test-workspaces)[.]editorlm[.]com)$'
    or p_deployment ~ '^credits-new-azure:kggaqypblwbpttlovtns:'
    or p_resource is null or p_resource !~ '^[a-z0-9][a-z0-9._-]{0,79}$'
    or p_region is null or p_region !~ '^[a-z][a-z0-9-]{0,63}$' or p_enabled is null
    then raise exception 'ocr_policy_invalid'; end if;
  perform editorlm_private.require_credit_trial_terms(p_terms,p_privacy);
  if p_terms<>btrim(p_terms) or p_privacy<>btrim(p_privacy) then raise exception 'ocr_policy_invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ocr-policy:'||p_service::text,0));
  select revision into current_revision from editorlm_private.ocr_service_policies where service_id=p_service for update;
  select * into previous from editorlm_private.ocr_service_policy_versions where service_id=p_service and revision=p_revision;
  if found then
    select s.region into region from editorlm_private.ocr_consent_scopes s
      where s.terms_version=previous.terms_version and s.privacy_version=previous.privacy_version;
    if (previous.deployment_id,previous.resource,previous.terms_version,previous.privacy_version,region,previous.enabled)
      is distinct from (p_deployment,p_resource,p_terms,p_privacy,p_region,p_enabled) then raise exception 'ocr_policy_conflict'; end if;
    return; -- Exact replay cannot move the current pointer back to an old policy.
  end if;
  if p_revision<>coalesce(current_revision,0)+1 then raise exception 'ocr_policy_conflict'; end if;
  if exists(select 1 from editorlm_private.ocr_service_policy_versions where service_id=p_service and deployment_id<>p_deployment)
    then raise exception 'ocr_policy_conflict'; end if;
  insert into editorlm_private.ocr_consent_scopes values(p_terms,p_privacy,p_region) on conflict do nothing;
  select s.region into region from editorlm_private.ocr_consent_scopes s where s.terms_version=p_terms and s.privacy_version=p_privacy;
  if region<>p_region then raise exception 'ocr_consent_scope_conflict'; end if;
  insert into editorlm_private.ocr_service_policy_versions values(p_service,p_revision,p_deployment,p_resource,p_terms,p_privacy,p_enabled);
  insert into editorlm_private.ocr_service_policies values(p_service,p_revision)
    on conflict(service_id) do update set revision=excluded.revision;
end;
$$;

create function editorlm_private.admit_ocr_service(p_service uuid,p_deployment text,p_account uuid,p_funded_job uuid default null)
returns jsonb language plpgsql set search_path='' as $$
declare policy record; consent record; available bigint; paused boolean;
begin
  if p_service is null or p_account is null or p_deployment is null then raise exception 'ocr_service_not_allowed'; end if;
  perform editorlm_private.active_account(p_account);
  select v.*,s.region into policy from editorlm_private.ocr_service_policies c
    join editorlm_private.ocr_service_policy_versions v using(service_id,revision)
    join editorlm_private.ocr_consent_scopes s using(terms_version,privacy_version)
    where c.service_id=p_service for share of c;
  if not found or policy.deployment_id<>p_deployment or not policy.enabled then raise exception 'ocr_service_not_allowed'; end if;
  if not editorlm_private.plan_access_allowed(p_account) then raise exception 'entitlement_required'; end if;
  select provider_paused into paused from public.embedding_service_config where singleton for share;
  if paused is distinct from false then raise exception 'ocr_service_unavailable'; end if;
  -- Use the latest actual server-recorded agreement, never caller-supplied
  -- consent=true, project settings, or a gift/administrator plan assignment.
  select * into consent from (
    select a.action_id,a.terms_version,a.privacy_version,a.accepted_at,a.activated_at recorded_at,'trial_activation'::text source
      from public.editorlm_trial_activations a where a.account_id=p_account
    union all
    select t.action_id,t.request->>5,t.request->>6,t.accepted_at,t.applied_at,'trial_transfer'::text
      from editorlm_private.trial_transfers t where t.account_id=p_account
        and jsonb_typeof(t.request)='array' and jsonb_array_length(t.request)=8
  ) receipts order by recorded_at desc,accepted_at desc,action_id desc limit 1;
  if not found or consent.terms_version is distinct from policy.terms_version
    or consent.privacy_version is distinct from policy.privacy_version or not isfinite(consent.accepted_at)
    or consent.accepted_at>now() then raise exception 'ocr_consent_required'; end if;
  perform editorlm_private.expire_free_allocations(p_account);
  select allowance_tokens-used_tokens-reserved_tokens into available from public.embedding_entitlements where account_id=p_account for update;
  if p_funded_job is not null then
    -- Existing dispatch spends its own prior reservation; a zero remaining
    -- balance must not reject that already funded job or admit a different one.
    if not exists(select 1 from editorlm_private.ocr_credit_jobs where id=p_funded_job and account_id=p_account
      and service_id=p_service and state='reserved') then raise exception 'ocr_service_not_allowed'; end if;
    available:=available+(select reserved_units from editorlm_private.ocr_credit_jobs where id=p_funded_job);
  end if;
  if available is null or available<=0 then raise exception 'allowance_exhausted'; end if;
  perform editorlm_private.active_credit_rate('ocr',policy.resource);
  return jsonb_build_object('service_id',p_service,'deployment_id',p_deployment,'policy_revision',policy.revision,
    'resource',policy.resource,'region',policy.region,'consent_action_id',consent.action_id,'consent_source',consent.source,
    'consent_version','ocr-policy:'||p_service::text||':'||policy.revision::text);
end;
$$;

create function editorlm_private.owned_ocr_service_job(p_service uuid,p_deployment text,p_account uuid,p_id uuid)
returns editorlm_private.ocr_credit_jobs language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype;
begin
  select j.* into job from editorlm_private.ocr_credit_jobs j
    join editorlm_private.ocr_service_policy_versions v on v.service_id=j.service_id and v.revision=j.policy_revision
    where j.id=p_id and j.account_id=p_account and j.service_id=p_service and v.deployment_id=p_deployment;
  if not found then raise exception 'ocr_service_not_allowed'; end if;
  return job;
end;
$$;

create function editorlm_private.admit_ocr_service_upload(p_service uuid,p_deployment text,p_account uuid,p_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype; admission jsonb;
begin
  if p_id is null then raise exception 'ocr_service_not_allowed'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  if not exists(select 1 from editorlm_private.ocr_credit_jobs where id=p_id) then
    return editorlm_private.admit_ocr_service(p_service,p_deployment,p_account);
  end if;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  if job.state<>'reserved' then raise exception 'ocr_service_not_allowed'; end if;
  admission:=editorlm_private.admit_ocr_service(p_service,p_deployment,p_account,p_id);
  if job.policy_revision<>(admission->>'policy_revision')::integer
    or job.consent_action_id<>(admission->>'consent_action_id')::uuid then raise exception 'ocr_consent_changed'; end if;
  if exists(select 1 from editorlm_private.ocr_credit_allocations f
    join public.editorlm_free_allocations a on a.id=f.allocation_id and a.account_id=f.account_id
    where f.reservation_id=p_id and (a.expires_at<=now() or f.charged_units is not null))
    or not editorlm_private.paid_funding_allowed(p_account,'ocr',p_id,p_id)
    then raise exception 'allowance_exhausted'; end if;
  return admission;
end;
$$;

create function editorlm_private.reserve_ocr_service_job(
  p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_sha256 text,p_pages integer,p_locale text
) returns jsonb language plpgsql set search_path='' as $$
declare admission jsonb; receipt jsonb; job editorlm_private.ocr_credit_jobs%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account for update;
  if exists(select 1 from editorlm_private.ocr_credit_jobs where id=p_id) then
    job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
    return editorlm_private.reserve_ocr_credit(p_id,p_account,p_sha256,p_pages,job.resource,job.consent_version,job.region,p_locale);
  end if;
  admission:=editorlm_private.admit_ocr_service(p_service,p_deployment,p_account);
  receipt:=editorlm_private.reserve_ocr_credit(p_id,p_account,p_sha256,p_pages,admission->>'resource',admission->>'consent_version',admission->>'region',p_locale);
  if receipt ? 'error' then return receipt; end if;
  update editorlm_private.ocr_credit_jobs set service_id=p_service,policy_revision=(admission->>'policy_revision')::integer,
    consent_action_id=(admission->>'consent_action_id')::uuid,consent_source=admission->>'consent_source' where id=p_id;
  return receipt;
end;
$$;

create function editorlm_private.dispatch_ocr_service_job(p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_uncertain boolean default false)
returns jsonb language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype; admission jsonb;
begin
  if p_uncertain is null then raise exception 'ocr_dispatch_conflict'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  if job.state='reserved' and not p_uncertain then
    admission:=editorlm_private.admit_ocr_service(p_service,p_deployment,p_account,p_id);
    if job.policy_revision<>(admission->>'policy_revision')::integer
      or job.consent_action_id<>(admission->>'consent_action_id')::uuid then raise exception 'ocr_consent_changed'; end if;
  end if;
  return editorlm_private.dispatch_ocr_credit(p_account,p_id,p_uncertain);
end;
$$;

create function editorlm_private.record_ocr_delivery(p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_pages integer,p_sha256 text)
returns void language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype; receipt editorlm_private.ocr_delivery_receipts%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account for update;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  if p_pages is null or p_pages not between 1 and job.pages or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
    or job.state not in ('dispatched','uncertain','settled') then raise exception 'ocr_delivery_invalid'; end if;
  select * into receipt from editorlm_private.ocr_delivery_receipts where job_id=p_id;
  if found then
    if (receipt.pages,receipt.result_sha256) is distinct from (p_pages,p_sha256) then raise exception 'ocr_delivery_conflict'; end if;
    return;
  end if;
  insert into editorlm_private.ocr_delivery_receipts(job_id,pages,result_sha256) values(p_id,p_pages,p_sha256);
end;
$$;

create function editorlm_private.release_ocr_service_job(
  p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_outcome text,p_sha256 text default null
) returns jsonb language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account for update;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  if p_outcome is null or p_outcome not in ('not_submitted','provider_failed','reconciled_failure')
    then raise exception 'invalid_ocr_settlement'; end if;
  -- A transient error after a delivered result is not evidence of failed work.
  -- Preserve its funding for the workspace's durable acknowledgement.
  if exists(select 1 from editorlm_private.ocr_delivery_receipts where job_id=p_id)
    then raise exception 'ocr_delivery_already_recorded'; end if;
  return editorlm_private.finish_ocr_credit(p_account,p_id,0,p_outcome,p_sha256);
end;
$$;

create function editorlm_private.capture_ocr_service_job(p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_sha256 text)
returns jsonb language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype; receipt editorlm_private.ocr_delivery_receipts%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account for update;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  select * into receipt from editorlm_private.ocr_delivery_receipts where job_id=p_id;
  if not found or receipt.result_sha256 is distinct from p_sha256 then raise exception 'ocr_delivery_required'; end if;
  return editorlm_private.finish_ocr_credit(p_account,p_id,receipt.pages,'delivered',receipt.result_sha256);
end;
$$;

create function editorlm_private.claim_ocr_service_attempt(
  p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_attempt uuid,p_uncertain boolean default false
) returns jsonb language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype; attempt editorlm_private.ocr_dispatch_attempts%rowtype;
  receipt jsonb; permitted boolean:=false;
begin
  if p_attempt is null or p_uncertain is null then raise exception 'ocr_attempt_conflict'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  select * into attempt from editorlm_private.ocr_dispatch_attempts where attempt_id=p_attempt for update;
  if found then
    if attempt.job_id<>p_id then raise exception 'ocr_attempt_conflict'; end if;
    if p_uncertain then
      if job.active_attempt_id is distinct from p_attempt or attempt.state not in ('permitted','uncertain')
        or job.state not in ('dispatched','uncertain') then raise exception 'ocr_attempt_conflict'; end if;
      perform editorlm_private.dispatch_ocr_service_job(p_service,p_deployment,p_account,p_id,true);
      update editorlm_private.ocr_dispatch_attempts set state='uncertain' where attempt_id=p_attempt;
      attempt.state:='uncertain';
    end if;
    -- An old/recovered permit is evidence only. Never grant it a second time.
  else
    if p_uncertain or job.state<>'reserved' then raise exception 'ocr_attempt_conflict'; end if;
    if job.active_attempt_id is not null and not exists(select 1 from editorlm_private.ocr_dispatch_attempts
      where attempt_id=job.active_attempt_id and job_id=p_id and state='rejected') then raise exception 'ocr_attempt_conflict'; end if;
    receipt:=editorlm_private.dispatch_ocr_service_job(p_service,p_deployment,p_account,p_id,false);
    if receipt->>'dispatch_permitted' is distinct from 'true' then raise exception 'ocr_attempt_conflict'; end if;
    insert into editorlm_private.ocr_dispatch_attempts(attempt_id,job_id,state) values(p_attempt,p_id,'permitted');
    update editorlm_private.ocr_credit_jobs set active_attempt_id=p_attempt where id=p_id;
    attempt.state:='permitted';permitted:=true;
  end if;
  return editorlm_private.ocr_credit_receipt(p_id)||jsonb_build_object(
    'attempt_id',p_attempt,'attempt_state',attempt.state,'dispatch_permitted',permitted);
end;
$$;

create function editorlm_private.reject_ocr_service_attempt(
  p_service uuid,p_deployment text,p_account uuid,p_id uuid,p_attempt uuid,p_sha256 text
) returns jsonb language plpgsql set search_path='' as $$
declare job editorlm_private.ocr_credit_jobs%rowtype; attempt editorlm_private.ocr_dispatch_attempts%rowtype;
begin
  if p_attempt is null or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' then raise exception 'ocr_attempt_conflict'; end if;
  perform 1 from public.editorlm_accounts where id=p_account for update;
  job:=editorlm_private.owned_ocr_service_job(p_service,p_deployment,p_account,p_id);
  select * into attempt from editorlm_private.ocr_dispatch_attempts where attempt_id=p_attempt and job_id=p_id for update;
  if not found then raise exception 'ocr_attempt_conflict'; end if;
  if attempt.state='rejected' then
    if attempt.rejection_sha256<>p_sha256 then raise exception 'ocr_attempt_conflict'; end if;
    -- A delayed replay must never reset a newer attempt or settled job.
  else
    if job.active_attempt_id is distinct from p_attempt or attempt.state<>'permitted' or job.state<>'dispatched'
      or exists(select 1 from editorlm_private.ocr_delivery_receipts where job_id=p_id)
      then raise exception 'ocr_attempt_conflict'; end if;
    update editorlm_private.ocr_dispatch_attempts set state='rejected',provider_status=429,
      rejection_sha256=p_sha256,rejected_at=now() where attempt_id=p_attempt;
    -- Preserve the exact original rate, funding sources and reservation amount.
    -- Only the next fresh attempt can consume a new one-use send permit.
    update editorlm_private.ocr_credit_jobs set state='reserved' where id=p_id;
  end if;
  return jsonb_build_object('attempt_id',p_attempt,'rejected',true,'provider_status',429,'rejection_sha256',p_sha256);
end;
$$;

revoke all on function editorlm_private.claim_ocr_service_attempt(uuid,text,uuid,uuid,uuid,boolean),
  editorlm_private.reject_ocr_service_attempt(uuid,text,uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;

revoke all on function editorlm_private.guard_ocr_policy(),
  editorlm_private.configure_ocr_service(uuid,integer,text,text,text,text,text,boolean),
  editorlm_private.admit_ocr_service(uuid,text,uuid,uuid),
  editorlm_private.admit_ocr_service_upload(uuid,text,uuid,uuid),
  editorlm_private.owned_ocr_service_job(uuid,text,uuid,uuid),
  editorlm_private.reserve_ocr_service_job(uuid,text,uuid,uuid,text,integer,text),
  editorlm_private.dispatch_ocr_service_job(uuid,text,uuid,uuid,boolean),
  editorlm_private.record_ocr_delivery(uuid,text,uuid,uuid,integer,text),
  editorlm_private.release_ocr_service_job(uuid,text,uuid,uuid,text,text),
  editorlm_private.capture_ocr_service_job(uuid,text,uuid,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
