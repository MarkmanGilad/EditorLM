-- Fresh-only administrator storage warning thresholds. No resource action.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.billing_admin_begin(uuid,text)') is null
    then raise exception 'storage_warning_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.storage_warning_policy_versions (
  revision integer primary key check(revision>0),
  definition jsonb not null,
  effective_at timestamptz not null unique check(isfinite(effective_at)),
  changed_by uuid references public.editorlm_accounts(id) on delete restrict,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  check((revision=1 and changed_by is null) or (revision>1 and changed_by is not null))
);
revoke all on editorlm_private.storage_warning_policy_versions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.check_storage_warning_policy(p_value jsonb) returns void
language plpgsql immutable set search_path=pg_catalog as $$
declare fields text[]:=array['first_percent','final_percent']; item text;
begin
  if p_value is null or jsonb_typeof(p_value)<>'object' or not p_value ?& fields
    or p_value-fields<>'{}'::jsonb then raise exception 'storage_warning_invalid'; end if;
  foreach item in array fields loop
    if jsonb_typeof(p_value->item) is distinct from 'number'
      or p_value->>item !~ '^[1-9][0-9]?$' then raise exception 'storage_warning_invalid'; end if;
  end loop;
  if (p_value->>'first_percent')::integer>=(p_value->>'final_percent')::integer
    then raise exception 'storage_warning_invalid'; end if;
end $$;

create function editorlm_private.guard_storage_warning_policy() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'INSERT' then raise exception 'storage_warning_immutable'; end if;
  if exists(select 1 from editorlm_private.storage_warning_policy_versions where effective_at>=new.effective_at)
    then raise exception 'storage_warning_time_invalid'; end if;
  perform editorlm_private.check_storage_warning_policy(new.definition);
  return new;
end $$;
create trigger storage_warning_immutable before insert or update or delete
  on editorlm_private.storage_warning_policy_versions for each row
  execute function editorlm_private.guard_storage_warning_policy();
create trigger storage_warning_no_truncate before truncate
  on editorlm_private.storage_warning_policy_versions for each statement
  execute function editorlm_private.guard_storage_warning_policy();

-- Initial configuration values, not runtime constants. Future changes append
-- a revision and take effect in new storage observations only.
insert into editorlm_private.storage_warning_policy_versions values(1,
  '{"first_percent":80,"final_percent":95}',
  clock_timestamp(),null,'Owner-approved initial storage warning thresholds');

create function editorlm_private.storage_warning_policy_at(p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  if p_at is null or not isfinite(p_at) or p_at>statement_timestamp()
    then raise exception 'storage_warning_time_invalid'; end if;
  select to_jsonb(p) into result from editorlm_private.storage_warning_policy_versions p
    where effective_at<=p_at order by revision desc limit 1;
  if result is null then raise exception 'storage_warning_unavailable'; end if;
  return result;
end $$;

create function public.admin_get_editorlm_storage_warning_policy() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  select jsonb_build_object('current',to_jsonb(p),'history',(
    select coalesce(jsonb_agg(to_jsonb(h) order by h.revision desc),'[]'::jsonb)
    from (select * from editorlm_private.storage_warning_policy_versions order by revision desc limit 20) h))
    into result from editorlm_private.storage_warning_policy_versions p order by revision desc limit 1;
  return result;
end $$;

create function public.admin_put_editorlm_storage_warning_policy(p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; current_ integer;
  action_ text:=editorlm_private.billing_action('storage_warning_policy',jsonb_build_array(p_expected_revision,p_definition)); result jsonb;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform editorlm_private.check_storage_warning_policy(p_definition);
  select max(revision) into current_ from editorlm_private.storage_warning_policy_versions;
  if p_expected_revision is null or p_expected_revision<>current_ or current_>=2147483647
    then raise exception 'storage_warning_conflict'; end if;
  insert into editorlm_private.storage_warning_policy_versions
    values(current_+1,p_definition,clock_timestamp(),actor,btrim(p_reason)) returning to_jsonb(storage_warning_policy_versions) into result;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result);
end $$;


revoke all on function editorlm_private.check_storage_warning_policy(jsonb),
  editorlm_private.guard_storage_warning_policy(),editorlm_private.storage_warning_policy_at(timestamptz),
  public.admin_get_editorlm_storage_warning_policy(),public.admin_put_editorlm_storage_warning_policy(integer,jsonb,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_storage_warning_policy(),
  public.admin_put_editorlm_storage_warning_policy(integer,jsonb,uuid,text) to authenticated;
