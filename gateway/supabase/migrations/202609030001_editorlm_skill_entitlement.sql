-- Separate entitlement and bounded request rate for complete managed-skill delivery.
create table if not exists public.skill_entitlements (
  account_id uuid primary key references public.editorlm_accounts(id) on delete cascade,
  enabled boolean not null default true,
  plan text not null default 'beta',
  expires_at timestamptz
);

create table if not exists public.skill_rate_limits (
  account_id uuid primary key references public.editorlm_accounts(id) on delete cascade,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0)
);

insert into public.skill_entitlements (account_id)
select id from public.editorlm_accounts
on conflict (account_id) do nothing;

alter table public.skill_entitlements enable row level security;
alter table public.skill_rate_limits enable row level security;
revoke all on public.skill_entitlements from anon, authenticated;
revoke all on public.skill_rate_limits from anon, authenticated;

create or replace function public.authorize_skill_request()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  current_account_id uuid := auth.uid();
  current_count integer;
begin
  if current_account_id is null then
    return 'unauthenticated';
  end if;
  if not exists (
    select 1
    from public.editorlm_accounts a
    join public.skill_entitlements e on e.account_id = a.id
    where a.id = current_account_id
      and a.status = 'active'
      and e.enabled
      and (e.expires_at is null or e.expires_at > now())
  ) then
    return 'entitlement_required';
  end if;

  insert into public.skill_rate_limits (account_id, request_count)
    values (current_account_id, 0)
    on conflict (account_id) do nothing;
  update public.skill_rate_limits
    set window_started_at = case when window_started_at <= now() - interval '1 minute' then now() else window_started_at end,
        request_count = case when window_started_at <= now() - interval '1 minute' then 1 else request_count + 1 end
    where account_id = current_account_id
    returning request_count into current_count;
  if current_count > 60 then
    return 'rate_limited';
  end if;
  return 'allowed';
end;
$$;

revoke all on function public.authorize_skill_request() from public, anon;
grant execute on function public.authorize_skill_request() to authenticated;
