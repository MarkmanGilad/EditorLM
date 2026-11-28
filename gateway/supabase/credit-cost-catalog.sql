-- Fresh-only internal provider costs. No customer rates, money or deployment actions.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'cost_catalog_requires_fresh_installation'; end if;
end $$;

create function editorlm_private.validate_cost_quote(p jsonb) returns void
language plpgsql immutable set search_path=pg_catalog as $$
declare fields text[]:=array['kind','resource','region','provider_sku','measure','cost_microusd','basis_quantity',
  'capacity_gib','fee_basis_points','fee_base','source_reference','source_date','enabled']; kind_ text; field_ text;
begin
  if p is null or jsonb_typeof(p)<>'object' or not p ?& fields or p-fields<>'{}'::jsonb
    then raise exception 'cost_quote_invalid'; end if;
  kind_:=p->>'kind';
  foreach field_ in array array['kind','resource','region','provider_sku','measure','source_reference','source_date'] loop
    if jsonb_typeof(p->field_)<>'string' then raise exception 'cost_quote_invalid'; end if;
  end loop;
  if kind_ not in ('machine','disk','embedding','ocr','paddle') or kind_ is null
    or (jsonb_typeof(p->'enabled')='boolean') is not true
    or (p->>'resource' ~ '^[a-z0-9][a-z0-9._-]{0,79}$') is not true
    or (p->>'region' ~ '^[a-z][a-z0-9-]{0,39}$') is not true
    or (p->>'provider_sku' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$') is not true
    or (jsonb_typeof(p->'cost_microusd')='string' and p->>'cost_microusd' ~ '^(0|[1-9][0-9]{0,17})$') is not true
    or (jsonb_typeof(p->'basis_quantity')='string' and p->>'basis_quantity' ~ '^[1-9][0-9]{0,17}$') is not true
    or (jsonb_typeof(p->'source_reference')='string' and length(btrim(p->>'source_reference')) between 1 and 500
      and p->>'source_reference' !~ '[[:cntrl:]]') is not true
    or (p->>'source_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') is not true
    then raise exception 'cost_quote_invalid'; end if;
  if p->>'measure' is distinct from (case kind_ when 'embedding' then 'tokens' when 'ocr' then 'pages'
    when 'paddle' then 'transaction' else 'microseconds' end) then raise exception 'cost_quote_invalid'; end if;
  if kind_ in ('embedding','paddle') and p->>'region'<>'global' then raise exception 'cost_quote_invalid'; end if;
  if kind_ in ('machine','disk') and p->>'region'='global' then raise exception 'cost_quote_invalid'; end if;
  -- Hour-based operator inputs retain six fractional digits without rounding.
  if kind_ in ('machine','disk') and mod((p->>'basis_quantity')::numeric,3600)<>0 then raise exception 'cost_quote_invalid'; end if;
  if kind_='disk' then
    if (jsonb_typeof(p->'capacity_gib')='number' and p->>'capacity_gib' ~ '^[1-9][0-9]{0,9}$') is not true
      or (p->>'capacity_gib')::numeric>2147483647 then raise exception 'cost_quote_invalid'; end if;
  elsif p->'capacity_gib'<>'null'::jsonb then raise exception 'cost_quote_invalid'; end if;
  if kind_='paddle' then
    if (jsonb_typeof(p->'fee_basis_points')='number' and p->>'fee_basis_points' ~ '^(0|[1-9][0-9]{0,4})$') is not true
      or (p->>'fee_basis_points')::numeric>10000 or p->>'fee_base' not in ('gross','net')
      or p->>'fee_base' is null or p->>'basis_quantity'<>'1' then raise exception 'cost_quote_invalid'; end if;
  elsif p->'fee_basis_points'<>'null'::jsonb or p->'fee_base'<>'null'::jsonb then raise exception 'cost_quote_invalid'; end if;
  begin
    if not isfinite((p->>'source_date')::date) then raise exception 'cost_quote_invalid'; end if;
  exception when invalid_datetime_format or datetime_field_overflow then raise exception 'cost_quote_invalid'; end;
end $$;

create table editorlm_private.cost_quotes (
  id uuid primary key,
  kind text not null, resource text not null, region text not null,
  revision integer not null check(revision>0),
  unique(kind,resource,region)
);
create table editorlm_private.cost_quote_versions (
  quote_id uuid not null references editorlm_private.cost_quotes(id) on delete restrict,
  revision integer not null check(revision>0),
  definition jsonb not null,
  effective_at timestamptz not null check(isfinite(effective_at)),
  changed_by uuid not null references public.editorlm_accounts(id) on delete restrict,
  reason text not null check(length(btrim(reason))>=1 and length(btrim(reason))<=300),
  primary key(quote_id,revision), unique(quote_id,effective_at)
);
alter table editorlm_private.cost_quotes add foreign key(id,revision)
  references editorlm_private.cost_quote_versions(quote_id,revision) deferrable initially deferred;
revoke all on editorlm_private.cost_quotes,editorlm_private.cost_quote_versions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.guard_cost_quote_version() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'INSERT' then raise exception 'cost_quote_immutable'; end if;
  perform editorlm_private.validate_cost_quote(new.definition);
  if not exists(select 1 from editorlm_private.cost_quotes q where q.id=new.quote_id
      and (q.kind,q.resource,q.region)=(new.definition->>'kind',new.definition->>'resource',new.definition->>'region'))
    then raise exception 'cost_quote_identity_conflict'; end if;
  if exists(select 1 from editorlm_private.cost_quote_versions where quote_id=new.quote_id and effective_at>=new.effective_at)
    then raise exception 'cost_quote_time_invalid'; end if;
  return new;
end $$;
create trigger cost_quote_immutable before insert or update or delete on editorlm_private.cost_quote_versions
  for each row execute function editorlm_private.guard_cost_quote_version();
create trigger cost_quote_no_truncate before truncate on editorlm_private.cost_quote_versions
  for each statement execute function editorlm_private.guard_cost_quote_version();

create function public.admin_put_editorlm_cost_quote(p_id uuid,p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); saved text; existing editorlm_private.cost_quotes;
  action_ text; result_ jsonb;
begin
  action_:=editorlm_private.billing_action('cost_quote',jsonb_build_array(p_id,p_expected_revision,p_definition));
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is not null then return saved::jsonb; end if;
  perform editorlm_private.validate_cost_quote(p_definition);
  if p_id is null or p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=2147483647
    or (p_definition->>'source_date')::date>(clock_timestamp() at time zone 'UTC')::date
    then raise exception 'cost_quote_invalid'; end if;
  select * into existing from editorlm_private.cost_quotes where id=p_id for update;
  if found then
    if (existing.kind,existing.resource,existing.region) is distinct from
      (p_definition->>'kind',p_definition->>'resource',p_definition->>'region') then raise exception 'cost_quote_identity_conflict'; end if;
    if existing.revision<>p_expected_revision then raise exception 'cost_quote_conflict'; end if;
    update editorlm_private.cost_quotes set revision=revision+1 where id=p_id;
  else
    if p_expected_revision<>0 then raise exception 'cost_quote_conflict'; end if;
    if exists(select 1 from editorlm_private.cost_quotes where (kind,resource,region)=
      (p_definition->>'kind',p_definition->>'resource',p_definition->>'region')) then raise exception 'cost_quote_identity_conflict'; end if;
    insert into editorlm_private.cost_quotes values(p_id,p_definition->>'kind',p_definition->>'resource',p_definition->>'region',1);
  end if;
  insert into editorlm_private.cost_quote_versions values(p_id,p_expected_revision+1,p_definition,clock_timestamp(),actor,btrim(p_reason))
    returning to_jsonb(cost_quote_versions) into result_;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_cost_quotes(p_id uuid default null,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); result_ jsonb;
begin
  if p_offset is null or p_offset<0 or p_offset>1000000 or p_limit is null or p_limit<1 or p_limit>50
    then raise exception 'cost_quote_invalid'; end if;
  if p_id is not null and not exists(select 1 from editorlm_private.cost_quotes where id=p_id) then raise exception 'cost_quote_missing'; end if;
  if p_id is null then
    select jsonb_build_object('total',(select count(*) from editorlm_private.cost_quotes),
      'offset',p_offset,'limit',p_limit,'rows',coalesce(jsonb_agg(to_jsonb(v) order by v.quote_id),'[]'::jsonb)) into result_
      from (select v.* from editorlm_private.cost_quotes q join editorlm_private.cost_quote_versions v
        on (v.quote_id,v.revision)=(q.id,q.revision) order by q.id offset p_offset limit p_limit) v;
  else
    select jsonb_build_object('total',(select count(*) from editorlm_private.cost_quote_versions where quote_id=p_id),
      'offset',p_offset,'limit',p_limit,'rows',coalesce(jsonb_agg(to_jsonb(v) order by v.revision desc),'[]'::jsonb)) into result_
      from (select * from editorlm_private.cost_quote_versions where quote_id=p_id order by revision desc offset p_offset limit p_limit) v;
  end if;
  return result_;
end $$;

-- Historical selection is by immutable effective time, never the current pointer.
-- Missing or disabled evidence yields NULL, not a zero price.
create function editorlm_private.cost_quote_at(p_kind text,p_resource text,p_region text,p_at timestamptz)
returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare result_ jsonb;
begin
  if p_at is null or not isfinite(p_at) or p_at>statement_timestamp() then raise exception 'cost_quote_time_invalid'; end if;
  select to_jsonb(v) into result_ from editorlm_private.cost_quotes q join editorlm_private.cost_quote_versions v on v.quote_id=q.id
    where (q.kind,q.resource,q.region)=(p_kind,p_resource,p_region) and v.effective_at<=p_at order by v.revision desc limit 1;
  return case when (result_#>>'{definition,enabled}')::boolean then result_ else null end;
end $$;

revoke all on function editorlm_private.validate_cost_quote(jsonb),editorlm_private.guard_cost_quote_version(),
  editorlm_private.cost_quote_at(text,text,text,timestamptz),public.admin_put_editorlm_cost_quote(uuid,integer,jsonb,uuid,text),
  public.admin_get_editorlm_cost_quotes(uuid,integer,integer)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_put_editorlm_cost_quote(uuid,integer,jsonb,uuid,text),
  public.admin_get_editorlm_cost_quotes(uuid,integer,integer) to authenticated;

-- One statement snapshot: an estimate must not mix pages from changing catalogs.
-- No grants, publication, provider access or balance mutation.
create function public.admin_get_editorlm_cost_estimate_inputs(p_price_id uuid,p_revision integer)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); offer_ jsonb; plan_ jsonb; rates_ jsonb; quotes_ jsonb;
begin
  if p_price_id is null or p_revision is null or p_revision<1 then raise exception 'cost_quote_invalid'; end if;
  offer_:=editorlm_private.sales_price_snapshot(p_price_id,p_revision);
  if offer_ is null then raise exception 'sales_price_missing'; end if;
  if offer_->>'kind'='base' then
    select jsonb_build_object('id',v.plan_id,'revision',v.revision,'deployment',v.deployment,
      'machine_resource',v.machine_resource,'disk_gib',v.disk_gib) into plan_
      from public.editorlm_plan_versions v
      where (v.plan_id,v.revision)=((offer_->>'plan_id')::uuid,(offer_->>'plan_revision')::integer);
  end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.kind,r.resource),'[]'::jsonb) into rates_ from (
    select r.kind,r.resource,r.revision,r.enabled,editorlm_private.credit_text(v.rate_units) credits,
      case r.kind when 'embedding' then 'million_tokens' when 'ocr' then 'thousand_pages' when 'transcription' then 'audio_minute' else 'hour' end per
    from editorlm_private.credit_rates r join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    order by r.kind,r.resource limit 1000) r;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.quote_id),'[]'::jsonb) into quotes_ from (
    select v.* from editorlm_private.cost_quotes q join editorlm_private.cost_quote_versions v
      on (v.quote_id,v.revision)=(q.id,q.revision) order by q.id limit 1000) v;
  return jsonb_build_object('as_of',statement_timestamp(),'sale',offer_,'plan',plan_,
    'credit_rates',rates_,'cost_quotes',quotes_,
    'complete',(select count(*)<=1000 from editorlm_private.credit_rates)
      and (select count(*)<=1000 from editorlm_private.cost_quotes));
end $$;
revoke all on function public.admin_get_editorlm_cost_estimate_inputs(uuid,integer)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_cost_estimate_inputs(uuid,integer) to authenticated;

create function public.admin_get_editorlm_addon_estimate_inputs(p_price_id uuid,p_revision integer,p_base_id uuid,p_base_revision integer)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); addon_ jsonb; base_ jsonb;
begin
  addon_:=public.admin_get_editorlm_cost_estimate_inputs(p_price_id,p_revision);
  base_:=public.admin_get_editorlm_cost_estimate_inputs(p_base_id,p_base_revision);
  if addon_#>>'{sale,kind}' not in ('compute','storage','capability') or base_#>>'{sale,kind}'<>'base'
    or addon_#>>'{sale,environment}'<>base_#>>'{sale,environment}' then raise exception 'cost_quote_invalid'; end if;
  return jsonb_build_object('addon',addon_,'base',base_);
end $$;
revoke all on function public.admin_get_editorlm_addon_estimate_inputs(uuid,integer,uuid,integer)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_addon_estimate_inputs(uuid,integer,uuid,integer) to authenticated;
