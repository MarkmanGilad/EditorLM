-- Fresh-baseline credit arithmetic and immutable usage rates. No balance conversion.
-- The token ledger is NOT reinterpreted by this module. Callers must integrate
-- these helpers only with the separately gated credit-unit accounting contract.
-- One credit = 1,000,000 integer microcredits. Money is a different unit.

create function editorlm_private.credit_units(p_credits text) returns bigint
language plpgsql immutable set search_path='' as $$
declare amount numeric;
begin
  -- Text at the boundary avoids JSON/JavaScript floating-point loss. Reject
  -- exponents, signs, whitespace, non-finite values and implicit rounding.
  if p_credits is null or length(p_credits)>30
    or p_credits !~ '^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$'
    then raise exception 'invalid_credit_amount'; end if;
  amount:=p_credits::numeric*1000000;
  if amount>9223372036854775807 then raise exception 'credit_amount_overflow'; end if;
  return amount::bigint;
end;
$$;

create function editorlm_private.credit_text(p_units bigint) returns text
language plpgsql immutable set search_path='' as $$
declare whole text; fraction text;
begin
  if p_units is null or p_units<0 then raise exception 'invalid_credit_amount'; end if;
  whole:=(p_units/1000000)::text;
  fraction:=rtrim(lpad((p_units%1000000)::text,6,'0'),'0');
  return whole||case when fraction='' then '' else '.'||fraction end;
end;
$$;

create function editorlm_private.credit_usage_delta(
  p_before bigint,p_after bigint,p_rate_units bigint,p_basis_quantity bigint
) returns bigint language plpgsql immutable set search_path='' as $$
declare before_units numeric; after_units numeric;
begin
  if p_before is null or p_after is null or p_rate_units is null or p_basis_quantity is null
    or p_before<0 or p_after<p_before or p_rate_units<=0 or p_basis_quantity<=0
    then raise exception 'invalid_credit_usage'; end if;
  -- Round cumulative usage once, upward to a microcredit. Subtract rounded
  -- totals, never round each fragment: splitting/retries cannot add a charge.
  -- Cast BEFORE multiplication to prevent bigint intermediate overflow.
  before_units:=div(p_before::numeric*p_rate_units+p_basis_quantity-1,p_basis_quantity);
  after_units:=div(p_after::numeric*p_rate_units+p_basis_quantity-1,p_basis_quantity);
  if after_units>9223372036854775807 then raise exception 'credit_amount_overflow'; end if;
  return (after_units-before_units)::bigint;
end;
$$;

create table editorlm_private.credit_rate_versions (
  kind text not null check(kind in ('embedding','machine','ocr','transcription')),
  resource text not null check(resource ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  revision integer not null check(revision>0),
  rate_units bigint not null check(rate_units>0),
  basis_quantity bigint not null check(basis_quantity>0),
  -- Embedding is measured in actual tokens; machine time in verified
  -- microseconds, allowing exact aggregation without whole-minute rounding.
  measure text not null check(measure in ('tokens','microseconds','pages','milliseconds')),
  created_at timestamptz not null default now(),
  primary key(kind,resource,revision),
  check((kind='embedding' and measure='tokens' and basis_quantity=1000000)
    or (kind='machine' and measure='microseconds' and basis_quantity=3600000000)
    or (kind='ocr' and measure='pages' and basis_quantity=1000)
    or (kind='transcription' and resource in ('azure','openai') and measure='milliseconds' and basis_quantity=60000))
);
create table editorlm_private.credit_rates (
  kind text not null,
  resource text not null,
  revision integer not null,
  enabled boolean not null,
  primary key(kind,resource),
  foreign key(kind,resource,revision)
    references editorlm_private.credit_rate_versions(kind,resource,revision)
);
revoke all on editorlm_private.credit_rate_versions,editorlm_private.credit_rates
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.guard_credit_rate_version() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'credit_rate_version_immutable'; end;
$$;
create trigger credit_rate_version_immutable before update or delete on editorlm_private.credit_rate_versions
  for each row execute function editorlm_private.guard_credit_rate_version();
create trigger credit_rate_version_no_truncate before truncate on editorlm_private.credit_rate_versions
  for each statement execute function editorlm_private.guard_credit_rate_version();

create function public.admin_put_editorlm_credit_rate(
  p_kind text,p_resource text,p_credits text,p_enabled boolean,
  p_expected_revision integer,p_action_id uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason);
  previous text; current_revision integer; units bigint; result jsonb;
  action text:=editorlm_private.billing_action('put_credit_rate',jsonb_build_array(
    p_kind,p_resource,p_credits,p_enabled,p_expected_revision));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_kind is null or p_kind not in ('embedding','machine','ocr','transcription') or p_resource is null
    or (p_kind='transcription' and p_resource not in ('openai','azure'))
    or length(p_resource)>80 or p_resource !~ '^[a-z0-9][a-z0-9._-]{0,79}$'
    or p_enabled is null or p_expected_revision is null
    or p_expected_revision<0 or p_expected_revision>=2147483647
    then raise exception 'invalid_credit_rate'; end if;
  units:=editorlm_private.credit_units(p_credits);
  if units=0 then raise exception 'invalid_credit_rate'; end if;
  select revision into current_revision from editorlm_private.credit_rates
    where kind=p_kind and resource=p_resource for update;
  if coalesce(current_revision,0)<>p_expected_revision then raise exception 'credit_rate_revision_conflict'; end if;
  insert into editorlm_private.credit_rate_versions(kind,resource,revision,rate_units,basis_quantity,measure)
    values(p_kind,p_resource,p_expected_revision+1,units,
      case p_kind when 'embedding' then 1000000 when 'ocr' then 1000 when 'transcription' then 60000 else 3600000000 end,
      case p_kind when 'embedding' then 'tokens' when 'ocr' then 'pages' when 'transcription' then 'milliseconds' else 'microseconds' end);
  insert into editorlm_private.credit_rates(kind,resource,revision,enabled)
    values(p_kind,p_resource,p_expected_revision+1,p_enabled)
    on conflict(kind,resource) do update set revision=excluded.revision,enabled=excluded.enabled;
  result:=jsonb_build_object('kind',p_kind,'resource',p_resource,'revision',p_expected_revision+1,
    'credits',editorlm_private.credit_text(units),'enabled',p_enabled,
    'per',case p_kind when 'embedding' then 'million_tokens' when 'ocr' then 'thousand_pages' when 'transcription' then 'audio_minute' else 'hour' end);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,result);
end;
$$;
revoke all on function public.admin_put_editorlm_credit_rate(text,text,text,boolean,integer,uuid,text)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_put_editorlm_credit_rate(text,text,text,boolean,integer,uuid,text) to authenticated;

create function public.admin_get_editorlm_credit_rates(p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); rows jsonb; total bigint;
begin
  if p_offset is null or p_offset not between 0 and 1000000
    or p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid_credit_rate'; end if;
  select count(*) into total from editorlm_private.credit_rates;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.kind collate "C",t.resource collate "C"),'[]'::jsonb) into rows from (
    select r.kind,r.resource,r.revision,r.enabled,editorlm_private.credit_text(v.rate_units) credits,
      case r.kind when 'embedding' then 'million_tokens' when 'ocr' then 'thousand_pages' when 'transcription' then 'audio_minute' else 'hour' end per
    from editorlm_private.credit_rates r join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    order by r.kind collate "C",r.resource collate "C" offset p_offset limit p_limit
  ) t;
  return jsonb_build_object('rows',rows,'total',total,'offset',p_offset,'limit',p_limit);
end;
$$;
revoke all on function public.admin_get_editorlm_credit_rates(integer,integer)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_credit_rates(integer,integer) to authenticated;

-- Uncertain-result recovery binds the receipt to the actor AND exact proposal;
-- knowing an operation ID alone must not confirm a different change.
create function public.admin_get_editorlm_credit_rate_operation(
  p_kind text,p_resource text,p_credits text,p_enabled boolean,
  p_expected_revision integer,p_action_id uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); saved text;
  action text:=editorlm_private.billing_action('put_credit_rate',jsonb_build_array(
    p_kind,p_resource,p_credits,p_enabled,p_expected_revision));
begin
  if p_action_id is null or p_reason is null or length(btrim(p_reason)) not between 1 and 300
    then raise exception 'invalid_admin_action'; end if;
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if saved is null then return jsonb_build_object('state','not_confirmed'); end if;
  return jsonb_build_object('state','committed','result',saved::jsonb);
end;
$$;
revoke all on function public.admin_get_editorlm_credit_rate_operation(text,text,text,boolean,integer,uuid,text)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_credit_rate_operation(text,text,text,boolean,integer,uuid,text) to authenticated;

-- Reservation creation must resolve the active rate in its own transaction,
-- retain its revision and later settle that revision even if the rate changes.
-- No externally callable quote or usage endpoint accepts untrusted counters.
create function editorlm_private.active_credit_rate(p_kind text,p_resource text) returns jsonb
language plpgsql stable set search_path='' as $$
declare result jsonb;
begin
  select jsonb_build_object('kind',v.kind,'resource',v.resource,'revision',v.revision,
    'rate_units',v.rate_units::text,'basis_quantity',v.basis_quantity::text,'measure',v.measure)
  into result from editorlm_private.credit_rates r
    join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    where r.kind=p_kind and r.resource=p_resource and r.enabled;
  if result is null then raise exception 'credit_rate_unavailable'; end if;
  return result;
end;
$$;
-- No seeded prices or trial quantities. Missing administrator configuration
-- fails closed; installing this module does not open checkout or meter usage.
revoke all on function editorlm_private.credit_units(text),
  editorlm_private.credit_text(bigint),
  editorlm_private.credit_usage_delta(bigint,bigint,bigint,bigint),
  editorlm_private.guard_credit_rate_version(),
  editorlm_private.active_credit_rate(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
