-- Fresh-only periodic complete adjustment inventory. Paddle's documented
-- list has no updated_at filter, so every completed pass restarts at the
-- beginning. Lists enqueue owned candidates; only individual reads settle.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'adjustment_scan_requires_fresh_installation'; end if;
end $$;
create table editorlm_private.adjustment_scans (
  environment text primary key check(environment in ('sandbox','live')),
  after_id text check(after_id is null or after_id ~ '^adj_[a-z0-9]{26}$'),
  pass_started_at timestamptz, last_success_at timestamptz,
  next_run_at timestamptz not null default clock_timestamp(),
  lease_owner uuid,lease_token uuid,lease_until timestamptz,
  check((lease_owner is null and lease_token is null and lease_until is null)
    or (lease_owner is not null and lease_token is not null and lease_until is not null))
);
create table editorlm_private.adjustment_scan_pages (
  lease_token uuid primary key,environment text not null references editorlm_private.adjustment_scans(environment),
  worker_id uuid not null, previous_id text, next_id text,
  item_count integer not null check(item_count between 0 and 30),
  request jsonb not null,completed_at timestamptz not null default clock_timestamp()
);
create table editorlm_private.adjustment_scan_findings (
  lease_token uuid not null references editorlm_private.adjustment_scan_pages(lease_token),
  environment text not null,event_id text not null,
  primary key(lease_token,event_id),
  foreign key(environment,event_id) references editorlm_private.payment_events(environment,event_id)
);
create trigger adjustment_scan_page_immutable before update or delete or truncate on editorlm_private.adjustment_scan_pages
  for each statement execute function editorlm_private.guard_payment_event();
create trigger adjustment_scan_finding_immutable before update or delete or truncate on editorlm_private.adjustment_scan_findings
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.adjustment_scans,editorlm_private.adjustment_scan_pages,editorlm_private.adjustment_scan_findings
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_payments.begin_adjustment_scan(p_target jsonb,p_worker uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare scan editorlm_private.adjustment_scans; now_ timestamptz;
begin
  perform editorlm_payments.contract(p_target);
  if p_worker is null then raise exception 'payment_scan_worker_invalid'; end if;
  insert into editorlm_private.adjustment_scans(environment) values(p_target->>'environment') on conflict do nothing;
  select * into strict scan from editorlm_private.adjustment_scans where environment=p_target->>'environment' for update;
  now_:=clock_timestamp();
  if scan.next_run_at>now_ or scan.lease_until>now_ then return null; end if;
  update editorlm_private.adjustment_scans set pass_started_at=coalesce(pass_started_at,now_),
    lease_owner=p_worker,lease_token=gen_random_uuid(),lease_until=now_+interval '120 seconds'
    where environment=scan.environment returning * into scan;
  return jsonb_build_object('token',scan.lease_token,'after',scan.after_id);
end $$;

create function editorlm_payments.finish_adjustment_scan(p_target jsonb,p_worker uuid,p_token uuid,p_page jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare scan editorlm_private.adjustment_scans; receipt editorlm_private.adjustment_scan_pages;
  item jsonb; prior text; updated_ timestamptz; event_ text; hash_ text; count_ integer;
begin
  perform editorlm_payments.contract(p_target);
  if p_worker is null or p_token is null or jsonb_typeof(p_page) is distinct from 'object'
    or octet_length(p_page::text)>16384
    or (select array_agg(key order by key) from jsonb_object_keys(p_page) key)
      is distinct from array['after','evidence_sha256','items']::text[]
    or jsonb_typeof(p_page->'items') is distinct from 'array'
    or (p_page->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
    or not (p_page->'after'='null'::jsonb or (jsonb_typeof(p_page->'after')='string' and p_page->>'after' ~ '^adj_[a-z0-9]{26}$'))
    then raise exception 'payment_scan_page_invalid'; end if;
  count_:=jsonb_array_length(p_page->'items');
  if count_>30 then raise exception 'payment_scan_page_invalid'; end if;
  select * into strict scan from editorlm_private.adjustment_scans where environment=p_target->>'environment' for update;
  select * into receipt from editorlm_private.adjustment_scan_pages where lease_token=p_token;
  if found then
    if receipt.environment<>scan.environment or receipt.worker_id<>p_worker or receipt.request<>p_page
      then raise exception 'payment_scan_receipt_conflict'; end if;
    return jsonb_build_object('complete',receipt.next_id is null,'items',receipt.item_count);
  end if;
  if scan.lease_owner is distinct from p_worker or scan.lease_token is distinct from p_token
    or scan.lease_until is null or scan.lease_until<=clock_timestamp() then raise exception 'payment_scan_lease_lost'; end if;
  prior:=scan.after_id;
  for item in select value from jsonb_array_elements(p_page->'items') loop
    if jsonb_typeof(item) is distinct from 'object'
      or (select array_agg(key order by key) from jsonb_object_keys(item) key)
        is distinct from array['id','sha256','transaction_id','updated_at']::text[]
      or (item->>'id' ~ '^adj_[a-z0-9]{26}$') is not true
      or (item->>'transaction_id' ~ '^txn_[a-z0-9]{26}$') is not true
      or (item->>'sha256' ~ '^[a-f0-9]{64}$') is not true
      or (item->>'updated_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$') is not true
      or (prior is not null and (item->>'id') collate "C"<=prior collate "C")
      then raise exception 'payment_scan_page_invalid'; end if;
    updated_:=(item->>'updated_at')::timestamptz;
    if not isfinite(updated_) then raise exception 'payment_scan_page_invalid'; end if;
    prior:=item->>'id';
  end loop;
  if p_page->>'after' is not null and (count_=0 or p_page->>'after'<>prior)
    then raise exception 'payment_scan_page_invalid'; end if;
  insert into editorlm_private.adjustment_scan_pages(lease_token,environment,worker_id,previous_id,next_id,item_count,request)
    values(p_token,scan.environment,p_worker,scan.after_id,p_page->>'after',count_,p_page);
  for item in select value from jsonb_array_elements(p_page->'items') loop
    -- Ownership is established by a settled local transaction, never by list
    -- custom data. A later settlement is discovered on the next complete pass.
    if exists(select 1 from editorlm_private.settled_purchases where environment=scan.environment
      and transaction_id=item->>'transaction_id') then
      hash_:=encode(sha256(convert_to(item::text,'UTF8')),'hex');
      event_:='adjustment_scan_'||(item->>'id')||'_'||hash_;
      perform editorlm_private.receive_payment_event(scan.environment,event_,hash_,'adjustment.reconciled',
        'adjustment',item->>'id',(item->>'updated_at')::timestamptz);
      insert into editorlm_private.adjustment_scan_findings values(p_token,scan.environment,event_);
    end if;
  end loop;
  update editorlm_private.adjustment_scans set after_id=p_page->>'after',
    last_success_at=case when p_page->>'after' is null then clock_timestamp() else last_success_at end,
    pass_started_at=case when p_page->>'after' is null then null else pass_started_at end,
    next_run_at=clock_timestamp()+case when p_page->>'after' is null then interval '60 seconds' else interval '0' end,
    lease_owner=null,lease_token=null,lease_until=null where environment=scan.environment;
  return jsonb_build_object('complete',p_page->>'after' is null,'items',count_);
end $$;
revoke all on function editorlm_payments.begin_adjustment_scan(jsonb,uuid),editorlm_payments.finish_adjustment_scan(jsonb,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_monitor;
grant execute on function editorlm_payments.begin_adjustment_scan(jsonb,uuid),editorlm_payments.finish_adjustment_scan(jsonb,uuid,uuid,jsonb)
  to editorlm_payment_worker;
