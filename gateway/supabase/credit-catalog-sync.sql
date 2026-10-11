-- Fresh installation only. Catalog metadata cannot grant credits or open checkout.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'catalog_sync_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.catalog_sync_operations (
  id uuid primary key,
  actor_id uuid not null references public.editorlm_accounts(id),
  price_id uuid not null,
  revision integer not null,
  target jsonb not null,
  proposal jsonb not null,
  mode text not null check(mode in ('create','link')),
  tax_category text not null check(tax_category in ('digital-goods','ebooks','implementation-services',
    'professional-services','saas','software-programming-services','standard','training-services','website-hosting')),
  state text not null check(state in ('prepared','product_dispatching','product_uncertain','product_rejected',
    'product_ready','price_dispatching','price_uncertain','price_rejected','verify_ready','confirmed')),
  product_id text check(product_id ~ '^pro_[a-z0-9]{26}$'),
  provider_price_id text check(provider_price_id ~ '^pri_[a-z0-9]{26}$'),
  dispatch_id uuid,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  created_at timestamptz not null default clock_timestamp(),
  unique(price_id,revision),
  foreign key(price_id,revision) references editorlm_private.sales_price_versions(price_id,revision),
  check(provider_price_id is null or product_id is not null),
  check(mode<>'link' or (product_id is not null and provider_price_id is not null)),
  check(state not in ('verify_ready','confirmed') or (product_id is not null and provider_price_id is not null))
);
create table editorlm_private.catalog_sync_receipts (
  operation_id uuid not null references editorlm_private.catalog_sync_operations(id),
  receipt_id uuid not null,
  action text not null,
  data jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(operation_id,receipt_id,action)
);
revoke all on editorlm_private.catalog_sync_operations,editorlm_private.catalog_sync_receipts
  from public,anon,authenticated,service_role,editorlm_account_web;
create trigger catalog_sync_receipt_immutable before update or delete on editorlm_private.catalog_sync_receipts
  for each row execute function editorlm_private.guard_sales_price_evidence();
create trigger catalog_sync_receipt_no_truncate before truncate on editorlm_private.catalog_sync_receipts
  for each statement execute function editorlm_private.guard_sales_price_evidence();

create function public.admin_prepare_editorlm_catalog_sync(p_price_id uuid,p_revision integer,p_expected_sha256 text,
  p_mode text,p_tax_category text,p_product text,p_price text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); saved text; offer jsonb; target_ jsonb;
  item editorlm_private.catalog_sync_operations; action_ text;
begin
  action_:=editorlm_private.billing_action('catalog_sync',jsonb_build_array(p_price_id,p_revision,p_expected_sha256,
    p_mode,p_tax_category,p_product,p_price));
  saved:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if saved is not null then return saved::jsonb; end if;
  if (p_price_id is not null and p_revision>0 and p_expected_sha256 ~ '^[a-f0-9]{64}$'
      and p_mode in ('create','link') and p_tax_category in ('digital-goods','ebooks','implementation-services',
        'professional-services','saas','software-programming-services','standard','training-services','website-hosting')) is not true
    or (p_mode='create' and (p_product is not null or p_price is not null))
    or (p_mode='link' and (p_product ~ '^pro_[a-z0-9]{26}$' and p_price ~ '^pri_[a-z0-9]{26}$') is not true)
    then raise exception 'catalog_sync_invalid'; end if;
  perform 1 from editorlm_private.sales_prices where id=p_price_id for update;
  offer:=editorlm_private.sales_price_snapshot(p_price_id,p_revision);
  if offer is null or offer->>'definition_sha256'<>p_expected_sha256
    or (offer->>'current_revision')::integer<>p_revision or (offer->>'provider_confirmed')::boolean
    then raise exception 'catalog_sync_offer_changed'; end if;
  perform editorlm_private.validate_sales_price(offer-array['id','revision','current_revision','published_revision',
    'enabled','is_published','credit_units','currency','tax_mode','quantity_min','quantity_max','provider_confirmed',
    'product_id','provider_price_id','definition_sha256']);
  target_:=editorlm_private.require_payment_environment(offer->>'environment');
  if exists(select 1 from editorlm_private.catalog_sync_operations where price_id=p_price_id and revision=p_revision)
    then raise exception 'catalog_sync_already_prepared'; end if;
  insert into editorlm_private.catalog_sync_operations(id,actor_id,price_id,revision,target,proposal,mode,tax_category,
    state,product_id,provider_price_id,reason)
    values(p_action_id,actor,p_price_id,p_revision,target_,offer,p_mode,p_tax_category,
      case when p_mode='create' then 'prepared' else 'verify_ready' end,p_product,p_price,p_reason) returning * into item;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,to_jsonb(item));
end $$;

create function public.admin_get_editorlm_catalog_sync(p_price_id uuid,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  select to_jsonb(o) into result from editorlm_private.catalog_sync_operations o
    where price_id=p_price_id and revision=p_revision and actor_id=actor;
  return result;
end $$;

create function editorlm_web.catalog_sync(p_target jsonb,p_actor uuid,p_operation uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare item editorlm_private.catalog_sync_operations; old editorlm_private.catalog_sync_receipts;
  receipt_ uuid; keys_ text[]; result_ jsonb; stage_ text; prefix_ text; provider_ text; current_ integer;
begin
  if p_target is distinct from editorlm_private.require_payment_environment(p_target->>'environment')
    then raise exception 'purchase_environment_mismatch'; end if;
  if not exists(select 1 from public.editorlm_admins r join public.editorlm_accounts a on a.id=r.account_id
    join auth.users u on u.id=a.auth_user_id where r.account_id=p_actor and r.enabled and a.status='active'
      and a.id=a.auth_user_id and u.email_confirmed_at is not null)
    then raise exception 'admin_required'; end if;
  select * into item from editorlm_private.catalog_sync_operations where id=p_operation and actor_id=p_actor for update;
  if not found or item.target is distinct from p_target then raise exception 'catalog_sync_missing'; end if;
  if p_action='inspect' and p_data='{}'::jsonb then return to_jsonb(item); end if;
  if p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'catalog_sync_invalid'; end if;
  select array_agg(k order by k) into keys_ from jsonb_object_keys(p_data) k;
  if jsonb_typeof(p_data->'receipt_id') is distinct from 'string' then raise exception 'catalog_sync_invalid'; end if;
  begin receipt_:=(p_data->>'receipt_id')::uuid;
  exception when invalid_text_representation then raise exception 'catalog_sync_invalid'; end;
  select * into old from editorlm_private.catalog_sync_receipts
    where operation_id=item.id and receipt_id=receipt_ and action=p_action;
  if found then
    if old.data is distinct from p_data then raise exception 'catalog_sync_receipt_conflict'; end if;
    -- A replayed begin is NEVER another permission to dispatch, including after a lost reply.
    return case when p_action in ('begin_product','begin_price') then to_jsonb(item)||jsonb_build_object('send_allowed',false)
      else old.result end;
  end if;
  if p_action in ('begin_product','begin_price') and keys_=array['receipt_id']::text[] then
    stage_:=case p_action when 'begin_product' then 'product' else 'price' end;
    if item.mode<>'create' then raise exception 'catalog_sync_state_conflict'; end if;
    if (stage_='product' and item.state not in ('prepared','product_rejected'))
      or (stage_='price' and item.state not in ('product_ready','price_rejected')) then
      return to_jsonb(item)||jsonb_build_object('send_allowed',false);
    end if;
    select revision into current_ from editorlm_private.sales_prices where id=item.price_id for share;
    if current_<>item.revision then raise exception 'catalog_sync_offer_changed'; end if;
    update editorlm_private.catalog_sync_operations set state=stage_||'_dispatching',dispatch_id=receipt_
      where id=item.id returning * into item;
    result_:=to_jsonb(item)||jsonb_build_object('send_allowed',true);
  elsif p_action in ('finish_product','finish_price')
      and keys_=array['dispatch_id','evidence_sha256','outcome','provider_id','receipt_id']::text[] then
    stage_:=case p_action when 'finish_product' then 'product' else 'price' end;
    prefix_:=case stage_ when 'product' then 'pro_' else 'pri_' end;
    provider_:=p_data->>'provider_id';
    if item.state<>stage_||'_dispatching' or (p_data->>'dispatch_id') is distinct from item.dispatch_id::text
      then raise exception 'catalog_sync_state_conflict'; end if;
    if (p_data->>'outcome' in ('created','rejected','unknown')) is not true
      or (p_data->>'outcome'='created' and (provider_ ~ ('^'||prefix_||'[a-z0-9]{26}$')) is not true)
      or (p_data->>'outcome'<>'created' and provider_ is not null)
      or (p_data->>'outcome'<>'unknown' and (p_data->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true)
      or (p_data->>'evidence_sha256' is not null and p_data->>'evidence_sha256' !~ '^[a-f0-9]{64}$')
      then raise exception 'catalog_sync_invalid'; end if;
    update editorlm_private.catalog_sync_operations set
      state=case p_data->>'outcome' when 'created' then case stage_ when 'product' then 'product_ready' else 'verify_ready' end
        when 'rejected' then stage_||'_rejected' else stage_||'_uncertain' end,
      product_id=case when stage_='product' and provider_ is not null then provider_ else product_id end,
      provider_price_id=case when stage_='price' and provider_ is not null then provider_ else provider_price_id end
      where id=item.id returning * into item;
    result_:=to_jsonb(item);
  elsif p_action='recover_product' and keys_=array['evidence_sha256','product_id','receipt_id']::text[] then
    if item.mode<>'create' or item.state not in ('product_dispatching','product_uncertain')
      then raise exception 'catalog_sync_state_conflict'; end if;
    if (p_data->>'product_id' ~ '^pro_[a-z0-9]{26}$' and p_data->>'evidence_sha256' ~ '^[a-f0-9]{64}$') is not true
      then raise exception 'catalog_sync_invalid'; end if;
    update editorlm_private.catalog_sync_operations set product_id=p_data->>'product_id',state='product_ready'
      where id=item.id returning * into item;
    result_:=to_jsonb(item);
  elsif p_action='confirm' and keys_=array['evidence_sha256','observation','receipt_id']::text[] then
    if item.state not in ('verify_ready','price_dispatching','price_uncertain')
      then raise exception 'catalog_sync_state_conflict'; end if;
    if jsonb_typeof(p_data->'observation') is distinct from 'object'
      or item.product_id is distinct from p_data#>>'{observation,product_id}'
      or (item.provider_price_id is not null and item.provider_price_id is distinct from p_data#>>'{observation,price_id}')
      or (p_data#>>'{observation,price_id}' ~ '^pri_[a-z0-9]{26}$') is not true
      then raise exception 'catalog_sync_invalid'; end if;
    perform editorlm_private.confirm_sales_price(item.price_id,item.revision,item.product_id,
      p_data#>>'{observation,price_id}',p_data->'observation',p_data->>'evidence_sha256');
    update editorlm_private.catalog_sync_operations set state='confirmed',provider_price_id=p_data#>>'{observation,price_id}'
      where id=item.id returning * into item;
    result_:=to_jsonb(item);
  else raise exception 'catalog_sync_invalid'; end if;
  insert into editorlm_private.catalog_sync_receipts(operation_id,receipt_id,action,data,result)
    values(item.id,receipt_,p_action,p_data,result_);
  return result_;
end $$;
revoke all on function public.admin_prepare_editorlm_catalog_sync(uuid,integer,text,text,text,text,text,uuid,text),
  public.admin_get_editorlm_catalog_sync(uuid,integer),editorlm_web.catalog_sync(jsonb,uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_prepare_editorlm_catalog_sync(uuid,integer,text,text,text,text,text,uuid,text),
  public.admin_get_editorlm_catalog_sync(uuid,integer) to authenticated;
grant execute on function editorlm_web.catalog_sync(jsonb,uuid,uuid,text,jsonb) to editorlm_account_web;
