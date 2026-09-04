-- Capability installation traffic must not consume the agent's managed-skill
-- request budget. Per-release entitlement remains separately enforced.
create or replace function public.authorize_capability_transport_request()
returns text language sql security definer set search_path = public stable
as $$
  select case
    when auth.uid() is null then 'unauthenticated'
    when exists (
      select 1 from public.editorlm_accounts a
      join public.skill_entitlements e on e.account_id = a.id
      where a.id = auth.uid() and a.status = 'active' and e.enabled
        and (e.expires_at is null or e.expires_at > now())
    ) then 'allowed' else 'entitlement_required' end;
$$;
revoke all on function public.authorize_capability_transport_request() from public, anon;
grant execute on function public.authorize_capability_transport_request() to authenticated;

create or replace function public.block_editorlm_capability_release_truncate()
returns trigger language plpgsql set search_path = public
as $$ begin raise exception 'capability_release_immutable'; end; $$;
drop trigger if exists block_editorlm_capability_release_truncate on public.capability_releases;
create trigger block_editorlm_capability_release_truncate before truncate on public.capability_releases
for each statement execute function public.block_editorlm_capability_release_truncate();
revoke all on function public.block_editorlm_capability_release_truncate() from public, anon, authenticated;

create or replace function public.provision_new_editorlm_capability()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.active then
    insert into public.account_capability_entitlements (account_id, capability_id)
    select id, new.capability_id from public.editorlm_accounts where status = 'active'
    on conflict (account_id, capability_id) do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists on_editorlm_capability_catalog_insert on public.capability_catalog;
create trigger on_editorlm_capability_catalog_insert after insert on public.capability_catalog
for each row execute function public.provision_new_editorlm_capability();
revoke all on function public.provision_new_editorlm_capability() from public, anon, authenticated;

comment on function public.create_editorlm_account_for_user() is
  'Creates invitation/account and embedding entitlement. Managed-skill and capability eligibility are added by on_editorlm_account_capability_eligibility.';
