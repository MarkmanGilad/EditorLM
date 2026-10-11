-- Fresh-only sales catalog. Admins create immutable proposals; only a future
-- authenticated provider adapter may record matching provider observations.
-- No Paddle calls, checkout activation, grants or public offer endpoint here.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'sales_catalog_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.sales_prices (
  id uuid primary key,
  environment text not null check(environment in ('sandbox','live')),
  kind text not null check(kind in ('base','topup','capability','storage','compute','service')),
  revision integer not null check(revision>0),
  published_revision integer,
  enabled boolean not null default false,
  check(not enabled or published_revision is not null)
);
create table editorlm_private.sales_price_versions (
  price_id uuid not null references editorlm_private.sales_prices(id) on delete restrict,
  revision integer not null check(revision>0),
  definition jsonb not null check(jsonb_typeof(definition)='object'),
  definition_sha256 text not null check(definition_sha256 ~ '^[a-f0-9]{64}$'),
  credit_units bigint not null check(credit_units between 0 and 1000000000000),
  amount_minor bigint not null check(amount_minor between 1 and 999999999999),
  currency text not null default 'USD' check(currency='USD'),
  tax_mode text not null default 'included' check(tax_mode='included'),
  quantity_min integer not null default 1 check(quantity_min=1),
  quantity_max integer not null default 1 check(quantity_max=1),
  plan_id uuid,
  plan_revision integer,
  capability_id text references public.capability_catalog(capability_id),
  created_by uuid not null references public.editorlm_accounts(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key(price_id,revision),
  foreign key(plan_id,plan_revision) references public.editorlm_plan_versions(plan_id,revision),
  check((plan_id is null)=(plan_revision is null))
);
create table editorlm_private.sales_price_confirmations (
  price_id uuid not null,
  revision integer not null,
  environment text not null check(environment in ('sandbox','live')),
  product_id text not null check(product_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  provider_price_id text not null check(provider_price_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  observation_sha256 text not null check(observation_sha256 ~ '^[a-f0-9]{64}$'),
  confirmed_at timestamptz not null default clock_timestamp(),
  primary key(price_id,revision),
  unique(environment,provider_price_id),
  foreign key(price_id,revision) references editorlm_private.sales_price_versions(price_id,revision) on delete restrict
);
alter table editorlm_private.sales_prices
  add foreign key(id,revision) references editorlm_private.sales_price_versions(price_id,revision) deferrable initially deferred,
  add foreign key(id,published_revision) references editorlm_private.sales_price_confirmations(price_id,revision);
revoke all on editorlm_private.sales_prices,editorlm_private.sales_price_versions,editorlm_private.sales_price_confirmations
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.guard_sales_price_evidence() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'sales_price_evidence_immutable'; end $$;
create trigger sales_price_version_immutable before update or delete on editorlm_private.sales_price_versions
  for each row execute function editorlm_private.guard_sales_price_evidence();
create trigger sales_price_version_no_truncate before truncate on editorlm_private.sales_price_versions
  for each statement execute function editorlm_private.guard_sales_price_evidence();
create trigger sales_price_confirmation_immutable before update or delete on editorlm_private.sales_price_confirmations
  for each row execute function editorlm_private.guard_sales_price_evidence();
create trigger sales_price_confirmation_no_truncate before truncate on editorlm_private.sales_price_confirmations
  for each statement execute function editorlm_private.guard_sales_price_evidence();

create function editorlm_private.validate_sales_price(p_definition jsonb) returns jsonb
language plpgsql set search_path=pg_catalog as $$
declare fields text[]:=array['environment','kind','name','billing_cycle','amount_minor','credits','is_public',
    'terms_version','privacy_version','plan_id','plan_revision','capability_id','machine_resource','storage_gib'];
  kind text; units bigint; plan public.editorlm_plan_versions; field text;
begin
  if p_definition is null or jsonb_typeof(p_definition)<>'object' or not p_definition ?& fields
    or p_definition-fields<>'{}'::jsonb then raise exception 'sales_price_invalid'; end if;
  foreach field in array array['environment','kind','name','billing_cycle','amount_minor','credits','terms_version','privacy_version'] loop
    if jsonb_typeof(p_definition->field)<>'string' then raise exception 'sales_price_invalid'; end if;
  end loop;
  foreach field in array array['plan_id','capability_id','machine_resource'] loop
    if jsonb_typeof(p_definition->field) not in ('string','null') then raise exception 'sales_price_invalid'; end if;
  end loop;
  foreach field in array array['plan_revision','storage_gib'] loop
    if jsonb_typeof(p_definition->field) not in ('number','null') then raise exception 'sales_price_invalid'; end if;
  end loop;
  kind:=p_definition->>'kind';
  if p_definition->>'environment' not in ('sandbox','live')
    or kind not in ('base','topup','capability','storage','compute','service')
    or length(btrim(p_definition->>'name')) not between 1 and 120
    or (p_definition->>'amount_minor') !~ '^[1-9][0-9]{0,11}$'
    or jsonb_typeof(p_definition->'is_public')<>'boolean'
    or (p_definition->>'terms_version') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or (p_definition->>'privacy_version') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or (case when kind in ('topup','service') then p_definition->>'billing_cycle'='once'
      else p_definition->>'billing_cycle' in ('month','year') end) is not true
    then raise exception 'sales_price_invalid'; end if;
  units:=editorlm_private.credit_units(p_definition->>'credits');
  if units>1000000000000 then raise exception 'sales_price_invalid'; end if;
  if kind='base' then
    if p_definition->>'plan_id' is null or p_definition->>'plan_revision' is null then raise exception 'sales_price_invalid'; end if;
    select v.* into plan from public.editorlm_plan_versions v join public.editorlm_plans p on p.id=v.plan_id
      join public.editorlm_tracks t on t.id=p.track_id
      where v.plan_id=(p_definition->>'plan_id')::uuid and v.revision=(p_definition->>'plan_revision')::integer
        and p.active and t.active and v.kind='personal' and v.deployment in ('cloud','customer')
        and (not (p_definition->>'is_public')::boolean or (p.is_public and t.is_public));
    if not found or plan.tokens<>units then raise exception 'sales_price_plan_unavailable'; end if;
    if plan.deployment='cloud' then perform editorlm_private.active_credit_rate('machine',plan.machine_resource); end if;
  elsif p_definition->>'plan_id' is not null or p_definition->>'plan_revision' is not null then raise exception 'sales_price_invalid';
  end if;
  if kind='capability' then
    if not exists(select 1 from public.capability_catalog where capability_id=p_definition->>'capability_id'
      and category='expertise' and active) then raise exception 'sales_price_capability_unavailable'; end if;
  elsif p_definition->>'capability_id' is not null then raise exception 'sales_price_invalid'; end if;
  if kind='compute' then
    if p_definition->>'machine_resource' is null then raise exception 'sales_price_invalid'; end if;
    perform editorlm_private.active_credit_rate('machine',p_definition->>'machine_resource');
  elsif p_definition->>'machine_resource' is not null then raise exception 'sales_price_invalid'; end if;
  if kind='storage' then
    if ((p_definition->>'storage_gib')::integer>0) is not true then raise exception 'sales_price_invalid'; end if;
  elsif p_definition->>'storage_gib' is not null then raise exception 'sales_price_invalid'; end if;
  if (kind='topup' and units=0) or (kind in ('service','capability','storage','compute') and units<>0)
    then raise exception 'sales_price_invalid'; end if;
  return p_definition||jsonb_build_object('name',btrim(p_definition->>'name'),'credits',editorlm_private.credit_text(units));
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'sales_price_invalid';
end $$;

create function editorlm_private.sales_price_snapshot(p_id uuid,p_revision integer) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select v.definition||jsonb_build_object('id',p.id,'revision',v.revision,'current_revision',p.revision,
    'published_revision',p.published_revision,'enabled',p.enabled,'is_published',p.enabled and p.published_revision=v.revision,
    'credit_units',v.credit_units::text,'currency',v.currency,'tax_mode',v.tax_mode,'quantity_min',v.quantity_min,'quantity_max',v.quantity_max,
    'provider_confirmed',c.price_id is not null,'product_id',c.product_id,'provider_price_id',c.provider_price_id,
    'definition_sha256',v.definition_sha256)
  from editorlm_private.sales_prices p join editorlm_private.sales_price_versions v on v.price_id=p.id
    left join editorlm_private.sales_price_confirmations c on (c.price_id,c.revision)=(v.price_id,v.revision)
  where p.id=p_id and v.revision=coalesce(p_revision,p.revision);
$$;

create function public.admin_put_editorlm_sales_price(p_id uuid,p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; current editorlm_private.sales_prices;
  definition jsonb; result jsonb; action text:=editorlm_private.billing_action('put_sales_price',jsonb_build_array(p_id,p_expected_revision,p_definition));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=2147483647
    then raise exception 'sales_price_invalid'; end if;
  definition:=editorlm_private.validate_sales_price(p_definition);
  select * into current from editorlm_private.sales_prices where id=p_id for update;
  if coalesce(current.revision,0)<>p_expected_revision then raise exception 'sales_price_revision_conflict'; end if;
  if current.id is not null and (current.environment,current.kind) is distinct from (definition->>'environment',definition->>'kind')
    then raise exception 'sales_price_identity_conflict'; end if;
  insert into editorlm_private.sales_prices(id,environment,kind,revision)
    values(p_id,definition->>'environment',definition->>'kind',p_expected_revision+1)
    on conflict(id) do update set revision=excluded.revision;
  insert into editorlm_private.sales_price_versions(price_id,revision,definition,definition_sha256,credit_units,amount_minor,
    plan_id,plan_revision,capability_id,created_by)
    values(p_id,p_expected_revision+1,definition,encode(sha256(convert_to(definition::text,'UTF8')),'hex'),
      editorlm_private.credit_units(definition->>'credits'),(definition->>'amount_minor')::bigint,
      (definition->>'plan_id')::uuid,(definition->>'plan_revision')::integer,definition->>'capability_id',actor);
  result:=editorlm_private.sales_price_snapshot(p_id,p_expected_revision+1);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result);
end $$;

-- Only the future provider adapter may attest this normalized observation.
-- The body fingerprint is an audit reference, never a substitute for its
-- authenticated API read. No runtime role can call this primitive today.
create function editorlm_private.confirm_sales_price(p_id uuid,p_revision integer,p_product text,p_price text,
  p_observation jsonb,p_sha256 text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.sales_prices; version editorlm_private.sales_price_versions;
  previous editorlm_private.sales_price_confirmations; expected jsonb;
begin
  if (p_id is not null and p_revision>0 and p_product ~ '^[A-Za-z0-9_-]{1,128}$'
    and p_price ~ '^[A-Za-z0-9_-]{1,128}$' and p_sha256 ~ '^[a-f0-9]{64}$') is not true
    then raise exception 'sales_price_observation_invalid'; end if;
  select * into item from editorlm_private.sales_prices where id=p_id for update;
  if not found then raise exception 'sales_price_missing'; end if;
  select * into version from editorlm_private.sales_price_versions where price_id=p_id and revision=p_revision;
  if not found then raise exception 'sales_price_missing'; end if;
  expected:=jsonb_build_object('environment',item.environment,'product_id',p_product,'price_id',p_price,
    'product_active',true,'price_active',true,'currency',version.currency,'amount_minor',version.amount_minor::text,
    'tax_mode',version.tax_mode,'billing_cycle',version.definition->>'billing_cycle',
    'quantity_min',version.quantity_min,'quantity_max',version.quantity_max,'trial',false);
  if p_observation is distinct from expected then raise exception 'sales_price_observation_mismatch'; end if;
  select * into previous from editorlm_private.sales_price_confirmations where price_id=p_id and revision=p_revision;
  if found then
    if (previous.product_id,previous.provider_price_id,previous.observation_sha256) is distinct from (p_product,p_price,p_sha256)
      then raise exception 'sales_price_confirmation_conflict'; end if;
    return to_jsonb(previous);
  end if;
  insert into editorlm_private.sales_price_confirmations(price_id,revision,environment,product_id,provider_price_id,observation_sha256)
    values(p_id,p_revision,item.environment,p_product,p_price,p_sha256) returning * into previous;
  return to_jsonb(previous);
end $$;

create function public.admin_publish_editorlm_sales_price(p_id uuid,p_revision integer,p_expected_published_revision integer,
  p_enabled boolean,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; item editorlm_private.sales_prices;
  definition jsonb; action text:=editorlm_private.billing_action('publish_sales_price',
    jsonb_build_array(p_id,p_revision,p_expected_published_revision,p_enabled));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_id is null or p_revision is null or p_revision<1 or p_enabled is null
    or p_expected_published_revision<1 then raise exception 'sales_price_invalid'; end if;
  select * into item from editorlm_private.sales_prices where id=p_id for update;
  if not found then raise exception 'sales_price_missing'; end if;
  if item.published_revision is distinct from p_expected_published_revision then raise exception 'sales_price_publication_conflict'; end if;
  if not exists(select 1 from editorlm_private.sales_price_confirmations where price_id=p_id and revision=p_revision)
    then raise exception 'sales_price_not_confirmed'; end if;
  select v.definition into definition from editorlm_private.sales_price_versions v where v.price_id=p_id and v.revision=p_revision;
  if p_enabled then perform editorlm_private.validate_sales_price(definition); end if;
  update editorlm_private.sales_prices set published_revision=p_revision,enabled=p_enabled where id=p_id;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    editorlm_private.sales_price_snapshot(p_id,p_revision));
end $$;

create function public.admin_get_editorlm_sales_prices(p_environment text,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); rows jsonb; total bigint;
begin
  if (p_environment in ('sandbox','live') and p_offset between 0 and 1000000 and p_limit between 1 and 100) is not true
    then raise exception 'sales_price_invalid'; end if;
  select count(*) into total from editorlm_private.sales_prices where environment=p_environment;
  select coalesce(jsonb_agg(editorlm_private.sales_price_snapshot(p.id,p.revision) order by p.id),'[]'::jsonb) into rows
    from (select id,revision from editorlm_private.sales_prices where environment=p_environment order by id offset p_offset limit p_limit) p;
  return jsonb_build_object('rows',rows,'total',total,'offset',p_offset,'limit',p_limit);
end $$;

create function public.admin_get_editorlm_sales_price(p_id uuid,p_revision integer default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  if p_id is null or p_revision<1 then raise exception 'sales_price_invalid'; end if;
  result:=editorlm_private.sales_price_snapshot(p_id,p_revision);
  if result is null then raise exception 'sales_price_missing'; end if;
  return result;
end $$;

create function public.admin_get_editorlm_sales_price_operation(p_id uuid,p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action text:=editorlm_private.billing_action('put_sales_price',jsonb_build_array(p_id,p_expected_revision,p_definition));
begin
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then raise exception 'invalid_admin_action'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;

create function public.admin_get_editorlm_sales_publication_operation(p_id uuid,p_revision integer,p_expected_published_revision integer,
  p_enabled boolean,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action text:=editorlm_private.billing_action('publish_sales_price',jsonb_build_array(p_id,p_revision,p_expected_published_revision,p_enabled));
begin
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300 then raise exception 'invalid_admin_action'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end $$;

revoke all on function editorlm_private.guard_sales_price_evidence(),editorlm_private.validate_sales_price(jsonb),
  editorlm_private.sales_price_snapshot(uuid,integer),editorlm_private.confirm_sales_price(uuid,integer,text,text,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.admin_put_editorlm_sales_price(uuid,integer,jsonb,uuid,text),
  public.admin_publish_editorlm_sales_price(uuid,integer,integer,boolean,uuid,text),
  public.admin_get_editorlm_sales_prices(text,integer,integer),public.admin_get_editorlm_sales_price(uuid,integer),
  public.admin_get_editorlm_sales_price_operation(uuid,integer,jsonb,uuid,text),
  public.admin_get_editorlm_sales_publication_operation(uuid,integer,integer,boolean,uuid,text)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_put_editorlm_sales_price(uuid,integer,jsonb,uuid,text),
  public.admin_publish_editorlm_sales_price(uuid,integer,integer,boolean,uuid,text),
  public.admin_get_editorlm_sales_prices(text,integer,integer),public.admin_get_editorlm_sales_price(uuid,integer),
  public.admin_get_editorlm_sales_price_operation(uuid,integer,jsonb,uuid,text),
  public.admin_get_editorlm_sales_publication_operation(uuid,integer,integer,boolean,uuid,text) to authenticated;
