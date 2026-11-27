-- FRESH CREDIT INSTALLATION ONLY. Appended inside prepareBaseline's empty-DB
-- transaction, before its installation receipt. Never an update/migration.
-- Reuses credit_ledger, embedding_entitlements and allocation metadata. Their
-- historical *_tokens balance columns store microcredits ONLY in this fresh
-- contract; actual embedding token measurements remain separate below.
do $$
begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or exists(select 1 from public.credit_ledger) or exists(select 1 from public.embedding_requests)
    then raise exception 'credit_contract_requires_fresh_installation'; end if;
end;
$$;

-- Later payment modules revoke permissions from these groups before defining
-- their service schemas. Declare empty, non-login groups before those revokes
-- so a genuinely fresh PostgreSQL cluster has the same isolation as rehearsal.
do $$
declare name_ text;
begin
  foreach name_ in array array['editorlm_payment_worker','editorlm_payment_monitor'] loop
    if not exists(select 1 from pg_roles where rolname=name_) then
      execute format('create role %I nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls',name_);
    end if;
    if not exists(select 1 from pg_roles where rolname=name_ and not rolcanlogin and not rolsuper
        and not rolcreatedb and not rolcreaterole and not rolreplication and not rolbypassrls)
      or exists(select 1 from pg_roles where rolname<>name_ and pg_has_role(name_,oid,'MEMBER')) then
      raise exception 'payment_runtime_group_invalid';
    end if;
  end loop;
end;
$$;

create table editorlm_private.accounting_contract (
  singleton boolean primary key default true check(singleton),
  unit text not null check(unit='microcredits'),
  units_per_credit bigint not null check(units_per_credit=1000000)
);
insert into editorlm_private.accounting_contract values(true,'microcredits',1000000);
revoke all on editorlm_private.accounting_contract from public,anon,authenticated,service_role,editorlm_account_web;

-- Explicit private free access. Administrator authority never implies this right.
create table editorlm_private.desktop_free_access (
  account_id uuid primary key references public.editorlm_accounts(id) on delete restrict,
  enabled boolean not null,
  revision integer not null check(revision>0),
  capability_ids text[] not null,
  cloud_assignment_id uuid references public.editorlm_plan_assignments(id) on delete restrict,
  changed_by uuid not null references public.editorlm_accounts(id),
  changed_at timestamptz not null default now(),
  reason text not null check(length(btrim(reason)) between 1 and 300)
);
revoke all on editorlm_private.desktop_free_access from public,anon,authenticated,service_role,editorlm_account_web;
create function editorlm_private.desktop_unmetered(p_account_id uuid) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.active_verified_account(p_account_id)
    and exists(select 1 from editorlm_private.desktop_free_access where account_id=p_account_id and enabled)
$$;
revoke all on function editorlm_private.desktop_unmetered(uuid) from public,anon,authenticated,service_role,editorlm_account_web;

-- Startup attestation exposes only the accounting unit, never balances or keys.
create function editorlm_web.credit_accounting_contract() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('balance_unit',unit,'units_per_credit',units_per_credit::text)
  from editorlm_private.accounting_contract where singleton
$$;
revoke all on function editorlm_web.credit_accounting_contract() from public,anon,authenticated,service_role;
grant execute on function editorlm_web.credit_accounting_contract() to editorlm_account_web;
update public.embedding_service_config set signup_grant_tokens=0,tokens_per_credit=null,
  legacy_entitlement_fallback_enabled=false,web_trial_mode=true;

-- These are declarations for an empty installation, not alterations of any
-- existing request, balance or schema in a deployed database.
alter table public.embedding_requests
  add column unmetered boolean not null default false,
  add column reserved_credit_units bigint not null default 0 check(reserved_credit_units>=0),
  add column charged_credit_units bigint not null default 0 check(charged_credit_units>=0),
  add column credit_rate_revision integer,
  add column credit_rate_resource text,
  add column credit_rate_kind text not null default 'embedding' check(credit_rate_kind='embedding'),
  add foreign key(credit_rate_kind,credit_rate_resource,credit_rate_revision)
    references editorlm_private.credit_rate_versions(kind,resource,revision);
alter table public.editorlm_request_allocations alter column tokens type bigint;
alter table public.editorlm_request_allocations alter column charged_tokens type bigint;

create table editorlm_private.credit_usage_totals (
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  kind text not null,
  resource text not null,
  revision integer not null,
  measured_quantity bigint not null default 0 check(measured_quantity>=0),
  primary key(account_id,kind,resource,revision),
  foreign key(kind,resource,revision) references editorlm_private.credit_rate_versions(kind,resource,revision)
);
revoke all on editorlm_private.credit_usage_totals from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.charge_credit_quantity(
  p_account_id uuid,p_kind text,p_resource text,p_revision integer,p_quantity bigint
) returns bigint language plpgsql security definer set search_path='' as $$
declare rate editorlm_private.credit_rate_versions%rowtype; before_quantity bigint; after_quantity bigint; charge bigint;
begin
  if p_quantity is null or p_quantity<0 or p_kind is null or p_kind not in ('embedding','machine','ocr')
    then raise exception 'invalid_credit_usage'; end if;
  -- Caller owns the account and entitlement locks. This counter measures
  -- usage, not a second balance. The debit still belongs to credit_ledger.
  select * into rate from editorlm_private.credit_rate_versions
    where kind=p_kind and resource=p_resource and revision=p_revision;
  if not found then raise exception 'credit_rate_unavailable'; end if;
  insert into editorlm_private.credit_usage_totals(account_id,kind,resource,revision)
    values(p_account_id,p_kind,p_resource,p_revision) on conflict do nothing;
  select measured_quantity into before_quantity from editorlm_private.credit_usage_totals
    where account_id=p_account_id and kind=p_kind and resource=p_resource and revision=p_revision for update;
  after_quantity:=before_quantity+p_quantity;
  charge:=editorlm_private.credit_usage_delta(before_quantity,after_quantity,rate.rate_units,rate.basis_quantity);
  update editorlm_private.credit_usage_totals set measured_quantity=after_quantity
    where account_id=p_account_id and kind=p_kind and resource=p_resource and revision=p_revision;
  return charge;
end;
$$;
revoke all on function editorlm_private.charge_credit_quantity(uuid,text,text,integer,bigint)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.charge_embedding_credit_quantity(
  p_account_id uuid,p_resource text,p_revision integer,p_tokens integer
) returns bigint language sql security definer set search_path='' as $$
  select editorlm_private.charge_credit_quantity(p_account_id,'embedding',p_resource,p_revision,p_tokens::bigint)
$$;
revoke all on function editorlm_private.charge_embedding_credit_quantity(uuid,text,integer,integer)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function public.admin_grant_editorlm_credits(p_account_id uuid,p_credits text,p_expires_at timestamptz,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  result:=public.admin_grant_editorlm_tokens(p_account_id,editorlm_private.credit_units(p_credits),p_expires_at,p_action_id,p_reason);
  return (result-'tokens')||jsonb_build_object('credits',editorlm_private.credit_text((result->>'tokens')::bigint),'unit','credits');
end;
$$;
revoke all on function public.admin_grant_editorlm_credits(uuid,text,timestamptz,uuid,text)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_grant_editorlm_credits(uuid,text,timestamptz,uuid,text) to authenticated;

-- Infrastructure rights belong to the same immutable plan version as its grant.
-- Unconfigured versions grant no cloud machine rights; no size/tier is seeded.
alter table public.editorlm_plan_versions
  add column deployment text not null default 'unconfigured',
  add column machine_resource text not null default '',
  add column disk_gib integer not null default 0,
  add constraint credit_plan_infrastructure check(
    (deployment='cloud' and machine_resource ~ '^[a-z0-9][a-z0-9._-]{0,79}$' and disk_gib>0)
    or (deployment in ('unconfigured','customer') and machine_resource='' and disk_gib=0));

create function public.admin_put_editorlm_credit_plan(p_id uuid,p_track_id uuid,p_name text,p_kind text,p_credits text,
  p_duration_unit text,p_duration_count integer,p_capability_ids text[],p_public boolean,p_active boolean,
  p_expected_revision integer,p_action_id uuid,p_reason text,p_deployment text default 'unconfigured',
  p_machine_resource text default '',p_disk_gib integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; revision_now integer; before_value jsonb; result jsonb; part text; value jsonb;
  p_tokens bigint:=editorlm_private.credit_units(p_credits);
  action text:=editorlm_private.billing_action('put_credit_plan',jsonb_build_array(p_id,p_track_id,p_name,p_kind,p_tokens,
    p_duration_unit,p_duration_count,p_capability_ids,p_public,p_active,p_expected_revision,p_deployment,p_machine_resource,p_disk_gib));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or p_name is null or length(btrim(p_name)) not between 1 and 120
    or p_kind is null or p_kind not in ('trial','personal','company') or p_tokens is null or p_tokens not between 0 and 1000000000000
    or p_duration_unit is null or p_duration_unit not in ('day','month') or p_duration_count is null or p_duration_count not between 1 and 120
    or p_capability_ids is null or cardinality(p_capability_ids)>100 or p_public is null or p_active is null
    or p_expected_revision is null then raise exception 'invalid_plan'; end if;
  if p_deployment is null or p_machine_resource is null or p_disk_gib is null
    or p_deployment not in ('unconfigured','cloud','customer')
    or (p_deployment='cloud' and (p_machine_resource !~ '^[a-z0-9][a-z0-9._-]{0,79}$' or p_disk_gib<1))
    or (p_deployment<>'cloud' and (p_machine_resource<>'' or p_disk_gib<>0))
    then raise exception 'invalid_plan_infrastructure'; end if;
  if p_deployment='cloud' then perform editorlm_private.active_credit_rate('machine',p_machine_resource); end if;
  if not exists(select 1 from public.editorlm_tracks where id=p_track_id and active) then raise exception 'track_unavailable'; end if;
  if exists(select 1 from public.embedding_service_config where singleton and default_trial_plan_id=p_id)
    and (not p_active or not p_public or p_kind<>'trial' or not exists(
      select 1 from public.editorlm_tracks where id=p_track_id and active and is_public))
    then raise exception 'default_trial_plan_required'; end if;
  if exists(select 1 from unnest(p_capability_ids) c(id) where not exists(
    select 1 from public.capability_catalog where capability_id=c.id and category='expertise' and active))
    or cardinality(p_capability_ids)<>(select count(distinct id) from unnest(p_capability_ids) c(id)) then raise exception 'invalid_plan_capabilities'; end if;
  select revision into revision_now from public.editorlm_plans where id=p_id for update;
  select to_jsonb(v)||to_jsonb(p) into before_value from public.editorlm_plans p join public.editorlm_plan_versions v
    on (v.plan_id,v.revision)=(p.id,p.revision) where p.id=p_id;
  if coalesce(revision_now,0)<>p_expected_revision then raise exception 'plan_revision_conflict'; end if;
  insert into public.editorlm_plans(id,track_id,is_public,active,revision) values(p_id,p_track_id,p_public,p_active,p_expected_revision+1)
    on conflict(id) do update set track_id=excluded.track_id,is_public=excluded.is_public,active=excluded.active,revision=excluded.revision;
  insert into public.editorlm_plan_versions(plan_id,revision,name,kind,tokens,duration_unit,duration_count,capability_ids,deployment,machine_resource,disk_gib)
    values(p_id,p_expected_revision+1,btrim(p_name),p_kind,p_tokens,p_duration_unit,p_duration_count,p_capability_ids,p_deployment,p_machine_resource,p_disk_gib);
  result:=jsonb_build_object('id',p_id,'revision',p_expected_revision+1,'before',before_value,
      'after',(select to_jsonb(v)||to_jsonb(p) from public.editorlm_plans p join public.editorlm_plan_versions v
        on (v.plan_id,v.revision)=(p.id,p.revision) where p.id=p_id));
  foreach part in array array['before','after'] loop
    value:=result->part;
    if value is not null and value<>'null'::jsonb then
      result:=jsonb_set(result,array[part],(value-'tokens')||jsonb_build_object('credits',editorlm_private.credit_text((value->>'tokens')::bigint)));
    end if;
  end loop;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result||jsonb_build_object('unit','credits'));
end;
$$;

revoke all on function public.admin_put_editorlm_credit_plan(uuid,uuid,text,text,text,text,integer,text[],boolean,boolean,integer,uuid,text,text,text,integer)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_put_editorlm_credit_plan(uuid,uuid,text,text,text,text,integer,text[],boolean,boolean,integer,uuid,text,text,text,integer) to authenticated;

create function public.admin_get_editorlm_credit_admin_operation(
  p_action text,p_payload jsonb,p_action_id uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); action text; target uuid; saved text; result jsonb;
  units bigint; part text; value jsonb; keys text[];
begin
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    or p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception 'invalid_admin_action'; end if;
  select array_agg(key order by key) into keys from jsonb_object_keys(p_payload) key;
  if jsonb_typeof(p_payload->'credits') is distinct from 'string' then raise exception 'invalid_credit_amount'; end if;
  units:=editorlm_private.credit_units(p_payload->>'credits');
  if p_action='credits' then
    if keys is distinct from array['account_id','credits','expires_at'] or units=0 then raise exception 'invalid_admin_action'; end if;
    target:=(p_payload->>'account_id')::uuid;
    action:=editorlm_private.billing_action('grant_tokens',jsonb_build_array(units,(p_payload->>'expires_at')::timestamptz));
  elsif p_action='credit_plan' then
    if keys is distinct from array['active','capability_ids','credits','deployment','disk_gib','duration_count','duration_unit','expected_revision','id','kind','machine_resource','name','public','track_id']
      then raise exception 'invalid_admin_action'; end if;
    action:=editorlm_private.billing_action('put_credit_plan',jsonb_build_array(
      (p_payload->>'id')::uuid,(p_payload->>'track_id')::uuid,p_payload->>'name',p_payload->>'kind',units,
      p_payload->>'duration_unit',(p_payload->>'duration_count')::integer,
      array(select jsonb_array_elements_text(p_payload->'capability_ids')),
      (p_payload->>'public')::boolean,(p_payload->>'active')::boolean,(p_payload->>'expected_revision')::integer,
      p_payload->>'deployment',p_payload->>'machine_resource',(p_payload->>'disk_gib')::integer));
  else raise exception 'invalid_admin_action'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,target,action,btrim(p_reason));
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  result:=saved::jsonb;
  if p_action='credits' then
    result:=(result-'tokens')||jsonb_build_object('credits',editorlm_private.credit_text((result->>'tokens')::bigint));
  end if;
  return jsonb_build_object('state','committed','result',result||jsonb_build_object('unit','credits'));
end;
$$;
revoke all on function public.admin_get_editorlm_credit_admin_operation(text,jsonb,uuid,text)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_credit_admin_operation(text,jsonb,uuid,text) to authenticated;

-- Block token-labelled financial APIs until their credit-labelled replacements
-- are wired. SECURITY DEFINER credit entry points above can reuse the validated
-- implementation, but an old client cannot accidentally mint/mislabel credit.
revoke execute on function public.admin_grant_editorlm_tokens(uuid,bigint,timestamptz,uuid,text),
  public.admin_put_editorlm_plan(uuid,uuid,text,text,bigint,text,integer,text[],boolean,boolean,integer,uuid,text),
  public.admin_adjust_editorlm_credit(uuid,bigint,uuid,text),
  public.admin_enable_editorlm_web_trials(text,text,uuid,text)
  from authenticated;

-- Credit-aware replacements for the existing trusted gateway protocol.
-- Only known balance/grant fields are relabelled. Actual token measurements,
-- provider costs and other metadata are never converted by this function.
create function editorlm_private.credit_snapshot_labels(p_value jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare entry record; result jsonb; label text;
begin
  if jsonb_typeof(p_value)='object' then
    result:='{}'::jsonb;
    for entry in select key,value from jsonb_each(p_value) loop
      if entry.key in ('tokens','allowance_tokens','used_tokens','reserved_tokens','available_tokens','cancelled_tokens','delta_tokens','confirmed_balance') then
        label:=case when entry.key='tokens' then 'credit_units'
          when entry.key='confirmed_balance' then 'confirmed_credit_units'
          else replace(entry.key,'_tokens','_credit_units') end;
        result:=result||jsonb_build_object(label,case when entry.value='null'::jsonb then null else (entry.value#>>'{}')::bigint::text end);
      else
        result:=result||jsonb_build_object(entry.key,editorlm_private.credit_snapshot_labels(entry.value));
      end if;
    end loop;
    return result;
  elsif jsonb_typeof(p_value)='array' then
    select coalesce(jsonb_agg(editorlm_private.credit_snapshot_labels(value) order by ordinal),'[]'::jsonb)
      into result from jsonb_array_elements(p_value) with ordinality a(value,ordinal);
    return result;
  end if;
  return p_value;
end;
$$;
revoke all on function editorlm_private.credit_snapshot_labels(jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function public.get_current_editorlm_credit_billing() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
begin
  return editorlm_private.credit_snapshot_labels(public.get_current_editorlm_billing_v2())
    ||jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000');
end;
$$;
revoke all on function public.get_current_editorlm_credit_billing() from public,anon,service_role,editorlm_account_web;
grant execute on function public.get_current_editorlm_credit_billing() to authenticated;

create function public.admin_get_editorlm_credit_plans(p_account_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare result jsonb; plans jsonb;
begin
  result:=public.admin_get_editorlm_plans(p_account_id);
  -- The historical catalog predates explicit cloud infrastructure. Enrich the
  -- exact displayed revision without changing the archived token contract.
  select coalesce(jsonb_agg(p.item||jsonb_build_object('deployment',v.deployment,
      'machine_resource',v.machine_resource,'disk_gib',v.disk_gib) order by p.ordinal),'[]'::jsonb)
    into plans from jsonb_array_elements(result->'plans') with ordinality p(item,ordinal)
    join public.editorlm_plan_versions v on v.plan_id=(p.item->>'id')::uuid and v.revision=(p.item->>'revision')::integer;
  return editorlm_private.credit_snapshot_labels(jsonb_set(result,'{plans}',plans))
    ||jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000');
end;
$$;
revoke all on function public.admin_get_editorlm_credit_plans(uuid) from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_credit_plans(uuid) to authenticated;

create function public.get_editorlm_credit_ledger_history(p_before_id bigint default null,p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path='' volatile as $$
declare rows jsonb;
begin
  -- Existing endpoint enforces caller ownership, deleted-account exclusion,
  -- authentication, rate limits and cursor bounds before returning any rows.
  select coalesce(jsonb_agg(editorlm_private.credit_snapshot_labels(to_jsonb(h)) order by h.id desc),'[]'::jsonb)
    into rows from public.get_editorlm_credit_history(p_before_id,p_limit) h;
  return jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000','rows',rows);
end;
$$;
revoke all on function public.get_editorlm_credit_ledger_history(bigint,integer)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.get_editorlm_credit_ledger_history(bigint,integer) to authenticated;

create function public.get_editorlm_credit_usage_history(
  p_before_at timestamptz default null,p_before_request_id uuid default null,p_limit integer default 25
) returns jsonb language plpgsql security definer set search_path='' volatile as $$
declare rows jsonb;
begin
  -- The legacy result contains measured tokens, not money. Add the separately
  -- settled credit charge only for those already-authorized account requests.
  select coalesce(jsonb_agg(to_jsonb(h)||jsonb_build_object('charged_credit_units',r.charged_credit_units::text)
      order by h.completed_at desc,h.request_id desc),'[]'::jsonb)
    into rows from public.get_editorlm_usage_history(p_before_at,p_before_request_id,p_limit) h
    join public.embedding_requests r on r.request_id=h.request_id
    join public.editorlm_accounts a on a.id=r.account_id and a.auth_user_id=auth.uid();
  return jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000','rows',rows);
end;
$$;
revoke all on function public.get_editorlm_credit_usage_history(timestamptz,uuid,integer)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.get_editorlm_credit_usage_history(timestamptz,uuid,integer) to authenticated;

-- Credit trials use the existing single grant, identity retention, offer locks
-- and versioned consent transaction. Only the unit-labelled boundary changes.
create function editorlm_private.require_credit_trial_terms(p_terms text,p_privacy text)
returns void language plpgsql immutable set search_path='' as $$
begin
  if p_terms is null or p_privacy is null or length(btrim(p_terms)) not between 1 and 120
    or length(btrim(p_privacy)) not between 1 and 120
    or btrim(p_terms)='trial-terms-2026-10-03-v1' or btrim(p_privacy)='trial-privacy-2026-10-03-v1'
    or btrim(p_terms) ~* '(^|[-_/.])(draft[0-9]*|candidate)($|[-_/.])'
    or btrim(p_privacy) ~* '(^|[-_/.])(draft[0-9]*|candidate)($|[-_/.])'
    then raise exception 'trial_terms_required'; end if;
end;
$$;
revoke all on function editorlm_private.require_credit_trial_terms(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.credit_trial_result(p_result jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select editorlm_private.credit_snapshot_labels(p_result)
    ||jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000')
$$;
revoke all on function editorlm_private.credit_trial_result(jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function public.admin_enable_editorlm_credit_trials(p_terms_version text,p_privacy_version text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform editorlm_private.require_admin();
  perform editorlm_private.require_credit_trial_terms(p_terms_version,p_privacy_version);
  return editorlm_private.credit_trial_result(public.admin_enable_editorlm_web_trials(p_terms_version,p_privacy_version,p_action_id,p_reason));
end;
$$;
revoke all on function public.admin_enable_editorlm_credit_trials(text,text,uuid,text)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_enable_editorlm_credit_trials(text,text,uuid,text) to authenticated;

create function editorlm_web.preview_credit_trial(p_account_id uuid,p_verified_email text,p_group_hash text default null,p_general boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  result:=editorlm_web.preview_trial(p_account_id,p_verified_email,p_group_hash,p_general);
  if result->>'state'<>'existing_account' then
    perform editorlm_private.require_credit_trial_terms(result->>'terms_version',result->>'privacy_version');
  end if;
  return editorlm_private.credit_trial_result(result);
end;
$$;

create function editorlm_web.activate_credit_trial(p_account_id uuid,p_verified_email text,p_action_id uuid,p_selection text,
  p_group_hash text,p_plan_id uuid,p_plan_revision integer,p_terms_version text,p_privacy_version text,
  p_accepted_at timestamptz,p_identity_keys jsonb,p_active_key_id text) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  perform editorlm_private.require_credit_trial_terms(p_terms_version,p_privacy_version);
  return editorlm_private.credit_trial_result(editorlm_web.activate_trial(p_account_id,p_verified_email,p_action_id,p_selection,
    p_group_hash,p_plan_id,p_plan_revision,p_terms_version,p_privacy_version,p_accepted_at,p_identity_keys,p_active_key_id));
end;
$$;

create function editorlm_web.transfer_credit_trial(p_account_id uuid,p_verified_email text,p_action_id uuid,p_selection text,
  p_group_hash text,p_plan_id uuid,p_plan_revision integer,p_expected jsonb,p_terms_version text,p_privacy_version text,p_accepted_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  perform editorlm_private.require_credit_trial_terms(p_terms_version,p_privacy_version);
  return editorlm_private.credit_trial_result(editorlm_web.transfer_trial(p_account_id,p_verified_email,p_action_id,p_selection,
    p_group_hash,p_plan_id,p_plan_revision,p_expected,p_terms_version,p_privacy_version,p_accepted_at));
end;
$$;
revoke all on function editorlm_web.preview_credit_trial(uuid,text,text,boolean),
  editorlm_web.activate_credit_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text),
  editorlm_web.transfer_credit_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function editorlm_web.preview_credit_trial(uuid,text,text,boolean),
  editorlm_web.activate_credit_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text),
  editorlm_web.transfer_credit_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamptz)
  to editorlm_account_web;
revoke execute on function editorlm_web.preview_trial(uuid,text,text,boolean),
  editorlm_web.activate_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text),
  editorlm_web.transfer_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamptz)
  from editorlm_account_web;

-- Old financial presentation endpoints cannot label microcredit balances as
-- tokens. The new credit endpoints invoke the existing verified snapshot as
-- their owner, then expose explicit units. Account identity and measured token
-- usage endpoints remain available to the embedding gateway.
revoke execute on function public.get_current_editorlm_billing(),public.get_current_editorlm_billing_v2(),
  public.get_current_editorlm_credit(),public.get_current_editorlm_plan(),
  public.get_editorlm_credit_history(bigint,integer),public.admin_get_editorlm_plans(uuid),
  public.get_editorlm_account_overview(),public.request_editorlm_account_closure(uuid,text,boolean,bigint)
  from authenticated;

create or replace function public.reserve_embedding_request(
  p_account_id uuid, p_request_id uuid, p_input_tokens integer, p_chunk_count integer,
  p_input_fingerprint text, p_recovery_of_request_id uuid default null, p_fingerprint_key_id text default 'v1'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  settings public.embedding_service_config%rowtype;
  entitlement public.embedding_entitlements%rowtype;
  existing public.embedding_requests%rowtype;
  original public.embedding_requests%rowtype;
  attempt uuid := gen_random_uuid();
  available bigint; rate jsonb; hold_units bigint:=0; free_access boolean;
begin
  perform editorlm_private.require_worker();
  if p_request_id is null or p_input_tokens is null or p_input_tokens not between 1 and 300000
    or p_chunk_count is null or p_chunk_count not between 1 and 128 or p_input_fingerprint is null
    or p_input_fingerprint !~ '^[a-f0-9]{64}$' or p_recovery_of_request_id = p_request_id
    or p_fingerprint_key_id is null or p_fingerprint_key_id !~ '^[a-zA-Z0-9_-]{1,64}$' then
    raise exception 'invalid_embedding_reservation';
  end if;
  select * into settings from public.embedding_service_config where singleton for share;
  if not found then raise exception 'account_configuration_invalid'; end if;
  perform editorlm_private.active_account(p_account_id);
  perform editorlm_private.expire_free_allocations(p_account_id);
  select * into entitlement from public.embedding_entitlements where account_id = p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  available := entitlement.allowance_tokens - entitlement.used_tokens - entitlement.reserved_tokens;
  -- Structured denials commit the attempt count, unlike an exception rollback.
  if not editorlm_private.consume_rate(p_account_id, 'embedding', 30) then return jsonb_build_object('error', 'rate_limited'); end if;
  select * into existing from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if found then
    if existing.input_fingerprint <> p_input_fingerprint or existing.fingerprint_key_id <> p_fingerprint_key_id or existing.reserved_tokens <> p_input_tokens
      or existing.chunk_count <> p_chunk_count or existing.recovery_of_request_id is distinct from p_recovery_of_request_id then
      raise exception 'embedding_request_conflict';
    end if;
    if existing.state <> 'released' then
      return jsonb_build_object('state', existing.state, 'should_execute', false, 'remaining_credit_units', available::text);
    end if;
  end if;
  if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error', 'entitlement_required'); end if;
  free_access:=editorlm_private.desktop_unmetered(p_account_id);
  if settings.provider_paused then return jsonb_build_object('error', 'provider_paused'); end if;
  if p_recovery_of_request_id is null then
    rate:=editorlm_private.active_credit_rate('embedding',settings.model);
    hold_units:=editorlm_private.credit_usage_delta(0,p_input_tokens,(rate->>'rate_units')::bigint,(rate->>'basis_quantity')::bigint);
    if free_access then hold_units:=0; end if;
  end if;
  if p_recovery_of_request_id is not null then
    select * into original from public.embedding_requests where account_id = p_account_id and request_id = p_recovery_of_request_id;
    if not found or original.state <> 'completed' or (original.customer_charged_tokens <= 0 and not original.unmetered)
      or original.recovery_of_request_id is not null or original.input_fingerprint <> p_input_fingerprint
      or original.fingerprint_key_id <> p_fingerprint_key_id then
      raise exception 'embedding_recovery_unavailable';
    end if;
    if exists(select 1 from public.embedding_requests where account_id = p_account_id
      and recovery_of_request_id = p_recovery_of_request_id and request_id <> p_request_id) then raise exception 'embedding_recovery_already_used'; end if;
  elsif available < hold_units then
    return jsonb_build_object('error', 'allowance_exhausted', 'remaining_credit_units', available::text);
  end if;
  if p_recovery_of_request_id is null then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens + hold_units, updated_at = now() where account_id = p_account_id;
    available := available - hold_units;
  end if;
  insert into public.embedding_requests(account_id, request_id, attempt_id, chunk_count, reserved_tokens, reserved_credit_units, credit_rate_resource, credit_rate_revision, unmetered,
    input_fingerprint, fingerprint_key_id, charged_to_account, recovery_of_request_id, model, pricing_version, input_microusd_per_million_tokens)
    values(p_account_id, p_request_id, attempt, p_chunk_count, p_input_tokens, hold_units, rate->>'resource', (rate->>'revision')::integer, free_access, p_input_fingerprint, p_fingerprint_key_id,
      p_recovery_of_request_id is null and not free_access, p_recovery_of_request_id, settings.model, settings.pricing_version, settings.input_microusd_per_million_tokens)
    on conflict(account_id, request_id) do update set attempt_id = excluded.attempt_id, state = 'reserved',
      reserved_credit_units=excluded.reserved_credit_units,charged_credit_units=0,
      unmetered=excluded.unmetered,charged_to_account=excluded.charged_to_account,
      credit_rate_resource=excluded.credit_rate_resource,credit_rate_revision=excluded.credit_rate_revision,
      model = excluded.model, pricing_version = excluded.pricing_version,
      input_microusd_per_million_tokens = excluded.input_microusd_per_million_tokens, created_at = now(), failure_code = null,
      dispatched_at = null, completed_at = null, actual_tokens = null, usage_basis = null, provider_cost_microusd = null, cost_basis = null;
  return jsonb_build_object('state', 'reserved', 'should_execute', true, 'attempt_id', attempt, 'remaining_credit_units', available::text);
end;
$$;

create or replace function public.complete_embedding_request(
  p_account_id uuid, p_request_id uuid, p_attempt_id uuid, p_actual_tokens integer, p_usage_basis text, p_result_valid boolean default true
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  request_row public.embedding_requests%rowtype;
  charge bigint := 0;
  anomaly text;
  settings public.embedding_service_config%rowtype;
begin
  perform editorlm_private.require_worker();
  if p_result_valid is null or p_usage_basis is null or p_usage_basis not in ('measured', 'unknown')
    or (p_usage_basis = 'measured' and (p_actual_tokens is null or p_actual_tokens < 0))
    or (p_usage_basis = 'unknown' and p_actual_tokens is not null) then raise exception 'invalid_provider_usage'; end if;
  select * into settings from public.embedding_service_config where singleton for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state in ('completed', 'anomaly') then
    if request_row.actual_tokens is distinct from p_actual_tokens or request_row.usage_basis <> p_usage_basis
      or coalesce(request_row.failure_code = 'provider_response_invalid', false) <> (not p_result_valid) then raise exception 'embedding_settlement_conflict'; end if;
    return jsonb_build_object('state', request_row.state, 'charged_tokens', request_row.customer_charged_tokens, 'charged_credit_units', request_row.charged_credit_units::text, 'usage_basis', request_row.usage_basis);
  end if;
  if request_row.state not in ('dispatched', 'reconciliation_pending') then raise exception 'embedding_not_dispatched'; end if;
  anomaly := case when not p_result_valid then 'provider_response_invalid'
    when p_usage_basis = 'unknown' then 'provider_usage_unknown'
    when p_actual_tokens > request_row.reserved_tokens then 'usage_exceeds_reservation' else null end;
  if request_row.charged_to_account then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens - request_row.reserved_credit_units, updated_at = now() where account_id = p_account_id;
    if anomaly is null and p_actual_tokens > 0 then
      charge:=editorlm_private.charge_embedding_credit_quantity(p_account_id,request_row.credit_rate_resource,request_row.credit_rate_revision,p_actual_tokens);
      if charge>request_row.reserved_credit_units then raise exception 'credit_reservation_mismatch'; end if;
      if charge>0 then
        perform editorlm_private.post_credit(p_account_id, 'embedding_usage', -charge,
          'usage:' || p_account_id::text || ':' || p_request_id::text, 'Embedding usage');
      end if;
    end if;
  end if;
  update public.embedding_requests set state = case when anomaly is null then 'completed'::public.embedding_request_state else 'anomaly'::public.embedding_request_state end,
    actual_tokens = p_actual_tokens, usage_basis = p_usage_basis, charged_credit_units=charge,
    customer_charged_tokens=case when request_row.charged_to_account and anomaly is null then p_actual_tokens else 0 end,
    provider_cost_microusd = coalesce(p_actual_tokens, request_row.reserved_tokens)::numeric * request_row.input_microusd_per_million_tokens / 1000000,
    cost_basis = case when p_usage_basis = 'measured' then 'measured' else 'estimated' end,
    failure_code = anomaly, completed_at = now() where account_id = p_account_id and request_id = p_request_id;
  if anomaly is not null then
    insert into public.editorlm_incidents(operation_key, account_id, code, trigger_account_id, trigger_request_id, metrics)
      values('usage:' || p_account_id::text || ':' || p_request_id::text, p_account_id, anomaly,
        p_account_id, p_request_id, jsonb_build_object('reserved_tokens', request_row.reserved_tokens,
          'actual_tokens', p_actual_tokens, 'customer_charged_tokens', charge)) on conflict do nothing;
  end if;
  perform editorlm_private.record_editorlm_recovery_thresholds(p_account_id, p_request_id);
  perform editorlm_private.enforce_editorlm_spend_limits(0, p_account_id, p_request_id);
  return jsonb_build_object('state', case when anomaly is null then 'completed' else 'anomaly' end, 'charged_tokens', case when request_row.charged_to_account and anomaly is null then p_actual_tokens else 0 end, 'charged_credit_units', charge::text, 'usage_basis', p_usage_basis);
end;
$$;

create or replace function public.release_embedding_request(p_account_id uuid, p_request_id uuid, p_attempt_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state = 'released' then return true; end if;
  -- Never cancel a provider-dispatched request on a network/settlement timeout.
  if request_row.state <> 'reserved' then return false; end if;
  if request_row.charged_to_account then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens - request_row.reserved_credit_units, updated_at = now() where account_id = p_account_id;
  end if;
  update public.embedding_requests set state = 'released' where account_id = p_account_id and request_id = p_request_id;
  return true;
end;
$$;

create or replace function public.reject_embedding_dispatch(p_account_id uuid, p_request_id uuid, p_attempt_id uuid, p_http_status integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  if p_http_status is null or p_http_status not in (400, 401, 403, 404, 413, 422, 429) then raise exception 'provider_rejection_unknown'; end if;
  perform 1 from public.editorlm_accounts where id = p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id = p_account_id for update;
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id for update;
  if not found or request_row.attempt_id is distinct from p_attempt_id then raise exception 'embedding_attempt_stale'; end if;
  if request_row.state = 'released' then return true; end if;
  if request_row.state not in ('dispatched', 'reconciliation_pending') then return false; end if;
  if request_row.charged_to_account then
    update public.embedding_entitlements set reserved_tokens = reserved_tokens - request_row.reserved_credit_units, updated_at = now() where account_id = p_account_id;
  end if;
  update public.embedding_requests set state = 'released', failure_code = 'provider_rejected_' || p_http_status::text,
    provider_cost_microusd = 0, cost_basis = 'estimated', completed_at = now() where account_id = p_account_id and request_id = p_request_id;
  return true;
end;
$$;

create or replace function public.get_embedding_request_state(p_account_id uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' stable as $$
declare request_row public.embedding_requests%rowtype;
begin
  perform editorlm_private.require_worker();
  select * into request_row from public.embedding_requests where account_id = p_account_id and request_id = p_request_id;
  if not found then return null; end if;
  return jsonb_build_object('state', request_row.state, 'attempt_id', request_row.attempt_id,
    'fingerprint_key_id', request_row.fingerprint_key_id,
    'charged_tokens', request_row.customer_charged_tokens, 'charged_credit_units', request_row.charged_credit_units::text, 'actual_tokens', request_row.actual_tokens,
    'usage_basis', request_row.usage_basis, 'failure_code', request_row.failure_code);
end;
$$;

create or replace function editorlm_private.track_request_allocations() returns trigger
language plpgsql security definer set search_path='' as $$
declare lot public.editorlm_free_allocations%rowtype; source record; remaining bigint; amount bigint;
begin
  if not new.charged_to_account then return new; end if;
  if new.state='reserved' and (tg_op='INSERT' or old.attempt_id<>new.attempt_id) then
    remaining:=new.reserved_credit_units;
    for lot in select * from public.editorlm_free_allocations where account_id=new.account_id and expires_at>now()
      and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
      amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
      exit when amount=0;
      update public.editorlm_free_allocations set reserved_tokens=reserved_tokens+amount where id=lot.id;
      insert into public.editorlm_request_allocations(account_id,request_id,attempt_id,allocation_id,tokens)
        values(new.account_id,new.request_id,new.attempt_id,lot.id,amount);
      remaining:=remaining-amount;
    end loop;
    remaining:=editorlm_private.reserve_paid_funding(new.account_id,'embedding',new.request_id,new.attempt_id,remaining);
    -- Only the remainder after both free and paid lots can be historical.
    perform editorlm_private.assert_credit_funding(new.account_id);
  elsif tg_op='UPDATE' and old.state in ('reserved','dispatched','reconciliation_pending')
    and new.state in ('released','completed','anomaly') then
    remaining:=case when new.state='completed' then new.charged_credit_units else 0 end;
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
    remaining:=editorlm_private.finish_paid_funding(new.account_id,'embedding',new.request_id,new.attempt_id,remaining);
    perform editorlm_private.expire_free_allocations(new.account_id);
  end if;
  return new;
end;
$$;

-- Machine financial primitives. Deliberately private until the controller's
-- target/ownership/time attestation is wired; clients cannot submit durations.
-- These rows are usage reservations and source attribution, NOT another ledger.
create table editorlm_private.machine_credit_hours (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  workspace_id uuid not null,
  instance_id uuid not null,
  cycle_id uuid not null,
  hour_number integer not null check(hour_number>=0),
  resource text not null,
  rate_kind text not null default 'machine' check(rate_kind='machine'),
  rate_revision integer not null,
  unmetered boolean not null default false,
  reserved_units bigint not null check(reserved_units>=0),
  measured_microseconds bigint check(measured_microseconds between 0 and 3600000000),
  charged_units bigint check(charged_units between 0 and reserved_units),
  state text not null default 'reserved' check(state in ('reserved','settled','released')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint machine_unmetered_reservation check(unmetered or reserved_units>0),
  unique(account_id,id),
  unique(workspace_id,cycle_id,hour_number),
  foreign key(rate_kind,resource,rate_revision) references editorlm_private.credit_rate_versions(kind,resource,revision),
  check((state='reserved' and measured_microseconds is null and charged_units is null and completed_at is null)
    or (state='settled' and measured_microseconds is not null and charged_units is not null and completed_at is not null)
    or (state='released' and measured_microseconds=0 and charged_units=0 and completed_at is not null))
);
create index machine_credit_hours_account on editorlm_private.machine_credit_hours(account_id,created_at desc,id);
alter table editorlm_private.machine_credit_hours add column controller_id uuid;
create table editorlm_private.machine_credit_allocations (
  account_id uuid not null,
  reservation_id uuid not null,
  allocation_id uuid not null,
  reserved_units bigint not null check(reserved_units>0),
  charged_units bigint check(charged_units between 0 and reserved_units),
  primary key(reservation_id,allocation_id),
  foreign key(account_id,reservation_id) references editorlm_private.machine_credit_hours(account_id,id) on delete restrict,
  foreign key(account_id,allocation_id) references public.editorlm_free_allocations(account_id,id) on delete restrict
);
revoke all on editorlm_private.machine_credit_hours,editorlm_private.machine_credit_allocations
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.machine_credit_receipt(p_id uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('balance_unit','microcredits','units_per_credit','1000000',
    'reservation_id',id,'account_id',account_id,'workspace_id',workspace_id,'instance_id',instance_id,
    'cycle_id',cycle_id,'hour_number',hour_number,'resource',resource,'rate_revision',rate_revision,
    'reserved_credit_units',reserved_units::text,'charged_credit_units',charged_units::text,
    'measured_microseconds',measured_microseconds::text,'state',state)
    ||case when unmetered then jsonb_build_object('unmetered',true) else '{}'::jsonb end
  from editorlm_private.machine_credit_hours where id=p_id
$$;

create function editorlm_private.reserve_machine_credit_hour(
  p_id uuid,p_account_id uuid,p_workspace_id uuid,p_instance_id uuid,p_cycle_id uuid,p_hour integer,p_resource text
) returns jsonb language plpgsql set search_path='' as $$
declare existing editorlm_private.machine_credit_hours%rowtype; entitlement public.embedding_entitlements%rowtype;
  rate jsonb; hold bigint; remaining bigint; amount bigint; lot public.editorlm_free_allocations%rowtype; free_access boolean;
begin
  if p_id is null or p_account_id is null or p_workspace_id is null or p_instance_id is null
    or p_cycle_id is null or p_hour is null or p_hour<0 or p_resource is null then raise exception 'invalid_machine_reservation'; end if;
  perform editorlm_private.active_account(p_account_id);
  perform editorlm_private.expire_free_allocations(p_account_id);
  select * into entitlement from public.embedding_entitlements where account_id=p_account_id for update;
  if not found then raise exception 'account_configuration_invalid'; end if;
  select * into existing from editorlm_private.machine_credit_hours where id=p_id for update;
  if found then
    if (existing.account_id,existing.workspace_id,existing.instance_id,existing.cycle_id,existing.hour_number,existing.resource)
      is distinct from (p_account_id,p_workspace_id,p_instance_id,p_cycle_id,p_hour,p_resource)
      then raise exception 'machine_reservation_conflict'; end if;
    return editorlm_private.machine_credit_receipt(p_id);
  end if;
  if exists(select 1 from editorlm_private.machine_credit_hours
    where workspace_id=p_workspace_id and cycle_id=p_cycle_id and hour_number=p_hour)
    then raise exception 'machine_reservation_conflict'; end if;
  if not editorlm_private.plan_access_allowed(p_account_id) then
    return jsonb_build_object('error','entitlement_required'); end if;
  rate:=editorlm_private.active_credit_rate('machine',p_resource);
  hold:=(rate->>'rate_units')::bigint;
  free_access:=editorlm_private.cloud_unmetered(p_account_id,p_resource);
  if free_access then hold:=0; end if;
  if entitlement.allowance_tokens-entitlement.used_tokens-entitlement.reserved_tokens<hold then
    return jsonb_build_object('error','allowance_exhausted'); end if;
  update public.embedding_entitlements set reserved_tokens=reserved_tokens+hold,updated_at=now() where account_id=p_account_id;
  insert into editorlm_private.machine_credit_hours(id,account_id,workspace_id,instance_id,cycle_id,hour_number,resource,rate_revision,reserved_units,unmetered)
    values(p_id,p_account_id,p_workspace_id,p_instance_id,p_cycle_id,p_hour,p_resource,(rate->>'revision')::integer,hold,free_access);
  remaining:=hold;
  for lot in select * from public.editorlm_free_allocations where account_id=p_account_id and expires_at>now()
    and tokens>used_tokens+reserved_tokens+cancelled_tokens order by expires_at,created_at,id for update loop
    amount:=least(remaining,lot.tokens-lot.used_tokens-lot.reserved_tokens-lot.cancelled_tokens);
    exit when amount=0;
    update public.editorlm_free_allocations set reserved_tokens=reserved_tokens+amount where id=lot.id;
    insert into editorlm_private.machine_credit_allocations(account_id,reservation_id,allocation_id,reserved_units)
      values(p_account_id,p_id,lot.id,amount);
    remaining:=remaining-amount;
  end loop;
  remaining:=editorlm_private.reserve_paid_funding(p_account_id,'machine',p_id,p_id,remaining);
  perform editorlm_private.assert_credit_funding(p_account_id);
  return editorlm_private.machine_credit_receipt(p_id);
end;
$$;

create function editorlm_private.finish_machine_credit_hour(
  p_account_id uuid,p_id uuid,p_microseconds bigint,p_release boolean default false
) returns jsonb language plpgsql set search_path='' as $$
declare entry editorlm_private.machine_credit_hours%rowtype; charge bigint:=0; remaining bigint; amount bigint; source record;
begin
  if p_account_id is null or p_id is null or p_microseconds is null or p_microseconds not between 0 and 3600000000
    or p_release is null or (p_release and p_microseconds<>0) then raise exception 'invalid_machine_usage'; end if;
  -- Settlement remains possible for suspended/closing accounts; it never
  -- rechecks current plan/rate or substitutes expired reserved funding.
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  select * into entry from editorlm_private.machine_credit_hours where id=p_id and account_id=p_account_id for update;
  if not found then raise exception 'machine_reservation_missing'; end if;
  if entry.state<>'reserved' then
    if entry.measured_microseconds<>p_microseconds or (entry.state='released')<>p_release
      then raise exception 'machine_settlement_conflict'; end if;
    return editorlm_private.machine_credit_receipt(p_id);
  end if;
  update public.embedding_entitlements set reserved_tokens=reserved_tokens-entry.reserved_units,updated_at=now()
    where account_id=p_account_id;
  if not p_release and not entry.unmetered then
    charge:=editorlm_private.charge_credit_quantity(p_account_id,'machine',entry.resource,entry.rate_revision,p_microseconds);
    if charge>entry.reserved_units then raise exception 'credit_reservation_mismatch'; end if;
    if charge>0 then perform editorlm_private.post_credit(p_account_id,'machine_usage',-charge,
      'machine-usage:'||p_id::text,'Cloud machine usage'); end if;
  end if;
  remaining:=charge;
  for source in select f.*,a.expires_at,a.created_at from editorlm_private.machine_credit_allocations f
    join public.editorlm_free_allocations a on a.id=f.allocation_id
    where f.account_id=p_account_id and f.reservation_id=p_id and f.charged_units is null
    order by a.expires_at,a.created_at,a.id for update of f,a loop
    amount:=least(remaining,source.reserved_units);
    update public.editorlm_free_allocations set reserved_tokens=reserved_tokens-source.reserved_units,used_tokens=used_tokens+amount
      where id=source.allocation_id;
    update editorlm_private.machine_credit_allocations set charged_units=amount
      where reservation_id=p_id and allocation_id=source.allocation_id;
    remaining:=remaining-amount;
  end loop;
  remaining:=editorlm_private.finish_paid_funding(p_account_id,'machine',p_id,p_id,remaining);
  update editorlm_private.machine_credit_hours set state=case when p_release then 'released' else 'settled' end,
    measured_microseconds=p_microseconds,charged_units=charge,completed_at=now() where id=p_id;
  perform editorlm_private.expire_free_allocations(p_account_id);
  return editorlm_private.machine_credit_receipt(p_id);
end;
$$;
revoke all on function editorlm_private.machine_credit_receipt(uuid),
  editorlm_private.reserve_machine_credit_hour(uuid,uuid,uuid,uuid,uuid,integer,text),
  editorlm_private.finish_machine_credit_hour(uuid,uuid,bigint,boolean)
  from public,anon,authenticated,service_role,editorlm_account_web;

-- The authenticated account service may act only for a provisioner binding
-- recorded by trusted infrastructure administration. Browser/runtime roles
-- cannot assign ownership, change the machine tier or register a controller.
create function editorlm_private.machine_plan_access_allowed(p_account_id uuid,p_resource text,p_disk_gib integer)
returns boolean language sql stable set search_path='' as $$
  select p_disk_gib>0 and exists(
    select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now()
      and v.deployment='cloud' and v.machine_resource=p_resource and v.disk_gib>=p_disk_gib)
$$;
revoke all on function editorlm_private.machine_plan_access_allowed(uuid,text,integer)
  from public,anon,authenticated,service_role,editorlm_account_web;

create table editorlm_private.machine_billing_bindings (
  workspace_id uuid primary key,
  account_id uuid not null unique references public.editorlm_accounts(id) on delete restrict,
  controller_id uuid not null,
  instance_id uuid not null,
  resource text not null check(resource ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  disk_gib integer not null check(disk_gib>0),
  target text not null check(target='dedicated-test'),
  enabled boolean not null default false,
  revision integer not null default 1 check(revision>0),
  created_at timestamptz not null default now()
);
revoke all on editorlm_private.machine_billing_bindings from public,anon,authenticated,service_role,editorlm_account_web;

-- No raw-ID registration API. The account service signs a 60-second proof only
-- AFTER live owner-token verification AND controller authentication. The web
-- database role cannot read or write signing keys, nor mint its own proof.
create table editorlm_private.machine_provisioning_keys (
  key_id text primary key check(key_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  secret bytea not null check(octet_length(secret)=32),
  audience text not null,
  -- Explicit bounds keep the check's deparsed form stable across dump/restore.
  controller_ids uuid[] not null check(cardinality(controller_ids)>=1 and cardinality(controller_ids)<=8 and array_position(controller_ids,null) is null),
  enabled boolean not null default false
);
revoke all on editorlm_private.machine_provisioning_keys from public,anon,authenticated,service_role,editorlm_account_web;

-- Standard HMAC-SHA256 for the fixed 32-byte signing key, using PostgreSQL's
-- built-in SHA256. No extension installation or custom cryptographic primitive.
create function editorlm_private.provisioning_hmac(p_message bytea,p_key bytea) returns bytea
language plpgsql immutable set search_path='' as $$
declare inner_pad bytea:=decode(repeat('36',64),'hex'); outer_pad bytea:=decode(repeat('5c',64),'hex'); i integer;
begin
  if p_message is null or p_key is null or octet_length(p_key)<>32 then raise exception 'invalid_provisioning_key'; end if;
  for i in 0..31 loop
    inner_pad:=set_byte(inner_pad,i,get_byte(p_key,i)#54);
    outer_pad:=set_byte(outer_pad,i,get_byte(p_key,i)#92);
  end loop;
  return sha256(outer_pad||sha256(inner_pad||p_message));
end;
$$;

create function editorlm_private.verify_provisioning_proof(p_text text,p_signature text,p_action text) returns jsonb
language plpgsql set search_path='' as $$
declare claims jsonb; signing editorlm_private.machine_provisioning_keys%rowtype; fields text[]; current_second bigint;
begin
  if p_text is null or octet_length(p_text)>4096 or p_signature is null or p_signature !~ '^[a-f0-9]{64}$'
    then raise exception 'machine_provisioning_proof_invalid'; end if;
  claims:=p_text::jsonb;
  if jsonb_typeof(claims)<>'object' then raise exception 'machine_provisioning_proof_invalid'; end if;
  select array_agg(key order by key) into fields from jsonb_object_keys(claims) key;
  if fields is distinct from array['account_id','action','audience','controller_id','expires_at','issued_at','key_id','nonce','request','version']
    or claims->'version'<>'1'::jsonb or claims->>'action' is distinct from p_action
    or jsonb_typeof(claims->'request') is distinct from 'object'
    then raise exception 'machine_provisioning_proof_invalid'; end if;
  select * into signing from editorlm_private.machine_provisioning_keys where key_id=claims->>'key_id' and enabled;
  if not found or claims->>'audience' is distinct from signing.audience
    or not ((claims->>'controller_id')::uuid=any(signing.controller_ids))
    then raise exception 'machine_provisioning_proof_invalid'; end if;
  -- Hash both MAC values before comparison; a prefix comparison cannot reveal
  -- useful progress toward a valid attacker-chosen MAC.
  if sha256(decode(p_signature,'hex'))<>sha256(editorlm_private.provisioning_hmac(convert_to(p_text,'UTF8'),signing.secret))
    then raise exception 'machine_provisioning_proof_invalid'; end if;
  current_second:=floor(extract(epoch from clock_timestamp()))::bigint;
  if jsonb_typeof(claims->'issued_at')<>'number' or jsonb_typeof(claims->'expires_at')<>'number'
    or (claims->>'issued_at') !~ '^[0-9]{1,12}$' or (claims->>'expires_at') !~ '^[0-9]{1,12}$'
    or (claims->>'issued_at')::bigint>current_second+5 or (claims->>'expires_at')::bigint<=current_second
    or (claims->>'expires_at')::bigint-(claims->>'issued_at')::bigint<>60
    or (claims->>'account_id')::uuid is null or (claims->>'nonce')::uuid is null
    then raise exception 'machine_provisioning_proof_invalid'; end if;
  return claims;
exception when others then raise exception 'machine_provisioning_proof_invalid';
end;
$$;
revoke all on function editorlm_private.provisioning_hmac(bytea,bytea),editorlm_private.verify_provisioning_proof(text,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.machine_provisioning_offer(p_account_id uuid) returns jsonb
language plpgsql set search_path='' as $$
declare offer jsonb; available integer;
begin
  perform editorlm_private.active_account(p_account_id);
  select count(*),jsonb_agg(jsonb_build_object('account_id',a.account_id,'assignment_id',a.id,
    'plan_id',a.plan_id,'plan_revision',a.plan_revision,'resource',v.machine_resource,'disk_gib',v.disk_gib))->0
    into available,offer from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now() and v.deployment='cloud';
  if available<>1 then return jsonb_build_object('error','entitlement_required'); end if;
  perform editorlm_private.active_credit_rate('machine',offer->>'resource');
  return offer;
end;
$$;
revoke all on function editorlm_private.machine_provisioning_offer(uuid) from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_web.machine_provisioning_offer(p_proof text,p_signature text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare claims jsonb:=editorlm_private.verify_provisioning_proof(p_proof,p_signature,'offer');
begin
  if claims->'request'<>'{}'::jsonb then raise exception 'machine_provisioning_proof_invalid'; end if;
  return editorlm_private.machine_provisioning_offer((claims->>'account_id')::uuid);
end;
$$;

create table editorlm_private.machine_binding_operations (
  controller_id uuid not null, operation_id uuid not null,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  request jsonb not null, receipt jsonb not null, created_at timestamptz not null default now(),
  primary key(controller_id,operation_id)
);
revoke all on editorlm_private.machine_binding_operations from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_web.bind_machine_workspace(p_proof text,p_signature text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare claims jsonb:=editorlm_private.verify_provisioning_proof(p_proof,p_signature,'bind');
  account uuid:=(claims->>'account_id')::uuid; controller uuid:=(claims->>'controller_id')::uuid;
  intent jsonb:=claims->'request'; operation uuid; workspace uuid; instance uuid; assignment uuid; expected integer;
  fields text[]; existing editorlm_private.machine_billing_bindings%rowtype;
  saved editorlm_private.machine_binding_operations%rowtype; offer jsonb; result jsonb; has_binding boolean;
begin
  select array_agg(key order by key) into fields from jsonb_object_keys(intent) key;
  if (fields is distinct from array['assignment_id','disk_gib','expected_revision','instance_id','operation_id','resource','workspace_id']
      and fields is distinct from array['assignment_id','disk_gib','expected_revision','instance_id','operation_id','resource','retained_disk','workspace_id']
      and fields is distinct from array['assignment_id','disk_gib','expected_revision','instance_id','operation_id','replaces_trial_removal','resource','workspace_id'])
    or jsonb_typeof(intent->'disk_gib') is distinct from 'number'
    or (intent->>'disk_gib') !~ '^[1-9][0-9]{0,9}$'
    or jsonb_typeof(intent->'expected_revision') is distinct from 'number'
    or (intent->>'expected_revision') !~ '^(0|[1-9][0-9]{0,9})$'
    then raise exception 'machine_binding_invalid'; end if;
  operation:=(intent->>'operation_id')::uuid; workspace:=(intent->>'workspace_id')::uuid;
  instance:=(intent->>'instance_id')::uuid; assignment:=(intent->>'assignment_id')::uuid;
  expected:=(intent->>'expected_revision')::integer;
  if operation is null or workspace is null or instance is null or assignment is null or expected not between 0 and 2147483646
    then raise exception 'machine_binding_invalid'; end if;
  perform 1 from public.editorlm_accounts where id=account for update;
  select * into saved from editorlm_private.machine_binding_operations where controller_id=controller and operation_id=operation;
  if found then
    if saved.account_id<>account or saved.request<>intent then raise exception 'machine_binding_conflict'; end if;
    return saved.receipt;
  end if;
  offer:=editorlm_private.machine_provisioning_offer(account);
  if offer ? 'error' then return offer; end if;
  if (offer->>'assignment_id',offer->>'resource') is distinct from (assignment::text,intent->>'resource')
    then raise exception 'machine_binding_conflict'; end if;
  if intent ? 'retained_disk' then
    if (intent->>'disk_gib')::integer<(offer->>'disk_gib')::integer
      or not editorlm_private.retained_machine_disk_matches(controller,account,workspace,expected,
        (intent->>'disk_gib')::integer,intent->'retained_disk')
      then raise exception 'machine_binding_conflict'; end if;
  elsif (offer->>'disk_gib')::integer is distinct from (intent->>'disk_gib')::integer
    then raise exception 'machine_binding_conflict'; end if;
  select * into existing from editorlm_private.machine_billing_bindings where account_id=account for update;
  has_binding:=found;
  if has_binding then
    if (existing.controller_id,existing.target,existing.revision)
      is distinct from (controller,'dedicated-test'::text,expected) then raise exception 'machine_binding_conflict'; end if;
    if intent ? 'replaces_trial_removal' then
      if existing.workspace_id=workspace or existing.instance_id=instance
        or not editorlm_private.trial_reentry_allowed(account,controller,(intent->>'replaces_trial_removal')::uuid,
          editorlm_private.credit_closure_binding(account)) then raise exception 'machine_binding_conflict'; end if;
    elsif existing.workspace_id<>workspace then raise exception 'machine_binding_conflict'; end if;
    if not existing.enabled then return jsonb_build_object('error','machine_access_disabled'); end if;
  elsif expected<>0 or intent ? 'replaces_trial_removal' then raise exception 'machine_binding_conflict'; end if;
  if exists(select 1 from editorlm_private.machine_credit_hours where account_id=account and state='reserved')
    then raise exception 'machine_binding_conflict'; end if;
  if has_binding then
    update editorlm_private.machine_billing_bindings set workspace_id=workspace,instance_id=instance,resource=offer->>'resource',
      disk_gib=(intent->>'disk_gib')::integer,revision=expected+1 where account_id=account;
  else
    -- No upsert: a concurrent claim of another account's workspace cannot overwrite it.
    insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled,revision)
      values(workspace,account,controller,instance,offer->>'resource',(offer->>'disk_gib')::integer,'dedicated-test',true,1);
  end if;
  result:=intent||jsonb_build_object('account_id',account,'controller_id',controller,'target','dedicated-test','revision',expected+1);
  insert into editorlm_private.machine_binding_operations(controller_id,operation_id,account_id,request,receipt)
    values(controller,operation,account,intent,result);
  return result;
exception when unique_violation then raise exception 'machine_binding_conflict';
end;
$$;
revoke all on function editorlm_web.machine_provisioning_offer(text,text),editorlm_web.bind_machine_workspace(text,text)
  from public,anon,authenticated,service_role;
grant execute on function editorlm_web.machine_provisioning_offer(text,text),editorlm_web.bind_machine_workspace(text,text) to editorlm_account_web;

create function editorlm_web.reserve_machine_credit_hour(
  p_controller_id uuid,p_id uuid,p_account_id uuid,p_workspace_id uuid,p_instance_id uuid,p_cycle_id uuid,p_hour integer,p_resource text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare binding editorlm_private.machine_billing_bindings%rowtype; existing editorlm_private.machine_credit_hours%rowtype; result jsonb;
begin
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into binding from editorlm_private.machine_billing_bindings where workspace_id=p_workspace_id for update;
  if not found or (binding.controller_id,binding.account_id,binding.instance_id,binding.resource,binding.target)
    is distinct from (p_controller_id,p_account_id,p_instance_id,p_resource,'dedicated-test'::text)
    then raise exception 'machine_binding_invalid'; end if;
  select * into existing from editorlm_private.machine_credit_hours where id=p_id for update;
  if found then
    if (existing.controller_id,existing.account_id,existing.workspace_id,existing.instance_id,existing.cycle_id,existing.hour_number,existing.resource)
      is distinct from (p_controller_id,p_account_id,p_workspace_id,p_instance_id,p_cycle_id,p_hour,p_resource)
      then raise exception 'machine_reservation_conflict'; end if;
    -- A receipt is reconciliation evidence, not fresh admission or a new hold.
    return editorlm_private.machine_credit_receipt(p_id);
  end if;
  if not binding.enabled then return jsonb_build_object('error','machine_access_disabled'); end if;
  if not editorlm_private.machine_plan_access_allowed(p_account_id,p_resource,binding.disk_gib)
    then return jsonb_build_object('error','entitlement_required'); end if;
  result:=editorlm_private.reserve_machine_credit_hour(p_id,p_account_id,p_workspace_id,p_instance_id,p_cycle_id,p_hour,p_resource);
  if result->>'state'='reserved' then
    update editorlm_private.machine_credit_hours set controller_id=p_controller_id where id=p_id;
  end if;
  return result;
end;
$$;

-- A recovered financial receipt never grants fresh machine admission.
create function editorlm_web.admit_machine_start(p_controller_id uuid,p_account_id uuid,p_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare entry editorlm_private.machine_credit_hours%rowtype; binding editorlm_private.machine_billing_bindings%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into entry from editorlm_private.machine_credit_hours where id=p_id and account_id=p_account_id;
  if not found or entry.controller_id is distinct from p_controller_id then raise exception 'machine_binding_invalid'; end if;
  select * into binding from editorlm_private.machine_billing_bindings where workspace_id=entry.workspace_id for update;
  if not found or (binding.controller_id,binding.account_id,binding.instance_id,binding.resource,binding.target)
    is distinct from (p_controller_id,p_account_id,entry.instance_id,entry.resource,'dedicated-test'::text)
    then raise exception 'machine_binding_invalid'; end if;
  if not binding.enabled or entry.state<>'reserved' then return jsonb_build_object('error','machine_access_disabled'); end if;
  perform editorlm_private.active_account(p_account_id);
  if not editorlm_private.machine_plan_access_allowed(p_account_id,entry.resource,binding.disk_gib)
    then return jsonb_build_object('error','entitlement_required'); end if;
  if entry.unmetered and not editorlm_private.cloud_unmetered(p_account_id,entry.resource)
    then return jsonb_build_object('error','entitlement_required'); end if;
  -- Held money may be settled after expiry, but cannot fund a new start.
  if exists(select 1 from editorlm_private.machine_credit_allocations f
    join public.editorlm_free_allocations a on a.id=f.allocation_id and a.account_id=f.account_id
    where f.reservation_id=p_id and (a.expires_at<=now() or f.charged_units is not null))
    or not editorlm_private.paid_funding_allowed(p_account_id,'machine',p_id,p_id)
    then return jsonb_build_object('error','machine_access_disabled'); end if;
  return jsonb_build_object('admitted',true,'id',entry.id,'account_id',entry.account_id,
    'workspace_id',entry.workspace_id,'instance_id',entry.instance_id,'cycle_id',entry.cycle_id,
    'hour_number',entry.hour_number,'resource',entry.resource);
end;
$$;
revoke all on function editorlm_web.admit_machine_start(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function editorlm_web.admit_machine_start(uuid,uuid,uuid) to editorlm_account_web;

create function editorlm_web.finish_machine_credit_hour(
  p_controller_id uuid,p_account_id uuid,p_id uuid,p_microseconds bigint,p_release boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare entry editorlm_private.machine_credit_hours%rowtype;
begin
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  select * into entry from editorlm_private.machine_credit_hours where id=p_id for update;
  if not found or entry.controller_id is null or (entry.account_id,entry.controller_id) is distinct from (p_account_id,p_controller_id)
    then raise exception 'machine_binding_invalid'; end if;
  -- Revoking future starts must not strand a hold already owned by this
  -- controller. Settlement keeps its original immutable source and rate.
  return editorlm_private.finish_machine_credit_hour(p_account_id,p_id,p_microseconds,p_release);
end;
$$;
revoke all on function editorlm_web.reserve_machine_credit_hour(uuid,uuid,uuid,uuid,uuid,uuid,integer,text),
  editorlm_web.finish_machine_credit_hour(uuid,uuid,uuid,bigint,boolean) from public,anon,authenticated,service_role;
grant execute on function editorlm_web.reserve_machine_credit_hour(uuid,uuid,uuid,uuid,uuid,uuid,integer,text),
  editorlm_web.finish_machine_credit_hour(uuid,uuid,uuid,bigint,boolean) to editorlm_account_web;

create or replace function public.reconcile_editorlm_credit() returns table(account_id uuid, ledger_balance numeric, cached_balance bigint, recorded_holds numeric, cached_holds bigint)
language plpgsql security definer set search_path = '' stable as $$
begin
  perform editorlm_private.require_worker();
  return query select e.account_id, coalesce(l.balance, 0), e.allowance_tokens - e.used_tokens, coalesce(r.holds, 0)::numeric, e.reserved_tokens
    from public.embedding_entitlements e
    left join (select x.account_id, sum(x.delta_tokens) balance from public.credit_ledger x group by x.account_id) l on l.account_id = e.account_id
    left join (select holds.account_id,sum(holds.units) holds from (
      select x.account_id,x.reserved_credit_units units from public.embedding_requests x
        where x.charged_to_account and x.state in ('reserved','dispatched','reconciliation_pending')
      union all select m.account_id,m.reserved_units from editorlm_private.machine_credit_hours m where m.state='reserved'
    ) holds group by holds.account_id) r on r.account_id=e.account_id
    where coalesce(l.balance, 0) <> e.allowance_tokens - e.used_tokens or coalesce(r.holds, 0) <> e.reserved_tokens;
end;
$$;
