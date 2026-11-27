-- Fresh-only normalized lifecycle evidence. No provider API or runtime grant.
-- A trusted adapter must claim an event, begin its read, fetch authoritative
-- provider state, then apply it. Event timestamps are never ordering authority.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'subscription_lifecycle_requires_fresh_installation'; end if;
end $$;

alter table editorlm_private.payment_subscriptions
  add column lifecycle_revision bigint not null default 1 check(lifecycle_revision>0),
  add column cancel_at timestamptz check(isfinite(cancel_at)),
  add column ended_at timestamptz check(isfinite(ended_at)),
  add check(ended_at is null or state='ended'),
  add check(cancel_at is null or state<>'ended');

-- Any subscription write, including a paid renewal, invalidates a provider
-- read begun earlier. Keep ownership and terminal-state protection unchanged.
create function editorlm_private.advance_subscription_revision() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  new.lifecycle_revision:=old.lifecycle_revision+1;
  if new.paid_until<>old.paid_until and old.cancel_at is not null then
    -- Do not silently replace a provider cancellation instruction after a
    -- payment changes coverage. Its old value is evidence awaiting refresh.
    insert into public.editorlm_incidents(operation_key,account_id,code)
      values('subscription-refresh:'||new.environment||':'||new.subscription_id,new.account_id,'subscription_state_refresh_required')
      on conflict(operation_key) do update set resolved_at=null;
  end if;
  if new.state='ended' then new.cancel_at:=null; end if;
  return new;
end $$;
create trigger payment_subscription_revision before update on editorlm_private.payment_subscriptions
  for each row execute function editorlm_private.advance_subscription_revision();

create table editorlm_private.subscription_reads (
  id uuid primary key,
  environment text not null,
  subscription_id text not null,
  account_id uuid not null,
  event_id text not null,
  lease_token uuid not null,
  worker_id uuid not null,
  revision bigint not null,
  begun_at timestamptz not null default clock_timestamp(),
  unique(environment,event_id,lease_token),
  foreign key(environment,subscription_id,account_id) references editorlm_private.payment_subscriptions(environment,subscription_id,account_id),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id)
);
create table editorlm_private.subscription_results (
  read_id uuid primary key references editorlm_private.subscription_reads(id),
  environment text not null,
  event_id text not null,
  lease_token uuid not null,
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  observation jsonb not null,
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb not null,
  foreign key(environment,event_id,lease_token) references editorlm_private.payment_event_results(environment,event_id,lease_token)
);
revoke all on editorlm_private.subscription_reads,editorlm_private.subscription_results
  from public,anon,authenticated,service_role,editorlm_account_web;
create trigger subscription_read_immutable before update or delete on editorlm_private.subscription_reads
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger subscription_read_no_truncate before truncate on editorlm_private.subscription_reads
  for each statement execute function editorlm_private.guard_purchase_evidence();
create trigger subscription_result_immutable before update or delete on editorlm_private.subscription_results
  for each row execute function editorlm_private.guard_purchase_evidence();
create trigger subscription_result_no_truncate before truncate on editorlm_private.subscription_results
  for each statement execute function editorlm_private.guard_purchase_evidence();

create function editorlm_private.begin_subscription_read(p_environment text,p_subscription text,p_event text,p_worker uuid,p_token uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare subscription editorlm_private.payment_subscriptions; event editorlm_private.payment_events;
  previous editorlm_private.subscription_reads; owner uuid;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  perform editorlm_private.require_payment_environment(p_environment);
  select account_id into owner from editorlm_private.payment_subscriptions where environment=p_environment and subscription_id=p_subscription;
  perform 1 from public.editorlm_accounts where id=owner for update;
  select * into subscription from editorlm_private.payment_subscriptions where environment=p_environment and subscription_id=p_subscription;
  if not found then raise exception 'subscription_missing'; end if;
  select * into event from editorlm_private.payment_events where environment=p_environment and event_id=p_event for update;
  if not found or event.resource_kind<>'subscription' or event.resource_id<>p_subscription
    or event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into previous from editorlm_private.subscription_reads where environment=p_environment and event_id=p_event and lease_token=p_token;
  if found then
    if previous.worker_id is distinct from p_worker or previous.subscription_id is distinct from p_subscription
      then raise exception 'subscription_read_conflict'; end if;
    return to_jsonb(previous);
  end if;
  insert into editorlm_private.subscription_reads(id,environment,subscription_id,account_id,event_id,lease_token,worker_id,revision)
    values(gen_random_uuid(),p_environment,p_subscription,owner,p_event,p_token,p_worker,subscription.lifecycle_revision) returning * into previous;
  return to_jsonb(previous);
end $$;

create function editorlm_private.apply_subscription_read(p_read uuid,p_worker uuid,p_observation jsonb,p_evidence_sha256 text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare ticket editorlm_private.subscription_reads; previous editorlm_private.subscription_results;
  subscription editorlm_private.payment_subscriptions; event editorlm_private.payment_events;
  keys text[]; cancelled_at timestamptz; end_time timestamptz; facts jsonb; request_hash text; result jsonb; refund_basis_ jsonb;
begin
  if (p_read is not null and p_worker is not null and p_evidence_sha256 ~ '^[a-f0-9]{64}$'
    and jsonb_typeof(p_observation)='object') is not true then raise exception 'subscription_observation_invalid'; end if;
  select array_agg(k order by k) into keys from jsonb_object_keys(p_observation) k;
  if keys is distinct from array['cancel_at','customer_id','ended_at','state','subscription_id']
    or (p_observation->>'state' in ('active','retrying','ended')) is not true
    or exists(select 1 from unnest(array['customer_id','subscription_id']) k where jsonb_typeof(p_observation->k) is distinct from 'string'
      or (p_observation->>k ~ '^[A-Za-z0-9_-]{1,128}$') is not true)
    or exists(select 1 from unnest(array['cancel_at','ended_at']) k where p_observation->k<>'null'::jsonb and
      (jsonb_typeof(p_observation->k) is distinct from 'string' or
      (p_observation->>k ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true))
    then raise exception 'subscription_observation_invalid'; end if;
  begin
    cancelled_at:=(p_observation->>'cancel_at')::timestamptz;
    end_time:=(p_observation->>'ended_at')::timestamptz;
  exception when others then raise exception 'subscription_observation_invalid'; end;
  if (p_observation->>'state'='ended')<>(end_time is not null)
    or (end_time is not null and (not isfinite(end_time) or cancelled_at is not null))
    or (cancelled_at is not null and not isfinite(cancelled_at))
    then raise exception 'subscription_observation_invalid'; end if;
  facts:=p_observation||jsonb_build_object('cancel_at',to_char(cancelled_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'ended_at',to_char(end_time at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  request_hash:=encode(sha256(convert_to(jsonb_build_array(facts,p_evidence_sha256)::text,'UTF8')),'hex');
  select * into ticket from editorlm_private.subscription_reads where id=p_read;
  if not found or ticket.worker_id is distinct from p_worker then raise exception 'subscription_read_missing'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform editorlm_private.require_payment_environment(ticket.environment);
  perform 1 from public.editorlm_accounts where id=ticket.account_id for update;
  perform 1 from public.embedding_entitlements where account_id=ticket.account_id for update;
  select * into event from editorlm_private.payment_events where environment=ticket.environment and event_id=ticket.event_id for update;
  select * into previous from editorlm_private.subscription_results where read_id=p_read;
  if found then
    if previous.request_sha256<>request_hash then raise exception 'subscription_result_conflict'; end if;
    return previous.result;
  end if;
  if event.state<>'processing' or event.lease_owner is distinct from p_worker or event.lease_token is distinct from ticket.lease_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  if end_time>clock_timestamp() or cancelled_at<=clock_timestamp() then raise exception 'subscription_observation_invalid'; end if;
  select * into subscription from editorlm_private.payment_subscriptions where environment=ticket.environment and subscription_id=ticket.subscription_id;
  if subscription.lifecycle_revision<>ticket.revision then raise exception 'subscription_read_stale'; end if;
  if (facts->>'customer_id',facts->>'subscription_id') is distinct from (subscription.customer_id,subscription.subscription_id)
    then raise exception 'subscription_owner_mismatch'; end if;
  if (subscription.state='ended' and (facts->>'state'<>'ended' or (subscription.ended_at is not null and subscription.ended_at<>end_time)))
    then raise exception 'subscription_terminal_conflict'; end if;
  if cancelled_at is not null and cancelled_at<>subscription.paid_until then
    refund_basis_:=editorlm_private.refund_subscription_end_basis(ticket.account_id,ticket.environment,
      ticket.subscription_id,ticket.begun_at,cancelled_at);
    if refund_basis_ is null then raise exception 'subscription_paid_coverage_conflict'; end if;
    refund_basis_:=refund_basis_||jsonb_build_object('kind','scheduled');
  end if;
  if end_time is not null and end_time<subscription.paid_until
    and subscription.ended_at is distinct from end_time
    and not editorlm_private.closure_allows_subscription_end(ticket.account_id,ticket.environment,
      ticket.subscription_id,ticket.begun_at,end_time) then
    refund_basis_:=editorlm_private.refund_subscription_end_basis(ticket.account_id,ticket.environment,
      ticket.subscription_id,ticket.begun_at,end_time);
    if refund_basis_ is null then raise exception 'subscription_paid_coverage_conflict'; end if;
    refund_basis_:=refund_basis_||jsonb_build_object('kind','ended');
  end if;
  update editorlm_private.payment_subscriptions set state=facts->>'state',cancel_at=cancelled_at,
    ended_at=end_time,evidence_sha256=p_evidence_sha256
    where environment=ticket.environment and subscription_id=ticket.subscription_id;
  if end_time is not null then
    update public.editorlm_plan_assignments a set revoked_at=end_time
      from editorlm_private.settled_purchases p where p.assignment_id=a.id and p.environment=ticket.environment
        and p.subscription_id=ticket.subscription_id and a.revoked_at is null;
    update editorlm_private.paid_credit_allocations set expires_at=least(expires_at,end_time)
      where environment=ticket.environment and subscription_id=ticket.subscription_id;
    perform editorlm_private.expire_paid_allocations(ticket.account_id);
  end if;
  perform editorlm_private.sync_plan_capabilities(ticket.account_id);
  perform editorlm_private.assert_credit_funding(ticket.account_id);
  update public.editorlm_incidents set resolved_at=clock_timestamp()
    where operation_key='subscription-refresh:'||ticket.environment||':'||ticket.subscription_id and resolved_at is null;
  result:=jsonb_build_object('subscription_id',ticket.subscription_id,'state',facts->>'state',
    'cancel_at',facts->'cancel_at','ended_at',facts->'ended_at','revision',ticket.revision+1);
  perform editorlm_private.complete_payment_event(ticket.environment,ticket.event_id,p_worker,ticket.lease_token,'processed',null,null);
  insert into editorlm_private.subscription_results values(p_read,ticket.environment,ticket.event_id,ticket.lease_token,
    request_hash,facts,p_evidence_sha256,result);
  if refund_basis_ is not null then
    insert into editorlm_private.subscription_refund_end_receipts(read_id,basis) values(p_read,refund_basis_);
  end if;
  return result;
end $$;
revoke all on function editorlm_private.advance_subscription_revision(),
  editorlm_private.begin_subscription_read(text,text,text,uuid,uuid),editorlm_private.apply_subscription_read(uuid,uuid,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web;

-- Dunning retains the last paid plan's access, never its expired monthly money.
-- Metadata alone cannot grant rights: require a settled payment and its actual
-- unrevoked assignment. A newer effective paid window supersedes the old one.
create function editorlm_private.assignment_retrying(p_assignment uuid,p_at timestamptz default now()) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from public.editorlm_plan_assignments a
    join editorlm_private.settled_purchases p on p.assignment_id=a.id
    join editorlm_private.payment_subscriptions s on (s.environment,s.subscription_id)=(p.environment,p.subscription_id)
    where a.id=p_assignment and a.revoked_at is null and a.starts_at<=p_at
      and editorlm_private.assignment_payment_allowed(a.id)
      and p.kind='base' and p.disposition='settled' and s.state='retrying'
      and not exists(select 1 from editorlm_private.settled_purchases later
        where later.environment=p.environment and later.subscription_id=p.subscription_id and later.kind='base'
          and later.disposition='settled' and later.paid_start<=p_at and later.paid_start>p.paid_start))
$$;
create function editorlm_private.assignment_access_allowed(p_assignment uuid,p_at timestamptz default now()) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from public.editorlm_plan_assignments a where a.id=p_assignment
    and a.revoked_at is null and a.starts_at<=p_at
    and editorlm_private.assignment_payment_allowed(a.id)
    and not exists(select 1 from editorlm_private.settled_purchases p
      join editorlm_private.payment_subscriptions s on (s.environment,s.subscription_id)=(p.environment,p.subscription_id)
      where p.assignment_id=a.id and s.state='ended')
    and (a.ends_at>p_at or editorlm_private.assignment_retrying(a.id,p_at)))
$$;
revoke all on function editorlm_private.assignment_retrying(uuid,timestamptz),editorlm_private.assignment_access_allowed(uuid,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web;

create or replace function editorlm_private.plan_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path=pg_catalog stable as $$
  select editorlm_private.administrator_access(p_account_id) or editorlm_private.desktop_unmetered(p_account_id)
    or exists(select 1 from public.editorlm_plan_assignments a where a.account_id=p_account_id
      and editorlm_private.assignment_access_allowed(a.id))
    or editorlm_private.legacy_plan_access(p_account_id)
$$;

create or replace function editorlm_private.plan_capability_allowed(p_account_id uuid,p_capability_id text) returns boolean
language sql security definer set search_path=pg_catalog stable as $$
  select exists(select 1 from public.capability_catalog c where c.capability_id=p_capability_id and c.active
    and editorlm_private.active_verified_account(p_account_id)
    and (c.category<>'expertise' or (editorlm_private.managed_access_allowed(p_account_id)
      and (editorlm_private.administrator_access(p_account_id) or (
        exists(select 1 from public.account_capability_entitlements e where e.account_id=p_account_id
          and e.capability_id=p_capability_id and e.eligible and (e.expires_at is null or e.expires_at>now()))
        and (editorlm_private.legacy_plan_access(p_account_id) or exists(
          select 1 from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
            on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
          where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id)
            and p_capability_id=any(v.capability_ids)) or exists(
          select 1 from public.editorlm_capability_grants g where g.account_id=p_account_id
            and g.capability_id=p_capability_id and g.revoked_at is null and g.starts_at<=now() and g.ends_at>now())))))))
$$;

create or replace function editorlm_private.sync_plan_capabilities(p_account_id uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare sampled_at timestamptz:=clock_timestamp();
begin
  update public.account_capability_entitlements e set eligible=false,expires_at=sampled_at
    from public.capability_catalog c where c.capability_id=e.capability_id and c.category='expertise'
      and e.account_id=p_account_id and not editorlm_private.legacy_plan_access(p_account_id);
  insert into public.account_capability_entitlements(account_id,capability_id,eligible,expires_at)
    select p_account_id,rights.capability_id,true,case when bool_or(rights.ends_at is null) then null else max(rights.ends_at) end from (
      select c.capability_id,case when editorlm_private.assignment_retrying(a.id,sampled_at) then null else a.ends_at end ends_at
      from public.editorlm_plan_assignments a join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
      join public.capability_catalog c on c.capability_id=any(v.capability_ids) and c.category='expertise'
      where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,sampled_at)
      union all select g.capability_id,g.ends_at from public.editorlm_capability_grants g
        where g.account_id=p_account_id and g.revoked_at is null and g.starts_at<=sampled_at and g.ends_at>sampled_at
    ) rights group by rights.capability_id
    on conflict(account_id,capability_id) do update set eligible=true,expires_at=case
      when editorlm_private.legacy_plan_access(p_account_id) and public.account_capability_entitlements.eligible
        and public.account_capability_entitlements.expires_at is null then null else excluded.expires_at end;
end $$;

create or replace function editorlm_private.machine_plan_access_allowed(p_account_id uuid,p_resource text,p_disk_gib integer)
returns boolean language sql stable set search_path=pg_catalog as $$
  select p_disk_gib>0 and exists(select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,clock_timestamp())
      and v.deployment='cloud' and v.machine_resource=p_resource and v.disk_gib>=p_disk_gib)
$$;
create or replace function editorlm_private.machine_provisioning_offer(p_account_id uuid) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare offer jsonb; available integer;
begin
  perform editorlm_private.active_account(p_account_id);
  select count(*),jsonb_agg(jsonb_build_object('account_id',a.account_id,'assignment_id',a.id,
    'plan_id',a.plan_id,'plan_revision',a.plan_revision,'resource',v.machine_resource,'disk_gib',v.disk_gib))->0
    into available,offer from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,clock_timestamp()) and v.deployment='cloud';
  if available<>1 then return jsonb_build_object('error','entitlement_required'); end if;
  perform editorlm_private.active_credit_rate('machine',offer->>'resource');
  return offer;
end $$;

-- Extend only the fresh credits response; historical token RPCs keep their
-- original shape. ends_at remains the actual paid end, not an invented date.
create or replace function public.get_current_editorlm_credit_billing() returns jsonb
language plpgsql security definer set search_path=pg_catalog volatile as $$
declare snapshot jsonb; boundary timestamptz; assignment jsonb; allowed boolean; free_access boolean; desktop boolean;
begin
  snapshot:=public.get_current_editorlm_billing_v2();
  if not (snapshot#>>'{plan,administrator_access}')::boolean then
    select jsonb_build_object('assignment_id',a.id,'plan_id',a.plan_id,'revision',a.plan_revision,
      'name',v.name,'kind',v.kind,'tokens',v.tokens,'starts_at',a.starts_at,'ends_at',a.ends_at,
      'status',case when a.revoked_at is not null or not editorlm_private.assignment_payment_allowed(a.id) then 'revoked'
        when editorlm_private.assignment_retrying(a.id) then 'retrying' when a.ends_at<=now() then 'expired'
        when a.starts_at>now() then 'scheduled' else 'active' end,'capability_ids',v.capability_ids)
      into assignment from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
        on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision) where a.account_id=auth.uid()
      order by editorlm_private.assignment_access_allowed(a.id) desc,a.created_at desc,a.id limit 1;
    allowed:=coalesce(assignment->>'status' in ('active','retrying'),false);
    snapshot:=jsonb_set(snapshot,'{plan,assignment}',coalesce(assignment,'null'::jsonb));
    snapshot:=jsonb_set(snapshot,'{plan,service_allowed}',to_jsonb(allowed and editorlm_private.managed_access_allowed(auth.uid())));
    snapshot:=snapshot||jsonb_build_object('plan_active',allowed);
  end if;
  select min(t) into boundary from (
    select (snapshot->>'next_change_at')::timestamptz t
    union all select expires_at from editorlm_private.paid_credit_allocations where account_id=auth.uid()
      and credit_units>used_units+reserved_units+cancelled_units
    union all select period_start from editorlm_private.paid_credit_allocations where account_id=auth.uid()
      and credit_units>used_units+reserved_units+cancelled_units
  ) boundaries where t>now();
  free_access:=editorlm_private.desktop_unmetered(auth.uid());
  desktop:=free_access or (snapshot#>>'{plan,administrator_access}')::boolean or exists(select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=auth.uid() and editorlm_private.assignment_access_allowed(a.id)
      and v.deployment in ('customer','cloud'));
  if free_access then
    snapshot:=snapshot||jsonb_build_object('plan_active',true);
    snapshot:=jsonb_set(snapshot,'{plan,service_allowed}',to_jsonb(editorlm_private.managed_access_allowed(auth.uid())));
    boundary:=null;
  end if;
  return editorlm_private.credit_snapshot_labels(snapshot||jsonb_build_object('next_change_at',boundary,
    'unmetered_access',free_access,'desktop_access',desktop,
    'trial_includes_cloud',exists(select 1 from editorlm_private.desktop_trial_accounts where account_id=auth.uid() and includes_cloud),
    'desktop_trial',exists(select 1 from editorlm_private.desktop_trial_accounts where account_id=auth.uid())))
    ||jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000');
end $$;
