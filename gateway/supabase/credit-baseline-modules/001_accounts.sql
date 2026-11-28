-- Fresh EditorLM baseline, module 1. Never apply on top of the historical chain.
-- Deployment assembles these modules and the capability schema into one baseline.
-- No project content, source paths, document names, vectors or provider keys.

create schema editorlm_private;
revoke all on schema editorlm_private from public, anon, authenticated, service_role;
alter default privileges in schema editorlm_private revoke execute on functions from public;

create type public.editorlm_account_status as enum ('invited', 'active', 'suspended', 'closing', 'deleted');
create type public.embedding_request_state as enum ('reserved', 'dispatched', 'reconciliation_pending', 'completed', 'released', 'anomaly');
create type public.editorlm_credit_kind as enum (
  'signup_free_grant', 'admin_manual_grant', 'monthly_subscription_grant',
  'paid_topup', 'embedding_usage', 'machine_usage', 'ocr_usage', 'transcription_usage', 'adjustment'
);

create table public.editorlm_accounts (
  id uuid primary key,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  status public.editorlm_account_status not null default 'invited',
  billing_customer_id text unique,
  billing_plan_id text,
  billing_status text,
  ever_paid boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_request_at timestamptz,
  deleted_at timestamptz,
  retention_until timestamptz,
  check ((status = 'deleted') = (deleted_at is not null))
);

-- Request activity is separate from billing. Identity and time are server-owned.
-- No request payload, project content, endpoint history or token charge is stored.
create function editorlm_private.record_authenticated_request() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() is distinct from 'authenticated' or auth.uid() is null then return; end if;
  update public.editorlm_accounts
    set last_request_at = greatest(last_request_at, statement_timestamp())
    where auth_user_id = auth.uid() and id = auth.uid() and status <> 'deleted';
end;
$$;
revoke all on function editorlm_private.record_authenticated_request() from public, anon, authenticated, service_role;

create table public.embedding_entitlements (
  account_id uuid primary key references public.editorlm_accounts(id) on delete restrict,
  allowance_tokens bigint not null default 0 check (allowance_tokens >= 0),
  used_tokens bigint not null default 0 check (used_tokens >= 0),
  reserved_tokens bigint not null default 0 check (reserved_tokens >= 0),
  updated_at timestamptz not null default now(),
  check (used_tokens + reserved_tokens <= allowance_tokens)
);

create table public.embedding_service_config (
  singleton boolean primary key default true check (singleton),
  model text not null default 'text-embedding-3-large' check (model = 'text-embedding-3-large'),
  pricing_version text not null default 'openai-2026-09-05',
  input_microusd_per_million_tokens bigint not null default 130000 check (input_microusd_per_million_tokens >= 0),
  signup_enabled boolean not null default false,
  grants_enabled boolean not null default false,
  checkout_enabled boolean not null default false,
  provider_paused boolean not null default false,
  pause_reason text,
  signup_grant_tokens bigint not null default 2000000 check (signup_grant_tokens >= 0),
  -- Proposed credit ratio is NOT silently approved: display exact tokens until configured.
  tokens_per_credit integer check (tokens_per_credit > 0),
  -- Owner decision: no daily/weekly caps for this beta. NULL disables a cap.
  absorbed_weekly_limit_microusd bigint check (absorbed_weekly_limit_microusd > 0),
  provider_daily_limit_microusd bigint check (provider_daily_limit_microusd > 0),
  recovery_alert_basis_points integer not null default 200 check (recovery_alert_basis_points between 1 and 10000),
  updated_at timestamptz not null default now()
);
insert into public.embedding_service_config(singleton) values (true);

create table public.editorlm_invites (
  email text primary key check (email = lower(btrim(email))),
  allowance_tokens bigint not null check (allowance_tokens >= 0),
  valid_until timestamptz,
  created_at timestamptz not null default now(),
  redeemed_by uuid references public.editorlm_accounts(id) on delete restrict,
  redeemed_at timestamptz
);
create table public.editorlm_blocked_grant_domains (
  domain text primary key check (domain = lower(btrim(domain)) and position('@' in domain) = 0)
);
create table public.skill_entitlements (
  account_id uuid primary key references public.editorlm_accounts(id) on delete restrict,
  enabled boolean not null default true,
  plan text not null default 'free',
  expires_at timestamptz
);
create table public.editorlm_admins (
  account_id uuid primary key references public.editorlm_accounts(id) on delete restrict,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.editorlm_admin_audit (
  id bigint generated always as identity primary key,
  actor_id uuid,
  target_id uuid,
  operation_key text not null unique,
  action text not null,
  reason text not null check (length(btrim(reason)) between 1 and 300),
  result text not null,
  created_at timestamptz not null default now()
);
create index editorlm_admin_audit_expiry on public.editorlm_admin_audit(created_at, id);

-- Operational receipts outlive annual audit logs while their target account
-- exists; service configuration/resume receipts last for the service lifetime.
-- They retain no free-text reason or separate actor identity: the hash binds the
-- original request so a log purge cannot authorize an old mutation.
create table editorlm_private.admin_operation_receipts (
  operation_key text primary key,
  target_id uuid,
  request_fingerprint bytea not null check (octet_length(request_fingerprint) = 32),
  service_lifetime boolean not null default false,
  result text not null,
  created_at timestamptz not null default now()
);
create index admin_operation_receipt_target on editorlm_private.admin_operation_receipts(target_id);
create index admin_operation_receipt_expiry on editorlm_private.admin_operation_receipts(created_at);
revoke all on editorlm_private.admin_operation_receipts from public, anon, authenticated, service_role;

create function editorlm_private.admin_operation_fingerprint(
  p_actor uuid, p_target uuid, p_action text, p_reason text
) returns bytea language sql immutable set search_path = '' as $$
  select sha256(convert_to(jsonb_build_array(p_actor, p_target, p_action, btrim(p_reason))::text, 'UTF8'));
$$;

create function editorlm_private.get_admin_operation_result(
  p_key text, p_actor uuid, p_target uuid, p_action text, p_reason text
) returns text language plpgsql security definer set search_path = '' as $$
declare previous editorlm_private.admin_operation_receipts%rowtype;
begin
  select * into previous from editorlm_private.admin_operation_receipts where operation_key = p_key;
  if not found then return null; end if;
  if previous.request_fingerprint is distinct from editorlm_private.admin_operation_fingerprint(p_actor, p_target, p_action, p_reason)
    then raise exception 'action_conflict'; end if;
  return previous.result;
end;
$$;

create function editorlm_private.record_admin_operation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare previous_result text;
begin
  insert into editorlm_private.admin_operation_receipts(operation_key, target_id, request_fingerprint, result, service_lifetime)
    values(new.operation_key, new.target_id,
      editorlm_private.admin_operation_fingerprint(new.actor_id, new.target_id, new.action, new.reason), new.result,
      new.action in ('configure_operations', 'resume_provider'))
    on conflict(operation_key) do nothing;
  if not found then
    previous_result := editorlm_private.get_admin_operation_result(new.operation_key, new.actor_id, new.target_id, new.action, new.reason);
    if previous_result is distinct from new.result then raise exception 'action_conflict'; end if;
    -- A retry cannot recreate an expired audit or reset its original timestamp.
    return null;
  end if;
  return new;
end;
$$;
create trigger on_editorlm_admin_operation before insert on public.editorlm_admin_audit
  for each row execute function editorlm_private.record_admin_operation();

create table public.credit_ledger (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  kind public.editorlm_credit_kind not null,
  delta_tokens bigint not null check (delta_tokens <> 0),
  operation_key text not null unique check (length(operation_key) between 3 and 200),
  reason text not null check (length(reason) between 1 and 300),
  actor_id uuid,
  related_entry_id bigint references public.credit_ledger(id) on delete restrict,
  created_at timestamptz not null default now(),
  check ((kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage') and delta_tokens < 0) or kind = 'adjustment'
    or (kind not in ('embedding_usage','machine_usage','ocr_usage','transcription_usage', 'adjustment') and delta_tokens > 0))
);
create unique index credit_ledger_signup_once on public.credit_ledger(account_id) where kind = 'signup_free_grant';
create index credit_ledger_account_history on public.credit_ledger(account_id, created_at desc, id desc);

-- One writer. Not exposed through PostgREST or executable by any runtime role.
-- All callers take locks in order: configuration (dispatch), account, entitlement,
-- request/business operation. Account locking serializes dispatch with suspension.
create function editorlm_private.post_credit(
  p_account_id uuid, p_kind public.editorlm_credit_kind, p_delta bigint,
  p_operation_key text, p_reason text, p_actor_id uuid default null,
  p_related_entry_id bigint default null
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  account_row public.editorlm_accounts%rowtype;
  entitlement public.embedding_entitlements%rowtype;
  existing public.credit_ledger%rowtype;
  entry_id bigint;
begin
  if p_account_id is null or p_kind is null or p_delta is null or p_delta = 0
     or p_operation_key is null or length(p_operation_key) not between 3 and 200
     or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then
    raise exception 'invalid_credit_operation';
  end if;
  select * into account_row from public.editorlm_accounts where id = p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  select * into entitlement from public.embedding_entitlements where account_id = p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  select * into existing from public.credit_ledger where operation_key = p_operation_key;
  if found then
    if existing.account_id <> p_account_id or existing.kind <> p_kind or existing.delta_tokens <> p_delta
      or existing.related_entry_id is distinct from p_related_entry_id
      or (p_actor_id is not null and (existing.actor_id is distinct from p_actor_id or existing.reason <> btrim(p_reason))) then
      raise exception 'credit_operation_conflict';
    end if;
    return existing.id;
  end if;
  if account_row.status = 'deleted' then raise exception 'account_closed'; end if;
  if account_row.status = 'closing' and p_kind not in ('embedding_usage','machine_usage','ocr_usage','transcription_usage')
    and p_operation_key <> 'account-closure:' || p_account_id::text then raise exception 'account_closing'; end if;
  if p_kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage') then
    if p_delta >= 0 or entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens < -p_delta then
      raise exception 'insufficient_available_credit';
    end if;
    update public.embedding_entitlements set used_tokens = used_tokens - p_delta, updated_at = now() where account_id = p_account_id;
  else
    if entitlement.allowance_tokens + p_delta < entitlement.used_tokens + entitlement.reserved_tokens then
      raise exception 'insufficient_available_credit';
    end if;
    update public.embedding_entitlements set allowance_tokens = allowance_tokens + p_delta, updated_at = now() where account_id = p_account_id;
  end if;
  insert into public.credit_ledger(account_id, kind, delta_tokens, operation_key, reason, actor_id, related_entry_id)
    values (p_account_id, p_kind, p_delta, p_operation_key, btrim(p_reason), p_actor_id, p_related_entry_id)
    returning id into entry_id;
  return entry_id;
exception when unique_violation then
  -- A globally reused operation key may race across different account locks.
  -- The subtransaction rolls back the cache update before returning the conflict.
  raise exception 'credit_operation_conflict';
end;
$$;

create function editorlm_private.require_admin() returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or coalesce(auth.jwt()->>'aal', '') <> 'aal2' then raise exception 'admin_mfa_required'; end if;
  if not exists (select 1 from public.editorlm_accounts a join public.editorlm_admins r on r.account_id = a.id
    where a.id = actor and a.auth_user_id = actor and a.status = 'active' and r.enabled) then
    raise exception 'admin_required';
  end if;
  return actor;
end;
$$;

create function public.admin_adjust_editorlm_credit(
  p_account_id uuid, p_delta_tokens bigint, p_action_id uuid, p_reason text
) returns bigint language plpgsql security definer set search_path = '' as $$
declare actor uuid := editorlm_private.require_admin(); entry_id bigint;
begin
  if p_action_id is null then raise exception 'invalid_credit_operation'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  if p_delta_tokens>0 and exists(select 1 from public.embedding_service_config where singleton and web_trial_mode)
    and not exists(select 1 from public.credit_ledger where operation_key='admin:'||p_action_id::text)
    then raise exception 'expiring_grant_required'; end if;
  if p_delta_tokens<0 then
    perform 1 from public.editorlm_accounts where id=p_account_id for update;
    if not exists(select 1 from public.credit_ledger where operation_key='admin:'||p_action_id::text) then
      perform editorlm_private.expire_free_allocations(p_account_id);
    end if;
  end if;
  entry_id := editorlm_private.post_credit(p_account_id,
    case when p_delta_tokens > 0 then 'admin_manual_grant'::public.editorlm_credit_kind else 'adjustment'::public.editorlm_credit_kind end,
    p_delta_tokens, 'admin:' || p_action_id::text, p_reason, actor);
  insert into public.editorlm_admin_audit(actor_id, target_id, operation_key, action, reason, result)
    values (actor, p_account_id, 'admin:' || p_action_id::text, 'credit_adjustment', btrim(p_reason), 'posted')
    on conflict (operation_key) do nothing;
  return entry_id;
end;
$$;

create function public.create_editorlm_account_for_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  settings public.embedding_service_config%rowtype;
  account_row public.editorlm_accounts%rowtype;
  invitation public.editorlm_invites%rowtype;
  valid_invite boolean;
  grant_tokens bigint;
begin
  -- Same lock order as dispatch; do not reactivate suspended, closing or deleted accounts.
  select * into settings from public.embedding_service_config where singleton for share;
  if not found then raise exception 'account_configuration_invalid'; end if;
  insert into public.editorlm_accounts(id, auth_user_id) values (new.id, new.id) on conflict (id) do nothing;
  select * into account_row from public.editorlm_accounts where id = new.id for update;
  insert into public.embedding_entitlements(account_id) values (new.id) on conflict do nothing;
  insert into public.skill_entitlements(account_id) values (new.id) on conflict do nothing;
  if settings.web_trial_mode then return new; end if;
  if new.email_confirmed_at is null or new.email is null or account_row.status <> 'invited' then return new; end if;
  select * into invitation from public.editorlm_invites where email = lower(btrim(new.email))
    and (valid_until is null or valid_until > now()) and (redeemed_by is null or redeemed_by = new.id) for update;
  valid_invite := found;
  if not settings.signup_enabled and not valid_invite then return new; end if;
  update public.editorlm_accounts set status = 'active', updated_at = now() where id = new.id;
  grant_tokens := case when valid_invite then greatest(invitation.allowance_tokens, settings.signup_grant_tokens)
    when exists (select 1 from public.editorlm_blocked_grant_domains where domain = lower(split_part(new.email, '@', 2))) then 0
    else settings.signup_grant_tokens end;
  if settings.grants_enabled and grant_tokens > 0 then
    perform editorlm_private.post_credit(new.id, 'signup_free_grant', grant_tokens, 'signup:' || new.id::text, 'Verified signup grant');
  end if;
  if valid_invite then
    update public.editorlm_invites set redeemed_by = new.id, redeemed_at = coalesce(redeemed_at, now()) where email = invitation.email;
  end if;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.create_editorlm_account_for_user();
create trigger on_auth_email_confirmed after update of email_confirmed_at on auth.users for each row execute function public.create_editorlm_account_for_user();

create function public.get_current_editorlm_account() returns table (
  status public.editorlm_account_status, allowance_tokens bigint, used_tokens bigint, reserved_tokens bigint,
  model text, pricing_version text, input_microusd_per_million_tokens bigint
) language plpgsql security definer set search_path = '' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if not exists(select 1 from public.editorlm_accounts where id = auth.uid() and auth_user_id = auth.uid()) then raise exception 'account_not_found'; end if;
  if not exists(select 1 from public.embedding_entitlements where account_id = auth.uid())
    or not exists(select 1 from public.embedding_service_config where singleton) then raise exception 'account_configuration_invalid'; end if;
  return query select a.status, e.allowance_tokens, e.used_tokens, e.reserved_tokens, c.model, c.pricing_version, c.input_microusd_per_million_tokens
    from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id = a.id
    cross join public.embedding_service_config c where a.id = auth.uid() and c.singleton;
end;
$$;

create function public.get_editorlm_credit_history(p_before_id bigint default null, p_limit integer default 25)
returns table (id bigint, kind public.editorlm_credit_kind, delta_tokens bigint, reason text, created_at timestamptz)
language plpgsql security definer set search_path = '' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid_page_size'; end if;
  return query select l.id, l.kind, l.delta_tokens, l.reason, l.created_at from public.credit_ledger l
    join public.editorlm_accounts a on a.id = l.account_id
    where a.auth_user_id = auth.uid() and a.status <> 'deleted' and (p_before_id is null or l.id < p_before_id)
    order by l.id desc limit p_limit;
end;
$$;

-- No browser/user/server role gets direct table access, even if it bypasses RLS.
-- Deployment/operator postgres remains privileged; it is never an application identity.
do $$ declare item record; begin
  for item in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', item.tablename);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', item.tablename);
  end loop;
end $$;
revoke all on all sequences in schema public from public, anon, authenticated, service_role;
revoke all on function public.create_editorlm_account_for_user() from public, anon, authenticated, service_role;
revoke all on function public.admin_adjust_editorlm_credit(uuid, bigint, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.get_current_editorlm_account() from public, anon, authenticated, service_role;
revoke all on function public.get_editorlm_credit_history(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_adjust_editorlm_credit(uuid, bigint, uuid, text) to authenticated;
grant execute on function public.get_current_editorlm_account() to authenticated;
grant execute on function public.get_editorlm_credit_history(bigint, integer) to authenticated;
