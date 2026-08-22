-- Harden the deployed beta gateway before Stage 8 connects real corpora.
-- This migration stores account/request counters only; never source or vector data.

alter table public.embedding_entitlements
  drop constraint if exists embedding_entitlements_within_allowance;
alter table public.embedding_entitlements
  add constraint embedding_entitlements_within_allowance
  check (used_tokens + reserved_tokens <= allowance_tokens) not valid;
alter table public.embedding_entitlements
  validate constraint embedding_entitlements_within_allowance;

create table if not exists public.embedding_rate_limits (
  account_id uuid primary key references public.editorlm_accounts(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now()
);

alter table public.embedding_rate_limits enable row level security;

create or replace function public.consume_embedding_rate_limit() returns integer
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  rate_row public.embedding_rate_limits%rowtype;
  new_count integer;
begin
  if current_account_id is null then
    raise exception 'Unauthenticated EditorLM account';
  end if;

  insert into public.embedding_rate_limits (account_id, request_count)
    values (current_account_id, 0)
    on conflict (account_id) do nothing;

  select * into rate_row from public.embedding_rate_limits r
    where r.account_id = current_account_id
    for update;

  if rate_row.window_started_at <= now() - interval '1 minute' then
    new_count := 1;
    update public.embedding_rate_limits
      set window_started_at = now(), request_count = new_count, updated_at = now()
      where account_id = current_account_id;
  else
    if rate_row.request_count >= 30 then
      raise exception 'EditorLM embedding rate limit exceeded';
    end if;
    new_count := rate_row.request_count + 1;
    update public.embedding_rate_limits
      set request_count = new_count, updated_at = now()
      where account_id = current_account_id;
  end if;

  return 30 - new_count;
end;
$$;

drop function if exists public.reserve_embedding_request(uuid, integer, integer);

create function public.reserve_embedding_request(
  p_request_id uuid,
  p_estimated_tokens integer,
  p_chunk_count integer
) returns table (
  state public.embedding_request_state,
  remaining_tokens bigint,
  should_execute boolean
)
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  existing public.embedding_requests%rowtype;
  entitlement public.embedding_entitlements%rowtype;
begin
  if current_account_id is null then
    raise exception 'Unauthenticated EditorLM account';
  end if;
  if p_estimated_tokens < 1 or p_chunk_count not between 1 and 128 then
    raise exception 'Invalid embedding reservation';
  end if;

  -- All request lifecycle functions lock entitlement before request so a
  -- released retry cannot race completion or another retry into overspending.
  select e.* into entitlement
    from public.embedding_entitlements e
    join public.editorlm_accounts a on a.id = e.account_id
    where e.account_id = current_account_id
      and a.status = 'active'
      and (e.period_ends_at is null or e.period_ends_at > now())
    for update;
  if not found then
    raise exception 'EditorLM account is inactive or has no active allowance';
  end if;

  select * into existing from public.embedding_requests r
    where r.account_id = current_account_id and r.request_id = p_request_id
    for update;

  if found and existing.state = 'completed' then
    return query select existing.state,
      entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens,
      false;
    return;
  end if;

  if found and existing.state = 'reserved' then
    return query select existing.state,
      entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens,
      false;
    return;
  end if;

  if entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens < p_estimated_tokens then
    raise exception 'EditorLM embedding allowance exhausted';
  end if;

  update public.embedding_entitlements
    set reserved_tokens = reserved_tokens + p_estimated_tokens, updated_at = now()
    where account_id = current_account_id;

  if existing.state = 'released' then
    update public.embedding_requests
      set state = 'reserved', chunk_count = p_chunk_count,
          reserved_tokens = p_estimated_tokens, actual_tokens = null,
          created_at = now(), completed_at = null
      where account_id = current_account_id and request_id = p_request_id;
  else
    insert into public.embedding_requests (account_id, request_id, chunk_count, reserved_tokens)
      values (current_account_id, p_request_id, p_chunk_count, p_estimated_tokens);
  end if;

  return query select 'reserved'::public.embedding_request_state,
    entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens - p_estimated_tokens,
    true;
end;
$$;

create or replace function public.complete_embedding_request(
  p_request_id uuid,
  p_actual_tokens integer
) returns void
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  entitlement public.embedding_entitlements%rowtype;
  request_row public.embedding_requests%rowtype;
begin
  if current_account_id is null or p_actual_tokens < 1 then
    raise exception 'Invalid completion';
  end if;

  select * into entitlement from public.embedding_entitlements e
    where e.account_id = current_account_id
    for update;
  if not found then
    raise exception 'Embedding entitlement not found';
  end if;

  select * into request_row from public.embedding_requests r
    where r.account_id = current_account_id and r.request_id = p_request_id
    for update;
  if not found or request_row.state <> 'reserved' then
    raise exception 'Embedding request cannot be completed';
  end if;
  if p_actual_tokens > request_row.reserved_tokens then
    raise exception 'Actual embedding usage exceeds its safe reservation';
  end if;

  update public.embedding_entitlements
    set reserved_tokens = reserved_tokens - request_row.reserved_tokens,
        used_tokens = used_tokens + p_actual_tokens,
        updated_at = now()
    where account_id = current_account_id;
  update public.embedding_requests
    set state = 'completed', actual_tokens = p_actual_tokens, completed_at = now()
    where account_id = current_account_id and request_id = p_request_id;
end;
$$;

create or replace function public.release_embedding_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  entitlement public.embedding_entitlements%rowtype;
  request_row public.embedding_requests%rowtype;
begin
  if current_account_id is null then
    raise exception 'Unauthenticated EditorLM account';
  end if;

  select * into entitlement from public.embedding_entitlements e
    where e.account_id = current_account_id
    for update;
  if not found then return; end if;

  select * into request_row from public.embedding_requests r
    where r.account_id = current_account_id and r.request_id = p_request_id
    for update;
  if found and request_row.state = 'reserved' then
    update public.embedding_entitlements
      set reserved_tokens = reserved_tokens - request_row.reserved_tokens, updated_at = now()
      where account_id = current_account_id;
    update public.embedding_requests set state = 'released'
      where account_id = current_account_id and request_id = p_request_id;
  end if;
end;
$$;
