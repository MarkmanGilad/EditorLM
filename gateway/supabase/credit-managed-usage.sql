-- New empty credit deployment only. These admission records never debit usage.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'managed_usage_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.managed_service_calls (
  call_id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  operation text not null check(operation in ('skill','workflow','reference','schedule',
    'capability_catalog','capability_resolve','capability_authorize','capability_asset')),
  client_version text not null check(length(client_version)>=1 and length(client_version)<=64
    and client_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'),
  requested_at timestamptz not null default clock_timestamp(),
  decision text not null check(decision in ('allowed','entitlement_required','rate_limited'))
);
create index managed_service_calls_account_time on editorlm_private.managed_service_calls(account_id,requested_at);
create index managed_service_calls_time on editorlm_private.managed_service_calls(requested_at);
revoke all on editorlm_private.managed_service_calls from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.guard_managed_service_call() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'managed_service_call_immutable'; end;
$$;
revoke all on function editorlm_private.guard_managed_service_call() from public,anon,authenticated,service_role,editorlm_account_web;
create trigger managed_service_call_immutable before update or delete on editorlm_private.managed_service_calls
  for each row execute function editorlm_private.guard_managed_service_call();
create trigger managed_service_call_no_truncate before truncate on editorlm_private.managed_service_calls
  for each statement execute function editorlm_private.guard_managed_service_call();

create function public.authorize_editorlm_managed_call(p_call_id uuid,p_operation text,p_client_version text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=auth.uid(); decision text; recorded boolean:=false;
begin
  if p_call_id is null or p_operation is null or p_operation not in ('skill','workflow','reference','schedule',
      'capability_catalog','capability_resolve','capability_authorize','capability_asset')
    or p_client_version is null or length(p_client_version) not between 1 and 64
    or p_client_version !~ '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
    then raise exception 'invalid_managed_call'; end if;
  -- Execute existing authorization and its rate/activity changes in the same
  -- transaction as the record. No cached authorization on duplicate call IDs.
  if p_operation in ('skill','workflow','reference','schedule') then
    decision:=public.authorize_skill_request();
  else decision:=public.authorize_capability_transport_request(); end if;
  if actor is not null and exists(select 1 from public.editorlm_accounts where id=actor) then
    insert into editorlm_private.managed_service_calls(call_id,account_id,operation,client_version,decision)
      values(p_call_id,actor,p_operation,p_client_version,decision);
    recorded:=true;
  end if;
  if decision='allowed' and not recorded then raise exception 'managed_usage_unavailable'; end if;
  return jsonb_build_object('contract','managed-calls-v1','call_id',p_call_id,'decision',decision,'recorded',recorded);
end $$;
revoke all on function public.authorize_editorlm_managed_call(uuid,text,text) from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.authorize_editorlm_managed_call(uuid,text,text) to authenticated;

create function public.admin_get_editorlm_managed_usage(p_account_id uuid default null,p_days integer default 30)
returns jsonb language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  if p_days is null or p_days not between 1 and 90 then raise exception 'invalid_managed_usage_query'; end if;
  if p_account_id is not null and not exists(select 1 from public.editorlm_accounts where id=p_account_id)
    then raise exception 'account_not_found'; end if;
  with grouped as (
    select operation,client_version,decision,count(*) calls,max(requested_at) last_call_at
    from editorlm_private.managed_service_calls
    where requested_at>=now()-make_interval(days=>p_days) and requested_at<=now()
      and (p_account_id is null or account_id=p_account_id)
    group by operation,client_version,decision
  ) select jsonb_build_object('contract','managed-calls-v1','account_id',p_account_id,'days',p_days,'as_of',now(),
    'total_calls',coalesce((select sum(calls)::text from grouped),'0'),
    'rows',coalesce((select jsonb_agg(to_jsonb(g)||jsonb_build_object('calls',g.calls::text))
      from (select * from grouped order by calls desc,operation,client_version,decision limit 200) g),'[]'::jsonb),
    'truncated',(select count(*)>200 from grouped)) into result;
  return result;
end $$;
revoke all on function public.admin_get_editorlm_managed_usage(uuid,integer) from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_managed_usage(uuid,integer) to authenticated;
