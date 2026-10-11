-- Fresh-only administrator account-outage grace duration policy. No runtime or resource action.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.billing_admin_begin(uuid,text)') is null
    then raise exception 'grace_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.grace_policy_versions (
  revision integer primary key check(revision>0),
  definition jsonb not null,
  effective_at timestamptz not null unique check(isfinite(effective_at)),
  changed_by uuid references public.editorlm_accounts(id) on delete restrict,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  check((revision=1 and changed_by is null) or (revision>1 and changed_by is not null))
);
revoke all on editorlm_private.grace_policy_versions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.check_grace_policy(p_value jsonb) returns void
language plpgsql immutable set search_path=pg_catalog as $$
declare fields text[]:=array['grace_minutes']; item text;
begin
  if p_value is null or jsonb_typeof(p_value)<>'object' or not p_value ?& fields
    or p_value-fields<>'{}'::jsonb then raise exception 'grace_invalid'; end if;
  foreach item in array fields loop
    if jsonb_typeof(p_value->item) is distinct from 'number'
      or p_value->>item !~ '^[1-9][0-9]{0,9}$' then raise exception 'grace_invalid'; end if;
    if (p_value->>item)::numeric>35791394 then raise exception 'grace_invalid'; end if;
  end loop;
end $$;

create function editorlm_private.guard_grace_policy() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'INSERT' then raise exception 'grace_immutable'; end if;
  if exists(select 1 from editorlm_private.grace_policy_versions where effective_at>=new.effective_at)
    then raise exception 'grace_time_invalid'; end if;
  perform editorlm_private.check_grace_policy(new.definition);
  return new;
end $$;
create trigger grace_immutable before insert or update or delete
  on editorlm_private.grace_policy_versions for each row
  execute function editorlm_private.guard_grace_policy();
create trigger grace_no_truncate before truncate
  on editorlm_private.grace_policy_versions for each statement
  execute function editorlm_private.guard_grace_policy();

-- Initial configuration values, not runtime constants. Future changes append
-- a revision and take effect in newly funded hours only. An outage retains
-- the policy pinned to its last verified funded hour.
insert into editorlm_private.grace_policy_versions values(1,
  '{"grace_minutes":120}',
  clock_timestamp(),null,'Owner-approved initial account-outage grace duration');

create function editorlm_private.grace_policy_at(p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  if p_at is null or not isfinite(p_at) or p_at>statement_timestamp()
    then raise exception 'grace_time_invalid'; end if;
  select to_jsonb(p) into result from editorlm_private.grace_policy_versions p
    where effective_at<=p_at order by revision desc limit 1;
  if result is null then raise exception 'grace_unavailable'; end if;
  return result;
end $$;

create function editorlm_web.machine_grace_policy(p_controller uuid,p_account uuid,p_workspace uuid,p_instance uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare policy_ jsonb;
begin
  if p_controller is null or p_account is null or p_workspace is null or p_instance is null
    or not exists(select 1 from editorlm_private.machine_billing_bindings b
      where b.controller_id=p_controller and b.account_id=p_account and b.workspace_id=p_workspace
        and b.instance_id=p_instance and b.target='dedicated-test')
    then raise exception 'machine_binding_invalid'; end if;
  -- A disabled financial binding still needs safe grace/funding drain.
  policy_:=editorlm_private.grace_policy_at(statement_timestamp());
  return jsonb_build_object('controller_id',p_controller,'account_id',p_account,'workspace_id',p_workspace,
    'instance_id',p_instance,'observed_at',statement_timestamp(),'revision',policy_->'revision',
    'effective_at',policy_->'effective_at','definition',policy_->'definition');
end $$;
revoke all on function editorlm_web.machine_grace_policy(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.machine_grace_policy(uuid,uuid,uuid,uuid) to editorlm_account_web;

create function public.admin_get_editorlm_grace_policy() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  select jsonb_build_object('current',to_jsonb(p),'history',(
    select coalesce(jsonb_agg(to_jsonb(h) order by h.revision desc),'[]'::jsonb)
    from (select * from editorlm_private.grace_policy_versions order by revision desc limit 20) h))
    into result from editorlm_private.grace_policy_versions p order by revision desc limit 1;
  return result;
end $$;

create function public.admin_put_editorlm_grace_policy(p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; current_ integer;
  action_ text:=editorlm_private.billing_action('grace_policy',jsonb_build_array(p_expected_revision,p_definition)); result jsonb;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform editorlm_private.check_grace_policy(p_definition);
  select max(revision) into current_ from editorlm_private.grace_policy_versions;
  if p_expected_revision is null or p_expected_revision<>current_ or current_>=2147483647
    then raise exception 'grace_conflict'; end if;
  insert into editorlm_private.grace_policy_versions
    values(current_+1,p_definition,clock_timestamp(),actor,btrim(p_reason)) returning to_jsonb(grace_policy_versions) into result;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result);
end $$;


revoke all on function editorlm_private.check_grace_policy(jsonb),
  editorlm_private.guard_grace_policy(),editorlm_private.grace_policy_at(timestamptz),
  public.admin_get_editorlm_grace_policy(),public.admin_put_editorlm_grace_policy(integer,jsonb,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_grace_policy(),
  public.admin_put_editorlm_grace_policy(integer,jsonb,uuid,text) to authenticated;
