-- Administrator access comes only from the protected server role. No account,
-- plan assignment, token grant or historical record is created or converted.
create function editorlm_private.administrator_access(p_account_id uuid) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.active_verified_account(p_account_id)
    and exists(select 1 from public.editorlm_admins where account_id=p_account_id and enabled);
$$;

create or replace function editorlm_private.plan_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.administrator_access(p_account_id)
    or exists(select 1 from public.editorlm_plan_assignments a where a.account_id=p_account_id
      and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now())
    or editorlm_private.legacy_plan_access(p_account_id);
$$;

create or replace function editorlm_private.managed_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.active_verified_account(p_account_id)
    and editorlm_private.plan_access_allowed(p_account_id)
    and exists(select 1 from public.skill_entitlements s where s.account_id=p_account_id and s.enabled
      and (editorlm_private.administrator_access(p_account_id) or s.expires_at is null or s.expires_at>now()));
$$;

create or replace function editorlm_private.plan_capability_allowed(p_account_id uuid,p_capability_id text) returns boolean
language sql security definer set search_path='' stable as $$
  select exists(select 1 from public.capability_catalog c where c.capability_id=p_capability_id and c.active
    and editorlm_private.active_verified_account(p_account_id)
    and (c.category<>'expertise' or (editorlm_private.managed_access_allowed(p_account_id)
      and (editorlm_private.administrator_access(p_account_id) or (
        exists(select 1 from public.account_capability_entitlements e where e.account_id=p_account_id
          and e.capability_id=p_capability_id and e.eligible and (e.expires_at is null or e.expires_at>now()))
        and (editorlm_private.legacy_plan_access(p_account_id) or exists(
          select 1 from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
            on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
          where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now()
            and p_capability_id=any(v.capability_ids)) or exists(
          select 1 from public.editorlm_capability_grants g where g.account_id=p_account_id
            and g.capability_id=p_capability_id and g.revoked_at is null and g.starts_at<=now() and g.ends_at>now())))))));
$$;

-- Compatibility: the existing plan/billing RPCs retain their subscription-only
-- response invariants. Old clients must not receive an unrecognized plan status.
create or replace function public.get_current_editorlm_plan() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
declare result jsonb; legacy boolean;
begin
  perform editorlm_private.record_authenticated_request();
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
  legacy:=editorlm_private.legacy_plan_access(auth.uid());
  return jsonb_build_object('assignment',result,'service_allowed',
    editorlm_private.managed_access_allowed(auth.uid()) and (legacy or coalesce(result->>'status'='active',false)),
    'legacy_fallback',legacy,'as_of',now());
end;
$$;

create or replace function public.get_current_editorlm_billing() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
declare account_row jsonb; overview jsonb; credit jsonb; plan_row jsonb; next_change timestamptz; total bigint;
begin
  select to_jsonb(a) into account_row from public.get_current_editorlm_account() a;
  overview:=public.get_editorlm_account_overview();
  credit:=editorlm_private.free_credit_snapshot(auth.uid());
  total:=(credit->>'available_tokens')::bigint+(credit->>'used_tokens')::bigint+(credit->>'reserved_tokens')::bigint;
  account_row:=account_row||jsonb_build_object('allowance_tokens',total);
  overview:=overview||(credit-'allocations')||jsonb_build_object('allowance_tokens',total);
  select min(boundary) into next_change from (
    select expires_at boundary from public.editorlm_free_allocations
      where account_id=auth.uid() and tokens>used_tokens+reserved_tokens+cancelled_tokens
    union all select starts_at from public.editorlm_plan_assignments where account_id=auth.uid() and revoked_at is null
    union all select ends_at from public.editorlm_plan_assignments where account_id=auth.uid() and revoked_at is null
    union all select starts_at from public.editorlm_capability_grants where account_id=auth.uid() and revoked_at is null
    union all select ends_at from public.editorlm_capability_grants where account_id=auth.uid() and revoked_at is null
  ) times where boundary>now();
  plan_row:=public.get_current_editorlm_plan();
  return jsonb_build_object('account',account_row,'overview',overview,'plan',plan_row,
    'plan_active',(plan_row->>'legacy_fallback')::boolean or coalesce(plan_row#>>'{assignment,status}'='active',false),
    'next_change_at',next_change);
end;
$$;

-- The new website/desktop contract explicitly represents administrator access
-- without a fabricated trial, expiry, legacy exception or unlimited balance.
create function public.get_current_editorlm_billing_v2() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
declare result jsonb; administrator boolean; next_change timestamptz;
begin
  result:=public.get_current_editorlm_billing();
  administrator:=editorlm_private.administrator_access(auth.uid());
  result:=jsonb_set(result,'{plan,administrator_access}',to_jsonb(administrator));
  if administrator then
    select min(expires_at) into next_change from public.editorlm_free_allocations
      where account_id=auth.uid() and tokens>used_tokens+reserved_tokens+cancelled_tokens and expires_at>now();
    result:=result||jsonb_build_object('plan_active',true,'next_change_at',next_change,
      'plan',jsonb_build_object('administrator_access',true,'assignment',null,'legacy_fallback',false,
        'service_allowed',editorlm_private.managed_access_allowed(auth.uid()),'as_of',now()));
  end if;
  return result;
end;
$$;

-- An administrator signs into the existing account instead of switching trials.
create or replace function editorlm_private.trial_transfer_context(p_account_id uuid) returns jsonb
language sql security definer set search_path='' set timezone='UTC' stable as $$
  select jsonb_build_object('assignment_id',a.id,'plan_id',a.plan_id,'revision',a.plan_revision,
    'starts_at',a.starts_at,'ends_at',a.ends_at,'name',v.name,'capability_ids',v.capability_ids,
    'transfer_sequence',(select count(*) from editorlm_private.trial_transfers where assignment_id=a.id))
  from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
    on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
  where a.account_id=p_account_id and not editorlm_private.administrator_access(p_account_id)
    and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now() and v.kind='trial'
    and not exists(select 1 from public.editorlm_plan_assignments other where other.account_id=a.account_id
      and other.id<>a.id and other.revoked_at is null and other.ends_at>now());
$$;

revoke all on function editorlm_private.administrator_access(uuid) from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.get_current_editorlm_billing_v2() from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_current_editorlm_billing_v2() to authenticated;
