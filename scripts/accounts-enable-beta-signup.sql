-- Operator-only FIRST activation for the inspected EditorLM project
-- kggaqypblwbpttlovtns. Run the WHOLE script only after separate owner approval.
-- Opens beta signup and its 2M-token grant. No account, role, credit, package,
-- schema, provider setting, payment setting or daily/weekly cap is changed.
-- Refuses existing users and any replay, including after a later kill switch.
-- Pin refreshed for the reviewed offline generator including 2.2.0; never rerun on the live beta.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';
set local search_path = pg_catalog, public;
do $first_beta_activation$
declare settings record; preserved_settings jsonb;
begin
  if current_user <> session_user or current_user not in ('postgres', 'supabase_admin') then
    raise exception 'beta_activation_operator_required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('editorlm-first-beta-activation-v1', 0));
  if not exists(select 1 from editorlm_private.baseline_installation
      where source_sha256 = '36a9841293847c309fd24897f02947a843c83004b5a21a0bc58d3e0a6a402c5c') then
    raise exception 'beta_activation_baseline_mismatch';
  end if;
  if exists(select 1 from editorlm_private.admin_operation_receipts
      where operation_key = 'beta-first-signup:v1') then
    raise exception 'beta_activation_already_recorded_no_change';
  end if;
  -- Serialize with Auth signup/confirmation before checking the empty first-use state.
  lock table auth.users in share row exclusive mode;
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'beta_activation_configuration_missing'; end if;
  if settings.signup_enabled or settings.grants_enabled or settings.checkout_enabled
      or settings.provider_paused or settings.signup_grant_tokens <> 2000000
      or settings.provider_daily_limit_microusd is not null
      or settings.absorbed_weekly_limit_microusd is not null then
    raise exception 'beta_activation_settings_changed';
  end if;
  if exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
      or exists(select 1 from public.editorlm_admins) or exists(select 1 from public.credit_ledger)
      or exists(select 1 from public.editorlm_invites) then
    raise exception 'beta_activation_requires_empty_accounts';
  end if;
  if (select count(*) from public.capability_releases) <> 5
      or (select count(*) from public.capability_releases where version = '1.4.0'
        and status = 'published' and revoked_at is null and capability_id in
        ('editorlm.core', 'medical.il-disability', 'ocr.fra', 'provider.claude-code', 'provider.codex')) <> 5 then
    raise exception 'beta_activation_publications_changed';
  end if;
  preserved_settings := to_jsonb(settings) - array['signup_enabled', 'grants_enabled', 'updated_at'];
  update public.embedding_service_config
    set signup_enabled = true, grants_enabled = true, updated_at = now() where singleton;
  -- Existing audit machinery makes this receipt service-lifetime. No fictitious
  -- administrator is created; the database operator performs the first setup.
  insert into public.editorlm_admin_audit(operation_key, action, reason, result)
    values('beta-first-signup:v1', 'configure_operations',
      'Initial owner-approved free Windows beta activation',
      '{"initialSetup":true,"changes":{"signup_enabled":true,"grants_enabled":true}}');
  if not exists(select 1 from public.embedding_service_config c where singleton
      and signup_enabled and grants_enabled
      and to_jsonb(c) - array['signup_enabled', 'grants_enabled', 'updated_at'] = preserved_settings)
      or not exists(select 1 from editorlm_private.admin_operation_receipts
        where operation_key = 'beta-first-signup:v1' and service_lifetime) then
    raise exception 'beta_activation_postflight_failed';
  end if;
end;
$first_beta_activation$;
commit;
select 'beta_signup_enabled' as status, signup_enabled, grants_enabled,
       signup_grant_tokens, checkout_enabled
from public.embedding_service_config where singleton;
