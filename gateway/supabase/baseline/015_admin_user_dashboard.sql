-- Read-only administrator user dashboard. No table, record, grant or audit write.
-- Every call requires an enabled, active administrator with an MFA (aal2) session.

create function public.admin_list_editorlm_accounts(
  p_filter text default 'all', p_threshold bigint default null, p_days integer default null,
  p_track_id uuid default null, p_search text default null, p_include_deleted boolean default false,
  p_sort text default 'created', p_offset integer default 0, p_limit integer default 50
) returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  if p_filter is null or p_filter not in ('all','low_balance','trial_ending','never_used','inactive','expired','suspended','pending','administrators')
    or p_sort is null or p_sort not in ('created','last_used','used','available','trial_end')
    or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset not between 0 and 1000000
    or p_include_deleted is null
    or p_filter='low_balance' and (p_threshold is null or p_threshold not between 0 and 1000000000000)
    or p_filter in ('trial_ending','inactive') and (p_days is null or p_days not between 1 and 3650)
    or p_search is not null and length(btrim(p_search)) not between 1 and 320
  then raise exception 'invalid_account_list'; end if;
  with base as (
    select a.id,u.email,a.status,a.created_at,
      exists(select 1 from public.editorlm_admins r where r.account_id=a.id and r.enabled) administrator,
      (e.allowance_tokens-e.used_tokens-e.reserved_tokens-coalesce((select sum(f.tokens-f.used_tokens-f.reserved_tokens-f.cancelled_tokens)
        from public.editorlm_free_allocations f where f.account_id=a.id and f.expires_at<=now()),0))::bigint available_tokens,
      e.used_tokens::bigint used_tokens,e.reserved_tokens::bigint reserved_tokens,
      p.plan_name,p.plan_kind,p.track_id,p.track_name,p.plan_ends_at,p.plan_status,
      coalesce(x.used_7d,0)::bigint used_7d,coalesce(x.cost_microusd,0)::bigint cost_microusd,coalesce(a.last_request_at,x.last_used_at) last_used_at,
      (exists(select 1 from public.editorlm_trial_access_requests q where q.account_id=a.id and q.status='pending')
        or exists(select 1 from public.editorlm_credit_requests c where c.account_id=a.id and c.status='pending')) pending_request
    from public.editorlm_accounts a
      join public.embedding_entitlements e on e.account_id=a.id
      left join auth.users u on u.id=a.auth_user_id
      left join lateral (
        select v.name plan_name,v.kind plan_kind,t.id track_id,t.name track_name,pa.ends_at plan_ends_at,
          case when pa.revoked_at is not null then 'revoked' when pa.ends_at<=now() then 'expired'
            when pa.starts_at>now() then 'scheduled' else 'active' end plan_status
        from public.editorlm_plan_assignments pa
          join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision)
          join public.editorlm_plans pl on pl.id=pa.plan_id join public.editorlm_tracks t on t.id=pl.track_id
        where pa.account_id=a.id
          and not exists(select 1 from public.editorlm_admins ar where ar.account_id=a.id and ar.enabled)
        order by (pa.revoked_at is null and pa.starts_at<=now() and pa.ends_at>now()) desc,pa.created_at desc,pa.id
        limit 1) p on true
      left join lateral (
        select sum(r.customer_charged_tokens) filter (where r.completed_at>now()-interval '7 days') used_7d,
          round(sum(r.provider_cost_microusd)) cost_microusd,max(r.completed_at) last_used_at
        from public.embedding_requests r where r.account_id=a.id and r.state='completed') x on true
    where (p_include_deleted or a.status<>'deleted')
      and (p_track_id is null or p.track_id=p_track_id)
      and (p_search is null or strpos(lower(coalesce(u.email,'')),lower(btrim(p_search)))>0 or a.id::text=lower(btrim(p_search)))
  ), filtered as (
    select b.* from base b where case p_filter
      when 'all' then true
      when 'low_balance' then not b.administrator and b.status='active' and b.available_tokens<p_threshold
      when 'trial_ending' then not b.administrator and b.plan_status='active' and b.plan_kind='trial' and b.plan_ends_at<=now()+make_interval(days=>p_days)
      when 'never_used' then not b.administrator and b.status='active' and b.last_used_at is null
      when 'inactive' then not b.administrator and b.last_used_at<now()-make_interval(days=>p_days)
      when 'expired' then not b.administrator and b.plan_status in ('expired','revoked')
      when 'suspended' then b.status='suspended'
      when 'pending' then b.pending_request
      when 'administrators' then b.administrator
    end
  ), ordered as (
    select f.*,row_number() over (order by
      case when p_sort='last_used' then f.last_used_at end desc nulls last,
      case when p_sort='used' then f.used_tokens end desc,
      case when p_sort='available' then f.available_tokens end asc,
      case when p_sort='trial_end' then f.plan_ends_at end asc nulls last,
      f.created_at desc,f.id) ordinal
    from filtered f
  )
  select jsonb_build_object('total',(select count(*) from ordered),'offset',p_offset,'limit',p_limit,'as_of',now(),
    'rows',coalesce((select jsonb_agg(to_jsonb(page)-'ordinal' order by page.ordinal)
      from (select * from ordered where ordinal>p_offset order by ordinal limit p_limit) page),'[]'::jsonb))
    into result;
  return result;
end;
$$;

create function public.admin_get_editorlm_user_summary() returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); month_start timestamptz; result jsonb;
begin
  month_start:=date_trunc('month',now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem';
  with customers as (
    select a.id,a.created_at,coalesce(a.last_request_at,
      (select max(r.completed_at) from public.embedding_requests r where r.account_id=a.id and r.state='completed')) last_used_at
    from public.editorlm_accounts a
    where a.status<>'deleted' and not exists(select 1 from public.editorlm_admins r where r.account_id=a.id and r.enabled)
  ), usage as (
    select r.account_id,r.completed_at,r.customer_charged_tokens,r.provider_cost_microusd
    from public.embedding_requests r join customers c on c.id=r.account_id where r.state='completed'
  )
  select jsonb_build_object(
    'registered',(select count(*) from customers),
    'registered_7d',(select count(*) from customers where created_at>now()-interval '7 days'),
    'trial_started',(select count(*) from customers c where exists(select 1 from public.editorlm_plan_assignments pa
      join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision)
      where pa.account_id=c.id and v.kind='trial')),
    'used_once',(select count(*) from customers where last_used_at is not null),
    'active_7d',(select count(*) from customers where last_used_at>now()-interval '7 days'),
    'trials_ending_7d',(select count(*) from customers c where exists(select 1 from public.editorlm_plan_assignments pa
      join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision)
      where pa.account_id=c.id and v.kind='trial' and pa.revoked_at is null and pa.starts_at<=now()
        and pa.ends_at>now() and pa.ends_at<=now()+interval '7 days')),
    'pending_requests',(select count(*) from customers c where
      exists(select 1 from public.editorlm_trial_access_requests q where q.account_id=c.id and q.status='pending')
      or exists(select 1 from public.editorlm_credit_requests q where q.account_id=c.id and q.status='pending')),
    'month_start',month_start,
    'month_tokens',(select coalesce(sum(customer_charged_tokens),0)::bigint from usage where completed_at>=month_start),
    'month_cost_microusd',(select coalesce(round(sum(provider_cost_microusd)),0)::bigint from usage where completed_at>=month_start),
    'as_of',now())
    into result;
  return result;
end;
$$;

revoke all on function public.admin_list_editorlm_accounts(text,bigint,integer,uuid,text,boolean,text,integer,integer) from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.admin_get_editorlm_user_summary() from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_list_editorlm_accounts(text,bigint,integer,uuid,text,boolean,text,integer,integer) to authenticated;
grant execute on function public.admin_get_editorlm_user_summary() to authenticated;
