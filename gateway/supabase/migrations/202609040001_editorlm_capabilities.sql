-- Stage 21: server-owned capability catalog, immutable releases and account eligibility.
-- Project activation remains local and is intentionally absent from these tables.
create table if not exists public.capability_catalog (
  capability_id text primary key check (capability_id ~ '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$'),
  category text not null check (category in ('core', 'provider', 'expertise', 'ocr-language')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.capability_releases (
  capability_id text not null references public.capability_catalog(capability_id) on delete restrict,
  version text not null check (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  status text not null check (status in ('published', 'revoked', 'superseded', 'restricted')),
  signed_envelope jsonb not null,
  published_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (capability_id, version),
  check ((status = 'revoked') = (revoked_at is not null))
);

create table if not exists public.account_capability_entitlements (
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  capability_id text not null references public.capability_catalog(capability_id) on delete restrict,
  eligible boolean not null default true,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (account_id, capability_id)
);

-- Release bytes are permanent. Revocation changes availability, not historical content.
create or replace function public.guard_editorlm_capability_release()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'capability_release_immutable';
  end if;
  if new.capability_id is distinct from old.capability_id
     or new.version is distinct from old.version
     or new.signed_envelope is distinct from old.signed_envelope
     or new.published_at is distinct from old.published_at then
    raise exception 'capability_release_immutable';
  end if;
  if old.status = 'revoked' and new.status <> 'revoked' then
    raise exception 'capability_release_revoked';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_editorlm_capability_release on public.capability_releases;
create trigger guard_editorlm_capability_release
before update or delete on public.capability_releases
for each row execute function public.guard_editorlm_capability_release();
revoke all on function public.guard_editorlm_capability_release() from public, anon, authenticated;

alter table public.capability_catalog enable row level security;
alter table public.capability_releases enable row level security;
alter table public.account_capability_entitlements enable row level security;
revoke all on public.capability_catalog from anon, authenticated;
revoke all on public.capability_releases from anon, authenticated;
revoke all on public.account_capability_entitlements from anon, authenticated;

insert into public.capability_catalog (capability_id, category) values
  ('editorlm.core', 'core'),
  ('provider.codex', 'provider'),
  ('provider.claude-code', 'provider'),
  ('medical.il-disability', 'expertise'),
  ('ocr.eng', 'ocr-language'),
  ('ocr.heb', 'ocr-language'),
  ('ocr.fra', 'ocr-language')
on conflict (capability_id) do update set category = excluded.category;

-- Existing active accounts are eligible for the initial catalog. Eligibility never activates a package.
insert into public.account_capability_entitlements (account_id, capability_id)
select account.id, capability.capability_id
from public.editorlm_accounts account
cross join public.capability_catalog capability
where account.status = 'active' and capability.active
on conflict (account_id, capability_id) do nothing;

-- Additive provisioning: do not replace signup, invitations or embedding allowances.
insert into public.skill_entitlements (account_id)
select id from public.editorlm_accounts where status = 'active'
on conflict (account_id) do nothing;

create or replace function public.provision_editorlm_capability_entitlements()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'active' then return new; end if;

  insert into public.skill_entitlements (account_id)
  values (new.id)
  on conflict (account_id) do nothing;

  insert into public.account_capability_entitlements (account_id, capability_id)
  select new.id, capability_id
  from public.capability_catalog
  where active
  on conflict (account_id, capability_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_editorlm_account_capability_eligibility on public.editorlm_accounts;
create trigger on_editorlm_account_capability_eligibility
after insert or update of status on public.editorlm_accounts
for each row execute function public.provision_editorlm_capability_entitlements();
revoke all on function public.provision_editorlm_capability_entitlements() from public, anon, authenticated;

create or replace function public.authorize_capability_request(requested_capability_id text, requested_version text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  current_account_id uuid := auth.uid();
  release_status text;
begin
  if current_account_id is null then return 'unauthenticated'; end if;
  if requested_capability_id is null or requested_version is null then return 'invalid_request'; end if;
  if not exists (
    select 1
    from public.editorlm_accounts account
    join public.skill_entitlements skill on skill.account_id = account.id
    join public.account_capability_entitlements entitlement on entitlement.account_id = account.id
    join public.capability_catalog catalog on catalog.capability_id = entitlement.capability_id
    where account.id = current_account_id
      and account.status = 'active'
      and skill.enabled and (skill.expires_at is null or skill.expires_at > now())
      and catalog.active
      and entitlement.capability_id = requested_capability_id
      and entitlement.eligible
      and (entitlement.expires_at is null or entitlement.expires_at > now())
  ) then return 'capability_entitlement_required'; end if;

  select status into release_status
  from public.capability_releases
  where capability_id = requested_capability_id and version = requested_version;
  if release_status is null then return 'capability_release_not_found'; end if;
  if release_status = 'revoked' then return 'capability_release_revoked'; end if;
  if release_status not in ('published', 'superseded') then return 'capability_release_unavailable'; end if;
  return 'allowed';
end;
$$;

revoke all on function public.authorize_capability_request(text, text) from public, anon;
grant execute on function public.authorize_capability_request(text, text) to authenticated;

create or replace function public.list_capability_releases()
returns table (capability_id text, category text, version text, signed_envelope jsonb, release_status text)
language sql
security definer
set search_path = public
as $$
  select catalog.capability_id, catalog.category, release.version, release.signed_envelope, release.status
  from public.capability_catalog catalog
  join public.capability_releases release on release.capability_id = catalog.capability_id
  join public.account_capability_entitlements entitlement on entitlement.capability_id = catalog.capability_id
  join public.editorlm_accounts account on account.id = entitlement.account_id
  join public.skill_entitlements skill on skill.account_id = account.id
  where account.id = auth.uid()
    and account.status = 'active'
    and skill.enabled and (skill.expires_at is null or skill.expires_at > now())
    and catalog.active
    and entitlement.eligible
    and (entitlement.expires_at is null or entitlement.expires_at > now())
    and release.status in ('published', 'superseded')
  order by catalog.category, catalog.capability_id, release.published_at desc;
$$;

revoke all on function public.list_capability_releases() from public, anon;
grant execute on function public.list_capability_releases() to authenticated;
