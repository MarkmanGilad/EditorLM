-- Manual, operator-only beta retention. Nothing here is exposed through a
-- browser or worker RPC. Dry-run first; execution names and confirms one account.
-- Paid-account cleanup remains gated on the future payment lifecycle contract.

create function editorlm_private.retention_operator(p_actor_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_actor_id is null or not exists(select 1 from public.editorlm_admins r
    join public.editorlm_accounts a on a.id = r.account_id
    where r.account_id = p_actor_id and r.enabled and a.status = 'active' and a.auth_user_id = a.id
      and exists(select 1 from auth.users u where u.id = a.auth_user_id and u.email_confirmed_at is not null)) then
    raise exception 'retention_operator_required';
  end if;
end;
$$;

create function editorlm_private.set_account_legal_hold(
  p_account_id uuid, p_actor_id uuid, p_action_id uuid, p_reason text,
  p_review_at timestamptz default null, p_release boolean default false
) returns text language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare previous_result text; account_exists boolean;
  action_name text := case when p_release then 'release_legal_hold' else 'set_legal_hold' end;
  bound_result text := jsonb_build_object('release', p_release, 'review_at', p_review_at)::text;
begin
  perform editorlm_private.retention_operator(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('editorlm-manual-retention', 0));
  if p_account_id is null or p_action_id is null or p_release is null
    or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or (p_release and p_review_at is not null)
    or (not p_release and (p_review_at is null or not isfinite(p_review_at))) then
    raise exception 'invalid_legal_hold';
  end if;
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  account_exists := found;
  previous_result := editorlm_private.get_admin_operation_result('legal-hold:' || p_action_id::text, p_actor_id, p_account_id, action_name, p_reason);
  if previous_result is not null then
    if previous_result <> bound_result then raise exception 'action_conflict'; end if;
    return 'applied';
  end if;
  if not account_exists then raise exception 'account_not_found'; end if;
  if p_release then
    update public.editorlm_legal_holds set released_at = now() where account_id = p_account_id and released_at is null;
    if not found then raise exception 'active_legal_hold_not_found'; end if;
  else
    if p_review_at <= now() then raise exception 'legal_hold_review_required'; end if;
    insert into public.editorlm_legal_holds(account_id, reason, actor_id, review_at)
      values(p_account_id, btrim(p_reason), p_actor_id, p_review_at)
      on conflict(account_id) do update set reason = excluded.reason, actor_id = excluded.actor_id,
        review_at = excluded.review_at,
        created_at = case when public.editorlm_legal_holds.released_at is null then public.editorlm_legal_holds.created_at else now() end,
        released_at = null;
  end if;
  insert into public.editorlm_admin_audit(actor_id, target_id, operation_key, action, reason, result)
    values(p_actor_id, p_account_id, 'legal-hold:' || p_action_id::text, action_name, btrim(p_reason), bound_result);
  return 'applied';
end;
$$;

create function editorlm_private.account_retention_preview(p_account_id uuid) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' stable as $$
declare a public.editorlm_accounts%rowtype; e public.embedding_entitlements%rowtype;
  c public.editorlm_account_closures%rowtype; blockers text[] := '{}'; due timestamptz;
begin
  select * into a from public.editorlm_accounts where id = p_account_id;
  if not found then return jsonb_build_object('account_id', p_account_id, 'eligible', false, 'blockers', jsonb_build_array('account_not_found')); end if;
  select * into e from public.embedding_entitlements where account_id = p_account_id;
  if not found then blockers := array_append(blockers, 'account_configuration_invalid'); end if;
  select * into c from public.editorlm_account_closures where account_id = p_account_id;
  if not found or c.closed_at is null or a.status <> 'deleted' then blockers := array_append(blockers, 'account_not_closed'); end if;
  if a.ever_paid or a.billing_customer_id is not null then blockers := array_append(blockers, 'paid_retention_requires_paid_lifecycle'); end if;
  -- Never shorten the one-calendar-year rule because of a damaged due date.
  due := greatest(a.deleted_at + interval '1 year', a.retention_until);
  if a.deleted_at is null or a.retention_until is null or due > now() then blockers := array_append(blockers, 'retention_not_due'); end if;
  if a.auth_user_id is not null or c.auth_cleanup_pending or exists(select 1 from auth.users where id = p_account_id)
    then blockers := array_append(blockers, 'auth_cleanup_pending'); end if;
  if exists(select 1 from public.editorlm_legal_holds where account_id = p_account_id and released_at is null)
    then blockers := array_append(blockers, 'legal_hold'); end if;
  if e.reserved_tokens <> 0 or exists(select 1 from public.embedding_requests where account_id = p_account_id
    and state in ('reserved', 'dispatched', 'reconciliation_pending')) then blockers := array_append(blockers, 'unsettled_work'); end if;
  if exists(select 1 from public.editorlm_incidents where (account_id = p_account_id or trigger_account_id = p_account_id) and resolved_at is null)
    then blockers := array_append(blockers, 'unresolved_incident'); end if;
  if e.allowance_tokens <> e.used_tokens or (select coalesce(sum(delta_tokens), 0) from public.credit_ledger where account_id = p_account_id) <> 0
    then blockers := array_append(blockers, 'closed_balance_not_zero'); end if;
  if exists(select 1 from public.credit_ledger other join public.credit_ledger own on own.id = other.related_entry_id
    where own.account_id = p_account_id and other.account_id <> p_account_id)
    then blockers := array_append(blockers, 'cross_account_ledger_reference'); end if;
  return jsonb_build_object('account_id', p_account_id, 'eligible', cardinality(blockers) = 0, 'blockers', blockers,
    'due_at', due, 'as_of', now(), 'ledger_rows', (select count(*) from public.credit_ledger where account_id = p_account_id),
    'request_rows', (select count(*) from public.embedding_requests where account_id = p_account_id));
end;
$$;

create function editorlm_private.purge_closed_free_account(
  p_account_id uuid, p_actor_id uuid, p_action_id uuid, p_confirmation text, p_reason text, p_execute boolean default false
) returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare report jsonb; previous_result text;
begin
  perform editorlm_private.retention_operator(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('editorlm-manual-retention', 0));
  if p_account_id is null or p_action_id is null or p_execute is null or p_reason is null
    or length(btrim(p_reason)) not between 1 and 300 then raise exception 'invalid_retention_action'; end if;
  if p_execute and p_confirmation is distinct from p_account_id::text then raise exception 'deletion_confirmation_required'; end if;
  -- Legal-hold setters and accounting writers take the same account lock.
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  previous_result := editorlm_private.get_admin_operation_result('retention:' || p_action_id::text, p_actor_id, p_account_id, 'purge_closed_free_account', p_reason);
  if previous_result is not null then return previous_result::jsonb; end if;
  report := editorlm_private.account_retention_preview(p_account_id);
  if not p_execute then return report; end if;
  if not (report->>'eligible')::boolean then raise exception 'retention_not_eligible' using detail = (report->'blockers')::text; end if;
  -- Account is closed, empty, reconciled and detached from Auth. Explicit target
  -- deletes preserve every other account, active ledger and signed catalog row.
  delete from editorlm_web.records where account_id = p_account_id;
  delete from public.editorlm_invites where redeemed_by = p_account_id;
  delete from public.account_capability_entitlements where account_id = p_account_id;
  delete from public.skill_entitlements where account_id = p_account_id;
  delete from public.editorlm_rate_limits where account_id = p_account_id;
  delete from public.editorlm_credit_requests where account_id = p_account_id;
  delete from public.editorlm_legal_holds where account_id = p_account_id;
  delete from public.editorlm_admins where account_id = p_account_id;
  delete from public.embedding_requests where account_id = p_account_id;
  delete from public.credit_ledger where account_id = p_account_id;
  delete from public.editorlm_account_closures where account_id = p_account_id;
  delete from public.embedding_entitlements where account_id = p_account_id;
  delete from public.editorlm_incidents where account_id = p_account_id or trigger_account_id = p_account_id;
  delete from editorlm_private.admin_operation_receipts where target_id = p_account_id;
  delete from public.editorlm_accounts where id = p_account_id;
  report := jsonb_build_object('account_id', p_account_id, 'state', 'purged', 'as_of', now(),
    'ledger_rows', report->'ledger_rows', 'request_rows', report->'request_rows');
  insert into public.editorlm_admin_audit(actor_id, target_id, operation_key, action, reason, result)
    values(p_actor_id, p_account_id, 'retention:' || p_action_id::text, 'purge_closed_free_account', btrim(p_reason), report::text);
  return report;
end;
$$;

-- Bounded operator cleanup, not a scheduler or a public RPC. Annual audit expiry
-- is separate from live-account operation receipts and financial history.
create function editorlm_private.cleanup_expired_operational_records(
  p_actor_id uuid, p_action_id uuid, p_reason text,
  p_execute boolean default false, p_limit integer default 1000
) returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare previous_result text; report jsonb; cutoff timestamptz := now();
  audit_rows bigint; receipt_rows bigint; web_rows bigint; web_rate_rows bigint;
  account_rate_rows bigint; incident_rows bigint;
begin
  perform editorlm_private.retention_operator(p_actor_id);
  if p_action_id is null or p_execute is null or p_limit is null or p_limit not between 1 and 1000
    or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then raise exception 'invalid_retention_action'; end if;
  -- Legal-hold set/release and account purge use this same operator-only lock.
  perform pg_advisory_xact_lock(hashtextextended('editorlm-manual-retention', 0));
  previous_result := editorlm_private.get_admin_operation_result('operational-retention:' || p_action_id::text,
    p_actor_id, null, 'cleanup_expired_operational_records', p_reason);
  if previous_result is not null then
    if (previous_result::jsonb->>'limit_per_category')::integer <> p_limit then raise exception 'action_conflict'; end if;
    return previous_result::jsonb;
  end if;

  if not p_execute then
    select count(*) into audit_rows from (select id from public.editorlm_admin_audit a
      where a.created_at + interval '1 year' <= cutoff and not exists(select 1 from public.editorlm_legal_holds h
        where h.released_at is null and h.account_id in (a.actor_id, a.target_id)) limit p_limit) candidates;
    select count(*) into receipt_rows from (select operation_key from editorlm_private.admin_operation_receipts r
      where r.created_at + interval '1 year' <= cutoff
        and not r.service_lifetime
        and not exists(select 1 from public.editorlm_accounts a where a.id = r.target_id)
        and not exists(select 1 from public.editorlm_admin_audit a join public.editorlm_legal_holds h
          on h.account_id in (a.actor_id, a.target_id) and h.released_at is null where a.operation_key = r.operation_key)
      limit p_limit) candidates;
    select count(*) into web_rows from (select id from editorlm_web.records where expires_at <= cutoff limit p_limit) candidates;
    select count(*) into web_rate_rows from (select id from editorlm_web.rate_limits where expires_at <= cutoff limit p_limit) candidates;
    select count(*) into account_rate_rows from (select account_id from public.editorlm_rate_limits
      where window_started_at + interval '1 minute' <= cutoff limit p_limit) candidates;
    select count(*) into incident_rows from (select operation_key from public.editorlm_incidents i
      where i.resolved_at + interval '1 year' <= cutoff and not exists(select 1 from public.editorlm_legal_holds h
        where h.released_at is null and h.account_id in (i.account_id, i.trigger_account_id)) limit p_limit) candidates;
  else
    with candidates as (select id from public.editorlm_admin_audit a
      where a.created_at + interval '1 year' <= cutoff and not exists(select 1 from public.editorlm_legal_holds h
        where h.released_at is null and h.account_id in (a.actor_id, a.target_id))
      order by a.created_at, a.id limit p_limit for update skip locked), removed as (
      delete from public.editorlm_admin_audit a using candidates c where a.id = c.id returning a.id)
      select count(*) into audit_rows from removed;
    with candidates as (select operation_key from editorlm_private.admin_operation_receipts r
      where r.created_at + interval '1 year' <= cutoff
        and not r.service_lifetime
        and not exists(select 1 from public.editorlm_accounts a where a.id = r.target_id)
        and not exists(select 1 from public.editorlm_admin_audit a join public.editorlm_legal_holds h
          on h.account_id in (a.actor_id, a.target_id) and h.released_at is null where a.operation_key = r.operation_key)
      order by r.created_at, r.operation_key limit p_limit for update skip locked), removed as (
      delete from editorlm_private.admin_operation_receipts r using candidates c
        where r.operation_key = c.operation_key returning r.operation_key)
      select count(*) into receipt_rows from removed;
    -- Session secrets are never kept for legal hold. Non-expiring remembered
    -- browser sessions are excluded; the five-minute MFA key has its own row.
    with candidates as (select purpose, id from editorlm_web.records where expires_at <= cutoff
      order by expires_at, purpose, id limit p_limit for update skip locked), removed as (
      delete from editorlm_web.records r using candidates c where r.purpose = c.purpose and r.id = c.id returning r.id)
      select count(*) into web_rows from removed;
    with candidates as (select id from editorlm_web.rate_limits where expires_at <= cutoff
      order by expires_at, id limit p_limit for update skip locked), removed as (
      delete from editorlm_web.rate_limits r using candidates c where r.id = c.id returning r.id)
      select count(*) into web_rate_rows from removed;
    with candidates as (select account_id, channel from public.editorlm_rate_limits
      where window_started_at + interval '1 minute' <= cutoff
      order by window_started_at, account_id, channel limit p_limit for update skip locked), removed as (
      delete from public.editorlm_rate_limits r using candidates c
        where r.account_id = c.account_id and r.channel = c.channel returning r.account_id)
      select count(*) into account_rate_rows from removed;
    with candidates as (select operation_key from public.editorlm_incidents i
      where i.resolved_at + interval '1 year' <= cutoff and not exists(select 1 from public.editorlm_legal_holds h
        where h.released_at is null and h.account_id in (i.account_id, i.trigger_account_id))
      order by i.resolved_at, i.operation_key limit p_limit for update skip locked), removed as (
      delete from public.editorlm_incidents i using candidates c where i.operation_key = c.operation_key returning i.operation_key)
      select count(*) into incident_rows from removed;
  end if;
  report := jsonb_build_object('state', case when p_execute then 'cleaned' else 'dry_run' end,
    'as_of', cutoff, 'limit_per_category', p_limit, 'audit_rows', audit_rows, 'receipt_rows', receipt_rows,
    'web_rows', web_rows, 'web_rate_rows', web_rate_rows, 'account_rate_rows', account_rate_rows, 'incident_rows', incident_rows);
  if p_execute then
    insert into public.editorlm_admin_audit(actor_id, operation_key, action, reason, result)
      values(p_actor_id, 'operational-retention:' || p_action_id::text, 'cleanup_expired_operational_records', btrim(p_reason), report::text);
  end if;
  return report;
end;
$$;

-- This applies only after the explicitly confirmed provider-dashboard cleanup.
-- Removing a legal hold never revives these credentials or the closed account.
create function editorlm_private.clear_closed_account_identity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from editorlm_web.records where account_id = new.account_id;
  delete from public.editorlm_invites where redeemed_by = new.account_id;
  return new;
end;
$$;
create trigger on_editorlm_auth_cleanup after update of auth_cleanup_pending on public.editorlm_account_closures
  for each row when (old.auth_cleanup_pending and not new.auth_cleanup_pending)
  execute function editorlm_private.clear_closed_account_identity();

-- Defaults were locked down in module 1; explicit revocation documents the
-- boundary and also covers inherited/public grants in a deployment audit.
revoke all on all functions in schema editorlm_private from public, anon, authenticated, service_role, editorlm_account_web;
