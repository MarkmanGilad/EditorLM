-- Fresh-only checkout admission. Existing payment settlement is independent.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null or exists(select 1 from auth.users)
    or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'checkout_control_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.checkout_control (
  singleton boolean primary key default true check(singleton), revision bigint not null check(revision>=0)
);
insert into editorlm_private.checkout_control values(true,0);
create table editorlm_private.checkout_open_requests (
  id uuid primary key, actor_id uuid not null references public.editorlm_accounts(id),
  target jsonb not null, expected_revision bigint not null, expected_enabled boolean not null,
  catalog_sha256 text not null check(catalog_sha256 ~ '^[a-f0-9]{64}$'),
  approval_reference text not null check(length(btrim(approval_reference)) between 1 and 300),
  reason text not null check(length(btrim(reason)) between 1 and 300),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '15 minutes',
  state text not null default 'prepared' check(state in ('prepared','applied')),
  result jsonb, check((state='applied')=(result is not null))
);
create table editorlm_private.checkout_price_checks (
  request_id uuid not null references editorlm_private.checkout_open_requests(id),
  receipt_id uuid not null, price_id uuid not null, revision integer not null,
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'), observation jsonb not null,
  checked_at timestamptz not null default clock_timestamp(),
  primary key(request_id,receipt_id),
  foreign key(price_id,revision) references editorlm_private.sales_price_confirmations(price_id,revision)
);
create index checkout_price_checks_fresh on editorlm_private.checkout_price_checks(request_id,price_id,revision,checked_at);
revoke all on editorlm_private.checkout_control,editorlm_private.checkout_open_requests,editorlm_private.checkout_price_checks
  from public,anon,authenticated,service_role,editorlm_account_web;
create trigger checkout_price_checks_immutable before update or delete on editorlm_private.checkout_price_checks
  for each row execute function editorlm_private.guard_sales_price_evidence();
create trigger checkout_price_checks_no_truncate before truncate on editorlm_private.checkout_price_checks
  for each statement execute function editorlm_private.guard_sales_price_evidence();

create function editorlm_private.checkout_snapshot() returns jsonb
language plpgsql stable set search_path=pg_catalog as $$
declare target_ jsonb; policy_ jsonb; prices_ jsonb; rates_ jsonb; problems_ jsonb:='[]'; item record;
  enabled_ boolean; revision_ bigint; fingerprint_ text;
begin
  select checkout_enabled into enabled_ from public.embedding_service_config where singleton;
  select revision into revision_ from editorlm_private.checkout_control where singleton;
  select editorlm_private.require_payment_environment(environment) into target_ from editorlm_private.payment_deployment where singleton;
  if target_ is null then problems_:=problems_||'"purchase_deployment_unconfigured"'::jsonb; end if;
  select to_jsonb(p) into policy_ from editorlm_private.purchase_policies p where environment=target_->>'environment';
  if policy_ is null then problems_:=problems_||'"purchase_policy_unavailable"'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object('offer',editorlm_private.sales_price_snapshot(s.id,s.published_revision),
    'sync_id',o.id,'tax_category',o.tax_category,'sync_mode',o.mode) order by s.id),'[]'::jsonb) into prices_
    from editorlm_private.sales_prices s left join editorlm_private.catalog_sync_operations o
      on o.price_id=s.id and o.revision=s.published_revision and o.state='confirmed'
    where s.environment=target_->>'environment' and s.enabled;
  if prices_='[]'::jsonb then problems_:=problems_||'"checkout_catalog_empty"'::jsonb; end if;
  -- Billing 00 §4.6 requires both a subscription and a topup before opening.
  -- Individual offer validation below also verifies active plan/track and rates.
  if not exists(select 1 from jsonb_array_elements(prices_) p where p#>>'{offer,kind}'='base') then
    problems_:=problems_||'"checkout_base_price_missing"'::jsonb; end if;
  if not exists(select 1 from jsonb_array_elements(prices_) p where p#>>'{offer,kind}'='topup') then
    problems_:=problems_||'"checkout_topup_price_missing"'::jsonb; end if;
  for item in select value as v from jsonb_array_elements(prices_) loop
    if item.v->>'sync_id' is null or item.v#>>'{offer,provider_confirmed}' is distinct from 'true'
      or item.v#>>'{offer,terms_version}' is distinct from policy_->>'terms_version'
      or item.v#>>'{offer,privacy_version}' is distinct from policy_->>'privacy_version'
      then problems_:=problems_||'"checkout_catalog_invalid"'::jsonb; end if;
    begin
      perform editorlm_private.validate_sales_price((item.v->'offer')-array['id','revision','current_revision','published_revision',
        'enabled','is_published','credit_units','currency','tax_mode','quantity_min','quantity_max','provider_confirmed',
        'product_id','provider_price_id','definition_sha256']);
    exception when raise_exception then
      if sqlerrm not in ('sales_price_invalid','sales_price_plan_unavailable','sales_price_capability_unavailable','credit_rate_unavailable') then raise; end if;
      problems_:=problems_||'"checkout_catalog_invalid"'::jsonb;
    end;
  end loop;
  begin perform editorlm_private.active_credit_rate('embedding','text-embedding-3-large');
  exception when raise_exception then
    if sqlerrm<>'credit_rate_unavailable' then raise; end if;
    problems_:=problems_||'"checkout_embedding_rate_missing"'::jsonb;
  end;
  select coalesce(jsonb_agg(to_jsonb(r) order by kind,resource),'[]'::jsonb) into rates_ from editorlm_private.credit_rates r;
  select coalesce(jsonb_agg(v order by v),'[]'::jsonb) into problems_ from (select distinct value v from jsonb_array_elements(problems_)) t;
  fingerprint_:=encode(sha256(convert_to(jsonb_build_object('target',target_,'policy',policy_,'prices',prices_,
    'rates',rates_,'problems',problems_)::text,'UTF8')),'hex');
  return jsonb_build_object('target',target_,'policy',policy_,'catalog_sha256',fingerprint_,
    'enabled',enabled_,'revision',revision_,'offer_count',jsonb_array_length(prices_),'problems',problems_);
end $$;

create function public.admin_get_editorlm_checkout_status() returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin perform editorlm_private.require_admin(); return editorlm_private.checkout_snapshot(); end $$;

create function public.admin_prepare_editorlm_checkout_open(p_expected_revision bigint,p_expected_enabled boolean,
  p_catalog_sha256 text,p_approval_reference text,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); saved text; snapshot_ jsonb;
  item editorlm_private.checkout_open_requests; action_ text;
begin
  action_:=editorlm_private.billing_action('checkout_open',jsonb_build_array(p_expected_revision,p_expected_enabled,p_catalog_sha256,p_approval_reference));
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is not null then return saved::jsonb; end if;
  if (p_expected_revision>=0 and p_expected_enabled is not null and p_catalog_sha256 ~ '^[a-f0-9]{64}$'
      and length(btrim(p_approval_reference)) between 1 and 300) is not true then raise exception 'checkout_control_invalid'; end if;
  snapshot_:=editorlm_private.checkout_snapshot();
  if snapshot_->'problems'<>'[]'::jsonb then raise exception 'checkout_not_ready'; end if;
  if (snapshot_->>'revision')::bigint<>p_expected_revision or (snapshot_->>'enabled')::boolean<>p_expected_enabled
    or snapshot_->>'catalog_sha256'<>p_catalog_sha256 then raise exception 'checkout_control_changed'; end if;
  insert into editorlm_private.checkout_open_requests(id,actor_id,target,expected_revision,expected_enabled,catalog_sha256,approval_reference,reason)
    values(p_action_id,actor,snapshot_->'target',p_expected_revision,p_expected_enabled,p_catalog_sha256,p_approval_reference,p_reason)
    returning * into item;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,to_jsonb(item));
end $$;

create function public.admin_get_editorlm_checkout_open(p_id uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); result_ jsonb;
begin select to_jsonb(r) into result_ from editorlm_private.checkout_open_requests r where id=p_id and actor_id=actor;
  if result_ is null then raise exception 'checkout_control_missing'; end if; return result_; end $$;

create function public.admin_close_editorlm_checkout(p_expected_revision bigint,p_expected_enabled boolean,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); saved text; enabled_ boolean; revision_ bigint; action_ text;
begin
  action_:=editorlm_private.billing_action('checkout_close',jsonb_build_array(p_expected_revision,p_expected_enabled));
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is not null then return saved::jsonb; end if;
  select checkout_enabled into enabled_ from public.embedding_service_config where singleton for update;
  select revision into revision_ from editorlm_private.checkout_control where singleton for update;
  if p_expected_revision is distinct from revision_ or p_expected_enabled is distinct from enabled_
    then raise exception 'checkout_control_changed'; end if;
  update public.embedding_service_config set checkout_enabled=false,updated_at=clock_timestamp() where singleton;
  update editorlm_private.checkout_control set revision=revision+1 where singleton returning revision into revision_;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,
    jsonb_build_object('enabled',false,'revision',revision_));
end $$;

create function editorlm_private.checkout_worker_ready(p_target jsonb) returns boolean
language sql stable set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.payment_worker_health where environment=p_target->>'environment'
      and completed_at>clock_timestamp()-interval '5 minutes' and completed_at<=clock_timestamp())
    and exists(select 1 from editorlm_private.payment_monitor_health where environment=p_target->>'environment' and healthy
      and completed_at>clock_timestamp()-interval '5 minutes' and completed_at<=clock_timestamp())
    and exists(select 1 from editorlm_private.payment_scans where environment=p_target->>'environment'
      and last_success_at>clock_timestamp()-interval '5 minutes' and last_success_at<=clock_timestamp())
    and exists(select 1 from editorlm_private.adjustment_scans where environment=p_target->>'environment'
      and last_success_at>clock_timestamp()-interval '5 minutes' and last_success_at<=clock_timestamp());
$$;

create function editorlm_web.checkout_readiness(p_target jsonb,p_actor uuid,p_request uuid,p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.checkout_open_requests; snapshot_ jsonb; offer_ jsonb; expected_ jsonb;
  proof editorlm_private.checkout_price_checks; next_ jsonb; count_ integer; revision_ bigint; enabled_ boolean; now_ timestamptz;
begin
  if p_target is distinct from editorlm_private.require_payment_environment(p_target->>'environment') then raise exception 'purchase_environment_mismatch'; end if;
  if not exists(select 1 from public.editorlm_admins r join public.editorlm_accounts a on a.id=r.account_id
    join auth.users u on u.id=a.auth_user_id where r.account_id=p_actor and r.enabled and a.status='active'
      and a.id=a.auth_user_id and u.email_confirmed_at is not null) then raise exception 'admin_required'; end if;
  if p_action='health' and p_request is null and p_data='{}'::jsonb then
    return jsonb_build_object('healthy',editorlm_private.checkout_worker_ready(p_target)); end if;
  -- Serialize against both our close path and the existing operator close switch.
  perform 1 from public.embedding_service_config where singleton for update;
  perform 1 from editorlm_private.checkout_control where singleton for update;
  select * into item from editorlm_private.checkout_open_requests where id=p_request and actor_id=p_actor for update;
  if not found or item.target is distinct from p_target then raise exception 'checkout_control_missing'; end if;
  if item.state='applied' and p_action in ('inspect','enable') and p_data='{}'::jsonb then return to_jsonb(item); end if;
  if p_action='enable' then
    -- Prevent catalog/rate/plan changes or newly published prices between the
    -- final fingerprint read and opening admission. No payment tables are locked.
    lock table editorlm_private.sales_prices,editorlm_private.purchase_policies,editorlm_private.credit_rates,
      public.editorlm_plans,public.editorlm_tracks,public.capability_catalog in share mode;
  end if;
  snapshot_:=editorlm_private.checkout_snapshot();
  if snapshot_->>'catalog_sha256'<>item.catalog_sha256 or (snapshot_->>'revision')::bigint<>item.expected_revision
    or (snapshot_->>'enabled')::boolean<>item.expected_enabled then raise exception 'checkout_control_changed'; end if;
  now_:=clock_timestamp();
  if item.expires_at<=now_ then raise exception 'checkout_control_expired'; end if;
  if snapshot_->'problems'<>'[]'::jsonb then raise exception 'checkout_not_ready'; end if;
  if p_action='record' and jsonb_typeof(p_data)='object' and p_data ?& array['receipt_id','price_id','revision','observation','evidence_sha256']
    and p_data-array['receipt_id','price_id','revision','observation','evidence_sha256']='{}'::jsonb then
    select * into proof from editorlm_private.checkout_price_checks where request_id=item.id and receipt_id=(p_data->>'receipt_id')::uuid;
    if found then
      if row(proof.price_id,proof.revision,proof.observation,proof.evidence_sha256) is distinct from
        row((p_data->>'price_id')::uuid,(p_data->>'revision')::integer,p_data->'observation',p_data->>'evidence_sha256')
        then raise exception 'checkout_control_receipt_conflict'; end if;
    else
      select editorlm_private.sales_price_snapshot(s.id,s.published_revision) into offer_ from editorlm_private.sales_prices s
        where s.id=(p_data->>'price_id')::uuid and s.published_revision=(p_data->>'revision')::integer
          and s.environment=p_target->>'environment' and s.enabled;
      if offer_ is null then raise exception 'checkout_control_changed'; end if;
      expected_:=jsonb_build_object('environment',p_target->>'environment','product_id',offer_->>'product_id','price_id',offer_->>'provider_price_id',
        'product_active',true,'price_active',true,'currency','USD','amount_minor',offer_->>'amount_minor','tax_mode','included',
        'billing_cycle',offer_->>'billing_cycle','quantity_min',1,'quantity_max',1,'trial',false);
      if p_data->'observation' is distinct from expected_ or (p_data->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
        then raise exception 'checkout_control_invalid'; end if;
      insert into editorlm_private.checkout_price_checks(request_id,receipt_id,price_id,revision,evidence_sha256,observation)
        values(item.id,(p_data->>'receipt_id')::uuid,(p_data->>'price_id')::uuid,(p_data->>'revision')::integer,p_data->>'evidence_sha256',p_data->'observation');
    end if;
  elsif p_action not in ('inspect','enable') or p_data is distinct from '{}'::jsonb then raise exception 'checkout_control_invalid'; end if;
  now_:=clock_timestamp();
  select count(*) into count_ from editorlm_private.sales_prices s where s.environment=p_target->>'environment' and s.enabled
    and exists(select 1 from editorlm_private.checkout_price_checks c where c.request_id=item.id and c.price_id=s.id
      and c.revision=s.published_revision and c.checked_at>now_-interval '5 minutes' and c.checked_at<=now_);
  select jsonb_build_object('offer',editorlm_private.sales_price_snapshot(s.id,s.published_revision),'sync_id',o.id,
    'tax_category',o.tax_category,'sync_mode',o.mode) into next_ from editorlm_private.sales_prices s
    join editorlm_private.catalog_sync_operations o on o.price_id=s.id and o.revision=s.published_revision and o.state='confirmed'
    where s.environment=p_target->>'environment' and s.enabled and not exists(
      select 1 from editorlm_private.checkout_price_checks c where c.request_id=item.id and c.price_id=s.id
        and c.revision=s.published_revision and c.checked_at>now_-interval '5 minutes' and c.checked_at<=now_)
    order by s.id limit 1;
  if p_action='enable' then
    if count_<>(snapshot_->>'offer_count')::integer or next_ is not null
      or not editorlm_private.checkout_worker_ready(p_target) then raise exception 'checkout_not_ready'; end if;
    update public.embedding_service_config set checkout_enabled=true,updated_at=clock_timestamp() where singleton;
    update editorlm_private.checkout_control set revision=revision+1 where singleton returning revision into revision_;
    update editorlm_private.checkout_open_requests set state='applied',result=jsonb_build_object('enabled',true,'revision',revision_)
      where id=item.id returning * into item;
    insert into public.editorlm_admin_audit(actor_id,operation_key,action,reason,result)
      values(p_actor,'checkout-open:'||item.id::text,'checkout_open_verified',item.reason,
        jsonb_build_object('target',p_target,'catalog_sha256',item.catalog_sha256,'approval_reference',item.approval_reference,
          'offer_count',count_,'result',item.result)::text);
    return to_jsonb(item);
  end if;
  return to_jsonb(item)||jsonb_build_object('verified_count',count_,'offer_count',(snapshot_->>'offer_count')::integer,
    'next',next_,'worker_healthy',editorlm_private.checkout_worker_ready(p_target));
end $$;

revoke all on function editorlm_private.checkout_snapshot(),editorlm_private.checkout_worker_ready(jsonb),
  public.admin_get_editorlm_checkout_status(),public.admin_prepare_editorlm_checkout_open(bigint,boolean,text,text,uuid,text),
  public.admin_get_editorlm_checkout_open(uuid),public.admin_close_editorlm_checkout(bigint,boolean,uuid,text),
  editorlm_web.checkout_readiness(jsonb,uuid,uuid,text,jsonb) from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_checkout_status(),
  public.admin_prepare_editorlm_checkout_open(bigint,boolean,text,text,uuid,text),public.admin_get_editorlm_checkout_open(uuid),
  public.admin_close_editorlm_checkout(bigint,boolean,uuid,text) to authenticated;
grant execute on function editorlm_web.checkout_readiness(jsonb,uuid,uuid,text,jsonb) to editorlm_account_web;
