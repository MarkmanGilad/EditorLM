-- Capability publication remains independent of credit balances. The closed
-- beta grants catalog eligibility, not automatic project activation or purchase.
create table public.capability_catalog (
  capability_id text primary key check (capability_id ~ '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$'),
  category text not null check (category in ('core', 'provider', 'expertise', 'ocr-language')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table public.capability_releases (
  capability_id text not null references public.capability_catalog(capability_id) on delete restrict,
  version text not null check (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'),
  status text not null check (status in ('published', 'revoked', 'superseded', 'restricted')),
  signed_envelope jsonb not null,
  published_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (capability_id, version),
  check ((status = 'revoked') = (revoked_at is not null))
);
create table public.account_capability_entitlements (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  capability_id text not null references public.capability_catalog(capability_id) on delete restrict,
  eligible boolean not null default true,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (account_id, capability_id)
);

create function editorlm_private.managed_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path = '' stable as $$
  select exists(select 1 from public.editorlm_accounts a
    join auth.users u on u.id = a.auth_user_id
    join public.skill_entitlements s on s.account_id = a.id
    where a.id = p_account_id and a.auth_user_id = p_account_id and u.email_confirmed_at is not null
      and a.status = 'active' and s.enabled and (s.expires_at is null or s.expires_at > now()));
$$;
create function public.authorize_capability_transport_request() returns text
language plpgsql security definer set search_path = '' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  return case when auth.uid() is null then 'unauthenticated'
    when editorlm_private.managed_access_allowed(auth.uid()) then 'allowed' else 'entitlement_required' end;
end;
$$;
create function public.authorize_skill_request() returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then return 'unauthenticated'; end if;
  if not editorlm_private.managed_access_allowed(auth.uid()) then return 'entitlement_required'; end if;
  if not editorlm_private.consume_rate(auth.uid(), 'skills', 60) then return 'rate_limited'; end if;
  return 'allowed';
end;
$$;
create function public.authorize_capability_request(requested_capability_id text, requested_version text) returns text
language plpgsql security definer set search_path = '' volatile as $$
declare release_state text;
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then return 'unauthenticated'; end if;
  if requested_capability_id is null or requested_version is null then return 'invalid_request'; end if;
  if not editorlm_private.managed_access_allowed(auth.uid()) or not exists (
    select 1 from public.account_capability_entitlements e join public.capability_catalog c on c.capability_id=e.capability_id
    where e.account_id=auth.uid() and e.capability_id=requested_capability_id and e.eligible
      and (e.expires_at is null or e.expires_at > now()) and c.active) then return 'capability_entitlement_required'; end if;
  select status into release_state from public.capability_releases where capability_id=requested_capability_id and version=requested_version;
  return case when release_state is null then 'capability_release_not_found'
    when release_state='revoked' then 'capability_release_revoked'
    when release_state not in ('published', 'superseded') then 'capability_release_unavailable' else 'allowed' end;
end;
$$;
create function public.list_capability_releases() returns table(capability_id text, category text, version text, signed_envelope jsonb, release_status text)
language sql security definer set search_path = '' stable as $$
  select c.capability_id, c.category, r.version, r.signed_envelope, r.status
    from public.capability_catalog c join public.capability_releases r on r.capability_id=c.capability_id
    join public.account_capability_entitlements e on e.capability_id=c.capability_id
    where editorlm_private.managed_access_allowed(auth.uid()) and e.account_id=auth.uid()
      and c.active and e.eligible and (e.expires_at is null or e.expires_at > now()) and r.status in ('published', 'superseded')
    order by c.category, c.capability_id, r.published_at desc;
$$;
create function public.provision_editorlm_capability_entitlements() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'active' then return new; end if;
  insert into public.skill_entitlements(account_id) values(new.id) on conflict do nothing;
  insert into public.account_capability_entitlements(account_id, capability_id)
    select new.id, capability_id from public.capability_catalog where active on conflict do nothing;
  return new;
end;
$$;
create trigger on_editorlm_account_capability_eligibility after insert or update of status on public.editorlm_accounts
  for each row execute function public.provision_editorlm_capability_entitlements();
create function public.provision_new_editorlm_capability() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.active then
    insert into public.account_capability_entitlements(account_id, capability_id)
      select id, new.capability_id from public.editorlm_accounts where status='active' on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger on_editorlm_capability_catalog_insert after insert on public.capability_catalog
  for each row execute function public.provision_new_editorlm_capability();
create function public.guard_editorlm_capability_release() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then raise exception 'capability_release_immutable'; end if;
  if new.capability_id is distinct from old.capability_id or new.version is distinct from old.version
    or new.signed_envelope is distinct from old.signed_envelope or new.published_at is distinct from old.published_at then
    raise exception 'capability_release_immutable';
  end if;
  if old.status='revoked' and new.status <> 'revoked' then raise exception 'capability_release_revoked'; end if;
  return new;
end;
$$;
create trigger guard_editorlm_capability_release before update or delete on public.capability_releases
  for each row execute function public.guard_editorlm_capability_release();
create trigger block_editorlm_capability_release_truncate before truncate on public.capability_releases
  for each statement execute function public.guard_editorlm_capability_release();
insert into public.capability_catalog(capability_id, category) values
  ('editorlm.core', 'core'), ('provider.codex', 'provider'), ('provider.claude-code', 'provider'), ('provider.github-copilot', 'provider'),
  ('medical.il-disability', 'expertise'), ('ocr.eng', 'ocr-language'), ('ocr.heb', 'ocr-language'), ('ocr.fra', 'ocr-language');

alter table public.capability_catalog enable row level security;
alter table public.capability_releases enable row level security;
alter table public.account_capability_entitlements enable row level security;
revoke all on public.capability_catalog, public.capability_releases, public.account_capability_entitlements from public, anon, authenticated, service_role;
do $$ declare signature regprocedure; begin
  for signature in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('authorize_capability_transport_request', 'authorize_skill_request',
      'authorize_capability_request', 'list_capability_releases', 'provision_editorlm_capability_entitlements',
      'provision_new_editorlm_capability', 'guard_editorlm_capability_release') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', signature);
  end loop;
end $$;
grant execute on function public.authorize_capability_transport_request(), public.authorize_skill_request(),
  public.authorize_capability_request(text, text), public.list_capability_releases() to authenticated;
