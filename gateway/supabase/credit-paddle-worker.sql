-- Fresh isolated credit installation only. This worker is separate from the
-- website and cannot write tables or invoke the private ledger directly.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'payment_worker_requires_fresh_installation'; end if;
  if not exists(select 1 from pg_roles where rolname='editorlm_payment_worker') then
    create role editorlm_payment_worker nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
  if not exists(select 1 from pg_roles where rolname='editorlm_payment_worker' and not rolcanlogin
    and not rolsuper and not rolcreatedb and not rolcreaterole and not rolreplication and not rolbypassrls)
    or exists(select 1 from pg_roles where rolname<>'editorlm_payment_worker'
      and pg_has_role('editorlm_payment_worker',oid,'MEMBER'))
    then raise exception 'payment_worker_group_invalid'; end if;
end $$;
create schema editorlm_payments;
revoke all on schema editorlm_payments from public,anon,authenticated,service_role,editorlm_account_web;
grant usage on schema editorlm_payments to editorlm_payment_worker;
alter default privileges in schema editorlm_payments revoke execute on functions from public;

create function editorlm_payments.contract(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if p_target is distinct from editorlm_private.require_payment_environment(p_target->>'environment')
    then raise exception 'payment_environment_mismatch'; end if;
  return jsonb_build_object('target',p_target,'balance_unit','microcredits','units_per_credit','1000000');
end $$;

create function editorlm_payments.claim(p_target jsonb,p_worker uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.claim_payment_events(p_target->>'environment',p_worker,1,120);
  if not found then return null; end if;
  return jsonb_build_object('event_id',event.event_id,'event_type',event.event_type,'resource_kind',event.resource_kind,
    'resource_id',event.resource_id,'lease_token',event.lease_token,'attempts',event.attempts);
end $$;

create function editorlm_payments.lookup(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_subscription text,p_reference jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; intent editorlm_private.purchase_intents;
  original editorlm_private.settled_purchases; renewal boolean:=false; pending boolean:=false;
  terms_ jsonb; current_ jsonb; at_ timestamptz; context_ jsonb;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.state<>'processing' or event.lease_owner is distinct from p_worker
    or event.lease_token is distinct from p_token or event.lease_until<=clock_timestamp()
    then raise exception 'payment_lease_lost'; end if;
  if event.resource_kind<>'transaction' then raise exception 'payment_resource_invalid'; end if;
  select * into intent from editorlm_private.purchase_intents where environment=event.environment and transaction_id=event.resource_id;
  if not found then
    -- A reference from an authoritative GET may only locate an already
    -- dispatched local intent. It never creates ownership or a new dispatch.
    if jsonb_typeof(p_reference)='object' and octet_length(p_reference::text)<=2048
      and (p_reference->>'intent_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') is true then
      select * into intent from editorlm_private.purchase_intents i where id=(p_reference->>'intent_id')::uuid
        and i.environment=event.environment and i.state in ('dispatching','uncertain') and i.transaction_id is null
        and i.dispatch_id is not null and i.customer_id is not null and i.dispatched_at is not null
        and p_reference-'billing_start'=jsonb_build_object('intent_id',i.id,'dispatch_id',i.dispatch_id,'account_id',i.account_id,
          'customer_id',i.customer_id,'environment',i.environment,'project_ref',p_target->>'project_ref');
      pending:=found;
    end if;
    if not pending then
      if p_subscription is null then return null; end if;
      select * into original from editorlm_private.settled_purchases where environment=event.environment
        and subscription_id=p_subscription and charge_kind='initial' and kind='base';
      if not found then return null; end if;
      select * into intent from editorlm_private.purchase_intents where id=original.intent_id;
      renewal:=true;
    end if;
  else
    select * into original from editorlm_private.settled_purchases where intent_id=intent.id and charge_kind='initial';
  end if;
  context_:=jsonb_build_object('id',intent.id,'account_id',intent.account_id,
    'environment',intent.environment,'state',intent.state,'dispatch_id',intent.dispatch_id,'transaction_id',intent.transaction_id,
    'customer_id',intent.customer_id,'offer',intent.offer,'subscription_id',original.subscription_id,
    'anchor',to_char(original.anchor at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  if intent.kind='base' and original.id is not null then
    if renewal then
      begin at_:=(p_reference->>'billing_start')::timestamptz;
      exception when others then raise exception 'subscription_terms_invalid'; end;
      if at_ is null or not isfinite(at_) then raise exception 'subscription_terms_invalid'; end if;
    else at_:=original.anchor; end if;
    if renewal then
      terms_:=editorlm_private.subscription_invoice_terms(intent.id,at_,(p_reference->>'renewal_change_id')::uuid);
    else terms_:=editorlm_private.subscription_terms(intent.id,at_); end if;
    current_:=editorlm_private.provider_subscription_terms(intent.id);
    context_:=context_||jsonb_build_object('offer',terms_->'offer','anchor',terms_->'anchor',
      'addon_offers',coalesce(terms_->'addon_offers','[]'::jsonb),
      'provider_anchor',terms_->'provider_anchor','provider_custom_data',terms_->'provider_custom_data',
      'renewal_change_id',terms_->'renewal_change_id',
      'initial_billing_period',jsonb_build_object('starts_at',original.paid_start,'ends_at',original.paid_end),
      'subscription_context',context_||jsonb_build_object('offer',current_->'offer','anchor',current_->'provider_anchor',
        'provider_custom_data',current_->'provider_custom_data','addon_offers',coalesce(current_->'addon_offers','[]'::jsonb)));
  end if;
  return jsonb_build_object('renewal',renewal,'pending',pending,'intent',context_);
end $$;

create function editorlm_payments.recover_checkout(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_intent uuid,p_reference jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; intent editorlm_private.purchase_intents; owner uuid;
begin
  perform editorlm_payments.contract(p_target);
  if (p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'purchase_receipt_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  select account_id into owner from editorlm_private.purchase_intents where id=p_intent;
  perform 1 from public.editorlm_accounts where id=owner for update;
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event for update;
  if not found or event.resource_kind<>'transaction' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into intent from editorlm_private.purchase_intents where id=p_intent for update;
  if not found or intent.environment<>event.environment or intent.dispatch_id is null or intent.customer_id is null
    then raise exception 'purchase_dispatch_conflict'; end if;
  if p_reference is distinct from jsonb_build_object('intent_id',intent.id,'dispatch_id',intent.dispatch_id,
    'account_id',intent.account_id,'customer_id',intent.customer_id,'environment',intent.environment,'project_ref',p_target->>'project_ref')
    then raise exception 'purchase_dispatch_conflict'; end if;
  if intent.state in ('checkout_ready','paid') and intent.transaction_id=event.resource_id then
    return jsonb_build_object('id',intent.id,'state',intent.state);
  end if;
  if intent.state not in ('dispatching','uncertain') or intent.transaction_id is not null
    then raise exception 'purchase_dispatch_conflict'; end if;
  return editorlm_private.finish_purchase_checkout(intent.id,intent.dispatch_id,p_token,'created',event.resource_id,p_evidence);
end $$;

create function editorlm_payments.settle(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_intent uuid,p_observation jsonb,p_evidence text,p_renewal boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_payments.contract(p_target);
  return editorlm_private.settle_purchase_payment(p_target->>'environment',p_event,p_worker,p_token,p_intent,p_observation,p_evidence,p_renewal);
end $$;

create function editorlm_payments.finish(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_outcome text,p_error text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_payments.contract(p_target);
  return editorlm_private.complete_payment_event(p_target->>'environment',p_event,p_worker,p_token,p_outcome,p_error,
    case when p_outcome='retry' then clock_timestamp()+interval '60 seconds' else null end);
end $$;

create function editorlm_payments.periods(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_payments.contract(p_target);
  perform editorlm_private.apply_due_chargebacks(25);
  perform editorlm_private.apply_due_refunds(25);
  return editorlm_private.allocate_due_paid_periods(25);
end $$;

create function editorlm_payments.begin_lifecycle(p_target jsonb,p_worker uuid,p_event text,p_token uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; original editorlm_private.settled_purchases;
  intent editorlm_private.purchase_intents; ticket jsonb; terms_ jsonb;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.state<>'processing' or event.lease_owner is distinct from p_worker
    or event.lease_token is distinct from p_token or event.lease_until<=clock_timestamp()
    then raise exception 'payment_lease_lost'; end if;
  if event.resource_kind<>'subscription' then raise exception 'payment_resource_invalid'; end if;
  select * into original from editorlm_private.settled_purchases where environment=event.environment
    and subscription_id=event.resource_id and kind='base' and charge_kind='initial';
  if not found then return null; end if;
  ticket:=editorlm_private.begin_subscription_read(event.environment,event.resource_id,p_event,p_worker,p_token);
  select * into intent from editorlm_private.purchase_intents where id=original.intent_id;
  terms_:=editorlm_private.provider_subscription_terms(intent.id);
  return jsonb_build_object('read_id',ticket->>'id','intent',jsonb_build_object(
    'id',intent.id,'account_id',intent.account_id,'environment',intent.environment,'dispatch_id',intent.dispatch_id,
    'customer_id',intent.customer_id,'offer',terms_->'offer','provider_custom_data',terms_->'provider_custom_data','subscription_id',original.subscription_id,
    'addon_offers',coalesce(terms_->'addon_offers','[]'::jsonb),
    'anchor',to_char(original.anchor at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
end $$;

create function editorlm_payments.apply_lifecycle(p_target jsonb,p_worker uuid,p_read uuid,p_observation jsonb,p_evidence text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform editorlm_payments.contract(p_target);
  if not exists(select 1 from editorlm_private.subscription_reads where id=p_read
    and environment=p_target->>'environment' and worker_id=p_worker) then raise exception 'subscription_read_missing'; end if;
  begin
    return editorlm_private.apply_subscription_read(p_read,p_worker,p_observation,p_evidence);
  exception when raise_exception then
    -- This known error rolls back the attempted apply. Unlike a lost reply,
    -- it is safe to release the event for a new ticket and a new provider GET.
    if sqlerrm='subscription_read_stale' then return jsonb_build_object('retry',true); end if;
    if sqlerrm in ('subscription_observation_invalid','subscription_owner_mismatch',
      'subscription_terminal_conflict','subscription_paid_coverage_conflict') then
      return jsonb_build_object('attention',sqlerrm);
    end if;
    raise;
  end;
end $$;

-- Reconciliation is an authenticated provider read, not a signed webhook.
-- Its own receipts identify the origin of synthetic inbox jobs explicitly.
create table editorlm_private.payment_scans (
  environment text primary key check(environment in ('sandbox','live')),
  window_from timestamptz, window_until timestamptz, after_id text,
  last_success_until timestamptz, last_success_at timestamptz,
  next_run_at timestamptz not null default clock_timestamp(),
  lease_owner uuid, lease_token uuid, lease_until timestamptz,
  check ((window_from is null and window_until is null and after_id is null)
    or (window_from is not null and window_until is not null and isfinite(window_from)
      and isfinite(window_until) and window_from<window_until)),
  check(after_id is null or after_id ~ '^txn_[a-z0-9]{26}$'),
  check ((lease_owner is null and lease_token is null and lease_until is null)
    or (lease_owner is not null and lease_token is not null and lease_until is not null))
);
create table editorlm_private.payment_scan_pages (
  lease_token uuid primary key, environment text not null references editorlm_private.payment_scans(environment),
  worker_id uuid not null, window_from timestamptz not null, window_until timestamptz not null,
  previous_id text, next_id text, item_count integer not null check(item_count between 0 and 30),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  request jsonb not null, completed_at timestamptz not null default clock_timestamp()
);
create table editorlm_private.payment_scan_findings (
  lease_token uuid not null references editorlm_private.payment_scan_pages(lease_token),
  environment text not null, event_id text not null,
  primary key(lease_token,event_id),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id)
);
revoke all on editorlm_private.payment_scans,editorlm_private.payment_scan_pages,editorlm_private.payment_scan_findings
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;
create trigger payment_scan_page_immutable before update or delete or truncate on editorlm_private.payment_scan_pages
  for each statement execute function editorlm_private.guard_payment_event();
create trigger payment_scan_finding_immutable before update or delete or truncate on editorlm_private.payment_scan_findings
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_payments.begin_scan(p_target jsonb,p_worker uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare scan editorlm_private.payment_scans; now_ timestamptz;
begin
  perform editorlm_payments.contract(p_target);
  if p_worker is null then raise exception 'payment_scan_worker_invalid'; end if;
  insert into editorlm_private.payment_scans(environment) values(p_target->>'environment') on conflict do nothing;
  select * into strict scan from editorlm_private.payment_scans where environment=p_target->>'environment' for update;
  now_:=clock_timestamp();
  if scan.next_run_at>now_ or scan.lease_until>now_ then return null; end if;
  if scan.window_until is null then
    -- First scan covers all history. Later scans overlap by ten minutes and
    -- never move past an unfinished page, including after a process restart.
    scan.window_from:=coalesce(scan.last_success_until-interval '10 minutes','1970-01-01Z'::timestamptz);
    scan.window_until:=now_-interval '30 seconds';
    if scan.window_from>=scan.window_until then return null; end if;
  end if;
  update editorlm_private.payment_scans set window_from=scan.window_from,window_until=scan.window_until,
    lease_owner=p_worker,lease_token=gen_random_uuid(),lease_until=now_+interval '120 seconds'
    where environment=scan.environment returning * into scan;
  return jsonb_build_object('token',scan.lease_token,'after',scan.after_id,
    'since',to_char(scan.window_from at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'until',to_char(scan.window_until at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
end $$;

create function editorlm_payments.finish_scan(p_target jsonb,p_worker uuid,p_token uuid,p_page jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare scan editorlm_private.payment_scans; receipt editorlm_private.payment_scan_pages;
  item jsonb; prior text; updated_ timestamptz; event_ text; hash_ text; count_ integer;
begin
  perform editorlm_payments.contract(p_target);
  if p_worker is null or p_token is null or jsonb_typeof(p_page) is distinct from 'object'
    or octet_length(p_page::text)>16384
    or (select array_agg(key order by key) from jsonb_object_keys(p_page) key)
       is distinct from array['after','evidence_sha256','items']::text[]
    or jsonb_typeof(p_page->'items') is distinct from 'array'
    or (p_page->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or not (p_page->'after'='null'::jsonb or (jsonb_typeof(p_page->'after')='string' and p_page->>'after' ~ '^txn_[a-z0-9]{26}$'))
    then raise exception 'payment_scan_page_invalid'; end if;
  count_:=jsonb_array_length(p_page->'items');
  if count_>30 then raise exception 'payment_scan_page_invalid'; end if;
  select * into strict scan from editorlm_private.payment_scans where environment=p_target->>'environment' for update;
  select * into receipt from editorlm_private.payment_scan_pages where lease_token=p_token;
  if found then
    if receipt.environment<>scan.environment or receipt.worker_id<>p_worker or receipt.request<>p_page
      then raise exception 'payment_scan_receipt_conflict'; end if;
    return jsonb_build_object('complete',receipt.next_id is null,'items',receipt.item_count);
  end if;
  if scan.lease_owner is distinct from p_worker or scan.lease_token is distinct from p_token
    or scan.lease_until is null or scan.lease_until<=clock_timestamp() then raise exception 'payment_scan_lease_lost'; end if;
  prior:=scan.after_id;
  -- Validate the entire projection before advancing state or admitting work.
  for item in select value from jsonb_array_elements(p_page->'items') loop
    if jsonb_typeof(item) is distinct from 'object'
      or (select array_agg(key order by key) from jsonb_object_keys(item) key) is distinct from array['id','updated_at']::text[]
      or (item->>'id' ~ '^txn_[a-z0-9]{26}$') is not true
      or (item->>'updated_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$') is not true
      or (prior is not null and (item->>'id') collate "C"<=prior collate "C")
      then raise exception 'payment_scan_page_invalid'; end if;
    updated_:=(item->>'updated_at')::timestamptz;
    if not isfinite(updated_) or updated_<scan.window_from or updated_>=scan.window_until
      then raise exception 'payment_scan_page_invalid'; end if;
    prior:=item->>'id';
  end loop;
  if p_page->>'after' is not null and (count_=0 or p_page->>'after'<>prior)
    then raise exception 'payment_scan_page_invalid'; end if;
  insert into editorlm_private.payment_scan_pages(lease_token,environment,worker_id,window_from,window_until,
    previous_id,next_id,item_count,evidence_sha256,request)
    values(p_token,scan.environment,p_worker,scan.window_from,scan.window_until,scan.after_id,p_page->>'after',
      count_,p_page->>'evidence_sha256',p_page);
  for item in select value from jsonb_array_elements(p_page->'items') loop
    updated_:=(item->>'updated_at')::timestamptz;
    event_:='reconcile_'||(item->>'id')||'_'||to_char(updated_ at time zone 'UTC','YYYYMMDDHH24MISSUS');
    hash_:=encode(sha256(convert_to(event_,'UTF8')),'hex');
    perform editorlm_private.receive_payment_event(scan.environment,event_,hash_,'transaction.reconciled',
      'transaction',item->>'id',updated_);
    insert into editorlm_private.payment_scan_findings values(p_token,scan.environment,event_);
  end loop;
  update editorlm_private.payment_scans set
    after_id=p_page->>'after',
    last_success_until=case when p_page->>'after' is null then scan.window_until else last_success_until end,
    last_success_at=case when p_page->>'after' is null then clock_timestamp() else last_success_at end,
    window_from=case when p_page->>'after' is null then null else scan.window_from end,
    window_until=case when p_page->>'after' is null then null else scan.window_until end,
    next_run_at=clock_timestamp()+case when p_page->>'after' is null then interval '60 seconds' else interval '0' end,
    lease_owner=null,lease_token=null,lease_until=null where environment=scan.environment;
  return jsonb_build_object('complete',p_page->>'after' is null,'items',count_);
end $$;

-- Known open resources are rechecked independently of the recent provider
-- update window. Uncertain creation uses a durable owner-filtered scan.
create table editorlm_private.payment_rechecks (
  environment text not null check(environment in ('sandbox','live')),
  kind text not null check(kind in ('checkout','transaction','subscription','upgrade')),
  resource_id text not null, event_id text not null,
  next_due timestamptz not null, progress jsonb,
  primary key(environment,kind,resource_id),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id)
);
create unique index payment_recheck_event on editorlm_private.payment_rechecks(environment,event_id);
revoke all on editorlm_private.payment_rechecks from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;

create function editorlm_private.record_payment_attention() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare owner_ uuid;
begin
  if new.state<>'attention' then return new; end if;
  if new.resource_kind='transaction' then
    select account_id into owner_ from editorlm_private.purchase_intents where environment=new.environment and transaction_id=new.resource_id;
  elsif new.resource_kind='subscription' then
    select account_id into owner_ from editorlm_private.payment_subscriptions where environment=new.environment and subscription_id=new.resource_id;
  elsif new.event_type='checkout.recheck' then
    select i.account_id into owner_ from editorlm_private.payment_rechecks r join editorlm_private.purchase_intents i on r.resource_id=i.id::text
      where r.environment=new.environment and r.kind='checkout' and r.event_id=new.event_id;
  end if;
  insert into public.editorlm_incidents(operation_key,account_id,code,metrics)
    values('payment-event:'||new.environment||':'||new.event_id,owner_,'payment_event_review_required',
      jsonb_build_object('environment',new.environment,'event_id',new.event_id,'resource_kind',new.resource_kind,
        'resource_id',new.resource_id,'error_code',new.error_code))
    on conflict(operation_key) do update set resolved_at=null,metrics=excluded.metrics;
  return new;
end $$;
revoke all on function editorlm_private.record_payment_attention() from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;
create trigger payment_attention_incident after insert or update on editorlm_private.payment_events
  for each row when (new.state='attention') execute function editorlm_private.record_payment_attention();

create function editorlm_payments.schedule_rechecks(p_target jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare candidate record; event_ text; time_ timestamptz:=clock_timestamp(); count_ integer:=0;
begin
  perform editorlm_payments.contract(p_target);
  if not pg_try_advisory_xact_lock(hashtext('editorlm:payment-rechecks:'||(p_target->>'environment'))) then
    return jsonb_build_object('scheduled',0); end if;
  -- Closure consent already queued these immutable tasks. One stable inbox
  -- event per task keeps retries and operator attention in the existing queue.
  for candidate in
    select t.id,t.subscription_id,t.requested_at from editorlm_private.closure_subscription_tasks t
      join public.editorlm_accounts a on a.id=t.account_id
      join public.editorlm_account_closures c on c.account_id=t.account_id
      join editorlm_private.payment_subscriptions s on (s.environment,s.subscription_id,s.account_id)=(t.environment,t.subscription_id,t.account_id)
    where t.environment=p_target->>'environment' and a.status='closing' and c.closed_at is null
      and c.warning_version='credit-cloud-closure-v1' and (s.state<>'ended' or s.ended_at is null)
      and not exists(select 1 from editorlm_private.payment_events e where e.environment=t.environment and e.event_id='closure_'||t.id::text)
    order by t.requested_at,t.id limit 25
  loop
    event_:='closure_'||candidate.id::text;
    perform editorlm_private.receive_payment_event(p_target->>'environment',event_,
      encode(sha256(convert_to(event_,'UTF8')),'hex'),'subscription.closure','subscription',candidate.subscription_id,candidate.requested_at);
    count_:=count_+1;
  end loop;
  for candidate in
    with candidates as (
      select case when i.transaction_id is null then 'checkout' else 'transaction' end kind,
        coalesce(i.transaction_id,i.id::text) resource_id,coalesce(i.transaction_id,i.customer_id) provider_id
      from editorlm_private.purchase_intents i where i.environment=p_target->>'environment'
        and i.state in ('dispatching','uncertain','checkout_ready') and i.dispatched_at<=time_-interval '5 minutes'
      union all
      select 'upgrade',p.id::text,p.subscription_id from editorlm_private.subscription_upgrade_preparations p
        join editorlm_private.subscription_upgrade_sends s on s.preparation_id=p.id
      where p.environment=p_target->>'environment' and (p.state in ('uncertain','observed')
        or p.state='dispatching' and s.send_before<=time_)
      union all
      select 'addon',p.id::text,p.subscription_id from editorlm_private.subscription_addon_preparations p
        join editorlm_private.subscription_addon_sends s on s.preparation_id=p.id
      where p.environment=p_target->>'environment' and (p.state in ('uncertain','observed')
        or p.state='dispatching' and s.send_before<=time_)
        and not exists(select 1 from editorlm_private.subscription_addon_settlements r where r.preparation_id=p.id)
      union all
      select 'subscription',s.subscription_id,s.subscription_id from editorlm_private.payment_subscriptions s
      where s.environment=p_target->>'environment' and ((s.state<>'ended' and exists(
        select 1 from editorlm_private.settled_purchases p where p.environment=s.environment
          and p.subscription_id=s.subscription_id and p.charge_kind='initial' and p.kind='base'
          and p.recorded_at<=time_-interval '5 minutes')) or exists(
        select 1 from editorlm_private.renewal_change_preparations p where p.environment=s.environment
          and p.subscription_id=s.subscription_id and p.state in ('dispatching','uncertain','observed')))
    )
    select c.* from candidates c
    left join editorlm_private.payment_rechecks r on r.environment=p_target->>'environment' and r.kind=c.kind and r.resource_id=c.resource_id
    left join editorlm_private.payment_events e on e.environment=r.environment and e.event_id=r.event_id
    where (r.next_due is null or r.next_due<=time_) and (e.event_id is null or e.state='processed')
    order by coalesce(r.next_due,'1970-01-01Z'::timestamptz),c.kind,c.resource_id limit 25
  loop
    event_:='recheck_'||gen_random_uuid()::text;
    perform editorlm_private.receive_payment_event(p_target->>'environment',event_,
      encode(sha256(convert_to(event_,'UTF8')),'hex'),candidate.kind||'.recheck',
      case when candidate.kind='checkout' then 'customer' when candidate.kind in ('upgrade','addon') then 'subscription' else candidate.kind end,candidate.provider_id,time_);
    insert into editorlm_private.payment_rechecks(environment,kind,resource_id,event_id,next_due)
      values(p_target->>'environment',candidate.kind,candidate.resource_id,event_,time_+interval '5 minutes')
      on conflict(environment,kind,resource_id) do update set event_id=excluded.event_id,next_due=excluded.next_due,progress=null;
    count_:=count_+1;
  end loop;
  return jsonb_build_object('scheduled',count_);
end $$;

create function editorlm_payments.pending_checkout(p_target jsonb,p_worker uuid,p_event text,p_token uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; check_ editorlm_private.payment_rechecks; intent editorlm_private.purchase_intents;
begin
  perform editorlm_payments.contract(p_target);
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event;
  if not found or event.event_type<>'checkout.recheck' or event.resource_kind<>'customer' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into check_ from editorlm_private.payment_rechecks where environment=event.environment and kind='checkout' and event_id=event.event_id;
  if not found then raise exception 'payment_recheck_missing'; end if;
  select * into intent from editorlm_private.purchase_intents where id=check_.resource_id::uuid and environment=event.environment;
  if not found or intent.customer_id is distinct from event.resource_id then raise exception 'payment_recheck_scope_invalid'; end if;
  if intent.state not in ('dispatching','uncertain') then return null; end if;
  return jsonb_build_object('progress',check_.progress,'intent',jsonb_build_object('id',intent.id,
    'account_id',intent.account_id,'environment',intent.environment,'dispatch_id',intent.dispatch_id,
    'customer_id',intent.customer_id,'offer',intent.offer,'state',intent.state,'transaction_id',intent.transaction_id));
end $$;

create function editorlm_payments.save_checkout_scan(p_target jsonb,p_worker uuid,p_event text,p_token uuid,
  p_progress jsonb,p_verified text,p_evidence text,p_rejected boolean) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; check_ editorlm_private.payment_rechecks; intent editorlm_private.purchase_intents;
  owner_ uuid; outcome_ text; error_ text; event_ text; receipt jsonb;
begin
  perform editorlm_payments.contract(p_target);
  if jsonb_typeof(p_progress) is distinct from 'object' or octet_length(p_progress::text)>2048
    or (select array_agg(key order by key) from jsonb_object_keys(p_progress) key)
      is distinct from array['after','candidate_id','complete','conflict','evidence_sha256']::text[]
    or jsonb_typeof(p_progress->'complete') is distinct from 'boolean'
    or jsonb_typeof(p_progress->'conflict') is distinct from 'boolean'
    or jsonb_typeof(p_progress->'evidence_sha256') is distinct from 'string'
    or (p_progress->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or not (p_progress->'after'='null'::jsonb or (p_progress->>'after' ~ '^txn_[a-z0-9]{26}$') is true)
    or not (p_progress->'candidate_id'='null'::jsonb or (p_progress->>'candidate_id' ~ '^txn_[a-z0-9]{26}$') is true)
    or ((p_progress->>'complete')::boolean is distinct from (p_progress->>'after' is null))
    or p_rejected is null
    or (p_verified is null and (p_evidence is not null or p_rejected))
    or (p_verified is not null and ((p_verified ~ '^txn_[a-z0-9]{26}$') is not true
      or p_verified is distinct from p_progress->>'candidate_id' or not (p_progress->>'complete')::boolean
      or (p_progress->>'conflict')::boolean or (p_evidence ~ '^[a-f0-9]{64}$') is not true))
    then raise exception 'payment_recheck_progress_invalid'; end if;
  select * into check_ from editorlm_private.payment_rechecks where environment=p_target->>'environment' and kind='checkout' and event_id=p_event;
  if not found then raise exception 'payment_recheck_missing'; end if;
  select account_id into owner_ from editorlm_private.purchase_intents where id=check_.resource_id::uuid;
  -- Keep the existing financial lock order when finishing a provider dispatch.
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  select * into event from editorlm_private.payment_events where environment=check_.environment and event_id=p_event for update;
  if not found or event.event_type<>'checkout.recheck' or event.resource_kind<>'customer' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token
    or event.lease_until<=clock_timestamp() then raise exception 'payment_lease_lost'; end if;
  select * into intent from editorlm_private.purchase_intents where id=check_.resource_id::uuid for update;
  if not found or intent.environment<>event.environment or intent.customer_id is distinct from event.resource_id
    then raise exception 'payment_recheck_scope_invalid'; end if;
  if intent.state not in ('dispatching','uncertain') then
    return editorlm_payments.finish(p_target,p_worker,p_event,p_token,'processed',null);
  end if;
  if p_verified is not null then
    receipt:=editorlm_private.finish_purchase_checkout(intent.id,intent.dispatch_id,p_token,
      case when p_rejected then 'rejected' else 'created' end,case when p_rejected then null else p_verified end,p_evidence);
    update public.editorlm_incidents set resolved_at=clock_timestamp()
      where operation_key='payment-checkout:'||intent.environment||':'||intent.id::text and resolved_at is null;
    if not p_rejected then
      event_:='checkout_recovered_'||p_token::text;
      perform editorlm_private.receive_payment_event(intent.environment,event_,encode(sha256(convert_to(event_,'UTF8')),'hex'),
        'transaction.recheck','transaction',p_verified,clock_timestamp());
    end if;
    outcome_:='processed';
  elsif (p_progress->>'conflict')::boolean then
    outcome_:='attention'; error_:='checkout_reconciliation_conflict';
  else
    outcome_:='retry'; error_:=case when (p_progress->>'complete')::boolean then 'checkout_not_found' else 'checkout_scan_incomplete' end;
    if (p_progress->>'complete')::boolean then
      insert into public.editorlm_incidents(operation_key,account_id,code,metrics)
        values('payment-checkout:'||intent.environment||':'||intent.id::text,intent.account_id,'checkout_outcome_unknown',
          jsonb_build_object('environment',intent.environment,'intent_id',intent.id))
        on conflict(operation_key) do update set resolved_at=null;
    end if;
  end if;
  update editorlm_private.payment_rechecks set progress=p_progress where environment=check_.environment and kind=check_.kind and resource_id=check_.resource_id;
  return editorlm_payments.finish(p_target,p_worker,p_event,p_token,outcome_,error_);
end $$;

create table editorlm_private.closure_cancel_sends (
  read_id uuid primary key references editorlm_private.subscription_reads(id),
  task_id uuid not null references editorlm_private.closure_subscription_tasks(id),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  authorized_at timestamptz not null default clock_timestamp()
);
revoke all on editorlm_private.closure_cancel_sends from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;
create trigger closure_cancel_send_immutable before update or delete or truncate on editorlm_private.closure_cancel_sends
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_payments.authorize_closure_cancel(p_target jsonb,p_worker uuid,p_read uuid,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare ticket editorlm_private.subscription_reads; event editorlm_private.payment_events;
  subscription editorlm_private.payment_subscriptions; task editorlm_private.closure_subscription_tasks;
  closure public.editorlm_account_closures; available integer;
begin
  perform editorlm_payments.contract(p_target);
  if p_evidence is null or p_evidence !~ '^[a-f0-9]{64}$' then raise exception 'closure_cancel_invalid'; end if;
  select * into ticket from editorlm_private.subscription_reads where id=p_read and environment=p_target->>'environment' and worker_id=p_worker;
  if not found then raise exception 'subscription_read_missing'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts where id=ticket.account_id and status='closing' for update;
  if not found then raise exception 'closure_cancel_not_authorized'; end if;
  select * into closure from public.editorlm_account_closures where account_id=ticket.account_id;
  select * into task from editorlm_private.closure_subscription_tasks where account_id=ticket.account_id
    and environment=ticket.environment and subscription_id=ticket.subscription_id;
  if not found or closure.closed_at is not null or closure.warning_version is distinct from 'credit-cloud-closure-v1'
    or ticket.begun_at<closure.confirmed_at or ticket.event_id<>'closure_'||task.id::text
    then raise exception 'closure_cancel_not_authorized'; end if;
  select * into event from editorlm_private.payment_events where environment=ticket.environment and event_id=ticket.event_id for update;
  if not found or event.event_type<>'subscription.closure' or event.resource_kind<>'subscription'
    or event.resource_id<>ticket.subscription_id or event.state<>'processing' or event.lease_owner is distinct from p_worker
    or event.lease_token is distinct from ticket.lease_token or event.lease_until<=clock_timestamp()
    then raise exception 'payment_lease_lost'; end if;
  select * into subscription from editorlm_private.payment_subscriptions
    where environment=ticket.environment and subscription_id=ticket.subscription_id;
  if subscription.lifecycle_revision<>ticket.revision then return jsonb_build_object('permitted',false); end if;
  if subscription.state='ended' and subscription.ended_at is not null then return jsonb_build_object('permitted',false); end if;
  if exists(select 1 from editorlm_private.closure_cancel_sends where read_id=p_read)
    then return jsonb_build_object('permitted',false); end if;
  if exists(select 1 from editorlm_private.subscription_upgrade_preparations where account_id=ticket.account_id
    and environment=ticket.environment and subscription_id=ticket.subscription_id
    and state in ('dispatching','uncertain','observed')) then return jsonb_build_object('permitted',false); end if;
  if exists(select 1 from editorlm_private.renewal_change_preparations where account_id=ticket.account_id
    and environment=ticket.environment and subscription_id=ticket.subscription_id
    and state in ('dispatching','uncertain','observed')) then return jsonb_build_object('permitted',false); end if;
  available:=least(60,floor(extract(epoch from event.lease_until-clock_timestamp()))::integer-15);
  if available<1 then return jsonb_build_object('permitted',false); end if;
  insert into editorlm_private.closure_cancel_sends(read_id,task_id,evidence_sha256) values(p_read,task.id,p_evidence);
  return jsonb_build_object('permitted',true,'subscription_id',ticket.subscription_id,'valid_for_seconds',available);
end $$;

-- Provider adjustment observations are financial evidence, not an instruction
-- to revoke credits. Manual refunds retain the owner's separate credit choice.
create table editorlm_private.payment_adjustment_observations (
  environment text not null,adjustment_id text not null check(adjustment_id ~ '^adj_[a-z0-9]{26}$'),
  provider_updated_at timestamptz not null check(isfinite(provider_updated_at)),
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  projection jsonb not null check(jsonb_typeof(projection)='object'),
  projection_sha256 text not null check(projection_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_sha256 text not null check(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,adjustment_id,provider_updated_at)
);
create index adjustment_purchase on editorlm_private.payment_adjustment_observations(purchase_id,provider_updated_at desc);
-- A reviewed projection never overwrites the first provider observation.
-- Its read/audit foreign keys are added by the later evidence module.
create table editorlm_private.adjustment_reviewed_observations (
  action_id uuid primary key,read_id uuid not null unique,
  environment text not null,adjustment_id text not null,provider_updated_at timestamptz not null,
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  projection jsonb not null,projection_sha256 text not null,evidence_sha256 text not null,
  recorded_at timestamptz not null,reviewed_at timestamptz not null default clock_timestamp(),
  foreign key(environment,adjustment_id,provider_updated_at)
    references editorlm_private.payment_adjustment_observations(environment,adjustment_id,provider_updated_at)
);
create trigger adjustment_reviewed_immutable before update or delete or truncate on editorlm_private.adjustment_reviewed_observations
  for each statement execute function editorlm_private.guard_payment_event();
create view editorlm_private.effective_adjustment_observations as
  select distinct on (environment,adjustment_id,provider_updated_at)
    environment,adjustment_id,provider_updated_at,purchase_id,projection,projection_sha256,evidence_sha256,recorded_at
  from (
    select o.*,0 priority,o.recorded_at reviewed_at,null::uuid action_id from editorlm_private.payment_adjustment_observations o
    union all
    select r.environment,r.adjustment_id,r.provider_updated_at,r.purchase_id,r.projection,r.projection_sha256,r.evidence_sha256,r.recorded_at,
      1 priority,r.reviewed_at,r.action_id from editorlm_private.adjustment_reviewed_observations r
  ) versions order by environment,adjustment_id,provider_updated_at,priority desc,reviewed_at desc,action_id desc;
create view editorlm_private.adjustment_observation_versions as
  select distinct on (environment,adjustment_id,provider_updated_at,projection_sha256)
    environment,adjustment_id,provider_updated_at,purchase_id,projection,projection_sha256,evidence_sha256,recorded_at
  from (
    select * from editorlm_private.payment_adjustment_observations
    union all
    select environment,adjustment_id,provider_updated_at,purchase_id,projection,projection_sha256,evidence_sha256,recorded_at
      from editorlm_private.adjustment_reviewed_observations
  ) versions order by environment,adjustment_id,provider_updated_at,projection_sha256,recorded_at;
revoke all on editorlm_private.adjustment_reviewed_observations,editorlm_private.effective_adjustment_observations,
  editorlm_private.adjustment_observation_versions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create table editorlm_private.payment_adjustment_receipts (
  environment text not null,event_id text not null,lease_token uuid not null,worker_id uuid not null,
  request_sha256 text not null check(request_sha256 ~ '^[a-f0-9]{64}$'),
  result jsonb not null,recorded_at timestamptz not null default clock_timestamp(),
  primary key(environment,event_id,lease_token),
  foreign key(environment,event_id,lease_token) references editorlm_private.payment_event_results(environment,event_id,lease_token)
);
revoke all on editorlm_private.payment_adjustment_observations,editorlm_private.payment_adjustment_receipts
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker;
create trigger adjustment_observations_immutable before update or delete or truncate on editorlm_private.payment_adjustment_observations
  for each statement execute function editorlm_private.guard_payment_event();
create trigger adjustment_receipts_immutable before update or delete or truncate on editorlm_private.payment_adjustment_receipts
  for each statement execute function editorlm_private.guard_payment_event();

create function editorlm_payments.record_adjustment(p_target jsonb,p_worker uuid,p_event text,p_token uuid,p_projection jsonb,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare event editorlm_private.payment_events; purchase editorlm_private.settled_purchases;
  receipt editorlm_private.payment_adjustment_receipts; previous editorlm_private.payment_adjustment_observations;
  request_ text; projection_ text; result_ jsonb; item jsonb; key_ text; created_ timestamptz; updated_ timestamptz;
  subtotal_ numeric:=0; tax_ numeric:=0; total_ numeric:=0; outcome_ text; error_ text; incident_ text;
begin
  perform editorlm_payments.contract(p_target);
  request_:=encode(sha256(convert_to(jsonb_build_array(p_projection,p_evidence)::text,'UTF8')),'hex');
  select * into receipt from editorlm_private.payment_adjustment_receipts
    where environment=p_target->>'environment' and event_id=p_event and lease_token=p_token;
  if found then
    if receipt.worker_id is distinct from p_worker or receipt.request_sha256<>request_ then raise exception 'payment_adjustment_receipt_conflict'; end if;
    return receipt.result;
  end if;
  if (jsonb_typeof(p_projection)='object' and octet_length(p_projection::text)<=65536
    and p_projection ?& array['id','transaction_id','customer_id','subscription_id','action','status','type','currency','created_at','updated_at','items','subtotal_minor','tax_minor','total_minor']
    and p_projection-array['id','transaction_id','customer_id','subscription_id','action','status','type','currency','created_at','updated_at','items','subtotal_minor','tax_minor','total_minor']='{}'::jsonb
    and p_projection->>'id' ~ '^adj_[a-z0-9]{26}$' and p_projection->>'transaction_id' ~ '^txn_[a-z0-9]{26}$'
    and p_projection->>'customer_id' ~ '^ctm_[a-z0-9]{26}$'
    and (p_projection->'subscription_id'='null'::jsonb or p_projection->>'subscription_id' ~ '^sub_[a-z0-9]{26}$')
    and p_projection->>'action' in ('credit','refund','chargeback','chargeback_reverse','chargeback_warning','chargeback_warning_reverse','credit_reverse')
    and p_projection->>'status' in ('pending_approval','approved','rejected','reversed')
    and (p_projection->'type'='null'::jsonb or p_projection->>'type' in ('full','partial')) and p_projection->>'currency'='USD'
    and jsonb_typeof(p_projection->'items')='array' and jsonb_array_length(p_projection->'items') between 1 and 100
    and p_evidence ~ '^[a-f0-9]{64}$') is not true then raise exception 'payment_adjustment_invalid'; end if;
  foreach key_ in array array['subtotal_minor','tax_minor','total_minor'] loop
    if jsonb_typeof(p_projection->key_) is distinct from 'string' or (p_projection->>key_ ~ '^(0|[1-9][0-9]{0,11})$') is not true
      then raise exception 'payment_adjustment_invalid'; end if;
  end loop;
  foreach key_ in array array['created_at','updated_at'] loop
    if jsonb_typeof(p_projection->key_) is distinct from 'string'
      or (p_projection->>key_ ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$') is not true
      then raise exception 'payment_adjustment_invalid'; end if;
  end loop;
  created_:=(p_projection->>'created_at')::timestamptz; updated_:=(p_projection->>'updated_at')::timestamptz;
  if (isfinite(created_) and isfinite(updated_) and created_<=updated_) is not true then raise exception 'payment_adjustment_invalid'; end if;
  for item in select value from jsonb_array_elements(p_projection->'items') loop
    if (jsonb_typeof(item)='object' and item ?& array['id','line_id','type','amount_minor','proration','subtotal_minor','tax_minor','total_minor']
      and item-array['id','line_id','type','amount_minor','proration','subtotal_minor','tax_minor','total_minor']='{}'::jsonb
      and item->>'id' ~ '^adjitm_[a-z0-9]{26}$' and item->>'line_id' ~ '^txnitm_[a-z0-9]{26}$'
      and item->>'type' in ('full','partial','tax','proration')) is not true then raise exception 'payment_adjustment_invalid'; end if;
    foreach key_ in array array['subtotal_minor','tax_minor','total_minor'] loop
      if jsonb_typeof(item->key_) is distinct from 'string' or (item->>key_ ~ '^(0|[1-9][0-9]{0,11})$') is not true
        then raise exception 'payment_adjustment_invalid'; end if;
    end loop;
    if not (item->'amount_minor'='null'::jsonb or (jsonb_typeof(item->'amount_minor')='string'
      and item->>'amount_minor' ~ '^(0|[1-9][0-9]{0,11})$'))
      or (item->>'type'='partial' and item->>'amount_minor' is distinct from item->>'total_minor')
      or (item->>'type'='tax' and item->>'subtotal_minor'<>'0') then raise exception 'payment_adjustment_invalid'; end if;
    if item->>'type'='proration' then
      if (jsonb_typeof(item->'proration')='object'
        and item->'proration' ?& array['rate','starts_at','ends_at']
        and (item->'proration')-array['rate','starts_at','ends_at']='{}'::jsonb
        and item#>>'{proration,rate}' ~ '^(0|1)(\.[0-9]{1,18})?$'
        and (item#>>'{proration,rate}')::numeric between 0 and 1
        and isfinite((item#>>'{proration,starts_at}')::timestamptz)
        and isfinite((item#>>'{proration,ends_at}')::timestamptz)
        and (item#>>'{proration,starts_at}')::timestamptz<(item#>>'{proration,ends_at}')::timestamptz) is not true
        then raise exception 'payment_adjustment_invalid'; end if;
    elsif item->'proration'<>'null'::jsonb then raise exception 'payment_adjustment_invalid'; end if;
    if (item->>'subtotal_minor')::numeric+(item->>'tax_minor')::numeric<>(item->>'total_minor')::numeric
      then raise exception 'payment_adjustment_invalid'; end if;
    subtotal_:=subtotal_+(item->>'subtotal_minor')::numeric; tax_:=tax_+(item->>'tax_minor')::numeric; total_:=total_+(item->>'total_minor')::numeric;
  end loop;
  if subtotal_<>(p_projection->>'subtotal_minor')::numeric or tax_<>(p_projection->>'tax_minor')::numeric or total_<>(p_projection->>'total_minor')::numeric
    or (select count(distinct value->>'id') from jsonb_array_elements(p_projection->'items'))<>jsonb_array_length(p_projection->'items')
    then raise exception 'payment_adjustment_invalid'; end if;
  select * into purchase from editorlm_private.settled_purchases
    where environment=p_target->>'environment' and transaction_id=p_projection->>'transaction_id';
  perform 1 from public.embedding_service_config where singleton for share;
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||(p_target->>'environment')||':'||(p_projection->>'id')));
  if purchase.id is not null then perform 1 from public.editorlm_accounts where id=purchase.account_id for update; end if;
  select * into event from editorlm_private.payment_events where environment=p_target->>'environment' and event_id=p_event for update;
  -- Serialize repeated responses after acquiring the event lock as well.
  select * into receipt from editorlm_private.payment_adjustment_receipts where environment=event.environment and event_id=p_event and lease_token=p_token;
  if found then
    if receipt.worker_id is distinct from p_worker or receipt.request_sha256<>request_ then raise exception 'payment_adjustment_receipt_conflict'; end if;
    return receipt.result;
  end if;
  if event.event_id is null or event.resource_kind<>'adjustment' or event.resource_id<>p_projection->>'id' or event.state<>'processing'
    or event.lease_owner is distinct from p_worker or event.lease_token is distinct from p_token or event.lease_until<=clock_timestamp()
    then raise exception 'payment_lease_lost'; end if;
  if purchase.id is null then
    outcome_:='retry'; error_:='payment_purchase_not_ready';
  elsif purchase.subscription_id is distinct from p_projection->>'subscription_id'
    or purchase.facts->>'customer_id' is distinct from p_projection->>'customer_id'
    or purchase.facts->>'currency' is distinct from p_projection->>'currency'
    or not editorlm_private.payment_adjustment_lines_match(event.environment,p_projection) then
    outcome_:='attention'; error_:='payment_adjustment_owner_mismatch';
  else
    projection_:=encode(sha256(convert_to(p_projection::text,'UTF8')),'hex');
    select * into previous from editorlm_private.effective_adjustment_observations
      where environment=event.environment and adjustment_id=event.resource_id order by provider_updated_at desc limit 1;
    if (previous.purchase_id is not null and previous.purchase_id<>purchase.id)
      or exists(select 1 from editorlm_private.effective_adjustment_observations where environment=event.environment
        and adjustment_id=event.resource_id and provider_updated_at=updated_ and projection_sha256<>projection_) then
      outcome_:='attention'; error_:='payment_adjustment_observation_conflict';
    else
      insert into editorlm_private.payment_adjustment_observations(environment,adjustment_id,provider_updated_at,purchase_id,projection,projection_sha256,evidence_sha256)
        values(event.environment,event.resource_id,updated_,purchase.id,p_projection,projection_,p_evidence) on conflict do nothing;
      if previous.provider_updated_at>updated_ then outcome_:='processed';
      elsif p_projection->>'status'='pending_approval' then outcome_:='retry'; error_:='payment_adjustment_pending';
      elsif p_projection->>'status'='rejected' then outcome_:='processed';
      else outcome_:='attention'; error_:='payment_adjustment_review_required'; end if;
    end if;
    if outcome_='attention' and error_='payment_adjustment_review_required'
      and editorlm_private.refund_decision_resolved(event.environment,event.resource_id) then
      outcome_:='processed'; error_:=null;
    end if;
    if exists(select 1 from editorlm_private.refund_credit_decisions d where d.purchase_id=purchase.id
      and (not editorlm_private.refund_decision_current(d.environment,d.adjustment_id) or error_='payment_adjustment_observation_conflict')) then
      update editorlm_private.refund_credit_work set state='attention' where purchase_id=purchase.id;
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('paid-refund:'||purchase.id::text,purchase.account_id,'refund_credit_review_required')
        on conflict(operation_key) do update set resolved_at=null,code=excluded.code;
    end if;
    if outcome_='attention' then
      incident_:='payment-adjustment:'||event.environment||':'||event.resource_id;
      insert into public.editorlm_incidents(operation_key,account_id,code,metrics)
        values(incident_,purchase.account_id,error_,jsonb_build_object('environment',event.environment,'adjustment_id',event.resource_id,'purchase_id',purchase.id))
        on conflict(operation_key) do update set resolved_at=null,code=case
          when editorlm_incidents.code='payment_adjustment_observation_conflict' and editorlm_incidents.resolved_at is null
          then editorlm_incidents.code else excluded.code end;
    end if;
  end if;
  result_:=editorlm_payments.finish(p_target,p_worker,p_event,p_token,outcome_,error_);
  insert into editorlm_private.payment_adjustment_receipts(environment,event_id,lease_token,worker_id,request_sha256,result)
    values(event.environment,p_event,p_token,p_worker,request_,result_);
  perform editorlm_private.journal_adjustment_read(event.environment,p_event,p_token,p_worker,p_projection,p_evidence,result_);
  return result_;
end $$;

revoke all on all functions in schema editorlm_payments from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on all functions in schema editorlm_payments to editorlm_payment_worker;
