-- EditorLM gateway: account and aggregate-usage metadata only.
-- Never add source text, paths, chunk text, summaries, vectors, or Codex data.

create type public.editorlm_account_status as enum ('invited', 'active', 'suspended', 'deleted');
create type public.embedding_request_state as enum ('reserved', 'completed', 'released');

create table public.editorlm_accounts (
  id uuid primary key references auth.users(id) on delete cascade,
  status public.editorlm_account_status not null default 'invited',
  billing_customer_id text unique,
  billing_plan_id text,
  billing_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.embedding_entitlements (
  account_id uuid primary key references public.editorlm_accounts(id) on delete cascade,
  allowance_tokens bigint not null default 0 check (allowance_tokens >= 0),
  used_tokens bigint not null default 0 check (used_tokens >= 0),
  reserved_tokens bigint not null default 0 check (reserved_tokens >= 0),
  period_starts_at timestamptz,
  period_ends_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.embedding_requests (
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  request_id uuid not null,
  state public.embedding_request_state not null default 'reserved',
  chunk_count integer not null check (chunk_count between 1 and 128),
  reserved_tokens integer not null check (reserved_tokens > 0),
  actual_tokens integer check (actual_tokens > 0),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (account_id, request_id)
);

alter table public.editorlm_accounts enable row level security;
alter table public.embedding_entitlements enable row level security;
alter table public.embedding_requests enable row level security;

-- The extension cannot read or write these tables directly. Authenticated Edge
-- Functions use the three SECURITY DEFINER functions below after auth.uid().

create or replace function public.reserve_embedding_request(
  p_request_id uuid,
  p_estimated_tokens integer,
  p_chunk_count integer
) returns table (state public.embedding_request_state, remaining_tokens bigint)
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

  select * into existing from public.embedding_requests r
    where r.account_id = current_account_id and r.request_id = p_request_id;
  if found then
    select * into entitlement from public.embedding_entitlements e where e.account_id = current_account_id;
    return query select existing.state, entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens;
    return;
  end if;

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
  if entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens < p_estimated_tokens then
    raise exception 'EditorLM embedding allowance exhausted';
  end if;

  update public.embedding_entitlements
    set reserved_tokens = reserved_tokens + p_estimated_tokens, updated_at = now()
    where embedding_entitlements.account_id = current_account_id;
  insert into public.embedding_requests (account_id, request_id, chunk_count, reserved_tokens)
    values (current_account_id, p_request_id, p_chunk_count, p_estimated_tokens);
  return query select 'reserved'::public.embedding_request_state,
    entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens - p_estimated_tokens;
end;
$$;

create or replace function public.complete_embedding_request(
  p_request_id uuid,
  p_actual_tokens integer
) returns void
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  request_row public.embedding_requests%rowtype;
begin
  if current_account_id is null or p_actual_tokens < 1 then
    raise exception 'Invalid completion';
  end if;
  select * into request_row from public.embedding_requests
    where embedding_requests.account_id = current_account_id and embedding_requests.request_id = p_request_id
    for update;
  if not found or request_row.state <> 'reserved' then
    raise exception 'Embedding request cannot be completed';
  end if;
  update public.embedding_entitlements
    set reserved_tokens = reserved_tokens - request_row.reserved_tokens,
        used_tokens = used_tokens + p_actual_tokens,
        updated_at = now()
    where embedding_entitlements.account_id = current_account_id;
  update public.embedding_requests
    set state = 'completed', actual_tokens = p_actual_tokens, completed_at = now()
    where embedding_requests.account_id = current_account_id and embedding_requests.request_id = p_request_id;
end;
$$;

create or replace function public.release_embedding_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  request_row public.embedding_requests%rowtype;
begin
  if current_account_id is null then raise exception 'Unauthenticated EditorLM account'; end if;
  select * into request_row from public.embedding_requests
    where embedding_requests.account_id = current_account_id and embedding_requests.request_id = p_request_id
    for update;
  if found and request_row.state = 'reserved' then
    update public.embedding_entitlements
      set reserved_tokens = reserved_tokens - request_row.reserved_tokens, updated_at = now()
      where embedding_entitlements.account_id = current_account_id;
    update public.embedding_requests set state = 'released'
      where embedding_requests.account_id = current_account_id and embedding_requests.request_id = p_request_id;
  end if;
end;
$$;
