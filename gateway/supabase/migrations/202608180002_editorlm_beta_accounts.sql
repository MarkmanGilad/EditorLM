-- EditorLM beta access. This stores account and allowance state only.
-- Do not add source files, source paths, chunks, summaries, vectors, or Codex data.

create table public.editorlm_invites (
  email text primary key check (email = lower(email)),
  allowance_tokens bigint not null check (allowance_tokens >= 0),
  period_ends_at timestamptz,
  created_at timestamptz not null default now(),
  redeemed_at timestamptz
);

alter table public.editorlm_invites enable row level security;

create or replace function public.create_editorlm_account_for_user()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  invitation public.editorlm_invites%rowtype;
  has_invitation boolean;
begin
  select * into invitation
    from public.editorlm_invites
    where email = lower(new.email)
      and (period_ends_at is null or period_ends_at > now())
    for update;
  has_invitation := found;

  insert into public.editorlm_accounts (id, status)
    values (new.id, case when has_invitation then 'active'::public.editorlm_account_status else 'invited'::public.editorlm_account_status end)
    on conflict (id) do nothing;

  insert into public.embedding_entitlements (account_id, allowance_tokens, period_ends_at)
    values (new.id, coalesce(invitation.allowance_tokens, 0), invitation.period_ends_at)
    on conflict (account_id) do nothing;

  if has_invitation then
    update public.editorlm_invites set redeemed_at = coalesce(redeemed_at, now())
      where email = invitation.email;
  end if;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_editorlm_account_for_user();

-- Backfill accounts if any Auth users existed before this migration.
insert into public.editorlm_accounts (id, status)
  select u.id,
    case when i.email is null then 'invited'::public.editorlm_account_status else 'active'::public.editorlm_account_status end
  from auth.users u
  left join public.editorlm_invites i on i.email = lower(u.email)
    and (i.period_ends_at is null or i.period_ends_at > now())
  on conflict (id) do nothing;

insert into public.embedding_entitlements (account_id, allowance_tokens, period_ends_at)
  select a.id, coalesce(i.allowance_tokens, 0), i.period_ends_at
  from public.editorlm_accounts a
  join auth.users u on u.id = a.id
  left join public.editorlm_invites i on i.email = lower(u.email)
    and (i.period_ends_at is null or i.period_ends_at > now())
  on conflict (account_id) do nothing;

create or replace function public.get_current_editorlm_account()
returns table (status public.editorlm_account_status, allowance_tokens bigint, used_tokens bigint, reserved_tokens bigint)
language sql security definer set search_path = public stable as $$
  select a.status, e.allowance_tokens, e.used_tokens, e.reserved_tokens
  from public.editorlm_accounts a
  join public.embedding_entitlements e on e.account_id = a.id
  where a.id = auth.uid();
$$;
