-- Billing plan foundation. No existing balances, assignments or Auth rows change.
-- Website signup/grants and paid subscriptions are separate implementation steps.

alter table public.embedding_service_config
  add column legacy_entitlement_fallback_enabled boolean not null default true;

create table public.editorlm_tracks (
  id uuid primary key,
  name text not null check (length(btrim(name)) between 1 and 120),
  is_public boolean not null,
  active boolean not null,
  revision integer not null check (revision > 0)
);
create table public.editorlm_plans (
  id uuid primary key,
  track_id uuid not null references public.editorlm_tracks(id),
  is_public boolean not null,
  active boolean not null,
  revision integer not null check (revision > 0)
);
create table public.editorlm_plan_versions (
  plan_id uuid not null references public.editorlm_plans(id),
  revision integer not null check (revision > 0),
  name text not null check (length(btrim(name)) between 1 and 120),
  kind text not null check (kind in ('trial', 'personal', 'company')),
  tokens bigint not null check (tokens between 0 and 1000000000000),
  duration_unit text not null check (duration_unit in ('day', 'month')),
  duration_count integer not null check (duration_count between 1 and 120),
  capability_ids text[] not null,
  created_at timestamptz not null default now(),
  primary key (plan_id, revision)
);
create table public.editorlm_plan_assignments (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  plan_id uuid not null,
  plan_revision integer not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  revoked_at timestamptz,
  source text not null check (source in ('admin', 'signup', 'invitation')),
  created_at timestamptz not null default now(),
  foreign key (plan_id, plan_revision) references public.editorlm_plan_versions(plan_id, revision),
  check (ends_at > starts_at)
);
create index editorlm_plan_assignment_account on public.editorlm_plan_assignments(account_id, ends_at);

create function public.guard_editorlm_plan_version() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'plan_version_immutable'; end;
$$;
create trigger editorlm_plan_version_immutable before update or delete on public.editorlm_plan_versions
  for each row execute function public.guard_editorlm_plan_version();
create trigger editorlm_plan_version_no_truncate before truncate on public.editorlm_plan_versions
  for each statement execute function public.guard_editorlm_plan_version();

-- Stable account history makes the beta exception unavailable after any assignment.
create function editorlm_private.legacy_plan_access(p_account_id uuid) returns boolean
language sql security definer set search_path = '' stable as $$
  select coalesce((select c.legacy_entitlement_fallback_enabled
    from public.embedding_service_config c where c.singleton), false)
    and not exists(select 1 from public.editorlm_plan_assignments a where a.account_id=p_account_id);
$$;
create function editorlm_private.plan_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path = '' stable as $$
  select exists(select 1 from public.editorlm_plan_assignments a where a.account_id=p_account_id
    and a.revoked_at is null and a.starts_at <= now() and a.ends_at > now())
    or editorlm_private.legacy_plan_access(p_account_id);
$$;
create function editorlm_private.active_verified_account(p_account_id uuid) returns boolean
language sql security definer set search_path = '' stable as $$
  select exists(select 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=p_account_id and a.auth_user_id=p_account_id and a.status='active' and u.email_confirmed_at is not null);
$$;
create or replace function editorlm_private.managed_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path = '' stable as $$
  select editorlm_private.active_verified_account(p_account_id)
    and editorlm_private.plan_access_allowed(p_account_id)
    and exists(select 1 from public.skill_entitlements s where s.account_id=p_account_id
      and s.enabled and (s.expires_at is null or s.expires_at > now()));
$$;

create function editorlm_private.plan_capability_allowed(p_account_id uuid, p_capability_id text) returns boolean
language sql security definer set search_path = '' stable as $$
  select exists(select 1 from public.capability_catalog c where c.capability_id=p_capability_id and c.active
    and editorlm_private.active_verified_account(p_account_id)
    and (c.category <> 'expertise' or (
      editorlm_private.managed_access_allowed(p_account_id)
      and exists(select 1 from public.account_capability_entitlements e
        where e.account_id=p_account_id and e.capability_id=p_capability_id and e.eligible
          and (e.expires_at is null or e.expires_at > now()))
      and (editorlm_private.legacy_plan_access(p_account_id) or exists(
        select 1 from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
          on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
        where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now()
          and p_capability_id=any(v.capability_ids))))));
$$;
create or replace function public.authorize_capability_transport_request() returns text
language sql security definer set search_path = '' stable as $$
  select case when auth.uid() is null then 'unauthenticated'
    when editorlm_private.active_verified_account(auth.uid()) then 'allowed' else 'entitlement_required' end;
$$;
create or replace function public.authorize_capability_request(requested_capability_id text, requested_version text) returns text
language plpgsql security definer set search_path = '' stable as $$
declare release_state text;
begin
  if auth.uid() is null then return 'unauthenticated'; end if;
  if requested_capability_id is null or requested_version is null then return 'invalid_request'; end if;
  if not editorlm_private.plan_capability_allowed(auth.uid(), requested_capability_id) then return 'capability_entitlement_required'; end if;
  select status into release_state from public.capability_releases where capability_id=requested_capability_id and version=requested_version;
  return case when release_state is null then 'capability_release_not_found'
    when release_state='revoked' then 'capability_release_revoked'
    when release_state not in ('published','superseded') then 'capability_release_unavailable' else 'allowed' end;
end;
$$;
create or replace function public.list_capability_releases()
returns table(capability_id text, category text, version text, signed_envelope jsonb, release_status text)
language sql security definer set search_path = '' stable as $$
  select c.capability_id,c.category,r.version,r.signed_envelope,r.status
    from public.capability_catalog c join public.capability_releases r on r.capability_id=c.capability_id
    where editorlm_private.plan_capability_allowed(auth.uid(),c.capability_id)
      and r.status in ('published','superseded')
    order by c.category,c.capability_id,r.published_at desc;
$$;

-- Keep old unassigned accounts' existing eligibility; do not blanket-provision
-- new expertise publications. A plan edit never changes an assigned snapshot.
create or replace function public.provision_editorlm_capability_entitlements() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status<>'active' then return new; end if;
  insert into public.skill_entitlements(account_id) values(new.id) on conflict do nothing;
  insert into public.account_capability_entitlements(account_id,capability_id)
    select new.id,c.capability_id from public.capability_catalog c where c.active
      and (c.category<>'expertise' or editorlm_private.legacy_plan_access(new.id)) on conflict do nothing;
  return new;
end;
$$;
create or replace function public.provision_new_editorlm_capability() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.active and new.category<>'expertise' then
    insert into public.account_capability_entitlements(account_id,capability_id)
      select id,new.capability_id from public.editorlm_accounts where status='active' on conflict do nothing;
  end if;
  return new;
end;
$$;

create function editorlm_private.sync_plan_capabilities(p_account_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Only explicit assignment/extension calls this; no production backfill.
  update public.account_capability_entitlements e set eligible=false, expires_at=now()
    from public.capability_catalog c where c.capability_id=e.capability_id and c.category='expertise'
      and e.account_id=p_account_id;
  insert into public.account_capability_entitlements(account_id,capability_id,eligible,expires_at)
    select p_account_id,c.capability_id,true,max(a.ends_at)
    from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
      on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    join public.capability_catalog c on c.capability_id=any(v.capability_ids) and c.category='expertise'
    where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now()
    group by c.capability_id
    on conflict(account_id,capability_id) do update set eligible=true,expires_at=excluded.expires_at;
end;
$$;

-- New RPC: the original seven-column get_current_editorlm_account is untouched.
create function public.get_current_editorlm_plan() returns jsonb
language plpgsql security definer set search_path = '' stable as $$
declare result jsonb;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if not exists(select 1 from public.editorlm_accounts where id=auth.uid() and auth_user_id=auth.uid()) then
    raise exception 'account_not_found'; end if;
  select jsonb_build_object('assignment_id',a.id,'plan_id',a.plan_id,'revision',a.plan_revision,
    'name',v.name,'kind',v.kind,'tokens',v.tokens,'starts_at',a.starts_at,'ends_at',a.ends_at,
    'status',case when a.revoked_at is not null then 'revoked' when a.ends_at<=now() then 'expired'
      when a.starts_at>now() then 'scheduled' else 'active' end,'capability_ids',v.capability_ids)
    into result from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
      on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=auth.uid()
    order by (a.revoked_at is null and a.starts_at<=now() and a.ends_at>now()) desc,a.created_at desc,a.id limit 1;
  return jsonb_build_object('assignment',result,'service_allowed',editorlm_private.managed_access_allowed(auth.uid()),
    'legacy_fallback',editorlm_private.legacy_plan_access(auth.uid()),'as_of',now());
end;
$$;

-- Every payload is bound to its operation receipt as well as actor and reason.
-- Global operation lock prevents duplicate IDs racing on different targets.
create function editorlm_private.billing_action(p_name text,p_payload jsonb) returns text
language sql immutable set search_path = '' as $$
  select p_name||':'||encode(sha256(convert_to(p_payload::text,'UTF8')),'hex');
$$;
create function editorlm_private.billing_admin_begin(p_action_id uuid,p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.require_admin();
begin
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then
    raise exception 'invalid_admin_action'; end if;
  -- Configuration precedes account/entitlement locks throughout the service.
  perform 1 from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  return actor;
end;
$$;
create function editorlm_private.billing_admin_finish(p_id uuid,p_actor uuid,p_target uuid,p_action text,p_reason text,p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result)
    values(p_actor,p_target,'billing:'||p_id::text,p_action,btrim(p_reason),p_result::text);
  update editorlm_private.admin_operation_receipts set service_lifetime=true
    where operation_key='billing:'||p_id::text and p_target is null;
  return p_result;
end;
$$;

create function public.admin_set_editorlm_legacy_fallback(p_enabled boolean,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; old_value boolean;
  action text:=editorlm_private.billing_action('legacy_fallback',jsonb_build_array(p_enabled));
begin
  if p_enabled is null then raise exception 'invalid_admin_action'; end if;
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  select legacy_entitlement_fallback_enabled into old_value from public.embedding_service_config where singleton;
  update public.embedding_service_config set legacy_entitlement_fallback_enabled=p_enabled,updated_at=now() where singleton;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('before',old_value,'enabled',p_enabled));
end;
$$;

create function public.admin_put_editorlm_track(p_id uuid,p_name text,p_public boolean,p_active boolean,
  p_expected_revision integer,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; revision_now integer;
  action text:=editorlm_private.billing_action('put_track',jsonb_build_array(p_id,p_name,p_public,p_active,p_expected_revision));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or p_name is null or length(btrim(p_name)) not between 1 and 120
    or p_public is null or p_active is null or p_expected_revision is null then raise exception 'invalid_plan'; end if;
  select revision into revision_now from public.editorlm_tracks where id=p_id for update;
  if coalesce(revision_now,0)<>p_expected_revision then raise exception 'plan_revision_conflict'; end if;
  insert into public.editorlm_tracks(id,name,is_public,active,revision) values(p_id,btrim(p_name),p_public,p_active,p_expected_revision+1)
    on conflict(id) do update set name=excluded.name,is_public=excluded.is_public,active=excluded.active,revision=excluded.revision;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('id',p_id,'revision',p_expected_revision+1));
end;
$$;

create function public.admin_put_editorlm_plan(p_id uuid,p_track_id uuid,p_name text,p_kind text,p_tokens bigint,
  p_duration_unit text,p_duration_count integer,p_capability_ids text[],p_public boolean,p_active boolean,
  p_expected_revision integer,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; revision_now integer;
  action text:=editorlm_private.billing_action('put_plan',jsonb_build_array(p_id,p_track_id,p_name,p_kind,p_tokens,
    p_duration_unit,p_duration_count,p_capability_ids,p_public,p_active,p_expected_revision));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or p_name is null or length(btrim(p_name)) not between 1 and 120
    or p_kind is null or p_kind not in ('trial','personal','company') or p_tokens is null or p_tokens not between 0 and 1000000000000
    or p_duration_unit is null or p_duration_unit not in ('day','month') or p_duration_count is null or p_duration_count not between 1 and 120
    or p_capability_ids is null or cardinality(p_capability_ids)>100 or p_public is null or p_active is null
    or p_expected_revision is null then raise exception 'invalid_plan'; end if;
  if not exists(select 1 from public.editorlm_tracks where id=p_track_id and active) then raise exception 'track_unavailable'; end if;
  if exists(select 1 from unnest(p_capability_ids) c(id) where not exists(
    select 1 from public.capability_catalog where capability_id=c.id and category='expertise' and active))
    or cardinality(p_capability_ids)<>(select count(distinct id) from unnest(p_capability_ids) c(id)) then raise exception 'invalid_plan_capabilities'; end if;
  select revision into revision_now from public.editorlm_plans where id=p_id for update;
  if coalesce(revision_now,0)<>p_expected_revision then raise exception 'plan_revision_conflict'; end if;
  insert into public.editorlm_plans(id,track_id,is_public,active,revision) values(p_id,p_track_id,p_public,p_active,p_expected_revision+1)
    on conflict(id) do update set track_id=excluded.track_id,is_public=excluded.is_public,active=excluded.active,revision=excluded.revision;
  insert into public.editorlm_plan_versions(plan_id,revision,name,kind,tokens,duration_unit,duration_count,capability_ids)
    values(p_id,p_expected_revision+1,btrim(p_name),p_kind,p_tokens,p_duration_unit,p_duration_count,p_capability_ids);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('id',p_id,'revision',p_expected_revision+1));
end;
$$;

create function public.admin_assign_editorlm_plan(p_account_id uuid,p_plan_id uuid,p_expected_revision integer,
  p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  version_row public.editorlm_plan_versions%rowtype; account_row public.editorlm_accounts%rowtype; ending timestamptz;
  action text:=editorlm_private.billing_action('assign_plan',jsonb_build_array(p_plan_id,p_expected_revision));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,p_account_id,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  select * into account_row from public.editorlm_accounts where id=p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  if account_row.status<>'active' then raise exception 'account_inactive'; end if;
  if not editorlm_private.active_verified_account(p_account_id) then raise exception 'account_unverified'; end if;
  select v.* into version_row from public.editorlm_plans p join public.editorlm_tracks t on t.id=p.track_id
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
    where p.id=p_plan_id and p.active and t.active and p.revision=p_expected_revision;
  if not found then raise exception 'plan_unavailable'; end if;
  if version_row.kind<>'trial' then raise exception 'paid_plan_not_enabled'; end if;
  if exists(select 1 from public.editorlm_plan_assignments where account_id=p_account_id and revoked_at is null
    and ends_at>now()) then raise exception 'plan_assignment_exists'; end if;
  -- An assignment grants access only. Trial/manual token lots arrive with the
  -- signup stage; this operation must never duplicate the legacy signup credit.
  ending:=(now() at time zone 'UTC' + case when version_row.duration_unit='month'
    then make_interval(months=>version_row.duration_count) else make_interval(days=>version_row.duration_count) end) at time zone 'UTC';
  insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source)
    values(p_action_id,p_account_id,p_plan_id,p_expected_revision,now(),ending,'admin');
  perform editorlm_private.sync_plan_capabilities(p_account_id);
  return editorlm_private.billing_admin_finish(p_action_id,actor,p_account_id,action,p_reason,
    jsonb_build_object('assignment_id',p_action_id,'plan_id',p_plan_id,'revision',p_expected_revision,'ends_at',ending));
end;
$$;

create function public.admin_extend_editorlm_trial(p_assignment_id uuid,p_expected_end timestamptz,p_new_end timestamptz,
  p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  row_now public.editorlm_plan_assignments%rowtype; account_state public.editorlm_account_status;
  action text:=editorlm_private.billing_action('extend_trial',jsonb_build_array(p_assignment_id,p_expected_end,p_new_end));
begin
  select * into row_now from public.editorlm_plan_assignments where id=p_assignment_id;
  if not found then raise exception 'plan_unavailable'; end if;
  select status into account_state from public.editorlm_accounts where id=row_now.account_id for update;
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,row_now.account_id,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if account_state in ('closing','deleted') then raise exception 'account_closed'; end if;
  if row_now.revoked_at is not null or not exists(select 1 from public.editorlm_plan_versions v
    where (v.plan_id,v.revision)=(row_now.plan_id,row_now.plan_revision) and v.kind='trial') then raise exception 'plan_unavailable'; end if;
  if p_expected_end is distinct from row_now.ends_at then raise exception 'plan_revision_conflict'; end if;
  if p_new_end is null or p_new_end<=greatest(row_now.ends_at,now()) or p_new_end>now()+interval '10 years' then
    raise exception 'invalid_plan'; end if;
  if exists(select 1 from public.editorlm_plan_assignments a where a.account_id=row_now.account_id and a.id<>row_now.id
    and a.revoked_at is null and a.ends_at>now() and a.starts_at<p_new_end) then raise exception 'plan_assignment_exists'; end if;
  update public.editorlm_plan_assignments set ends_at=p_new_end where id=p_assignment_id;
  perform editorlm_private.sync_plan_capabilities(row_now.account_id);
  return editorlm_private.billing_admin_finish(p_action_id,actor,row_now.account_id,action,p_reason,
    jsonb_build_object('assignment_id',p_assignment_id,'before',row_now.ends_at,'ends_at',p_new_end));
end;
$$;

alter table public.editorlm_tracks enable row level security;
alter table public.editorlm_plans enable row level security;
alter table public.editorlm_plan_versions enable row level security;
alter table public.editorlm_plan_assignments enable row level security;
revoke all on public.editorlm_tracks,public.editorlm_plans,public.editorlm_plan_versions,public.editorlm_plan_assignments
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on all functions in schema editorlm_private from public,anon,authenticated,service_role,editorlm_account_web;
do $$ declare signature regprocedure; begin
  for signature in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('guard_editorlm_plan_version','get_current_editorlm_plan',
      'admin_set_editorlm_legacy_fallback','admin_put_editorlm_track','admin_put_editorlm_plan',
      'admin_assign_editorlm_plan','admin_extend_editorlm_trial') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role,editorlm_account_web',signature);
    if signature::text not like '%guard_editorlm_plan_version%' then
      execute format('grant execute on function %s to authenticated',signature);
    end if;
  end loop;
end $$;
