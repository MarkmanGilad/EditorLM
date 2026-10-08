-- User/admin actions share database authorization with their eventual web views.
-- Auth revocation/deletion remains an explicit operator step, never an auth-table write.

create table public.editorlm_credit_requests (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index editorlm_credit_request_one_pending on public.editorlm_credit_requests(account_id) where status = 'pending';
create function editorlm_private.resolve_credit_request_after_grant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.editorlm_credit_requests set status = 'resolved', resolved_at = now()
    where account_id = new.account_id and status = 'pending';
  return new;
end;
$$;
create trigger on_editorlm_manual_credit_grant after insert on public.credit_ledger
  for each row when (new.kind = 'admin_manual_grant') execute function editorlm_private.resolve_credit_request_after_grant();
create table public.editorlm_account_closures (
  account_id uuid primary key references public.editorlm_accounts(id) on delete restrict,
  action_id uuid not null unique,
  warning_version text not null check (warning_version = 'credit-cancellation-v1'),
  confirmed_at timestamptz not null default now(),
  confirmed_balance bigint not null check (confirmed_balance >= 0),
  cancelled_tokens bigint check (cancelled_tokens >= 0),
  closed_at timestamptz,
  auth_cleanup_pending boolean not null default true
);
create table public.editorlm_legal_holds (
  account_id uuid primary key references public.editorlm_accounts(id) on delete restrict,
  reason text not null check (length(btrim(reason)) between 1 and 300),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  review_at timestamptz not null,
  released_at timestamptz,
  check (review_at > created_at)
);

create function public.request_editorlm_credit(p_action_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  perform editorlm_private.record_authenticated_request();
  if p_action_id is null then raise exception 'invalid_action'; end if;
  perform editorlm_private.active_account(auth.uid());
  select id into result from public.editorlm_credit_requests where account_id = auth.uid() and status = 'pending';
  if found then return result; end if;
  if exists(select 1 from public.editorlm_credit_requests where id = p_action_id) then raise exception 'action_conflict'; end if;
  insert into public.editorlm_credit_requests(id, account_id) values(p_action_id, auth.uid());
  insert into public.editorlm_incidents(operation_key, account_id, code)
    values('credit-request:' || p_action_id::text, auth.uid(), 'credit_requested');
  return p_action_id;
end;
$$;

create function public.admin_lookup_editorlm_account(p_query text) returns jsonb
language plpgsql security definer set search_path = '' stable as $$
declare actor uuid := editorlm_private.require_admin(); result jsonb;
begin
  if p_query is null or length(btrim(p_query)) not between 3 and 320 then raise exception 'invalid_account_lookup'; end if;
  select jsonb_build_object('id', a.id, 'email', u.email, 'status', a.status,
    'allowance_tokens', e.allowance_tokens, 'used_tokens', e.used_tokens,
    'reserved_tokens', e.reserved_tokens, 'skills_enabled', s.enabled,
    'auth_cleanup_pending', c.auth_cleanup_pending,
    'closure_requested', c.account_id is not null)
  into result from public.editorlm_accounts a
    left join auth.users u on u.id = a.auth_user_id
    join public.embedding_entitlements e on e.account_id = a.id
    join public.skill_entitlements s on s.account_id = a.id
    left join public.editorlm_account_closures c on c.account_id = a.id
    where a.id::text = btrim(p_query) or lower(u.email) = lower(btrim(p_query))
    order by a.created_at desc limit 1;
  return result;
end;
$$;

create function public.admin_set_editorlm_account_access(
  p_account_id uuid, p_action text, p_action_id uuid, p_reason text
) returns text language plpgsql security definer set search_path = '' as $$
declare actor uuid := editorlm_private.require_admin(); account_row public.editorlm_accounts%rowtype; previous_result text;
begin
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or p_action is null or p_action not in ('suspend', 'reactivate', 'disable_skills', 'enable_skills') then raise exception 'invalid_admin_action'; end if;
  select * into account_row from public.editorlm_accounts where id = p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  previous_result := editorlm_private.get_admin_operation_result('access:' || p_action_id::text, actor, p_account_id, p_action, p_reason);
  if previous_result is not null then return previous_result; end if;
  if account_row.status in ('closing', 'deleted') then raise exception 'account_closed'; end if;
  if p_action = 'reactivate' then
    if not exists(select 1 from auth.users where id = account_row.auth_user_id and email_confirmed_at is not null) then raise exception 'account_unverified'; end if;
    update public.editorlm_accounts set status = 'active', updated_at = now() where id = p_account_id;
  elsif p_action = 'suspend' then
    update public.editorlm_accounts set status = 'suspended', updated_at = now() where id = p_account_id;
  else
    update public.skill_entitlements set enabled = (p_action = 'enable_skills') where account_id = p_account_id;
    if not found then raise exception 'account_configuration_invalid'; end if;
  end if;
  insert into public.editorlm_admin_audit(actor_id, target_id, operation_key, action, reason, result)
    values(actor, p_account_id, 'access:' || p_action_id::text, p_action, btrim(p_reason), 'applied');
  return 'applied';
end;
$$;

create function public.request_editorlm_account_closure(
  p_action_id uuid, p_warning_version text, p_confirm_credit_cancellation boolean, p_confirmed_balance bigint
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare account_row public.editorlm_accounts%rowtype; entitlement public.embedding_entitlements%rowtype;
  closure public.editorlm_account_closures%rowtype; remaining bigint;
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if p_action_id is null or p_confirm_credit_cancellation is distinct from true
    or p_warning_version is distinct from 'credit-cancellation-v1' then raise exception 'credit_cancellation_confirmation_required'; end if;
  select * into account_row from public.editorlm_accounts where id = auth.uid() and auth_user_id = auth.uid() for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into entitlement from public.embedding_entitlements where account_id = account_row.id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  select * into closure from public.editorlm_account_closures where account_id = account_row.id for update;
  remaining := entitlement.allowance_tokens - entitlement.used_tokens;
  if not found then
    if remaining is distinct from p_confirmed_balance then raise exception 'closure_balance_changed'; end if;
    if account_row.status <> 'active' then raise exception 'account_inactive'; end if;
    insert into public.editorlm_account_closures(account_id, action_id, warning_version, confirmed_balance)
      values(account_row.id, p_action_id, p_warning_version, remaining);
    update public.editorlm_accounts set status = 'closing', updated_at = now() where id = account_row.id;
  elsif closure.action_id <> p_action_id or closure.confirmed_balance is distinct from p_confirmed_balance then raise exception 'action_conflict';
  elsif closure.closed_at is not null then
    return jsonb_build_object('state', case when closure.auth_cleanup_pending then 'closed_auth_cleanup_pending' else 'closed' end, 'cancelled_tokens', closure.cancelled_tokens);
  end if;
  -- A later paid integration must cancel subscriptions and reconcile incoming
  -- payments before reaching this branch. Fail closed until that work is present.
  if account_row.ever_paid or account_row.billing_customer_id is not null then
    return jsonb_build_object('state', 'account_closure_pending_payments');
  end if;
  if entitlement.reserved_tokens <> 0 or exists(select 1 from public.embedding_requests
    where account_id = account_row.id and state in ('reserved', 'dispatched', 'reconciliation_pending')) then
    return jsonb_build_object('state', 'account_closure_pending_requests');
  end if;
  if remaining > 0 then
    perform editorlm_private.post_credit(account_row.id, 'adjustment', -remaining,
      'account-closure:' || account_row.id::text, 'Confirmed account closure');
  end if;
  update public.editorlm_accounts set status = 'deleted', deleted_at = now(), retention_until = now() + interval '1 year', updated_at = now() where id = account_row.id;
  update public.editorlm_account_closures set cancelled_tokens = remaining, closed_at = now() where account_id = account_row.id;
  update public.skill_entitlements set enabled = false where account_id = account_row.id;
  update public.credit_ledger set reason = case when kind = 'embedding_usage' then 'Embedding usage' else 'Account credit operation' end, actor_id = null where account_id = account_row.id;
  update public.editorlm_admin_audit set reason = 'Closed account action' where target_id = account_row.id or actor_id = account_row.id;
  delete from public.editorlm_rate_limits where account_id = account_row.id;
  delete from public.editorlm_credit_requests where account_id = account_row.id;
  return jsonb_build_object('state', 'closed_auth_cleanup_pending', 'cancelled_tokens', remaining);
end;
$$;

create function public.get_editorlm_account_overview() returns jsonb
language plpgsql security definer set search_path = '' volatile as $$
declare snapshot record; result jsonb;
begin
  select * into snapshot from public.get_current_editorlm_account();
  select jsonb_build_object('status', snapshot.status, 'allowance_tokens', snapshot.allowance_tokens,
    'used_tokens', snapshot.used_tokens, 'reserved_tokens', snapshot.reserved_tokens,
    'available_tokens', snapshot.allowance_tokens - snapshot.used_tokens - snapshot.reserved_tokens,
    'model', snapshot.model, 'pricing_version', snapshot.pricing_version,
    'input_microusd_per_million_tokens', snapshot.input_microusd_per_million_tokens,
    'tokens_per_credit', c.tokens_per_credit, 'provider_paused', c.provider_paused,
    'billing_status', a.billing_status, 'billing_plan_id', a.billing_plan_id,
    'credit_request_pending', exists(select 1 from public.editorlm_credit_requests r where r.account_id = a.id and r.status = 'pending'),
    'admin_available', a.status = 'active' and exists(select 1 from public.editorlm_admins r where r.account_id = a.id and r.enabled),
    'closure', (select jsonb_build_object('action_id', x.action_id, 'confirmed_balance', x.confirmed_balance,
      'cancelled_tokens', x.cancelled_tokens, 'auth_cleanup_pending', x.auth_cleanup_pending,
      'closed', x.closed_at is not null) from public.editorlm_account_closures x where x.account_id = a.id),
    'as_of', now()) into result from public.editorlm_accounts a cross join public.embedding_service_config c
    where a.id = auth.uid() and c.singleton;
  return result;
end;
$$;

-- Own-session eligibility only. No target data or admin action is exposed until
-- require_admin() independently checks the current protected role AND aal2.
create function public.get_editorlm_admin_context() returns jsonb
language plpgsql security definer set search_path = '' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null or not exists(select 1 from public.editorlm_accounts a
    join public.editorlm_admins r on r.account_id = a.id
    where a.id = auth.uid() and a.auth_user_id = auth.uid() and a.status = 'active' and r.enabled)
    then raise exception 'admin_required'; end if;
  return jsonb_build_object('mfa_required', coalesce(auth.jwt()->>'aal', '') <> 'aal2');
end;
$$;

-- Beta Auth deletion is an operator/provider-dashboard step. This action only
-- records verified completion AFTER the account holder's confirmed closure.
-- It cannot remove Auth rows, revoke sessions, or initiate another user's closure.
create function public.admin_record_editorlm_auth_cleanup(
  p_account_id uuid, p_action_id uuid, p_confirmation text, p_reason text
) returns text language plpgsql security definer set search_path = '' as $$
declare actor uuid := editorlm_private.require_admin(); account_row public.editorlm_accounts%rowtype;
  closure public.editorlm_account_closures%rowtype; previous_result text;
begin
  if p_action_id is null or p_confirmation is distinct from p_account_id::text or p_reason is null
    or length(btrim(p_reason)) not between 1 and 300 then raise exception 'deletion_confirmation_required'; end if;
  select * into account_row from public.editorlm_accounts where id = p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into closure from public.editorlm_account_closures where account_id = p_account_id for update;
  if not found or closure.closed_at is null or account_row.status <> 'deleted'
    then raise exception 'user_closure_required'; end if;
  if account_row.auth_user_id is not null or exists(select 1 from auth.users where id = p_account_id)
    then raise exception 'auth_cleanup_pending'; end if;
  previous_result := editorlm_private.get_admin_operation_result('auth-cleanup:' || p_action_id::text, actor, p_account_id, 'record_auth_cleanup', p_reason);
  if previous_result is not null then return previous_result; end if;
  update public.editorlm_account_closures set auth_cleanup_pending = false where account_id = p_account_id;
  insert into public.editorlm_admin_audit(actor_id, target_id, operation_key, action, reason, result)
    values(actor, p_account_id, 'auth-cleanup:' || p_action_id::text, 'record_auth_cleanup', btrim(p_reason), 'recorded');
  return 'recorded';
end;
$$;

alter table public.editorlm_credit_requests enable row level security;
alter table public.editorlm_account_closures enable row level security;
alter table public.editorlm_legal_holds enable row level security;
revoke all on public.editorlm_credit_requests, public.editorlm_account_closures, public.editorlm_legal_holds from public, anon, authenticated, service_role;
do $$ declare signature regprocedure; begin
  for signature in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('request_editorlm_credit', 'admin_lookup_editorlm_account',
      'admin_set_editorlm_account_access', 'request_editorlm_account_closure', 'get_editorlm_account_overview',
      'get_editorlm_admin_context', 'admin_record_editorlm_auth_cleanup') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', signature);
    execute format('grant execute on function %s to authenticated', signature);
  end loop;
end $$;
