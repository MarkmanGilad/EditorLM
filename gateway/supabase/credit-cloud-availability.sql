-- Shared product availability. This module never opens registration, grants
-- credit, changes an account, or deletes a workspace/disk.
create function editorlm_private.cloud_unmetered(p_account_id uuid,p_resource text default null) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.desktop_unmetered(p_account_id) and exists(
    select 1 from editorlm_private.desktop_free_access f
    join public.editorlm_plan_assignments a on a.id=f.cloud_assignment_id and a.account_id=f.account_id
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where f.account_id=p_account_id and f.enabled and a.revoked_at is null and a.starts_at<=now()
      and v.deployment='cloud' and (p_resource is null or v.machine_resource=p_resource))
$$;
revoke all on function editorlm_private.cloud_unmetered(uuid,text) from public,anon,authenticated,service_role,editorlm_account_web;

create table editorlm_private.cloud_service_policy (
  revision integer primary key check(revision>0),
  enabled boolean not null,
  effective_at timestamptz not null default clock_timestamp(),
  changed_by uuid references public.editorlm_accounts(id),
  reason text not null check(length(btrim(reason)) between 1 and 300)
);
insert into editorlm_private.cloud_service_policy values(1,true,clock_timestamp(),null,'Existing cloud availability');
revoke all on editorlm_private.cloud_service_policy from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.cloud_available() returns boolean language sql stable set search_path='' as $$
  select coalesce((select enabled from editorlm_private.cloud_service_policy order by revision desc limit 1),false)
$$;

create function public.get_editorlm_cloud_availability() returns jsonb
language plpgsql security definer set search_path='' stable as $$
begin
  -- PostgREST executes STABLE RPCs in a read-only transaction. Authorization
  -- for this read must not take the account's write lock.
  if not editorlm_private.active_verified_account(auth.uid()) then raise exception 'account_inactive'; end if;
  return (select jsonb_build_object('enabled',enabled,'revision',revision,'effective_at',effective_at)
    from editorlm_private.cloud_service_policy order by revision desc limit 1);
end $$;

create function public.admin_get_editorlm_cloud_availability() returns jsonb
language plpgsql security definer set search_path='' stable as $$
begin
  perform editorlm_private.require_admin();
  return jsonb_build_object('history',(select jsonb_agg(to_jsonb(p) order by revision desc)
    from (select * from editorlm_private.cloud_service_policy order by revision desc limit 20) p));
end $$;

create function public.admin_put_editorlm_cloud_availability(p_enabled boolean,p_expected_revision integer,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; revision_ integer;
  action_ text:=editorlm_private.billing_action('cloud_availability',jsonb_build_array(p_enabled,p_expected_revision)); result_ jsonb;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_enabled is null or p_expected_revision is null then raise exception 'cloud_availability_invalid'; end if;
  perform pg_advisory_xact_lock(hashtext('editorlm:cloud-service-policy'));
  select revision into revision_ from editorlm_private.cloud_service_policy order by revision desc limit 1;
  if revision_<>p_expected_revision then raise exception 'plan_revision_conflict'; end if;
  insert into editorlm_private.cloud_service_policy(revision,enabled,changed_by,reason)
    values(revision_+1,p_enabled,actor,btrim(p_reason)) returning jsonb_build_object(
      'revision',revision,'enabled',enabled,'effective_at',effective_at) into result_;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result_);
end $$;

create function editorlm_web.machine_cloud_availability(p_controller_id uuid) returns jsonb
language plpgsql security definer set search_path='' stable as $$
begin
  if not exists(select 1 from editorlm_private.machine_provisioning_keys
    where enabled and p_controller_id=any(controller_ids)) then raise exception 'machine_binding_invalid'; end if;
  return (select jsonb_build_object('controller_id',p_controller_id,'enabled',enabled,'revision',revision,
    'observed_at',clock_timestamp()) from editorlm_private.cloud_service_policy order by revision desc limit 1);
end $$;

create function editorlm_web.public_trial_cloud_availability() returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.cloud_available()
$$;

-- Replace in place: existing prepared callers retain the same function OID.
create or replace function editorlm_private.assignment_access_allowed(p_assignment uuid,p_at timestamptz default now()) returns boolean
language sql security definer set search_path='' stable as $$
  select exists(select 1 from public.editorlm_plan_assignments a where a.id=p_assignment
    and a.revoked_at is null and a.starts_at<=p_at
    and editorlm_private.assignment_payment_allowed(a.id)
    and not exists(select 1 from editorlm_private.settled_purchases p
      join editorlm_private.payment_subscriptions s on (s.environment,s.subscription_id)=(p.environment,p.subscription_id)
      where p.assignment_id=a.id and s.state='ended')
    and (a.ends_at>p_at or editorlm_private.assignment_retrying(a.id,p_at))) or exists(
    select 1 from editorlm_private.desktop_free_access f
    join public.editorlm_plan_assignments a on a.id=f.cloud_assignment_id and a.account_id=f.account_id
    where a.id=p_assignment and a.revoked_at is null and a.starts_at<=p_at and f.enabled
      and editorlm_private.cloud_unmetered(f.account_id))
$$;

create or replace function editorlm_private.machine_plan_access_allowed(p_account_id uuid,p_resource text,p_disk_gib integer) returns boolean
language sql stable set search_path=pg_catalog as $$
  select editorlm_private.cloud_available() and p_disk_gib>0 and exists(
    select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    cross join lateral editorlm_private.addon_cloud_resources(p_account_id,v.machine_resource,v.disk_gib) r
    where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,clock_timestamp())
      and v.deployment='cloud' and p_resource in (v.machine_resource,r->>'resource')
      and ((r->>'disk_gib')::integer>=p_disk_gib or exists(
        select 1 from editorlm_private.machine_billing_bindings b
        join editorlm_private.machine_disk_observations d
          on (d.account_id,d.binding_revision,d.controller_id,d.workspace_id,d.instance_id,d.disk_gib)
            =(b.account_id,b.revision,b.controller_id,b.workspace_id,b.instance_id,b.disk_gib)
        where b.account_id=p_account_id and b.resource=p_resource and b.disk_gib=p_disk_gib
          and b.enabled and b.target='dedicated-test')))
$$;

create or replace function editorlm_private.machine_provisioning_offer(p_account_id uuid) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare offer jsonb; available integer;
begin
  perform editorlm_private.active_account(p_account_id);
  if not editorlm_private.cloud_available() then return jsonb_build_object('error','machine_access_disabled'); end if;
  select count(*),jsonb_agg(jsonb_build_object('account_id',a.account_id,'assignment_id',a.id,
    'plan_id',a.plan_id,'plan_revision',a.plan_revision)||editorlm_private.addon_cloud_resources(p_account_id,v.machine_resource,v.disk_gib))->0
    into available,offer from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,clock_timestamp()) and v.deployment='cloud';
  if available<>1 then return jsonb_build_object('error','entitlement_required'); end if;
  perform editorlm_private.active_credit_rate('machine',offer->>'resource');
  return offer;
end $$;

revoke all on function editorlm_private.cloud_available(),editorlm_private.assignment_access_allowed(uuid,timestamptz),
  editorlm_private.machine_plan_access_allowed(uuid,text,integer),editorlm_private.machine_provisioning_offer(uuid),
  editorlm_web.machine_cloud_availability(uuid),editorlm_web.public_trial_cloud_availability(),public.get_editorlm_cloud_availability(),
  public.admin_get_editorlm_cloud_availability(),public.admin_put_editorlm_cloud_availability(boolean,integer,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.machine_cloud_availability(uuid) to editorlm_account_web;
grant execute on function editorlm_web.public_trial_cloud_availability() to editorlm_account_web;
grant execute on function public.get_editorlm_cloud_availability(),public.admin_get_editorlm_cloud_availability(),
  public.admin_put_editorlm_cloud_availability(boolean,integer,uuid,text) to authenticated;
