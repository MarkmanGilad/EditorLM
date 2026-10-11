-- Fresh-only configurable credit-usage warnings. This module sends no messages.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.billing_admin_begin(uuid,text)') is null
    then raise exception 'credit_warning_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.credit_warning_policy_versions (
  revision integer primary key check(revision>0),
  definition jsonb not null,
  effective_at timestamptz not null unique check(isfinite(effective_at)),
  changed_by uuid references public.editorlm_accounts(id) on delete restrict,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  check((revision=1 and changed_by is null) or (revision>1 and changed_by is not null))
);
revoke all on editorlm_private.credit_warning_policy_versions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.check_credit_warning_policy(p_value jsonb) returns void
language plpgsql immutable set search_path=pg_catalog as $$
declare fields text[]:=array['monthly_percent','remaining_minutes','inactive_minutes']; item text;
begin
  if p_value is null or jsonb_typeof(p_value)<>'object' or not p_value ?& fields
    or p_value-fields<>'{}'::jsonb then raise exception 'credit_warning_invalid'; end if;
  foreach item in array fields loop
    if jsonb_typeof(p_value->item) is distinct from 'number'
      or p_value->>item !~ '^[1-9][0-9]{0,9}$' then raise exception 'credit_warning_invalid'; end if;
    if (p_value->>item)::numeric>(case when item='monthly_percent' then 100 else 35791394 end)
      then raise exception 'credit_warning_invalid'; end if;
  end loop;
end $$;

create function editorlm_private.guard_credit_warning_policy() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'INSERT' then raise exception 'credit_warning_immutable'; end if;
  if exists(select 1 from editorlm_private.credit_warning_policy_versions where effective_at>=new.effective_at)
    then raise exception 'credit_warning_time_invalid'; end if;
  perform editorlm_private.check_credit_warning_policy(new.definition);
  return new;
end $$;
create trigger credit_warning_immutable before insert or update or delete
  on editorlm_private.credit_warning_policy_versions for each row
  execute function editorlm_private.guard_credit_warning_policy();
create trigger credit_warning_no_truncate before truncate
  on editorlm_private.credit_warning_policy_versions for each statement
  execute function editorlm_private.guard_credit_warning_policy();

-- Owner-approved opening values are data. A revision applies to observations
-- made after its effective_at; previously recorded warnings keep their version.
insert into editorlm_private.credit_warning_policy_versions values(1,
  '{"monthly_percent":80,"remaining_minutes":120,"inactive_minutes":60}',
  clock_timestamp(),null,'Owner-approved initial credit usage warning thresholds');

create function editorlm_private.credit_warning_policy_at(p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
  if p_at is null or not isfinite(p_at) or p_at>statement_timestamp()
    then raise exception 'credit_warning_time_invalid'; end if;
  select to_jsonb(p) into result from editorlm_private.credit_warning_policy_versions p
    where effective_at<=p_at order by revision desc limit 1;
  if result is null then raise exception 'credit_warning_unavailable'; end if;
  return result;
end $$;

create function public.admin_get_editorlm_credit_warning_policy() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  select jsonb_build_object('current',to_jsonb(p),'history',(
    select coalesce(jsonb_agg(to_jsonb(h) order by h.revision desc),'[]'::jsonb)
    from (select * from editorlm_private.credit_warning_policy_versions order by revision desc limit 20) h))
    into result from editorlm_private.credit_warning_policy_versions p order by revision desc limit 1;
  return result;
end $$;

create function public.admin_put_editorlm_credit_warning_policy(p_expected_revision integer,p_definition jsonb,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; current_ integer;
  action_ text:=editorlm_private.billing_action('credit_warning_policy',jsonb_build_array(p_expected_revision,p_definition)); result jsonb;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform editorlm_private.check_credit_warning_policy(p_definition);
  select max(revision) into current_ from editorlm_private.credit_warning_policy_versions;
  if p_expected_revision is null or p_expected_revision<>current_ or current_>=2147483647
    then raise exception 'credit_warning_conflict'; end if;
  insert into editorlm_private.credit_warning_policy_versions
    values(current_+1,p_definition,clock_timestamp(),actor,btrim(p_reason)) returning to_jsonb(credit_warning_policy_versions) into result;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result);
end $$;

revoke all on function editorlm_private.check_credit_warning_policy(jsonb),
  editorlm_private.guard_credit_warning_policy(),editorlm_private.credit_warning_policy_at(timestamptz),
  public.admin_get_editorlm_credit_warning_policy(),public.admin_put_editorlm_credit_warning_policy(integer,jsonb,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_get_editorlm_credit_warning_policy(),
  public.admin_put_editorlm_credit_warning_policy(integer,jsonb,uuid,text) to authenticated;

create index paid_period_receipts_warning_owner on editorlm_private.paid_period_receipts(account_id,period_end,period_start);

-- This estimates additional time purchasable at the current rate, not the
-- remaining life of a running machine. Existing holds are explicitly excluded.
create function editorlm_private.credit_machine_balance(p_owner uuid,p_at timestamptz,p_minutes integer) returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog as $$
declare plans_ integer; resource_ text; basis_ text:='plan'; binding_ editorlm_private.machine_billing_bindings;
  rate_ editorlm_private.credit_rate_versions; balance_ jsonb; available_ numeric; reserved_ numeric;
begin
  select count(*),(jsonb_agg(editorlm_private.addon_cloud_resources(p_owner,v.machine_resource,v.disk_gib))->0)->>'resource'
    into plans_,resource_ from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.account_id=p_owner and v.deployment='cloud' and editorlm_private.assignment_access_allowed(a.id,p_at);
  if plans_=0 then return jsonb_build_object('status','not_applicable'); end if;
  if plans_<>1 then return jsonb_build_object('status','unavailable'); end if;
  select * into binding_ from editorlm_private.machine_billing_bindings where account_id=p_owner;
  if found then
    if not binding_.enabled then return jsonb_build_object('status','unavailable'); end if;
    resource_:=binding_.resource;basis_:='registered';
  end if;
  select v.* into rate_ from editorlm_private.credit_rates r
    join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    where r.kind='machine' and r.resource=resource_ and r.enabled;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  balance_:=editorlm_private.free_credit_snapshot(p_owner);
  available_:=(balance_->>'available_tokens')::numeric;reserved_:=(balance_->>'reserved_tokens')::numeric;
  if available_ is null or available_<0 or reserved_ is null or reserved_<0
    then return jsonb_build_object('status','unavailable'); end if;
  return jsonb_build_object('status','estimated','basis',basis_,'resource',resource_,'rate_revision',rate_.revision,
    'hourly_units',rate_.rate_units::text,'available_units',available_::text,'reserved_units',reserved_::text,
    'threshold_reached',available_*60<rate_.rate_units::numeric*p_minutes);
end $$;
revoke all on function editorlm_private.credit_machine_balance(uuid,timestamptz,integer)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Read-only usage evidence for the authenticated owner. A held reservation is
-- not usage. Neither topups nor gifts enlarge the monthly denominator. Paid
-- period receipts already describe the monthly slice of an annual purchase.
create function public.get_current_editorlm_credit_usage_warnings() returns jsonb
language plpgsql volatile security definer set search_path=pg_catalog as $$
declare owner_ uuid:=auth.uid(); at_ timestamptz:=statement_timestamp(); policy_ jsonb; periods_ jsonb;
begin
  perform editorlm_private.active_account(owner_);
  policy_:=editorlm_private.credit_warning_policy_at(at_);
  select coalesce(jsonb_agg(jsonb_build_object(
    'source_id',a.id,'period_start',r.period_start,'period_end',r.period_end,
    'granted_units',a.credit_units::text,'used_units',a.used_units::text,
    'threshold_reached',a.used_units::numeric*100>=a.credit_units::numeric*(policy_#>>'{definition,monthly_percent}')::integer
  ) order by r.period_start,a.id),'[]'::jsonb) into periods_
    from editorlm_private.paid_period_receipts r
    join editorlm_private.settled_purchases p on p.id=r.purchase_id and p.account_id=r.account_id
    join editorlm_private.paid_credit_allocations a on a.id=r.allocation_id and a.account_id=r.account_id
    where r.account_id=owner_ and p.kind='base' and p.disposition='settled'
      and a.kind='subscription' and r.period_start<=at_ and r.period_end>at_ and a.expires_at>at_
      and editorlm_private.assignment_access_allowed(p.assignment_id,at_)
      and not exists(select 1 from editorlm_private.paid_purchase_replacements x
        where x.old_purchase_id=p.id and x.effective_at<=at_);
  return jsonb_build_object('observed_at',at_,
    'policy',jsonb_build_object('revision',policy_->'revision','effective_at',policy_->'effective_at','definition',policy_->'definition'),
    'monthly_periods',periods_,
    'machine_balance',editorlm_private.credit_machine_balance(owner_,at_,(policy_#>>'{definition,remaining_minutes}')::integer));
end $$;
revoke all on function public.get_current_editorlm_credit_usage_warnings()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.get_current_editorlm_credit_usage_warnings() to authenticated;

create function editorlm_web.machine_credit_warning_policy(p_controller uuid,p_account uuid,p_workspace uuid,p_instance uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare policy_ jsonb;
begin
  if p_controller is null or p_account is null or p_workspace is null or p_instance is null
    or not exists(select 1 from editorlm_private.machine_billing_bindings b
      where b.controller_id=p_controller and b.account_id=p_account and b.workspace_id=p_workspace
        and b.instance_id=p_instance and b.target='dedicated-test')
    then raise exception 'machine_binding_invalid'; end if;
  policy_:=editorlm_private.credit_warning_policy_at(statement_timestamp());
  return jsonb_build_object('controller_id',p_controller,'account_id',p_account,'workspace_id',p_workspace,
    'instance_id',p_instance,'observed_at',statement_timestamp(),'revision',policy_->'revision',
    'effective_at',policy_->'effective_at','definition',policy_->'definition');
end $$;
revoke all on function editorlm_web.machine_credit_warning_policy(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function editorlm_web.machine_credit_warning_policy(uuid,uuid,uuid,uuid) to editorlm_account_web;
