-- Trusted gateway accounting. End-user credentials cannot reserve, dispatch,
-- settle, release, or report usage. The Edge Function authenticates the caller
-- first, then uses its server-only credential with the verified account UUID.

create table public.embedding_requests (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  request_id uuid not null,
  attempt_id uuid not null default gen_random_uuid(),
  state public.embedding_request_state not null default 'reserved',
  chunk_count integer not null check (chunk_count between 1 and 128),
  reserved_tokens integer not null check (reserved_tokens between 1 and 300000),
  input_fingerprint text not null check (input_fingerprint ~ '^[a-f0-9]{64}$'),
  fingerprint_key_id text not null default 'v1' check (fingerprint_key_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  actual_tokens integer check (actual_tokens >= 0),
  usage_basis text check (usage_basis in ('measured', 'unknown')),
  charged_to_account boolean not null default true,
  customer_charged_tokens integer not null default 0 check (customer_charged_tokens >= 0),
  recovery_of_request_id uuid,
  model text not null,
  pricing_version text not null,
  input_microusd_per_million_tokens bigint not null check (input_microusd_per_million_tokens >= 0),
  reservation_policy text not null default 'cl100k_base-exact-v1',
  provider_cost_microusd numeric,
  cost_basis text check (cost_basis in ('measured', 'estimated')),
  failure_code text,
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  completed_at timestamptz,
  primary key (account_id, request_id),
  foreign key (account_id, recovery_of_request_id) references public.embedding_requests(account_id, request_id) on delete restrict,
  check (recovery_of_request_id is null or (not charged_to_account and recovery_of_request_id <> request_id))
);
create unique index embedding_requests_one_recovery on public.embedding_requests(account_id, recovery_of_request_id) where recovery_of_request_id is not null;
create index embedding_requests_open on public.embedding_requests(account_id, state) where state in ('reserved', 'dispatched', 'reconciliation_pending');
create index embedding_requests_cost_window on public.embedding_requests(completed_at) where completed_at is not null;
create index embedding_requests_usage_history on public.embedding_requests(account_id, completed_at desc, request_id desc)
  where state in ('completed', 'anomaly');

create table public.editorlm_rate_limits (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  channel text not null check (channel in ('embedding', 'skills')),
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0),
  primary key (account_id, channel)
);
create table public.editorlm_incidents (
  operation_key text primary key,
  account_id uuid,
  code text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  notified_at timestamptz,
  review_owner_id uuid,
  review_reason text,
  review_at timestamptz,
  metrics jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object' and octet_length(metrics::text) <= 4096),
  trigger_account_id uuid,
  trigger_request_id uuid,
  mail_attempt_id uuid,
  mail_attempted_at timestamptz,
  mail_status text check (mail_status in ('attempting', 'accepted', 'rejected', 'unknown', 'quota_suppressed')),
  mail_error_code text check (mail_error_code in ('provider_rejected', 'provider_outcome_unknown', 'email_quota_exhausted')),
  check ((trigger_account_id is null) = (trigger_request_id is null)),
  check ((mail_status is null and mail_attempted_at is null and mail_attempt_id is null)
    or (mail_status is not null and mail_attempted_at is not null and mail_attempt_id is not null)),
  check ((review_owner_id is null and review_reason is null and review_at is null)
    or (review_owner_id is not null and review_reason is not null
      and length(btrim(review_reason)) between 1 and 300
      and review_at is not null and isfinite(review_at) and review_at > created_at))
);
create index editorlm_incidents_review on public.editorlm_incidents(review_at) where resolved_at is null;
create index editorlm_incidents_expiry on public.editorlm_incidents(resolved_at) where resolved_at is not null;
create index editorlm_incidents_trigger on public.editorlm_incidents(trigger_account_id, trigger_request_id);

create function editorlm_private.require_worker() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'trusted_gateway_required'; end if;
end;
$$;

create function editorlm_private.active_account(p_account_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare account_row public.editorlm_accounts%rowtype;
begin
  select * into account_row from public.editorlm_accounts where id = p_account_id for update;
  if not found or account_row.status <> 'active' or account_row.auth_user_id is null then raise exception 'account_inactive'; end if;
  if not exists(select 1 from auth.users where id = account_row.auth_user_id and email_confirmed_at is not null) then
    raise exception 'account_unverified';
  end if;
end;
$$;

create function editorlm_private.consume_rate(p_account_id uuid, p_channel text, p_limit integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare attempts integer;
begin
  insert into public.editorlm_rate_limits(account_id, channel) values(p_account_id, p_channel) on conflict do nothing;
  update public.editorlm_rate_limits set
    request_count = case when window_started_at <= now() - interval '1 minute' then 1 else least(request_count + 1, p_limit + 1) end,
    window_started_at = case when window_started_at <= now() - interval '1 minute' then now() else window_started_at end
    where account_id = p_account_id and channel = p_channel returning request_count into attempts;
  return attempts <= p_limit;
end;
$$;

create function public.reserve_embedding_request(
  p_account_id uuid, p_request_id uuid, p_input_tokens integer, p_chunk_count integer,
  p_input_fingerprint text, p_recovery_of_request_id uuid default null, p_fingerprint_key_id text default 'v1'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  settings public.embedding_service_config%rowtype;
  entitlement public.embedding_entitlements%rowtype;
  existing public.embedding_requests%rowtype;
  original public.embedding_requests%rowtype;
  attempt uuid := gen_random_uuid();
  available bigint;
begin
  perform editorlm_private.require_worker();
  if p_request_id is null or p_input_tokens is null or p_input_tokens not between 1 and 300000
    or p_chunk_count is null or p_chunk_count not between 1 and 128 or p_input_fingerprint is null
    or p_input_fingerprint !~ '^[a-f0-9]{64}$' or p_recovery_of_request_id = p_request_id
    or p_fingerprint_key_id is null or p_fingerprint_key_id !~ '^[a-zA-Z0-9_-]{1,64}$' then
    raise exception 'invalid_embedding_reservation';
  end if;
  select * into settings from public.embedding_service_config where singleton for share;
  if not found then raise exception 'account_configuration_invalid'; end if;
  perform editorlm_private.active_account(p_account_id);
  perform editorlm_private.expire_free_allocations(p_account_id);
  select * into entitlement from public.embedding_entitlements where account_id = p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  available := entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens;
  -- Structured denials commit the attempt count, unlike an exception rollback.
  if not editorlm_private.consume_rate(p_account_id, 'embedding', 30) then return jsonb_build_object('error', 'rate_limited'); end if;
  select * into existing from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if found then
    if existing.input_fingerprint <> p_input_fingerprint or existing.fingerprint_key_id <> p_fingerprint_key_id or existing.reserved_tokens <> p_input_tokens
      or existing.chunk_count <> p_chunk_count or existing.recovery_of_request_id is distinct from p_recovery_of_request_id then
      raise exception 'embedding_request_conflict';
    end if;
    if existing.state <> 'released' then
      return jsonb_build_object('state', existing.state, 'should_execute', false, 'remaining_tokens', available);
    end if;
  end if;
  if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error', 'entitlement_required'); end if;
  if settings.provider_paused then return jsonb_build_object('error', 'provider_paused'); end if;
  if p_recovery_of_request_id is not null then
    select * into original from public.embedding_requests where account_id = p_account_id and request_id = p_recovery_of_request_id;
    if not found or original.state <> 'completed' or original.customer_charged_tokens <= 0
      or original.recovery_of_request_id is not null or original.input_fingerprint <> p_input_fingerprint
      or original.fingerprint_key_id <> p_fingerprint_key_id then
      raise exception 'embedding_recovery_unavailable';
    end if;
    if exists(select 1 from public.embedding_requests where account_id = p_account_id
      and recovery_of_request_id = p_recovery_of_request_id and request_id <> p_request_id) then raise exception 'embedding_recovery_already_used'; end if;
  elsif available < p_input_tokens then
    return jsonb_build_object('error', 'allowance_exhausted', 'remaining_tokens', available);
  end if;
  if p_recovery_of_request_id is null then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens + p_input_tokens, updated_at = now() where account_id = p_account_id;
    available := available - p_input_tokens;
  end if;
  insert into public.embedding_requests(account_id, request_id, attempt_id, chunk_count, reserved_tokens,
    input_fingerprint, fingerprint_key_id, charged_to_account, recovery_of_request_id, model, pricing_version, input_microusd_per_million_tokens)
    values(p_account_id, p_request_id, attempt, p_chunk_count, p_input_tokens, p_input_fingerprint, p_fingerprint_key_id,
      p_recovery_of_request_id is null, p_recovery_of_request_id, settings.model, settings.pricing_version, settings.input_microusd_per_million_tokens)
    on conflict(account_id, request_id) do update set attempt_id = excluded.attempt_id, state = 'reserved',
      model = excluded.model, pricing_version = excluded.pricing_version,
      input_microusd_per_million_tokens = excluded.input_microusd_per_million_tokens, created_at = now(), failure_code = null,
      dispatched_at = null, completed_at = null, actual_tokens = null, usage_basis = null, provider_cost_microusd = null, cost_basis = null;
  return jsonb_build_object('state', 'reserved', 'should_execute', true, 'attempt_id', attempt, 'remaining_tokens', available);
end;
$$;

create function public.begin_embedding_dispatch(p_account_id uuid, p_request_id uuid, p_attempt_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare settings public.embedding_service_config%rowtype; request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  perform editorlm_private.active_account(p_account_id);
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state <> 'reserved' or settings.provider_paused then return false; end if;
  if not editorlm_private.plan_access_allowed(p_account_id) then return false; end if;
  if not editorlm_private.free_allocation_dispatch_allowed(p_account_id,p_request_id,p_attempt_id) then return false; end if;
  if not editorlm_private.enforce_editorlm_spend_limits(
    request_row.reserved_tokens::numeric * request_row.input_microusd_per_million_tokens / 1000000,
    p_account_id, p_request_id) then return false; end if;
  update public.embedding_requests set state = 'dispatched', dispatched_at = now() where account_id = p_account_id and request_id = p_request_id;
  return true;
end;
$$;

create function public.complete_embedding_request(
  p_account_id uuid, p_request_id uuid, p_attempt_id uuid, p_actual_tokens integer, p_usage_basis text, p_result_valid boolean default true
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  request_row public.embedding_requests%rowtype;
  charge integer := 0;
  anomaly text;
  settings public.embedding_service_config%rowtype;
begin
  perform editorlm_private.require_worker();
  if p_result_valid is null or p_usage_basis is null or p_usage_basis not in ('measured', 'unknown')
    or (p_usage_basis = 'measured' and (p_actual_tokens is null or p_actual_tokens < 0))
    or (p_usage_basis = 'unknown' and p_actual_tokens is not null) then raise exception 'invalid_provider_usage'; end if;
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state in ('completed', 'anomaly') then
    if request_row.actual_tokens is distinct from p_actual_tokens or request_row.usage_basis <> p_usage_basis
      or coalesce(request_row.failure_code = 'provider_response_invalid', false) <> (not p_result_valid) then raise exception 'embedding_settlement_conflict'; end if;
    return jsonb_build_object('state', request_row.state, 'charged_tokens', request_row.customer_charged_tokens, 'usage_basis', request_row.usage_basis);
  end if;
  if request_row.state not in ('dispatched', 'reconciliation_pending') then raise exception 'embedding_not_dispatched'; end if;
  anomaly := case when not p_result_valid then 'provider_response_invalid'
    when p_usage_basis = 'unknown' then 'provider_usage_unknown'
    when p_actual_tokens > request_row.reserved_tokens then 'usage_exceeds_reservation' else null end;
  if request_row.charged_to_account then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens - request_row.reserved_tokens, updated_at = now() where account_id = p_account_id;
    if anomaly is null and p_actual_tokens > 0 then
      charge := p_actual_tokens;
      perform editorlm_private.post_credit(p_account_id, 'embedding_usage', -charge::bigint,
        'usage:' || p_account_id::text || ':' || p_request_id::text, 'Embedding usage');
    end if;
  end if;
  update public.embedding_requests set state = case when anomaly is null then 'completed'::public.embedding_request_state else 'anomaly'::public.embedding_request_state end,
    actual_tokens = p_actual_tokens, usage_basis = p_usage_basis, customer_charged_tokens = charge,
    provider_cost_microusd = coalesce(p_actual_tokens, request_row.reserved_tokens)::numeric * request_row.input_microusd_per_million_tokens / 1000000,
    cost_basis = case when p_usage_basis = 'measured' then 'measured' else 'estimated' end,
    failure_code = anomaly, completed_at = now() where account_id = p_account_id and request_id = p_request_id;
  if anomaly is not null then
    insert into public.editorlm_incidents(operation_key, account_id, code, trigger_account_id, trigger_request_id, metrics)
      values('usage:' || p_account_id::text || ':' || p_request_id::text, p_account_id, anomaly,
        p_account_id, p_request_id, jsonb_build_object('reserved_tokens', request_row.reserved_tokens,
          'actual_tokens', p_actual_tokens, 'customer_charged_tokens', charge)) on conflict do nothing;
  end if;
  perform editorlm_private.record_editorlm_recovery_thresholds(p_account_id, p_request_id);
  perform editorlm_private.enforce_editorlm_spend_limits(0, p_account_id, p_request_id);
  return jsonb_build_object('state', case when anomaly is null then 'completed' else 'anomaly' end, 'charged_tokens', charge, 'usage_basis', p_usage_basis);
end;
$$;

create function public.release_embedding_request(p_account_id uuid, p_request_id uuid, p_attempt_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state = 'released' then return true; end if;
  -- Never cancel a provider-dispatched request on a network/settlement timeout.
  if request_row.state <> 'reserved' then return false; end if;
  if request_row.charged_to_account then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens - request_row.reserved_tokens, updated_at = now() where account_id = p_account_id;
  end if;
  update public.embedding_requests set state = 'released' where account_id = p_account_id and request_id = p_request_id;
  return true;
end;
$$;

create function public.mark_embedding_uncertain(p_account_id uuid, p_request_id uuid, p_attempt_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state = 'dispatched' then
    update public.embedding_requests set state = 'reconciliation_pending', failure_code = 'provider_outcome_unknown'
      where account_id = p_account_id and request_id = p_request_id;
    insert into public.editorlm_incidents(operation_key, account_id, code, trigger_account_id, trigger_request_id)
      values('pending:' || p_account_id::text || ':' || p_request_id::text, p_account_id,
        'provider_outcome_unknown', p_account_id, p_request_id) on conflict do nothing;
    return 'reconciliation_pending';
  end if;
  return request_row.state::text;
end;
$$;

create function public.get_embedding_request_state(p_account_id uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' stable as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id;
  if not found then return null; end if;
  return jsonb_build_object('state', request_row.state, 'attempt_id', request_row.attempt_id,
    'fingerprint_key_id', request_row.fingerprint_key_id,
    'charged_tokens', request_row.customer_charged_tokens, 'actual_tokens', request_row.actual_tokens,
    'usage_basis', request_row.usage_basis, 'failure_code', request_row.failure_code);
end;
$$;

-- Only a definite rejection before generation may be retried. Network failures
-- and HTTP 5xx stay uncertain; they cannot silently free a potentially used hold.
create function public.reject_embedding_dispatch(p_account_id uuid, p_request_id uuid, p_attempt_id uuid, p_http_status integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  if p_http_status is null or p_http_status not in (400, 401, 403, 404, 413, 422, 429) then raise exception 'provider_rejection_unknown'; end if;
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state = 'released' then return true; end if;
  if request_row.state not in ('dispatched', 'reconciliation_pending') then return false; end if;
  if request_row.charged_to_account then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens - request_row.reserved_tokens, updated_at = now() where account_id = p_account_id;
  end if;
  update public.embedding_requests set state = 'released', failure_code = 'provider_rejected_' || p_http_status::text,
    provider_cost_microusd = 0, cost_basis = 'estimated', completed_at = now() where account_id = p_account_id and request_id = p_request_id;
  return true;
end;
$$;

create function public.reconcile_editorlm_credit() returns table(account_id uuid, ledger_balance numeric, cached_balance bigint, recorded_holds numeric, cached_holds bigint)
language plpgsql security definer set search_path = '' stable as $$
begin
  perform editorlm_private.require_worker();
  return query select e.account_id, coalesce(l.balance, 0), e.allowance_tokens - e.used_tokens, coalesce(r.holds, 0)::numeric, e.reserved_tokens
    from public.embedding_entitlements e
    left join (select x.account_id, sum(x.delta_tokens) balance from public.credit_ledger x group by x.account_id) l on l.account_id = e.account_id
    left join (select x.account_id, sum(x.reserved_tokens) holds from public.embedding_requests x
      where x.charged_to_account and x.state in ('reserved', 'dispatched', 'reconciliation_pending') group by x.account_id) r on r.account_id = e.account_id
    where coalesce(l.balance, 0) <> e.allowance_tokens - e.used_tokens or coalesce(r.holds, 0) <> e.reserved_tokens;
end;
$$;

-- Separate from the non-zero credit ledger: uncharged recovery and missing
-- provider usage still belong in the user's history. Never expose input hashes.
create function public.get_editorlm_usage_history(
  p_before_at timestamptz default null, p_before_request_id uuid default null, p_limit integer default 25
) returns table(request_id uuid, completed_at timestamptz, actual_tokens integer, usage_basis text,
  charged_tokens integer, is_recovery boolean, model text, pricing_version text,
  input_microusd_per_million_tokens bigint, provider_cost_microusd text, cost_basis text)
language plpgsql security definer set search_path = '' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if p_limit is null or p_limit not between 1 and 100
    or (p_before_at is null) <> (p_before_request_id is null)
    or (p_before_at is not null and not isfinite(p_before_at)) then raise exception 'invalid_history_cursor'; end if;
  return query select r.request_id, r.completed_at, r.actual_tokens, r.usage_basis,
    r.customer_charged_tokens, r.recovery_of_request_id is not null, r.model, r.pricing_version,
    r.input_microusd_per_million_tokens, r.provider_cost_microusd::text, r.cost_basis
    from public.embedding_requests r join public.editorlm_accounts a on a.id = r.account_id
    where a.auth_user_id = auth.uid() and a.status <> 'deleted' and r.state in ('completed', 'anomaly')
      and (p_before_at is null or (r.completed_at, r.request_id) < (p_before_at, p_before_request_id))
    order by r.completed_at desc, r.request_id desc limit p_limit;
end;
$$;
revoke all on function public.get_editorlm_usage_history(timestamptz, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.get_editorlm_usage_history(timestamptz, uuid, integer) to authenticated;

alter table public.embedding_requests enable row level security;
alter table public.editorlm_rate_limits enable row level security;
alter table public.editorlm_incidents enable row level security;
revoke all on public.embedding_requests, public.editorlm_rate_limits, public.editorlm_incidents from public, anon, authenticated, service_role;
do $$ declare signature regprocedure; begin
  for signature in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('reserve_embedding_request', 'begin_embedding_dispatch',
      'complete_embedding_request', 'release_embedding_request', 'reject_embedding_dispatch', 'mark_embedding_uncertain',
      'get_embedding_request_state', 'reconcile_editorlm_credit') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', signature);
    execute format('grant execute on function %s to service_role', signature);
  end loop;
end $$;
