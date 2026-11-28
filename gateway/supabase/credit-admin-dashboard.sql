-- Fresh credits dashboard. Historical token contracts remain archive assets;
-- fresh clients use explicit units and the same expiry-aware account balance.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'credit_dashboard_requires_fresh_installation'; end if;
end $$;

create function editorlm_private.credit_admin_accounts()
returns table(id uuid,email text,status text,created_at timestamptz,administrator boolean,
  available_credit_units bigint,used_credit_units bigint,reserved_credit_units bigint,
  plan_name text,plan_kind text,track_id uuid,track_name text,plan_ends_at timestamptz,plan_status text,
  used_7d_credit_units numeric,embedding_cost_microusd numeric,last_used_at timestamptz,pending_request boolean)
language sql stable security definer set search_path=pg_catalog as $$
  select a.id,u.email::text,a.status::text,a.created_at,
    exists(select 1 from public.editorlm_admins r where r.account_id=a.id and r.enabled),
    (editorlm_private.free_credit_snapshot(a.id)->>'available_tokens')::bigint,e.used_tokens,e.reserved_tokens,
    p.plan_name,p.plan_kind,p.track_id,p.track_name,p.plan_ends_at,p.plan_status,
    coalesce(charges.used_7d,0),coalesce(embedding.cost_microusd,0),
    greatest(a.last_request_at,charges.last_used_at,embedding.last_used_at,other.last_used_at),
    (exists(select 1 from public.editorlm_trial_access_requests q where q.account_id=a.id and q.status='pending')
      or exists(select 1 from public.editorlm_credit_requests q where q.account_id=a.id and q.status='pending'))
  from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id
  left join auth.users u on u.id=a.auth_user_id
  left join lateral (
    select v.name::text plan_name,v.kind::text plan_kind,t.id track_id,t.name::text track_name,pa.ends_at plan_ends_at,
      case when pa.revoked_at is not null or not editorlm_private.assignment_payment_allowed(pa.id) then 'revoked'
        when editorlm_private.assignment_retrying(pa.id) then 'retrying'
        when pa.ends_at<=now() then 'expired' when pa.starts_at>now() then 'scheduled' else 'active' end plan_status
    from public.editorlm_plan_assignments pa
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision)
    join public.editorlm_plans pl on pl.id=pa.plan_id join public.editorlm_tracks t on t.id=pl.track_id
    where pa.account_id=a.id and not exists(select 1 from public.editorlm_admins r where r.account_id=a.id and r.enabled)
    order by editorlm_private.assignment_access_allowed(pa.id) desc,pa.created_at desc,pa.id limit 1
  ) p on true
  left join lateral (
    select sum(-l.delta_tokens::numeric) filter(where l.created_at>now()-interval '7 days') used_7d,max(l.created_at) last_used_at
    from public.credit_ledger l where l.account_id=a.id and l.kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage')
  ) charges on true
  left join lateral (
    select round(sum(r.provider_cost_microusd)) cost_microusd,max(r.completed_at) last_used_at
    from public.embedding_requests r where r.account_id=a.id and r.state='completed'
  ) embedding on true
  left join lateral (
    select max(finished_at) last_used_at from (
      select completed_at finished_at from editorlm_private.machine_credit_hours
        where account_id=a.id and state='settled' and measured_microseconds>0
      union all select completed_at from editorlm_private.ocr_credit_jobs where account_id=a.id and state='settled'
    ) work
  ) other on true
$$;
revoke all on function editorlm_private.credit_admin_accounts() from public,anon,authenticated,service_role,editorlm_account_web;

create function public.admin_list_editorlm_credit_accounts(
  p_filter text default 'all',p_threshold bigint default null,p_days integer default null,
  p_track_id uuid default null,p_search text default null,p_include_deleted boolean default false,
  p_sort text default 'created',p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  if p_filter is null or p_filter not in ('all','low_balance','trial_ending','never_used','inactive','expired','suspended','pending','administrators','retrying')
    or p_sort is null or p_sort not in ('created','last_used','used','available','trial_end')
    or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset not between 0 and 1000000
    or p_include_deleted is null
    or (p_filter='low_balance')<>(p_threshold is not null)
    or (p_threshold is not null and p_threshold not between 0 and 1000000000000)
    or (p_filter in ('trial_ending','inactive'))<>(p_days is not null)
    or (p_days is not null and p_days not between 1 and 3650)
    or p_search is not null and length(btrim(p_search)) not between 1 and 320
    then raise exception 'invalid_account_list'; end if;
  with filtered as (
    select b.* from editorlm_private.credit_admin_accounts() b
    where (p_include_deleted or b.status<>'deleted') and (p_track_id is null or b.track_id=p_track_id)
      and (p_search is null or strpos(lower(coalesce(b.email,'')),lower(btrim(p_search)))>0 or b.id::text=lower(btrim(p_search)))
      and case p_filter
        when 'all' then true
        when 'low_balance' then not b.administrator and b.status='active' and b.available_credit_units<p_threshold
        when 'trial_ending' then not b.administrator and b.plan_status='active' and b.plan_kind='trial' and b.plan_ends_at<=now()+make_interval(days=>p_days)
        when 'never_used' then not b.administrator and b.status='active' and b.last_used_at is null
        when 'inactive' then not b.administrator and b.last_used_at<now()-make_interval(days=>p_days)
        when 'expired' then not b.administrator and b.plan_status in ('expired','revoked')
        when 'retrying' then not b.administrator and b.plan_status='retrying'
        when 'suspended' then b.status='suspended'
        when 'pending' then b.pending_request
        when 'administrators' then b.administrator
      end
  ), ordered as (
    select f.*,row_number() over(order by
      case when p_sort='last_used' then f.last_used_at end desc nulls last,
      case when p_sort='used' then f.used_credit_units end desc,
      case when p_sort='available' then f.available_credit_units end,
      case when p_sort='trial_end' then f.plan_ends_at end nulls last,
      f.created_at desc,f.id) ordinal from filtered f
  )
  select jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
    'total',(select count(*) from ordered),'offset',p_offset,'limit',p_limit,'as_of',now(),
    'rows',coalesce((select jsonb_agg((to_jsonb(page)-'ordinal')||jsonb_build_object(
      'available_credit_units',page.available_credit_units::text,'used_credit_units',page.used_credit_units::text,
      'reserved_credit_units',page.reserved_credit_units::text,'used_7d_credit_units',page.used_7d_credit_units::text,
      'embedding_cost_microusd',page.embedding_cost_microusd::text) order by page.ordinal)
      from (select * from ordered where ordinal>p_offset order by ordinal limit p_limit) page),'[]'::jsonb)) into result;
  return result;
end $$;

create function public.admin_get_editorlm_credit_user_summary() returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); month_start timestamptz;
begin
  month_start:=date_trunc('month',now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem';
  return (with customers as materialized (select * from editorlm_private.credit_admin_accounts() where status<>'deleted' and not administrator)
    select jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
      'registered',(select count(*) from customers),
      'registered_7d',(select count(*) from customers where created_at>now()-interval '7 days'),
      'trial_started',(select count(*) from customers c where exists(select 1 from public.editorlm_plan_assignments pa
        join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(pa.plan_id,pa.plan_revision) where pa.account_id=c.id and v.kind='trial')),
      'used_once',(select count(*) from customers where last_used_at is not null),
      'active_7d',(select count(*) from customers where last_used_at>now()-interval '7 days'),
      'trials_ending_7d',(select count(*) from customers where plan_kind='trial' and plan_status='active' and plan_ends_at<=now()+interval '7 days'),
      'retrying',(select count(*) from customers where plan_status='retrying'),
      'pending_requests',(select count(*) from customers where pending_request),
      'month_start',month_start,
      'month_credit_units',(select coalesce(sum(-l.delta_tokens::numeric),0)::text from public.credit_ledger l
        join customers c on c.id=l.account_id where l.kind in ('embedding_usage','machine_usage','ocr_usage','transcription_usage') and l.created_at>=month_start),
      'month_embedding_cost_microusd',(select coalesce(round(sum(r.provider_cost_microusd)),0)::text
        from public.embedding_requests r join customers c on c.id=r.account_id where r.state='completed' and r.completed_at>=month_start),
      'as_of',now()));
end $$;
revoke all on function public.admin_list_editorlm_credit_accounts(text,bigint,integer,uuid,text,boolean,text,integer,integer),
  public.admin_get_editorlm_credit_user_summary() from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_list_editorlm_credit_accounts(text,bigint,integer,uuid,text,boolean,text,integer,integer),
  public.admin_get_editorlm_credit_user_summary() to authenticated;
-- A fresh credit deployment must not expose amounts through token-labelled RPCs.
revoke all on function public.admin_list_editorlm_accounts(text,bigint,integer,uuid,text,boolean,text,integer,integer),
  public.admin_get_editorlm_user_summary() from public,anon,authenticated,service_role,editorlm_account_web;

create function public.admin_lookup_editorlm_credit_account(p_query text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result jsonb; balance jsonb;
begin
  result:=public.admin_lookup_editorlm_account(p_query);
  if result is null then return null; end if;
  balance:=editorlm_private.free_credit_snapshot((result->>'id')::uuid);
  return (result-'allowance_tokens'-'used_tokens'-'reserved_tokens')||jsonb_build_object(
    'balance_unit','microcredits','units_per_credit','1000000',
    'available_credit_units',balance->>'available_tokens','used_credit_units',balance->>'used_tokens',
    'reserved_credit_units',balance->>'reserved_tokens');
end $$;

create function public.admin_remove_editorlm_credits(p_account_id uuid,p_credits text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); units bigint:=editorlm_private.credit_units(p_credits);
  operation text:='admin-credit-removal:'||p_action_id::text; action text; saved text; result jsonb; entry bigint;
  available bigint; sampled_at timestamptz;
begin
  if p_account_id is null or p_action_id is null or units<=0 or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    then raise exception 'invalid_credit_operation'; end if;
  action:=editorlm_private.billing_action('remove_credits',jsonb_build_array(units));
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  if not found then raise exception 'account_not_found'; end if;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  saved:=editorlm_private.get_admin_operation_result(operation,actor,p_account_id,action,btrim(p_reason));
  if saved is not null then return saved::jsonb; end if;
  -- Cleanup and admission share the account lock. Sample time after waiting;
  -- neither reserved work nor future/expired funds can cover this removal.
  perform editorlm_private.expire_free_allocations(p_account_id);
  sampled_at:=clock_timestamp();
  select e.allowance_tokens-e.used_tokens-e.reserved_tokens-coalesce((select sum(unavailable) from (
    select tokens-used_tokens-reserved_tokens-cancelled_tokens unavailable from public.editorlm_free_allocations
      where account_id=p_account_id and expires_at<=sampled_at
    union all select credit_units-used_units-reserved_units-cancelled_units from editorlm_private.paid_credit_allocations
      where account_id=p_account_id and (expires_at<=sampled_at or period_start>sampled_at)) lots),0)
    into available from public.embedding_entitlements e where e.account_id=p_account_id;
  if available<units then raise exception 'insufficient_available_credit'; end if;
  entry:=editorlm_private.post_credit(p_account_id,'adjustment',-units,operation,p_reason,actor);
  perform editorlm_private.assert_credit_funding(p_account_id);
  result:=jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
    'entry_id',entry::text,'removed_credit_units',units::text);
  insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result)
    values(actor,p_account_id,operation,action,btrim(p_reason),result::text);
  return result;
end $$;
revoke all on function public.admin_lookup_editorlm_account(text) from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.admin_lookup_editorlm_credit_account(text),public.admin_remove_editorlm_credits(uuid,text,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_lookup_editorlm_credit_account(text),public.admin_remove_editorlm_credits(uuid,text,uuid,text) to authenticated;
