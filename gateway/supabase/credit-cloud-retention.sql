-- Fresh-only, versioned cloud resource policy. No resource action is performed.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.billing_admin_begin(uuid,text)') is null
    then raise exception 'cloud_retention_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.cloud_retention_policy_versions (
  revision integer primary key check(revision>0),
  definition jsonb not null,
  effective_at timestamptz not null unique check(isfinite(effective_at)),
  changed_by uuid references public.editorlm_accounts(id) on delete restrict,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  check((revision=1 and changed_by is null) or (revision>1 and changed_by is not null))
);
revoke all on editorlm_private.cloud_retention_policy_versions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.check_cloud_retention_policy(p_value jsonb) returns void
language plpgsql immutable set search_path=pg_catalog as $$
declare fields text[]:=array['archive_after_hours','trial_retention_days','trial_first_notice_days',
  'trial_final_notice_days','empty_trial_retention_days','empty_trial_notice_days']; item text;
begin
  if p_value is null or jsonb_typeof(p_value)<>'object' or not p_value ?& fields
    or p_value-fields<>'{}'::jsonb then raise exception 'cloud_retention_invalid'; end if;
  foreach item in array fields loop
    if jsonb_typeof(p_value->item) is distinct from 'number'
      or p_value->>item !~ '^[1-9][0-9]{0,5}$' then raise exception 'cloud_retention_invalid'; end if;
  end loop;
  if (p_value->>'archive_after_hours')::integer>876000
    or (p_value->>'trial_retention_days')::integer>36500
    or (p_value->>'trial_retention_days')::integer<=(p_value->>'trial_first_notice_days')::integer
    or (p_value->>'trial_first_notice_days')::integer<=(p_value->>'trial_final_notice_days')::integer
    or (p_value->>'empty_trial_retention_days')::integer>(p_value->>'trial_retention_days')::integer
    or (p_value->>'empty_trial_retention_days')::integer<=(p_value->>'empty_trial_notice_days')::integer
    then raise exception 'cloud_retention_invalid'; end if;
end $$;

create function editorlm_private.guard_cloud_retention_policy() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'INSERT' then raise exception 'cloud_retention_immutable'; end if;
  if exists(select 1 from editorlm_private.cloud_retention_policy_versions where effective_at>=new.effective_at)
    then raise exception 'cloud_retention_time_invalid'; end if;
  perform editorlm_private.check_cloud_retention_policy(new.definition);
  return new;
end $$;
create trigger cloud_retention_immutable before insert or update or delete
  on editorlm_private.cloud_retention_policy_versions for each row
  execute function editorlm_private.guard_cloud_retention_policy();
create trigger cloud_retention_no_truncate before truncate
  on editorlm_private.cloud_retention_policy_versions for each statement
  execute function editorlm_private.guard_cloud_retention_policy();

-- Initial configuration values, not runtime constants. Future changes append
-- a revision and cannot rewrite an interval's historical policy.
insert into editorlm_private.cloud_retention_policy_versions values(1,
  '{"archive_after_hours":48,"trial_retention_days":90,"trial_first_notice_days":30,
    "trial_final_notice_days":7,"empty_trial_retention_days":7,"empty_trial_notice_days":1}',
  clock_timestamp(),null,'Owner-approved initial cloud retention policy');

create function editorlm_private.cloud_retention_policy_at(p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  if p_at is null or not isfinite(p_at) or p_at>statement_timestamp()
    then raise exception 'cloud_retention_time_invalid'; end if;
  select to_jsonb(p) into result from editorlm_private.cloud_retention_policy_versions p
    where effective_at<=p_at order by revision desc limit 1;
  if result is null then raise exception 'cloud_retention_unavailable'; end if;
  return result;
end $$;

create function public.admin_get_editorlm_cloud_retention_policy() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  select jsonb_build_object('current',to_jsonb(p),'history',(
    select coalesce(jsonb_agg(to_jsonb(h) order by h.revision desc),'[]'::jsonb)
    from (select * from editorlm_private.cloud_retention_policy_versions order by revision desc limit 20) h))
    into result from editorlm_private.cloud_retention_policy_versions p order by revision desc limit 1;
  return result;
end $$;

create function public.admin_put_editorlm_cloud_retention_policy(p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; current_ integer;
  action_ text:=editorlm_private.billing_action('cloud_retention_policy',jsonb_build_array(p_expected_revision,p_definition)); result jsonb;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform editorlm_private.check_cloud_retention_policy(p_definition);
  select max(revision) into current_ from editorlm_private.cloud_retention_policy_versions;
  if p_expected_revision is null or p_expected_revision<>current_ or current_>=2147483647
    then raise exception 'cloud_retention_conflict'; end if;
  insert into editorlm_private.cloud_retention_policy_versions
    values(current_+1,p_definition,clock_timestamp(),actor,btrim(p_reason)) returning to_jsonb(cloud_retention_policy_versions) into result;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result);
end $$;

-- Read-only controller access: the credential identifies the controller, and
-- the registered workspace must still belong to this exact compute instance.
-- Returning a policy is not authorization to delete or to bypass legal holds.
create function editorlm_web.machine_cloud_retention_policy(p_controller uuid,p_account uuid,p_workspace uuid,p_instance uuid,p_since_us bigint)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare policy_ jsonb; at_ timestamptz;
begin
  if p_controller is null or p_account is null or p_workspace is null or p_instance is null
    or not exists(select 1 from editorlm_private.machine_billing_bindings b
      where b.controller_id=p_controller and b.account_id=p_account and b.workspace_id=p_workspace
        and b.instance_id=p_instance and b.target='dedicated-test')
    then raise exception 'machine_binding_invalid'; end if;
  if p_since_us is null or p_since_us<0 or p_since_us>253402300799999999
    then raise exception 'cloud_retention_time_invalid'; end if;
  at_:=timestamptz '1970-01-01 00:00:00+00'+(p_since_us/1000000)*interval '1 second'+(p_since_us%1000000)*interval '1 microsecond';
  policy_:=editorlm_private.cloud_retention_policy_at(at_);
  return jsonb_build_object('controller_id',p_controller,'account_id',p_account,'workspace_id',p_workspace,
    'instance_id',p_instance,'since_us',p_since_us::text,'revision',policy_->'revision',
    'effective_at',policy_->'effective_at','definition',policy_->'definition');
end $$;
revoke all on function editorlm_web.machine_cloud_retention_policy(uuid,uuid,uuid,uuid,bigint)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.machine_cloud_retention_policy(uuid,uuid,uuid,uuid,bigint) to editorlm_account_web;

revoke all on function editorlm_private.check_cloud_retention_policy(jsonb),
  editorlm_private.guard_cloud_retention_policy(),editorlm_private.cloud_retention_policy_at(timestamptz),
  public.admin_get_editorlm_cloud_retention_policy(),public.admin_put_editorlm_cloud_retention_policy(integer,jsonb,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_cloud_retention_policy(),
  public.admin_put_editorlm_cloud_retention_policy(integer,jsonb,uuid,text) to authenticated;

-- Manual legal-request support. No corpus is read and no entitlement changes.
create function public.admin_get_editorlm_legal_hold(p_account_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  if p_account_id is null or not exists(select 1 from public.editorlm_accounts where id=p_account_id)
    then raise exception 'account_not_found'; end if;
  select to_jsonb(h)-'account_id' into result from public.editorlm_legal_holds h where account_id=p_account_id;
  return jsonb_build_object('account_id',p_account_id,'hold',result);
end $$;

create function public.admin_put_editorlm_legal_hold(p_account_id uuid,p_expected jsonb,
  p_action_id uuid,p_reason text,p_review_at timestamptz,p_release boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; result jsonb;
  action_ text:=editorlm_private.billing_action('legal_hold',jsonb_build_array(p_account_id,p_expected,p_review_at,p_release));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,p_account_id,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  -- Same lock order as operator hold/purge. A stale preview cannot release or
  -- overwrite a different legal request recorded by another administrator.
  perform pg_advisory_xact_lock(hashtextextended('editorlm-manual-retention',0));
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  result:=public.admin_get_editorlm_legal_hold(p_account_id);
  if p_expected is null or result is distinct from p_expected then raise exception 'legal_hold_conflict'; end if;
  perform editorlm_private.set_account_legal_hold(p_account_id,actor,p_action_id,p_reason,p_review_at,p_release);
  result:=public.admin_get_editorlm_legal_hold(p_account_id);
  return editorlm_private.billing_admin_finish(p_action_id,actor,p_account_id,action_,p_reason,result);
end $$;

revoke all on function public.admin_get_editorlm_legal_hold(uuid),
  public.admin_put_editorlm_legal_hold(uuid,jsonb,uuid,text,timestamptz,boolean)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_legal_hold(uuid),
  public.admin_put_editorlm_legal_hold(uuid,jsonb,uuid,text,timestamptz,boolean) to authenticated;
