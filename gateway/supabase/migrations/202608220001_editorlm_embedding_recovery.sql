-- Stage 8 bounded lost-response recovery. Recovery metadata contains request
-- UUIDs and aggregate usage only; it never stores project or source data.

alter table public.embedding_requests
  add column if not exists charged_to_account boolean not null default true,
  add column if not exists recovery_of_request_id uuid;

create unique index if not exists embedding_requests_one_recovery
  on public.embedding_requests(account_id, recovery_of_request_id)
  where recovery_of_request_id is not null;

create or replace function public.reserve_embedding_recovery(
  p_original_request_id uuid,
  p_recovery_request_id uuid,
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
  entitlement public.embedding_entitlements%rowtype;
  original public.embedding_requests%rowtype;
  existing public.embedding_requests%rowtype;
begin
  if current_account_id is null or p_original_request_id = p_recovery_request_id then
    raise exception 'Invalid embedding recovery';
  end if;
  if p_estimated_tokens < 1 or p_chunk_count not between 1 and 128 then
    raise exception 'Invalid embedding recovery reservation';
  end if;

  select * into entitlement from public.embedding_entitlements e
    where e.account_id = current_account_id for update;
  if not found then raise exception 'Embedding entitlement not found'; end if;

  select * into original from public.embedding_requests r
    where r.account_id = current_account_id and r.request_id = p_original_request_id
    for update;
  if not found or original.state <> 'completed' or not original.charged_to_account then
    raise exception 'Original embedding request is not recoverable';
  end if;

  select * into existing from public.embedding_requests r
    where r.account_id = current_account_id and r.request_id = p_recovery_request_id
    for update;
  if found and existing.recovery_of_request_id is distinct from p_original_request_id then
    raise exception 'Recovery request ID belongs to another operation';
  end if;
  if found and existing.state in ('reserved', 'completed') then
    return query select existing.state,
      entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens,
      false;
    return;
  end if;

  if found and existing.state = 'released' then
    update public.embedding_requests set state='reserved', chunk_count=p_chunk_count,
      reserved_tokens=p_estimated_tokens, actual_tokens=null, created_at=now(), completed_at=null
      where account_id=current_account_id and request_id=p_recovery_request_id;
  else
    insert into public.embedding_requests
      (account_id, request_id, chunk_count, reserved_tokens, charged_to_account, recovery_of_request_id)
      values (current_account_id, p_recovery_request_id, p_chunk_count, p_estimated_tokens, false, p_original_request_id);
  end if;

  return query select 'reserved'::public.embedding_request_state,
    entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens,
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
  if current_account_id is null or p_actual_tokens < 1 then raise exception 'Invalid completion'; end if;
  select * into entitlement from public.embedding_entitlements e where e.account_id=current_account_id for update;
  if not found then raise exception 'Embedding entitlement not found'; end if;
  select * into request_row from public.embedding_requests r
    where r.account_id=current_account_id and r.request_id=p_request_id for update;
  if not found or request_row.state <> 'reserved' then raise exception 'Embedding request cannot be completed'; end if;
  if p_actual_tokens > request_row.reserved_tokens then raise exception 'Actual embedding usage exceeds its safe reservation'; end if;
  if request_row.charged_to_account then
    update public.embedding_entitlements
      set reserved_tokens=reserved_tokens-request_row.reserved_tokens,
          used_tokens=used_tokens+p_actual_tokens, updated_at=now()
      where account_id=current_account_id;
  end if;
  update public.embedding_requests set state='completed', actual_tokens=p_actual_tokens, completed_at=now()
    where account_id=current_account_id and request_id=p_request_id;
end;
$$;

create or replace function public.release_embedding_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  current_account_id uuid := auth.uid();
  entitlement public.embedding_entitlements%rowtype;
  request_row public.embedding_requests%rowtype;
begin
  if current_account_id is null then raise exception 'Unauthenticated EditorLM account'; end if;
  select * into entitlement from public.embedding_entitlements e where e.account_id=current_account_id for update;
  if not found then return; end if;
  select * into request_row from public.embedding_requests r
    where r.account_id=current_account_id and r.request_id=p_request_id for update;
  if found and request_row.state='reserved' then
    if request_row.charged_to_account then
      update public.embedding_entitlements set reserved_tokens=reserved_tokens-request_row.reserved_tokens, updated_at=now()
        where account_id=current_account_id;
    end if;
    update public.embedding_requests set state='released'
      where account_id=current_account_id and request_id=p_request_id;
  end if;
end;
$$;
