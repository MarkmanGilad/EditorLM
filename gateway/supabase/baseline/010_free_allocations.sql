-- Free trial/manual allocations annotate the existing ledger. Historical
-- credits stay historical: no backfill, conversion, or second balance ledger.
create table public.editorlm_free_allocations (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  grant_entry_id bigint not null unique references public.credit_ledger(id) on delete cascade,
  assignment_id uuid references public.editorlm_plan_assignments(id) on delete set null,
  kind text not null check (kind in ('trial','manual')),
  tokens bigint not null check (tokens>0),
  used_tokens bigint not null default 0 check (used_tokens>=0),
  reserved_tokens bigint not null default 0 check (reserved_tokens>=0),
  cancelled_tokens bigint not null default 0 check (cancelled_tokens>=0),
  expires_at timestamptz not null check (isfinite(expires_at)),
  created_at timestamptz not null default now(),
  unique(account_id,id),
  check (used_tokens+reserved_tokens+cancelled_tokens<=tokens),
  check (kind='trial' or assignment_id is null)
);
create index editorlm_free_allocations_expiry on public.editorlm_free_allocations(account_id,expires_at,created_at,id)
  where used_tokens+cancelled_tokens<tokens;
create table public.editorlm_request_allocations (
  account_id uuid not null,
  request_id uuid not null,
  attempt_id uuid not null,
  allocation_id uuid not null,
  tokens integer not null check (tokens>0),
  charged_tokens integer check (charged_tokens between 0 and tokens),
  primary key(account_id,request_id,attempt_id,allocation_id),
  foreign key(account_id,request_id) references public.embedding_requests(account_id,request_id) on delete cascade,
  foreign key(account_id,allocation_id) references public.editorlm_free_allocations(account_id,id) on delete cascade
);

create function editorlm_private.expire_free_allocations(p_account_id uuid) returns bigint
language plpgsql security definer set search_path='' as $$
declare lot public.editorlm_free_allocations%rowtype; amount bigint; total bigint:=0; state public.editorlm_account_status;
begin
  select status into state from public.editorlm_accounts where id=p_account_id for update;
  -- Closure cancels all unspent credit through its existing audited operation.
  if state is null or state in ('closing','deleted') then return 0; end if;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  for lot in select * from public.editorlm_free_allocations where account_id=p_account_id
    and expires_at<=now() and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens;
    update public.editorlm_free_allocations set cancelled_tokens=cancelled_tokens+amount where id=lot.id;
    perform editorlm_private.post_credit(p_account_id,'adjustment',-amount,
      'free-expiry:'||lot.id::text||':'||(lot.cancelled_tokens+amount)::text,
      'Expired free allocation',null,lot.grant_entry_id);
    total:=total+amount;
  end loop;
  return total;
end;
$$;

create function editorlm_private.post_free_credit(p_id uuid,p_account_id uuid,p_kind text,p_tokens bigint,
  p_expires_at timestamptz,p_operation_key text,p_reason text,p_actor_id uuid default null,p_assignment_id uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare entry_id bigint; previous public.editorlm_free_allocations%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into previous from public.editorlm_free_allocations where id=p_id;
  if found then
    if (previous.account_id,previous.kind,previous.tokens,previous.expires_at,previous.assignment_id)
      is distinct from (p_account_id,p_kind,p_tokens,p_expires_at,p_assignment_id)
      or not exists(select 1 from public.credit_ledger where id=previous.grant_entry_id and operation_key=p_operation_key)
      then raise exception 'credit_operation_conflict'; end if;
    return p_id;
  end if;
  if p_id is null or p_kind is null or p_kind not in ('trial','manual') or p_tokens is null or p_tokens not between 1 and 1000000000000
    or p_expires_at is null or not isfinite(p_expires_at) or p_expires_at<=now() or p_expires_at>now()+interval '10 years'
    or (p_kind='manual' and p_assignment_id is not null) then raise exception 'invalid_free_allocation'; end if;
  if p_kind='trial' and not exists(select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.id=p_assignment_id and a.account_id=p_account_id and a.revoked_at is null
      and v.kind='trial' and a.ends_at=p_expires_at) then raise exception 'invalid_free_allocation'; end if;
  perform editorlm_private.expire_free_allocations(p_account_id);
  entry_id:=editorlm_private.post_credit(p_account_id,
    case when p_kind='trial' then 'signup_free_grant'::public.editorlm_credit_kind else 'admin_manual_grant'::public.editorlm_credit_kind end,
    p_tokens,p_operation_key,p_reason,p_actor_id);
  insert into public.editorlm_free_allocations(id,account_id,grant_entry_id,assignment_id,kind,tokens,expires_at)
    values(p_id,p_account_id,entry_id,p_assignment_id,p_kind,p_tokens,p_expires_at);
  return p_id;
end;
$$;

-- The request row is written only after the aggregate reservation/settlement.
-- Every caller already holds account then entitlement locks, so expiry, release,
-- usage, admin adjustments and another request serialize on the same balance.
create function editorlm_private.track_request_allocations() returns trigger
language plpgsql security definer set search_path='' as $$
declare lot public.editorlm_free_allocations%rowtype; source record; remaining bigint; amount integer;
begin
  if not new.charged_to_account then return new; end if;
  if new.state='reserved' and (tg_op='INSERT' or old.attempt_id<>new.attempt_id) then
    remaining:=new.reserved_tokens;
    for lot in select * from public.editorlm_free_allocations where account_id=new.account_id and expires_at>now()
      and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
      amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
      exit when amount=0;
      update public.editorlm_free_allocations set reserved_tokens=reserved_tokens+amount where id=lot.id;
      insert into public.editorlm_request_allocations(account_id,request_id,attempt_id,allocation_id,tokens)
        values(new.account_id,new.request_id,new.attempt_id,lot.id,amount);
      remaining:=remaining-amount;
    end loop;
    -- Any remainder uses pre-existing unallocated credit. It is not converted
    -- into a new grant and never borrows another request's reserved allocation.
    if (select e.allowance_tokens-e.used_tokens-e.reserved_tokens from public.embedding_entitlements e where e.account_id=new.account_id)
      <(select coalesce(sum(a.tokens-a.used_tokens-a.cancelled_tokens-a.reserved_tokens),0)
        from public.editorlm_free_allocations a where a.account_id=new.account_id) then raise exception 'free_allocation_mismatch'; end if;
  elsif tg_op='UPDATE' and old.state in ('reserved','dispatched','reconciliation_pending')
    and new.state in ('released','completed','anomaly') then
    remaining:=case when new.state='completed' then new.customer_charged_tokens else 0 end;
    for source in select f.*,a.expires_at,a.created_at from public.editorlm_request_allocations f
      join public.editorlm_free_allocations a on a.id=f.allocation_id
      where f.account_id=new.account_id and f.request_id=new.request_id and f.attempt_id=new.attempt_id
        and f.charged_tokens is null order by a.expires_at,a.created_at,a.id for update of f,a loop
      amount:=least(remaining,source.tokens);
      update public.editorlm_free_allocations set reserved_tokens=reserved_tokens-source.tokens,used_tokens=used_tokens+amount
        where id=source.allocation_id;
      update public.editorlm_request_allocations set charged_tokens=amount where account_id=new.account_id
        and request_id=new.request_id and attempt_id=new.attempt_id and allocation_id=source.allocation_id;
      remaining:=remaining-amount;
    end loop;
    perform editorlm_private.expire_free_allocations(new.account_id);
  end if;
  return new;
end;
$$;
create trigger on_editorlm_request_allocation after insert or update on public.embedding_requests
  for each row execute function editorlm_private.track_request_allocations();

create function editorlm_private.free_allocation_dispatch_allowed(p_account_id uuid,p_request_id uuid,p_attempt_id uuid)
returns boolean language sql security definer set search_path='' stable as $$
  select not exists(select 1 from public.editorlm_request_allocations f join public.editorlm_free_allocations a on a.id=f.allocation_id
    where f.account_id=p_account_id and f.request_id=p_request_id and f.attempt_id=p_attempt_id
      and f.charged_tokens is null and a.expires_at<=now());
$$;

-- Adjustments/closure must also retire their allocation metadata, otherwise
-- a later expiry could debit the same credit twice. Ordinary usage is settled
-- against its exact reservation by the request trigger above.
create function editorlm_private.adjust_free_allocations() returns trigger
language plpgsql security definer set search_path='' as $$
declare lot public.editorlm_free_allocations%rowtype; remaining bigint:=-new.delta_tokens; amount bigint;
begin
  if new.kind<>'adjustment' or new.delta_tokens>=0 or new.operation_key like 'free-expiry:%' then return new; end if;
  for lot in select * from public.editorlm_free_allocations where account_id=new.account_id
    and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
    exit when amount=0;
    update public.editorlm_free_allocations set cancelled_tokens=cancelled_tokens+amount where id=lot.id;
    remaining:=remaining-amount;
  end loop;
  return new;
end;
$$;
create trigger on_editorlm_credit_allocation after insert on public.credit_ledger
  for each row execute function editorlm_private.adjust_free_allocations();

create function editorlm_private.extend_free_trial_allocation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  -- Extending access after expiry never recreates credit that already expired.
  -- Extending before expiry preserves the current unused trial allocation.
  perform editorlm_private.expire_free_allocations(new.account_id);
  if new.revoked_at is not null then
    update public.editorlm_free_allocations set expires_at=least(expires_at,now()) where assignment_id=new.id;
    perform editorlm_private.expire_free_allocations(new.account_id);
  elsif old.ends_at>now() and new.ends_at>old.ends_at then
    update public.editorlm_free_allocations set expires_at=new.ends_at where assignment_id=new.id and kind='trial';
  end if;
  return new;
end;
$$;
create trigger on_editorlm_trial_allocation_extension after update of ends_at,revoked_at on public.editorlm_plan_assignments
  for each row execute function editorlm_private.extend_free_trial_allocation();

create function public.admin_grant_editorlm_tokens(p_account_id uuid,p_tokens bigint,p_expires_at timestamptz,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('grant_tokens',jsonb_build_array(p_tokens,p_expires_at));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,p_account_id,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform editorlm_private.post_free_credit(p_action_id,p_account_id,'manual',p_tokens,p_expires_at,
    'free-gift:'||p_action_id::text,p_reason,actor);
  return editorlm_private.billing_admin_finish(p_action_id,actor,p_account_id,action,p_reason,
    jsonb_build_object('allocation_id',p_action_id,'tokens',p_tokens,'expires_at',p_expires_at));
end;
$$;

create function editorlm_private.free_credit_snapshot(p_account_id uuid) returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare result jsonb;
begin
  select jsonb_build_object('available_tokens',e.allowance_tokens-e.used_tokens-e.reserved_tokens
      -coalesce((select sum(tokens-used_tokens-reserved_tokens-cancelled_tokens) from public.editorlm_free_allocations
        where account_id=a.id and expires_at<=now()),0),
    'used_tokens',e.used_tokens,'reserved_tokens',e.reserved_tokens,
    'allocations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'tokens',tokens,'used_tokens',used_tokens,
      'reserved_tokens',reserved_tokens,'available_tokens',case when expires_at>now() then tokens-used_tokens-reserved_tokens-cancelled_tokens else 0 end,
      'expires_at',expires_at) order by expires_at,created_at,id) from public.editorlm_free_allocations where account_id=a.id),'[]'::jsonb))
    into result from public.editorlm_accounts a join public.embedding_entitlements e on e.account_id=a.id
    where a.id=p_account_id;
  if result is null then raise exception 'account_not_found'; end if;
  return result;
end;
$$;

create function public.get_current_editorlm_credit() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if not exists(select 1 from public.editorlm_accounts where id=auth.uid() and auth_user_id=auth.uid() and status<>'deleted')
    then raise exception 'account_not_found'; end if;
  return editorlm_private.free_credit_snapshot(auth.uid());
end;
$$;

-- One statement snapshot for the new website and desktop. The legacy account
-- RPC keeps its return signature and behavior for the presentation build.
create function public.get_current_editorlm_billing() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
declare account_row jsonb; overview jsonb; credit jsonb; next_change timestamptz; total bigint;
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
  return jsonb_build_object('account',account_row,'overview',overview,'plan',public.get_current_editorlm_plan(),
    'plan_active',editorlm_private.plan_access_allowed(auth.uid()),'next_change_at',next_change);
end;
$$;

create function public.expire_editorlm_free_allocations(p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path='' as $$
declare target record; removed bigint:=0; failures integer:=0;
begin
  perform editorlm_private.require_worker();
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'invalid_page_size'; end if;
  for target in select a.id from public.editorlm_accounts a where a.status not in ('closing','deleted')
    and exists(select 1 from public.editorlm_free_allocations f where f.account_id=a.id and f.expires_at<=now()
      and f.tokens>f.used_tokens+f.reserved_tokens+f.cancelled_tokens) order by a.id limit p_limit for update of a skip locked loop
    begin
      removed:=removed+editorlm_private.expire_free_allocations(target.id);
    exception when others then
      failures:=failures+1;
      insert into public.editorlm_incidents(operation_key,account_id,code) values('free-expiry:'||target.id::text,target.id,'free_allocation_expiry_failed')
        on conflict(operation_key) do update set resolved_at=null;
    end;
  end loop;
  return jsonb_build_object('cancelled_tokens',removed,'failed_accounts',failures);
end;
$$;

alter table public.editorlm_free_allocations enable row level security;
alter table public.editorlm_request_allocations enable row level security;
revoke all on public.editorlm_free_allocations,public.editorlm_request_allocations from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on all functions in schema editorlm_private from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.get_current_editorlm_billing() from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_current_editorlm_billing() to authenticated;
revoke all on function public.admin_grant_editorlm_tokens(uuid,bigint,timestamptz,uuid,text),public.get_current_editorlm_credit(),
  public.expire_editorlm_free_allocations(integer) from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_grant_editorlm_tokens(uuid,bigint,timestamptz,uuid,text),public.get_current_editorlm_credit() to authenticated;
grant execute on function public.expire_editorlm_free_allocations(integer) to service_role;
