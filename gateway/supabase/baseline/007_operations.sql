-- Beta operating controls. No scheduler, dashboard, payment processor or outbox.
-- Database enforcement is independent of alert transport availability.

create function editorlm_private.editorlm_spend_exposure()
returns table (daily_microusd numeric, absorbed_weekly_microusd numeric, pending_microusd numeric)
language sql stable set search_path = '' set timezone = 'UTC' as $$
  select coalesce(sum(provider_cost_microusd) filter(where completed_at >= date_trunc('day', now())), 0),
    coalesce(sum(provider_cost_microusd) filter(where completed_at >= now()-interval '7 days' and customer_charged_tokens = 0), 0),
    coalesce(sum(reserved_tokens::numeric * input_microusd_per_million_tokens / 1000000)
      filter(where state in ('dispatched', 'reconciliation_pending')), 0)
  from public.embedding_requests;
$$;

create function editorlm_private.enforce_editorlm_spend_limits(p_candidate_microusd numeric default 0,
  p_account_id uuid default null, p_request_id uuid default null)
returns boolean language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare settings public.embedding_service_config%rowtype; exposure record; reason text; key_prefix text;
begin
  if p_candidate_microusd is null or p_candidate_microusd < 0 then raise exception 'invalid_spend_exposure'; end if;
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  if settings.provider_paused then return false; end if;
  -- The approved beta has neither cap: do not scan history or invent a budget.
  if settings.absorbed_weekly_limit_microusd is null and settings.provider_daily_limit_microusd is null then return true; end if;
  select * into exposure from editorlm_private.editorlm_spend_exposure();
  -- Include all uncertain in-flight cost conservatively, even across UTC days.
  -- The config lock serializes this check with both dispatch and settlement.
  if settings.absorbed_weekly_limit_microusd is not null
    and exposure.absorbed_weekly_microusd + exposure.pending_microusd + p_candidate_microusd >= settings.absorbed_weekly_limit_microusd then
    reason := 'absorbed_cost_backstop'; key_prefix := 'absorbed-backstop:';
  elsif settings.provider_daily_limit_microusd is not null
    and exposure.daily_microusd + exposure.pending_microusd + p_candidate_microusd >= settings.provider_daily_limit_microusd then
    reason := 'provider_daily_spend_limit'; key_prefix := 'daily-spend:';
  else return true;
  end if;
  update public.embedding_service_config set provider_paused = true, pause_reason = reason, updated_at = now() where singleton;
  insert into public.editorlm_incidents(operation_key, code, trigger_account_id, trigger_request_id, metrics)
    values(key_prefix || (now() at time zone 'UTC')::date::text, reason, p_account_id, p_request_id, jsonb_build_object(
      'daily_microusd', exposure.daily_microusd, 'absorbed_weekly_microusd', exposure.absorbed_weekly_microusd,
      'pending_estimated_microusd', exposure.pending_microusd, 'candidate_estimated_microusd', p_candidate_microusd,
      'daily_limit_microusd', settings.provider_daily_limit_microusd, 'absorbed_limit_microusd', settings.absorbed_weekly_limit_microusd))
    on conflict do nothing;
  return false;
end;
$$;

create function editorlm_private.record_editorlm_recovery_thresholds(p_account_id uuid, p_request_id uuid)
returns void language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare item record; limit_basis_points integer; request_day timestamptz;
begin
  select recovery_alert_basis_points into limit_basis_points from public.embedding_service_config where singleton;
  select date_trunc('day', completed_at) into request_day from public.embedding_requests
    where account_id = p_account_id and request_id = p_request_id and state in ('completed', 'anomaly');
  if request_day is null then raise exception 'embedding_not_completed'; end if;
  for item in select account_id,
      coalesce(sum(customer_charged_tokens), 0)::numeric as charged_tokens,
      coalesce(sum(actual_tokens) filter(where recovery_of_request_id is not null and usage_basis = 'measured'), 0)::numeric as measured_recovery,
      coalesce(sum(reserved_tokens) filter(where recovery_of_request_id is not null and usage_basis = 'unknown'), 0)::numeric as estimated_recovery
    from public.embedding_requests where completed_at >= request_day and completed_at < request_day + interval '1 day'
    group by grouping sets ((account_id), ())
  loop
    if item.account_id is not null and item.account_id <> p_account_id then continue; end if;
    if item.measured_recovery + item.estimated_recovery > 0
      and (item.measured_recovery + item.estimated_recovery) * 10000 > item.charged_tokens * limit_basis_points then
      insert into public.editorlm_incidents(operation_key, account_id, code, trigger_account_id, trigger_request_id, metrics)
        values('recovery-ratio:' || p_account_id::text || ':' || p_request_id::text ||
          case when item.account_id is null then ':aggregate' else ':account' end, item.account_id,
          case when item.estimated_recovery > 0 then 'recovery_ratio_estimated' else 'recovery_ratio_high' end,
          p_account_id, p_request_id,
          jsonb_build_object('utc_day', request_day::date, 'charged_tokens', item.charged_tokens,
            'measured_recovery_tokens', item.measured_recovery, 'estimated_recovery_tokens', item.estimated_recovery,
            'limit_basis_points', limit_basis_points)) on conflict do nothing;
    end if;
  end loop;
end;
$$;

-- Explicit first-role assignment by the database operator; never by email or
-- user-editable Auth metadata. Later role-management UI remains deferred.
create function editorlm_private.bootstrap_editorlm_admin(p_account_id uuid, p_action_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = '' as $$
declare previous_result text;
begin
  if p_account_id is null or p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then
    raise exception 'invalid_admin_bootstrap'; end if;
  perform pg_advisory_xact_lock(hashtextextended('editorlm-admin-bootstrap', 0));
  previous_result := editorlm_private.get_admin_operation_result('bootstrap-admin:' || p_action_id::text, null, p_account_id, 'bootstrap_admin', p_reason);
  if previous_result is not null then return previous_result; end if;
  perform 1 from public.editorlm_accounts a where a.id = p_account_id and a.auth_user_id = a.id and a.status = 'active'
    and exists(select 1 from auth.users u where u.id = a.id and u.email_confirmed_at is not null) for update;
  if not found then raise exception 'verified_active_account_required'; end if;
  if exists(select 1 from public.editorlm_admins) then raise exception 'administrator_already_bootstrapped'; end if;
  insert into public.editorlm_admins(account_id) values(p_account_id);
  insert into public.editorlm_admin_audit(target_id, operation_key, action, reason, result)
    values(p_account_id, 'bootstrap-admin:' || p_action_id::text, 'bootstrap_admin', btrim(p_reason), 'assigned');
  return 'assigned';
end;
$$;

create function editorlm_private.configure_editorlm_operations(
  p_actor_id uuid, p_action_id uuid, p_changes jsonb, p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare settings public.embedding_service_config%rowtype; item record; previous_result text; report jsonb;
begin
  perform editorlm_private.retention_operator(p_actor_id);
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or p_changes is null or jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb
    or octet_length(p_changes::text) > 4096 then raise exception 'invalid_operations_configuration'; end if;
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  previous_result := editorlm_private.get_admin_operation_result('configure-ops:' || p_action_id::text, p_actor_id, null, 'configure_operations', p_reason);
  if previous_result is not null then
    if previous_result::jsonb->'changes' <> p_changes then raise exception 'action_conflict'; end if;
    return previous_result::jsonb;
  end if;
  for item in select key, value from jsonb_each(p_changes) loop
    if item.key in ('signup_enabled', 'grants_enabled', 'provider_paused', 'checkout_enabled') then
      if jsonb_typeof(item.value) <> 'boolean' then raise exception 'invalid_operations_configuration'; end if;
      if item.key = 'provider_paused' and item.value = 'false'::jsonb then raise exception 'explicit_provider_resume_required'; end if;
      if item.key = 'checkout_enabled' and item.value = 'true'::jsonb then raise exception 'paid_checkout_not_implemented'; end if;
    elsif item.key in ('absorbed_weekly_limit_microusd', 'provider_daily_limit_microusd', 'recovery_alert_basis_points') then
      if item.key <> 'recovery_alert_basis_points' and item.value = 'null'::jsonb then continue; end if;
      if jsonb_typeof(item.value) <> 'number' or item.value::text !~ '^[1-9][0-9]{0,15}$'
        or (item.value::text)::numeric > 9007199254740991 then raise exception 'invalid_operations_configuration'; end if;
      if item.key = 'recovery_alert_basis_points' and (item.value::text)::numeric > 10000 then raise exception 'invalid_operations_configuration'; end if;
    else raise exception 'invalid_operations_configuration';
    end if;
  end loop;
  update public.embedding_service_config set
    signup_enabled = coalesce((p_changes->>'signup_enabled')::boolean, signup_enabled),
    grants_enabled = coalesce((p_changes->>'grants_enabled')::boolean, grants_enabled),
    provider_paused = coalesce((p_changes->>'provider_paused')::boolean, provider_paused),
    pause_reason = case when p_changes ? 'provider_paused' then 'operator_pause' else pause_reason end,
    -- An unrelated operations change must not close an already enabled checkout.
    -- Enabling paid checkout remains separately gated above until payment readiness.
    checkout_enabled = coalesce((p_changes->>'checkout_enabled')::boolean, checkout_enabled),
    absorbed_weekly_limit_microusd = case when p_changes ? 'absorbed_weekly_limit_microusd' then (p_changes->>'absorbed_weekly_limit_microusd')::bigint else absorbed_weekly_limit_microusd end,
    provider_daily_limit_microusd = case when p_changes ? 'provider_daily_limit_microusd' then (p_changes->>'provider_daily_limit_microusd')::bigint else provider_daily_limit_microusd end,
    recovery_alert_basis_points = coalesce((p_changes->>'recovery_alert_basis_points')::integer, recovery_alert_basis_points),
    updated_at = now() where singleton returning * into settings;
  report := jsonb_build_object('state', 'applied', 'changes', p_changes);
  insert into public.editorlm_admin_audit(actor_id, operation_key, action, reason, result)
    values(p_actor_id, 'configure-ops:' || p_action_id::text, 'configure_operations', btrim(p_reason), report::text);
  return report;
end;
$$;

create function editorlm_private.resume_editorlm_provider(p_actor_id uuid, p_action_id uuid, p_reason text)
returns text language plpgsql security definer set search_path = '' as $$
declare settings public.embedding_service_config%rowtype; exposure record; previous_result text;
begin
  perform editorlm_private.retention_operator(p_actor_id);
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then raise exception 'invalid_operations_configuration'; end if;
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  previous_result := editorlm_private.get_admin_operation_result('resume-provider:' || p_action_id::text, p_actor_id, null, 'resume_provider', p_reason);
  if previous_result is not null then return previous_result; end if;
  select * into exposure from editorlm_private.editorlm_spend_exposure();
  if (settings.provider_daily_limit_microusd is not null and exposure.daily_microusd + exposure.pending_microusd >= settings.provider_daily_limit_microusd)
    or (settings.absorbed_weekly_limit_microusd is not null and exposure.absorbed_weekly_microusd + exposure.pending_microusd >= settings.absorbed_weekly_limit_microusd) then
    raise exception 'spend_limit_still_exceeded'; end if;
  update public.embedding_service_config set provider_paused = false, pause_reason = null, updated_at = now() where singleton;
  insert into public.editorlm_admin_audit(actor_id, operation_key, action, reason, result)
    values(p_actor_id, 'resume-provider:' || p_action_id::text, 'resume_provider', btrim(p_reason), 'resumed');
  return 'resumed';
end;
$$;

revoke all on all functions in schema editorlm_private from public, anon, authenticated, service_role, editorlm_account_web;
