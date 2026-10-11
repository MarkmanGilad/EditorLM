-- Fresh isolated credits installations only. Server-side provider dispatch;
-- this grants no payment settlement, refund or ledger-writing authority.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'paddle_checkout_requires_fresh_installation'; end if;
end $$;

alter table editorlm_web.records drop constraint records_purpose_check;
alter table editorlm_web.records add constraint records_purpose_check check (purpose in (
  'email_signin','email_view','desktop_handoff','browser_flow','browser_candidate',
  'browser_session','mfa_setup','website_signin','website_trial','desktop_signin','desktop_candidate',
  'credit_closure','paddle_customer','paddle_checkout'));
alter table editorlm_web.records drop constraint records_check;
alter table editorlm_web.records add constraint records_check
  check (expires_at is not null or purpose in ('browser_session','credit_closure','paddle_customer','paddle_checkout'));

create function editorlm_web.paddle_checkout(p_target jsonb,p_owner uuid,p_id uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.purchase_intents; binding jsonb; customer text; keys text[];
begin
  binding:=editorlm_private.require_payment_environment(p_target->>'environment');
  if p_target is distinct from binding then raise exception 'purchase_environment_mismatch'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=p_owner and a.auth_user_id=p_owner and u.email_confirmed_at is not null
      and a.status<>'deleted' for update of a;
  if not found then raise exception 'request_not_allowed'; end if;
  if p_action='resolve' and p_id is null and jsonb_typeof(p_data)='object'
    and (select array_agg(key order by key) from jsonb_object_keys(p_data) key)=array['transaction_id']::text[]
    and (p_data->>'transaction_id') ~ '^txn_[a-z0-9]{26}$' then
    select id into p_id from editorlm_private.purchase_intents where account_id=p_owner
      and environment=p_target->>'environment' and transaction_id=p_data->>'transaction_id';
    if p_id is null then raise exception 'purchase_missing'; end if;
    return jsonb_build_object('id',p_id);
  end if;
  select * into item from editorlm_private.purchase_intents where id=p_id and account_id=p_owner for update;
  if not found or item.environment<>p_target->>'environment' then raise exception 'purchase_missing'; end if;
  if jsonb_typeof(p_data) is distinct from 'object' then raise exception 'purchase_invalid'; end if;
  select array_agg(key order by key) into keys from jsonb_object_keys(p_data) key;
  if p_action='inspect' and p_data='{}'::jsonb then
    select customer_id into customer from editorlm_private.payment_customers where environment=item.environment and account_id=p_owner;
    return jsonb_build_object('id',item.id,'account_id',p_owner,'environment',item.environment,'state',item.state,
      'offer',item.offer,'customer_id',customer,'dispatch_id',item.dispatch_id,'transaction_id',item.transaction_id);
  elsif p_action='bind_customer' and keys=array['customer_id','evidence_sha256']::text[] then
    if item.state<>'prepared' or item.expires_at<=clock_timestamp()
      or not (select checkout_enabled from public.embedding_service_config where singleton)
      then raise exception 'purchase_checkout_closed'; end if;
    perform editorlm_private.purchase_eligibility(p_owner,item.environment,item.price_id,item.price_revision);
    if jsonb_typeof(p_data->'customer_id')<>'string' or jsonb_typeof(p_data->'evidence_sha256')<>'string'
      then raise exception 'purchase_invalid'; end if;
    perform editorlm_private.bind_payment_customer(p_owner,item.environment,p_data->>'customer_id',p_data->>'evidence_sha256');
    return jsonb_build_object('customer_id',p_data->>'customer_id');
  elsif p_action='begin' and keys=array['dispatch_id']::text[] then
    return editorlm_private.begin_purchase_checkout(p_id,(p_data->>'dispatch_id')::uuid);
  elsif p_action='finish' and keys=array['dispatch_id','evidence_sha256','outcome','receipt_id','transaction_id']::text[] then
    return editorlm_private.finish_purchase_checkout(p_id,(p_data->>'dispatch_id')::uuid,(p_data->>'receipt_id')::uuid,
      p_data->>'outcome',p_data->>'transaction_id',p_data->>'evidence_sha256');
  end if;
  raise exception 'purchase_invalid';
end $$;
revoke all on function editorlm_web.paddle_checkout(jsonb,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.paddle_checkout(jsonb,uuid,uuid,text,jsonb) to editorlm_account_web;

-- Billing management remains available at zero balance and with checkout off.
-- Identity and customer binding come from SQL, never a posted customer ID.
create function public.get_editorlm_portal_context(p_subscription text default null,p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare owner uuid; environment_ text; target_ jsonb; customer_ text; rows_ jsonb; total_ bigint;
begin
  perform 1 from public.embedding_service_config where singleton for share;
  owner:=editorlm_private.purchase_owner();
  if p_offset is null or p_offset not between 0 and 1000000 or
    (p_subscription is not null and (p_subscription !~ '^sub_[a-z0-9]{26}$' or p_offset<>0))
    then raise exception 'payment_portal_invalid'; end if;
  select environment into environment_ from editorlm_private.payment_deployment where singleton;
  target_:=editorlm_private.require_payment_environment(environment_);
  select customer_id into customer_ from editorlm_private.payment_customers
    where environment=environment_ and account_id=owner;
  if p_subscription is not null and not exists(select 1 from editorlm_private.payment_subscriptions
    where environment=environment_ and account_id=owner and subscription_id=p_subscription and customer_id=customer_)
    then raise exception 'payment_portal_missing'; end if;
  select count(*) into total_ from editorlm_private.payment_subscriptions
    where environment=environment_ and account_id=owner and (p_subscription is null or subscription_id=p_subscription);
  select coalesce(jsonb_agg(x.item order by x.id),'[]') into rows_ from (
    select subscription_id id,jsonb_build_object('id',subscription_id,'state',state,'paid_until',paid_until,
      'cancel_at',cancel_at,'name',editorlm_private.sales_price_snapshot(base_price_id,base_revision)->>'name') item
    from editorlm_private.payment_subscriptions where environment=environment_ and account_id=owner
      and (p_subscription is null or subscription_id=p_subscription)
    order by subscription_id offset p_offset limit 25) x;
  return jsonb_build_object('target',target_,'account_id',owner,'customer_id',customer_,
    'subscriptions',rows_,'total',total_,'offset',p_offset);
end $$;
revoke all on function public.get_editorlm_portal_context(text,integer)
  from public,anon,service_role,editorlm_account_web;
grant execute on function public.get_editorlm_portal_context(text,integer) to authenticated;
