-- Standalone, explicit OCR consent for current new-environment accounts.
-- No trial activation, role/plan/credit changes, or synthetic legacy receipts.
create table editorlm_private.ocr_account_consents (
  action_id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  service_id uuid not null,
  policy_revision integer not null,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default now(),
  foreign key(service_id,policy_revision) references editorlm_private.ocr_service_policy_versions(service_id,revision)
);
alter table editorlm_private.ocr_account_consents enable row level security;
revoke all on editorlm_private.ocr_account_consents from public,anon,authenticated,service_role,editorlm_account_web;
create trigger ocr_account_consent_immutable before update or delete on editorlm_private.ocr_account_consents
  for each row execute function editorlm_private.guard_ocr_policy();
create trigger ocr_account_consent_no_truncate before truncate on editorlm_private.ocr_account_consents
  for each statement execute function editorlm_private.guard_ocr_policy();

alter table editorlm_private.ocr_credit_jobs drop constraint ocr_credit_jobs_consent_source_check;
alter table editorlm_private.ocr_credit_jobs add constraint ocr_credit_jobs_consent_source_check
  check(consent_source in ('trial_activation','trial_transfer','account_consent'));

create function editorlm_private.current_ocr_consent(p_account uuid,p_service uuid,p_revision integer)
returns table(action_id uuid,terms_version text,privacy_version text,accepted_at timestamptz,recorded_at timestamptz,source text)
language sql set search_path='' as $$
  select * from (
    select a.action_id,a.terms_version,a.privacy_version,a.accepted_at,a.activated_at,'trial_activation'::text
      from public.editorlm_trial_activations a where a.account_id=p_account
    union all
    select t.action_id,t.request->>5,t.request->>6,t.accepted_at,t.applied_at,'trial_transfer'::text
      from editorlm_private.trial_transfers t where t.account_id=p_account
        and jsonb_typeof(t.request)='array' and jsonb_array_length(t.request)=8
    union all
    select c.action_id,c.terms_version,c.privacy_version,c.accepted_at,c.accepted_at,'account_consent'::text
      from editorlm_private.ocr_account_consents c where c.account_id=p_account
        and c.service_id=p_service and c.policy_revision=p_revision
  ) receipts order by 5 desc,4 desc,1 desc limit 1
$$;
revoke all on function editorlm_private.current_ocr_consent(uuid,uuid,integer)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function public.get_editorlm_ocr_consent(p_service uuid,p_deployment text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid(); policy record; consent record; accepted boolean:=false;
begin
  if not exists(select 1 from public.editorlm_accounts where id=owner_id and auth_user_id=owner_id)
    then raise exception 'authentication_required'; end if;
  perform editorlm_private.active_account(owner_id);
  select v.*,s.region into policy from editorlm_private.ocr_service_policies c
    join editorlm_private.ocr_service_policy_versions v using(service_id,revision)
    join editorlm_private.ocr_consent_scopes s using(terms_version,privacy_version)
    where c.service_id=p_service for share of c;
  if not found or not policy.enabled or policy.deployment_id is distinct from p_deployment
    or p_deployment !~ '^credits-new-azure:[a-z]{20}:https://[a-z0-9-]+[.]editorlm[.]com$'
    or p_deployment ~ '^credits-new-azure:kggaqypblwbpttlovtns:'
    then raise exception 'ocr_service_not_allowed'; end if;
  select * into consent from editorlm_private.current_ocr_consent(owner_id,p_service,policy.revision);
  if found then accepted:=consent.terms_version=policy.terms_version and consent.privacy_version=policy.privacy_version
    and isfinite(consent.accepted_at) and consent.accepted_at<=now(); end if;
  return jsonb_build_object('schema_version',1,'service_id',p_service,'deployment_id',p_deployment,
    'policy_revision',policy.revision,'region',policy.region,'terms_version',policy.terms_version,
    'privacy_version',policy.privacy_version,'accepted',coalesce(accepted,false));
end;
$$;

create function public.accept_editorlm_ocr_consent(p_service uuid,p_deployment text,p_action uuid,
  p_revision integer,p_terms text,p_privacy text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare context jsonb; prior editorlm_private.ocr_account_consents%rowtype; owner_id uuid:=auth.uid();
begin
  context:=public.get_editorlm_ocr_consent(p_service,p_deployment);
  if p_action is null or p_revision is null or p_terms is null or p_privacy is null
    then raise exception 'ocr_consent_invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ocr-account-consent:'||p_action::text,0));
  select * into prior from editorlm_private.ocr_account_consents where action_id=p_action;
  if found then
    if (prior.account_id,prior.service_id,prior.policy_revision,prior.terms_version,prior.privacy_version)
      is distinct from (owner_id,p_service,p_revision,p_terms,p_privacy) then raise exception 'ocr_consent_conflict'; end if;
    return context; -- Lost responses recover the same receipt, never a new agreement.
  end if;
  if (context->>'policy_revision')::integer<>p_revision or context->>'terms_version'<>p_terms
    or context->>'privacy_version'<>p_privacy then raise exception 'ocr_consent_changed'; end if;
  insert into editorlm_private.ocr_account_consents(action_id,account_id,service_id,policy_revision,terms_version,privacy_version)
    values(p_action,owner_id,p_service,p_revision,p_terms,p_privacy);
  return public.get_editorlm_ocr_consent(p_service,p_deployment);
end;
$$;
revoke all on function public.get_editorlm_ocr_consent(uuid,text),
  public.accept_editorlm_ocr_consent(uuid,text,uuid,integer,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_editorlm_ocr_consent(uuid,text),
  public.accept_editorlm_ocr_consent(uuid,text,uuid,integer,text,text) to authenticated;

create or replace function editorlm_private.admit_ocr_service(p_service uuid,p_deployment text,p_account uuid,p_funded_job uuid default null)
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
  select * into consent from editorlm_private.current_ocr_consent(p_account,p_service,policy.revision);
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
