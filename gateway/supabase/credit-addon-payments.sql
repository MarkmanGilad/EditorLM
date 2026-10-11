-- Fresh-only add-on financial receipts. Recording authoritative evidence does
-- not grant an entitlement, replace a base payment or release uncertainty.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.subscription_addon_sends') is null
    then raise exception 'addon_payments_require_fresh_installation'; end if;
end $$;

create table editorlm_private.subscription_addon_payments (
  preparation_id uuid primary key references editorlm_private.subscription_addon_sends(preparation_id),
  environment text not null check(environment in ('sandbox','live')),
  transaction_id text not null check(transaction_id ~ '^txn_[a-z0-9]{26}$'),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  evidence_sha256 jsonb not null check(jsonb_typeof(evidence_sha256)='array'),
  verified_at timestamptz not null default clock_timestamp(),
  unique(environment,transaction_id)
);
revoke all on editorlm_private.subscription_addon_payments
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_payment_immutable before update or delete or truncate on editorlm_private.subscription_addon_payments
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_private.record_addon_payment(p_owner uuid,p_id uuid,p_projection jsonb,p_evidence jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; permit editorlm_private.subscription_addon_sends;
  prior editorlm_private.subscription_addon_payments; expected jsonb; key_ text;
  paid timestamptz; starts timestamptz; ends timestamptz; anchor_ timestamptz;
begin
  if (jsonb_typeof(p_projection)='object' and jsonb_typeof(p_evidence)='array') is not true
    then raise exception 'addon_payment_invalid'; end if;
  if jsonb_array_length(p_evidence) not between 3 and 102 or exists(
    select 1 from jsonb_array_elements(p_evidence) value where jsonb_typeof(value)<>'string'
      or (value#>>'{}' ~ '^[a-f0-9]{64}$') is not true)
    then raise exception 'addon_payment_invalid'; end if;
  if (select array_agg(key order by key) from jsonb_object_keys(p_projection) key) is distinct from
    (select array_agg(key order by key) from unnest(array['preparation_id','dispatch_id','quote_sha256','transaction_id',
      'subscription_id','customer_id','invoice_id','line_id','provider_price_id','product_id','currency',
      'full_amount_minor','charge_minor','existing_credit_applied_minor','due_minor','paid_at','provider_first_billed_at','paid_start','paid_end']) key)
    then raise exception 'addon_payment_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  select * into permit from editorlm_private.subscription_addon_sends where preparation_id=p_id;
  if not found then raise exception 'addon_send_not_authorized'; end if;
  expected:=permit.preview_projection||jsonb_build_object('preparation_id',p_id,'dispatch_id',permit.dispatch_id,
    'quote_sha256',permit.quote_sha256,'provider_price_id',item.offer->>'provider_price_id',
    'product_id',item.offer->>'product_id','full_amount_minor',item.offer->>'amount_minor',
    'due_minor',permit.preview_projection->>'due_now_minor');
  foreach key_ in array array['preparation_id','dispatch_id','quote_sha256','subscription_id','customer_id',
    'provider_price_id','product_id','currency','full_amount_minor','charge_minor','existing_credit_applied_minor','due_minor'] loop
    if p_projection->key_ is distinct from expected->key_ then raise exception 'addon_payment_terms_changed'; end if;
  end loop;
  if (jsonb_typeof(p_projection->'transaction_id')='string' and p_projection->>'transaction_id' ~ '^txn_[a-z0-9]{26}$'
    and p_projection->>'transaction_id'<>permit.context#>>'{intent,transaction_id}'
    and jsonb_typeof(p_projection->'line_id')='string' and p_projection->>'line_id' ~ '^txnitm_[a-z0-9]{26}$'
    and jsonb_typeof(p_projection->'invoice_id')='string' and p_projection->>'invoice_id' ~ '^[A-Za-z0-9_-]{1,128}$')
    is not true then raise exception 'addon_payment_invalid'; end if;
  foreach key_ in array array['paid_at','provider_first_billed_at','paid_start','paid_end'] loop
    if (jsonb_typeof(p_projection->key_)='string' and p_projection->>key_ ~
      '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
      then raise exception 'addon_payment_invalid'; end if;
  end loop;
  begin
    paid:=(p_projection->>'paid_at')::timestamptz; starts:=(p_projection->>'paid_start')::timestamptz;
    ends:=(p_projection->>'paid_end')::timestamptz; anchor_:=(p_projection->>'provider_first_billed_at')::timestamptz;
  exception when others then raise exception 'addon_payment_invalid'; end;
  if not (isfinite(paid) and isfinite(starts) and isfinite(ends) and isfinite(anchor_))
    or starts<(permit.preview_projection->>'effective_at')::timestamptz or starts>=permit.send_before+interval '60 seconds'
    or ends<>(permit.context->>'next_billed_at')::timestamptz or ends<>(permit.preview_projection->>'paid_end')::timestamptz
    or starts>=ends or paid<permit.authorized_at or paid>clock_timestamp()+interval '5 seconds'
    or anchor_<>(permit.context#>>'{intent,anchor}')::timestamptz
    then raise exception 'addon_payment_period_changed'; end if;
  select * into prior from editorlm_private.subscription_addon_payments where preparation_id=p_id;
  if found then
    if prior.projection is distinct from p_projection then raise exception 'addon_payment_conflict'; end if;
    return to_jsonb(prior);
  end if;
  if item.state not in ('dispatching','uncertain','observed') then raise exception 'addon_payment_not_pending'; end if;
  if exists(select 1 from editorlm_private.settled_purchases where environment=item.environment and transaction_id=p_projection->>'transaction_id')
    or exists(select 1 from editorlm_private.subscription_upgrade_payments where environment=item.environment and transaction_id=p_projection->>'transaction_id')
    then raise exception 'addon_payment_transaction_used'; end if;
  insert into editorlm_private.subscription_addon_payments(preparation_id,environment,transaction_id,projection,evidence_sha256)
    values(p_id,item.environment,p_projection->>'transaction_id',p_projection,p_evidence) returning * into prior;
  return to_jsonb(prior);
end $$;
revoke all on function editorlm_private.record_addon_payment(uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create table editorlm_private.subscription_addon_settlements (
  preparation_id uuid primary key references editorlm_private.subscription_addon_payments(preparation_id),
  disposition text not null check(disposition in ('settled','account_review','subscription_review')),
  result jsonb not null check(jsonb_typeof(result)='object'),
  settled_at timestamptz not null default clock_timestamp()
);
revoke all on editorlm_private.subscription_addon_settlements
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create trigger addon_settlement_immutable before update or delete or truncate on editorlm_private.subscription_addon_settlements
  for each statement execute function editorlm_private.guard_payment_event();

alter table editorlm_private.subscription_addon_preparations drop constraint subscription_addon_preparations_state_check;
alter table editorlm_private.subscription_addon_preparations add constraint subscription_addon_preparations_state_check
  check(state in ('waiting','quoted','accepted','cancelled','expired','dispatching','uncertain','observed','rejected','applied'));
create or replace function editorlm_private.guard_addon_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'state') is distinct from (to_jsonb(old)-'state')
    or (new.state<>old.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('cancelled','expired','dispatching'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected','applied'))
      or (old.state in ('uncertain','observed') and new.state='applied')))
    then raise exception 'addon_preparation_immutable'; end if;
  return new;
end $$;

-- Eligibility is derived from immutable paid facts and current base access on
-- every request. Cached capability flags alone cannot keep an add-on alive.
create function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
language sql stable security definer set search_path=pg_catalog as $$
  select a.id,a.offer->>'kind',a.offer,(p.projection->>'paid_end')::timestamptz,
    s.state='retrying' and s.cancel_at is null and s.paid_until=(p.projection->>'paid_end')::timestamptz
  from editorlm_private.subscription_addon_preparations a
  join editorlm_private.subscription_addon_payments p on p.preparation_id=a.id
  join editorlm_private.subscription_addon_settlements r on r.preparation_id=a.id and r.disposition='settled'
  join editorlm_private.payment_subscriptions s on (s.environment,s.subscription_id,s.account_id)=(a.environment,a.subscription_id,a.account_id)
  where a.account_id=p_owner and editorlm_private.active_verified_account(p_owner)
    and s.state in ('active','retrying') and s.ended_at is null
    and (s.cancel_at is null or s.cancel_at>p_at)
    and (p.projection->>'paid_start')::timestamptz<=p_at
    and ((p.projection->>'paid_end')::timestamptz>p_at
      or (s.state='retrying' and s.paid_until=(p.projection->>'paid_end')::timestamptz and s.cancel_at is null))
    and exists(select 1 from editorlm_private.settled_purchases b
      where b.account_id=p_owner and (b.environment,b.subscription_id)=(a.environment,a.subscription_id)
        and b.kind='base' and b.disposition='settled' and editorlm_private.assignment_access_allowed(b.assignment_id,p_at))
    and not exists(select 1 from editorlm_private.payment_dispute_holds h where h.account_id=p_owner and h.resolved_at is null)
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
            and g.capability_id=p_capability_id and g.revoked_at is null and g.starts_at<=now() and g.ends_at>now())
          or exists(select 1 from editorlm_private.paid_addon_rights(p_account_id) r
            where r.kind='capability' and r.offer->>'capability_id'=p_capability_id)))))))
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
      union all select r.offer->>'capability_id',case when r.retrying then null else r.paid_end end
        from editorlm_private.paid_addon_rights(p_account_id,sampled_at) r where r.kind='capability'
    ) rights group by rights.capability_id
    on conflict(account_id,capability_id) do update set eligible=true,expires_at=case
      when editorlm_private.legacy_plan_access(p_account_id) and public.account_capability_entitlements.eligible
        and public.account_capability_entitlements.expires_at is null then null else excluded.expires_at end;
end $$;

create function editorlm_private.addon_cloud_resources(p_owner uuid,p_resource text,p_disk_gib integer) returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare computes integer; disks integer; selected text; extra bigint;
begin
  select count(*) filter(where kind='compute'),count(*) filter(where kind='storage'),
    max(offer->>'machine_resource') filter(where kind='compute'),
    coalesce(sum((offer->>'storage_gib')::bigint) filter(where kind='storage'),0)
    into computes,disks,selected,extra from editorlm_private.paid_addon_rights(p_owner,clock_timestamp());
  if computes>1 or disks>1 or p_disk_gib::bigint+extra>2147483647 then raise exception 'addon_resource_conflict'; end if;
  return jsonb_build_object('resource',coalesce(selected,p_resource),'disk_gib',p_disk_gib::bigint+extra);
end $$;
create or replace function editorlm_private.machine_plan_access_allowed(p_account_id uuid,p_resource text,p_disk_gib integer)
returns boolean language sql stable set search_path=pg_catalog as $$
  select p_disk_gib>0 and exists(select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    cross join lateral editorlm_private.addon_cloud_resources(p_account_id,v.machine_resource,v.disk_gib) r
    where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,clock_timestamp())
      and v.deployment='cloud' and p_resource in (v.machine_resource,r->>'resource') and (r->>'disk_gib')::integer>=p_disk_gib)
$$;
create or replace function editorlm_private.machine_provisioning_offer(p_account_id uuid) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare offer jsonb; available integer;
begin
  perform editorlm_private.active_account(p_account_id);
  select count(*),jsonb_agg(jsonb_build_object('account_id',a.account_id,'assignment_id',a.id,
    'plan_id',a.plan_id,'plan_revision',a.plan_revision)||editorlm_private.addon_cloud_resources(p_account_id,v.machine_resource,v.disk_gib))->0
    into available,offer from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_account_id and editorlm_private.assignment_access_allowed(a.id,clock_timestamp()) and v.deployment='cloud';
  if available<>1 then return jsonb_build_object('error','entitlement_required'); end if;
  perform editorlm_private.active_credit_rate('machine',offer->>'resource');
  return offer;
end $$;

-- Current logical quota is independent of the registered disk capacity. This
-- read grants neither machine admission nor permission to resize/create disks.
create function editorlm_web.machine_storage_policy(p_controller uuid,p_account uuid,p_workspace uuid,p_instance uuid,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare binding editorlm_private.machine_billing_bindings; result_ jsonb; available integer; warnings_ jsonb;
begin
  select * into binding from editorlm_private.machine_billing_bindings where account_id=p_account;
  if not found or (binding.controller_id,binding.workspace_id,binding.instance_id,binding.revision,binding.target)
    is distinct from (p_controller,p_workspace,p_instance,p_revision,'dedicated-test'::text)
    then raise exception 'machine_binding_invalid'; end if;
  perform editorlm_private.active_account(p_account);
  if not binding.enabled then return jsonb_build_object('error','machine_access_disabled'); end if;
  select count(*),jsonb_agg(jsonb_build_object('assignment_id',a.id,'plan_id',a.plan_id,'plan_revision',a.plan_revision,
      'quota_gib',(r->>'disk_gib')::integer))->0 into available,result_
    from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    cross join lateral editorlm_private.addon_cloud_resources(p_account,v.machine_resource,v.disk_gib) r
    where a.account_id=p_account and v.deployment='cloud'
      and editorlm_private.assignment_access_allowed(a.id,clock_timestamp());
  if available<>1 then return jsonb_build_object('error','entitlement_required'); end if;
  warnings_:=editorlm_private.storage_warning_policy_at(statement_timestamp());
  return result_||jsonb_build_object('controller_id',p_controller,'account_id',p_account,'workspace_id',p_workspace,
    'instance_id',p_instance,'binding_revision',binding.revision,'registered_disk_gib',binding.disk_gib,
    'observed_at',clock_timestamp(),'warnings',(warnings_->'definition')||jsonb_build_object('revision',warnings_->'revision'));
end $$;
revoke all on function editorlm_web.machine_storage_policy(uuid,uuid,uuid,uuid,integer)
  from public,anon,authenticated,service_role,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.machine_storage_policy(uuid,uuid,uuid,uuid,integer) to editorlm_account_web;

-- A registration is only a plan. These immutable controller assertions record
-- a physically observed disk, tied to the exact current registration revision.
-- recorded_at is receipt time, not a fabricated Azure observation timestamp.
create table editorlm_private.machine_disk_observations (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  binding_revision integer not null check(binding_revision>0),
  controller_id uuid not null, workspace_id uuid not null, instance_id uuid not null,
  disk_id text not null, disk_unique_id uuid not null,
  disk_gib integer not null check(disk_gib>0),
  recorded_at timestamptz not null default clock_timestamp() check(isfinite(recorded_at)),
  primary key(account_id,binding_revision)
);
revoke all on editorlm_private.machine_disk_observations
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.guard_machine_disk_observation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'machine_disk_observation_immutable'; end $$;
create trigger machine_disk_observation_immutable before update or delete
  on editorlm_private.machine_disk_observations for each row
  execute function editorlm_private.guard_machine_disk_observation();
create trigger machine_disk_observation_no_truncate before truncate
  on editorlm_private.machine_disk_observations for each statement
  execute function editorlm_private.guard_machine_disk_observation();
revoke all on function editorlm_private.guard_machine_disk_observation()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_web.record_machine_disk_observation(
  p_controller uuid,p_account uuid,p_workspace uuid,p_instance uuid,p_revision integer,
  p_disk_id text,p_unique_id uuid,p_disk_gib integer
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare binding editorlm_private.machine_billing_bindings;
  saved editorlm_private.machine_disk_observations; result_ jsonb;
begin
  perform 1 from public.editorlm_accounts where id=p_account for update;
  select * into binding from editorlm_private.machine_billing_bindings where account_id=p_account for update;
  if not found or (binding.controller_id,binding.workspace_id,binding.instance_id,binding.revision,binding.target,binding.disk_gib)
    is distinct from (p_controller,p_workspace,p_instance,p_revision,'dedicated-test'::text,p_disk_gib)
    or p_unique_id is null or p_disk_id is null
    or p_disk_id !~ ('^/subscriptions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/resourceGroups/[A-Za-z0-9_.()-]{1,90}/providers/Microsoft[.]Compute/disks/editorlm-ws-'
      ||left(p_workspace::text,8)||'-data$')
    then raise exception 'machine_binding_invalid'; end if;
  if not binding.enabled then return jsonb_build_object('error','machine_access_disabled'); end if;
  select * into saved from editorlm_private.machine_disk_observations
    where account_id=p_account and binding_revision=p_revision;
  if found then
    if (saved.controller_id,saved.workspace_id,saved.instance_id,saved.disk_id,saved.disk_unique_id,saved.disk_gib)
      is distinct from (p_controller,p_workspace,p_instance,p_disk_id,p_unique_id,p_disk_gib)
      then raise exception 'machine_disk_observation_conflict'; end if;
    return to_jsonb(saved);
  end if;
  insert into editorlm_private.machine_disk_observations
    (account_id,binding_revision,controller_id,workspace_id,instance_id,disk_id,disk_unique_id,disk_gib)
    values(p_account,p_revision,p_controller,p_workspace,p_instance,p_disk_id,p_unique_id,p_disk_gib)
    returning to_jsonb(machine_disk_observations) into result_;
  return result_;
end $$;
revoke all on function editorlm_web.record_machine_disk_observation(uuid,uuid,uuid,uuid,integer,text,uuid,integer)
  from public,anon,authenticated,service_role,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.record_machine_disk_observation(uuid,uuid,uuid,uuid,integer,text,uuid,integer)
  to editorlm_account_web;

create function editorlm_private.retained_machine_disk_matches(
  p_controller uuid,p_account uuid,p_workspace uuid,p_revision integer,p_disk_gib integer,p_disk jsonb
) returns boolean language sql stable set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.machine_billing_bindings b
    join editorlm_private.machine_disk_observations d
      on (d.account_id,d.binding_revision,d.controller_id,d.workspace_id,d.instance_id,d.disk_gib)
        =(b.account_id,b.revision,b.controller_id,b.workspace_id,b.instance_id,b.disk_gib)
    where (b.controller_id,b.account_id,b.workspace_id,b.revision,b.disk_gib,b.target)
        =(p_controller,p_account,p_workspace,p_revision,p_disk_gib,'dedicated-test'::text)
      and b.enabled and p_disk=jsonb_build_object('disk_id',d.disk_id,'disk_unique_id',d.disk_unique_id,'disk_gib',d.disk_gib))
$$;
revoke all on function editorlm_private.retained_machine_disk_matches(uuid,uuid,uuid,integer,integer,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Current entitlement/tier remains mandatory. A larger physical disk may stay
-- accessible only with evidence for this exact binding; registration alone is
-- not evidence and can never authorize new excess capacity.
create or replace function editorlm_private.machine_plan_access_allowed(p_account_id uuid,p_resource text,p_disk_gib integer)
returns boolean language sql stable set search_path=pg_catalog as $$
  select p_disk_gib>0 and exists(select 1 from public.editorlm_plan_assignments a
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

create function editorlm_private.settle_addon_payment(p_owner uuid,p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.subscription_addon_preparations; proof editorlm_private.subscription_addon_payments;
  prior editorlm_private.subscription_addon_settlements; sub editorlm_private.payment_subscriptions;
  disposition_ text:='settled'; status_ text; result_ jsonb; at_ timestamptz:=clock_timestamp();
begin
  perform 1 from public.embedding_service_config where singleton for share;
  select status into status_ from public.editorlm_accounts where id=p_owner for update;
  select * into item from editorlm_private.subscription_addon_preparations where id=p_id and account_id=p_owner;
  if not found then raise exception 'addon_change_not_found'; end if;
  select * into prior from editorlm_private.subscription_addon_settlements where preparation_id=p_id;
  if found then return prior.result; end if;
  select * into proof from editorlm_private.subscription_addon_payments where preparation_id=p_id;
  if not found then raise exception 'addon_payment_required'; end if;
  if item.state not in ('dispatching','uncertain','observed') then raise exception 'addon_payment_not_pending'; end if;
  select * into sub from editorlm_private.payment_subscriptions where environment=item.environment and subscription_id=item.subscription_id;
  if status_<>'active' or not editorlm_private.active_verified_account(p_owner) then disposition_:='account_review';
  elsif sub.account_id is distinct from p_owner or sub.state not in ('active','retrying') or sub.ended_at is not null
    or (sub.cancel_at is not null and sub.cancel_at<(proof.projection->>'paid_end')::timestamptz)
    or not exists(select 1 from editorlm_private.settled_purchases b where b.account_id=p_owner
      and (b.environment,b.subscription_id)=(item.environment,item.subscription_id) and b.kind='base' and b.disposition='settled'
      and editorlm_private.assignment_access_allowed(b.assignment_id,at_))
    then disposition_:='subscription_review'; end if;
  result_:=jsonb_build_object('preparation_id',p_id,'transaction_id',proof.transaction_id,'disposition',disposition_,
    'kind',item.offer->>'kind','paid_start',proof.projection->>'paid_start','paid_end',proof.projection->>'paid_end');
  insert into editorlm_private.subscription_addon_settlements(preparation_id,disposition,result)
    values(p_id,disposition_,result_);
  if disposition_='settled' then
    update editorlm_private.subscription_addon_preparations set state='applied' where id=p_id;
    perform editorlm_private.sync_plan_capabilities(p_owner);
  else
    insert into public.editorlm_incidents(operation_key,account_id,code)
      values('addon-payment-review:'||p_id::text,p_owner,'paid_addon_'||disposition_) on conflict(operation_key) do nothing;
  end if;
  return result_;
end $$;
revoke all on function editorlm_private.paid_addon_rights(uuid,timestamptz),
  editorlm_private.addon_cloud_resources(uuid,text,integer),editorlm_private.settle_addon_payment(uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
