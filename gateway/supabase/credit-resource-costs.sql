-- Fresh installation only. Physical samples are separate from charged hours.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'fresh_credit_baseline_required'; end if;
end $$;

create function editorlm_private.validate_resource_sample(p jsonb) returns void
language plpgsql immutable set search_path=pg_catalog as $$
declare fields_ text[]:=array['id','previous_id','account_id','workspace_id','instance_id','binding_revision','sampled_at','resources'];
  resource_fields text[]:=array['role','state','physical_id','provider_sku','region','resource','capacity_gib','power','used_bytes'];
  item jsonb; role_ text; key_ text; ids uuid[]:=array[]::uuid[]; id_ uuid;
begin
  if p is null or jsonb_typeof(p)<>'object' or not p ?& fields_ or p-fields_<>'{}'::jsonb
    then raise exception 'resource_observation_invalid'; end if;
  foreach key_ in array array['id','account_id','workspace_id','instance_id'] loop
    if jsonb_typeof(p->key_)<>'string' or (p->>key_)::uuid::text<>p->>key_ then raise exception 'resource_observation_invalid'; end if;
  end loop;
  if p->'previous_id'<>'null'::jsonb and (jsonb_typeof(p->'previous_id')<>'string'
    or (p->>'previous_id')::uuid::text<>p->>'previous_id' or p->>'previous_id'=p->>'id') then raise exception 'resource_observation_invalid'; end if;
  if jsonb_typeof(p->'binding_revision')<>'number' or (p->>'binding_revision' ~ '^[1-9][0-9]{0,9}$') is not true
    or (p->>'binding_revision')::numeric>2147483647 or jsonb_typeof(p->'sampled_at')<>'string'
    or (p->>'sampled_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{6}Z$') is not true
    or to_char((p->>'sampled_at')::timestamptz at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')<>p->>'sampled_at'
    or jsonb_typeof(p->'resources')<>'array' or jsonb_array_length(p->'resources')<>3
    then raise exception 'resource_observation_invalid'; end if;
  for item,role_ in select e.value,(array['machine','os_disk','documents_disk'])[e.ordinality]
      from jsonb_array_elements(p->'resources') with ordinality e loop
    if jsonb_typeof(item)<>'object' or not item ?& resource_fields or item-resource_fields<>'{}'::jsonb
      or item->>'role' is distinct from role_ or jsonb_typeof(item->'state')<>'string' or item->>'state' not in ('present','absent','unknown')
      then raise exception 'resource_observation_invalid'; end if;
    if item->>'state'<>'present' then
      foreach key_ in array resource_fields loop
        if key_ not in ('role','state') and item->key_<>'null'::jsonb then raise exception 'resource_observation_invalid'; end if;
      end loop;
      continue;
    end if;
    if jsonb_typeof(item->'physical_id')<>'string' or (item->>'physical_id')::uuid::text<>item->>'physical_id'
      or jsonb_typeof(item->'provider_sku')<>'string' or (item->>'provider_sku' ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$') is not true
      or jsonb_typeof(item->'region')<>'string' or (item->>'region' ~ '^[a-z][a-z0-9-]{0,39}$') is not true or item->>'region'='global'
      then raise exception 'resource_observation_invalid'; end if;
    id_:=(item->>'physical_id')::uuid;
    if id_=any(ids) then raise exception 'resource_observation_invalid'; end if;
    ids:=array_append(ids,id_);
    if role_='machine' then
      if jsonb_typeof(item->'resource')<>'string' or (item->>'resource' ~ '^[a-z0-9][a-z0-9._-]{0,79}$') is not true
        or jsonb_typeof(item->'power')<>'string' or item->>'power' not in ('running','deallocated','stopped','starting','stopping','deallocating','unknown')
        or item->'capacity_gib'<>'null'::jsonb or item->'used_bytes'<>'null'::jsonb then raise exception 'resource_observation_invalid'; end if;
    else
      if item->'resource'<>'null'::jsonb or item->'power'<>'null'::jsonb or jsonb_typeof(item->'capacity_gib')<>'number'
        or (item->>'capacity_gib' ~ '^[1-9][0-9]{0,9}$') is not true or (item->>'capacity_gib')::numeric>2147483647
        then raise exception 'resource_observation_invalid'; end if;
      if item->'used_bytes'<>'null'::jsonb and (role_<>'documents_disk' or jsonb_typeof(item->'used_bytes')<>'string'
        or (item->>'used_bytes' ~ '^(0|[1-9][0-9]{0,18})$') is not true
        or (item->>'used_bytes')::numeric>(item->>'capacity_gib')::numeric*1073741824) then raise exception 'resource_observation_invalid'; end if;
    end if;
  end loop;
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow or invalid_datetime_format then
  raise exception 'resource_observation_invalid';
end $$;

create table editorlm_private.resource_cost_samples (
  id uuid primary key,
  previous_id uuid references editorlm_private.resource_cost_samples(id) on delete restrict,
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  controller_id uuid not null,
  sampled_at timestamptz not null check(isfinite(sampled_at)),
  recorded_at timestamptz not null default clock_timestamp() check(isfinite(recorded_at)),
  observation jsonb not null,
  cost_evidence jsonb not null,
  unique(account_id,sampled_at)
);
create index resource_cost_samples_account_time on editorlm_private.resource_cost_samples(account_id,sampled_at desc,id desc);
revoke all on editorlm_private.resource_cost_samples from public,anon,authenticated,service_role,
  editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
create function editorlm_private.guard_resource_cost_sample() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin raise exception 'resource_cost_sample_immutable'; end $$;
create trigger resource_cost_sample_immutable before update or delete on editorlm_private.resource_cost_samples
  for each row execute function editorlm_private.guard_resource_cost_sample();
create trigger resource_cost_sample_no_truncate before truncate on editorlm_private.resource_cost_samples
  for each statement execute function editorlm_private.guard_resource_cost_sample();

create function editorlm_private.resource_sample_receipt(p editorlm_private.resource_cost_samples) returns jsonb
language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'controller_id',p.controller_id,'account_id',p.account_id,
    'sampled_at',p.observation->>'sampled_at','recorded_at',p.recorded_at);
$$;

create function editorlm_web.record_resource_cost_sample(p_controller uuid,p_sample text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare sample_ jsonb:=p_sample::jsonb; saved editorlm_private.resource_cost_samples; prior editorlm_private.resource_cost_samples;
  account_ uuid; at_ timestamptz; item jsonb; kind_ text; matches_ jsonb; quotes_ jsonb:='[]'::jsonb; status_ text;
begin
  if p_sample is null or octet_length(p_sample)>4096 or p_controller is null then raise exception 'resource_observation_invalid'; end if;
  perform editorlm_private.validate_resource_sample(sample_);
  account_:=(sample_->>'account_id')::uuid; at_:=(sample_->>'sampled_at')::timestamptz;
  perform 1 from public.editorlm_accounts where id=account_ for update;
  if not found then raise exception 'machine_binding_invalid'; end if;
  select * into saved from editorlm_private.resource_cost_samples where id=(sample_->>'id')::uuid;
  if found then
    if saved.controller_id<>p_controller or saved.observation<>sample_ then raise exception 'resource_observation_conflict'; end if;
    return editorlm_private.resource_sample_receipt(saved);
  end if;
  -- A retained or disabled machine may still cost money. A verified historical
  -- binding allows its queued evidence after a newer incarnation was registered.
  if not exists(select 1 from editorlm_private.machine_binding_operations b where b.controller_id=p_controller
      and b.account_id=account_ and b.receipt->>'target'='dedicated-test'
      and (b.receipt->>'workspace_id',b.receipt->>'instance_id',b.receipt->>'revision')=
        (sample_->>'workspace_id',sample_->>'instance_id',sample_->>'binding_revision') and b.created_at<=at_)
    then raise exception 'machine_binding_invalid'; end if;
  if at_>statement_timestamp() then raise exception 'resource_observation_invalid'; end if;
  select * into prior from editorlm_private.resource_cost_samples where account_id=account_ order by sampled_at desc,id desc limit 1;
  if prior.id is distinct from (sample_->>'previous_id')::uuid or (prior.id is not null and at_<=prior.sampled_at)
    then raise exception 'resource_observation_conflict'; end if;
  for item in select value from jsonb_array_elements(sample_->'resources') loop
    if item->>'state'<>'present' then
      quotes_:=quotes_||jsonb_build_array(jsonb_build_object('role',item->>'role','status',item->>'state','quote',null));
      continue;
    end if;
    kind_:=case when item->>'role'='machine' then 'machine' else 'disk' end;
    select coalesce(jsonb_agg(to_jsonb(v) order by v.quote_id),'[]'::jsonb) into matches_
      from editorlm_private.cost_quotes q cross join lateral (
        select * from editorlm_private.cost_quote_versions v where v.quote_id=q.id and v.effective_at<=at_ order by v.revision desc limit 1
      ) v where q.kind=kind_ and q.region=item->>'region' and (v.definition->>'enabled')::boolean
        and v.definition->>'provider_sku'=item->>'provider_sku'
        and (kind_='machine' and q.resource=item->>'resource'
          or kind_='disk' and v.definition->'capacity_gib'=item->'capacity_gib');
    status_:=case jsonb_array_length(matches_) when 0 then 'missing' when 1 then 'priced' else 'ambiguous' end;
    quotes_:=quotes_||jsonb_build_array(jsonb_build_object('role',item->>'role','status',status_,
      'quote',case when status_='priced' then matches_->0 else null end));
  end loop;
  insert into editorlm_private.resource_cost_samples(id,previous_id,account_id,controller_id,sampled_at,observation,cost_evidence)
    values((sample_->>'id')::uuid,(sample_->>'previous_id')::uuid,account_,p_controller,at_,sample_,quotes_) returning * into saved;
  return editorlm_private.resource_sample_receipt(saved);
exception when invalid_text_representation then raise exception 'resource_observation_invalid';
end $$;

create function public.admin_get_editorlm_resource_samples(p_account uuid,p_before_at timestamptz default null,p_before_id uuid default null)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); result_ jsonb;
begin
  if p_account is null or (p_before_at is null)<>(p_before_id is null) or (p_before_at is not null and not isfinite(p_before_at))
    then raise exception 'resource_observation_invalid'; end if;
  select coalesce(jsonb_agg(to_jsonb(s) order by sampled_at desc,id desc),'[]'::jsonb) into result_
    from (select * from editorlm_private.resource_cost_samples where account_id=p_account
      and (p_before_at is null or (sampled_at,id)<(p_before_at,p_before_id)) order by sampled_at desc,id desc limit 101) s;
  return jsonb_build_object('account_id',p_account,'as_of',statement_timestamp(),'has_more',jsonb_array_length(result_)>100,
    'rows',case when jsonb_array_length(result_)>100 then result_-100 else result_ end);
end $$;

-- One snapshot supplies both edge samples and all price transitions. A bounded
-- response reports truncation explicitly; the reader must refuse an estimate.
create function public.admin_get_editorlm_resource_cost_period(p_account uuid,p_start timestamptz,p_end timestamptz)
returns jsonb language plpgsql security definer stable set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); samples_ jsonb; quotes_ jsonb; usage_ jsonb; measured_ text;
begin
  if p_account is null or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
    or p_end<=p_start or p_end-p_start>interval '32 days' or p_end>statement_timestamp()
    then raise exception 'resource_observation_invalid'; end if;
  with edges as (
    (select * from editorlm_private.resource_cost_samples where account_id=p_account and sampled_at<p_start
      order by sampled_at desc,id desc limit 1)
    union all
    (select * from editorlm_private.resource_cost_samples where account_id=p_account and sampled_at between p_start and p_end
      order by sampled_at,id limit 12001)
    union all
    (select * from editorlm_private.resource_cost_samples where account_id=p_account and sampled_at>p_end
      and sampled_at<=statement_timestamp() order by sampled_at,id limit 1)
  ) select coalesce(jsonb_agg(observation order by sampled_at,id),'[]'::jsonb) into samples_
      from (select * from edges order by sampled_at,id limit 12001) s;
  with versions as (
    select v.* from editorlm_private.cost_quote_versions v join editorlm_private.cost_quotes q on q.id=v.quote_id
      where q.kind in ('machine','disk') and v.effective_at<=p_end
        and (v.effective_at>p_start or v.revision=(select older.revision from editorlm_private.cost_quote_versions older
          where older.quote_id=v.quote_id and older.effective_at<=p_start order by older.revision desc limit 1))
      order by v.quote_id,v.revision limit 4097
  ) select coalesce(jsonb_agg(to_jsonb(v) order by quote_id,revision),'[]'::jsonb) into quotes_ from versions v;
  select jsonb_object_agg(k.kind,coalesce(u.units,0)::text) into usage_ from (values('embedding'),('machine'),('ocr')) k(kind)
    left join lateral (select sum(-l.delta_tokens::numeric) units from public.credit_ledger l
      where l.account_id=p_account and l.kind::text=k.kind||'_usage' and l.created_at>=p_start and l.created_at<p_end) u on true;
  select coalesce(sum(measured_microseconds::numeric),0)::text into measured_ from editorlm_private.machine_credit_hours
    where account_id=p_account and state='settled' and completed_at>=p_start and completed_at<p_end;
  return jsonb_build_object('account_id',p_account,'start',p_start,'end',p_end,'as_of',statement_timestamp(),
    'credit_units',usage_,'settled_machine_microseconds',measured_,
    'samples',samples_,'quotes',quotes_,'complete',jsonb_array_length(samples_)<=12000 and jsonb_array_length(quotes_)<=4096);
end $$;

revoke all on function editorlm_private.validate_resource_sample(jsonb),editorlm_private.guard_resource_cost_sample(),
  editorlm_private.resource_sample_receipt(editorlm_private.resource_cost_samples),editorlm_web.record_resource_cost_sample(uuid,text),
  public.admin_get_editorlm_resource_samples(uuid,timestamptz,uuid),public.admin_get_editorlm_resource_cost_period(uuid,timestamptz,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.record_resource_cost_sample(uuid,text) to editorlm_account_web;
grant execute on function public.admin_get_editorlm_resource_samples(uuid,timestamptz,uuid) to authenticated;
grant execute on function public.admin_get_editorlm_resource_cost_period(uuid,timestamptz,timestamptz) to authenticated;
