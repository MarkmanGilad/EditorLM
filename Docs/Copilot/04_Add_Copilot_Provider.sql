-- REVIEW ONLY: production execution requires separate explicit owner approval.
-- Target: the current accounts baseline, not the historical migration chain.
-- Adds one catalog identity. Does not publish packages or grant account entitlements.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
lock table public.capability_catalog in share row exclusive mode;
do $copilot$
begin
  if exists (select 1 from public.capability_catalog
             where capability_id = 'provider.github-copilot'
             and (category <> 'provider' or active is not true)) then
    raise exception 'copilot_catalog_conflict_preserved';
  end if;
end
$copilot$;
insert into public.capability_catalog (capability_id, category)
values ('provider.github-copilot', 'provider')
on conflict (capability_id) do nothing;
select capability_id, category, active from public.capability_catalog
where capability_id = 'provider.github-copilot';
commit;
