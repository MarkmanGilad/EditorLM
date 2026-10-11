-- Fresh-only: reuse the existing verified-refund review journal for standalone
-- addon payments retained for review. Immutable admission never becomes a grant.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.admit_addon_payment(uuid,uuid)') is null
    then raise exception 'addon_payment_review_requires_fresh_installation'; end if;
end $$;

create function editorlm_private.payment_requires_refund_review(p_purchase uuid) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from editorlm_private.settled_purchases p where p.id=p_purchase
    and (p.renewal_terms_review or (p.kind='addon' and p.addon_preparation_id is not null
      and p.disposition in ('account_review','subscription_review'))))
$$;
create function editorlm_private.payment_review_incident_key(p_purchase uuid) returns text
language sql stable security definer set search_path=pg_catalog as $$
  select case when p.kind='addon' then 'addon-payment-review:'||p.addon_preparation_id::text
    else 'paid-review:'||p.id::text end from editorlm_private.settled_purchases p where p.id=p_purchase
$$;
revoke all on function editorlm_private.payment_requires_refund_review(uuid),editorlm_private.payment_review_incident_key(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create or replace function editorlm_private.reopen_renewal_payment_review(p_purchase uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if exists(select 1 from editorlm_private.renewal_payment_resolutions where purchase_id=p_purchase)
    and not editorlm_private.renewal_payment_resolution_current(p_purchase) then
    update public.editorlm_incidents set resolved_at=null where operation_key=editorlm_private.payment_review_incident_key(p_purchase)
      and code in ('paid_renewal_terms_review','paid_account_closed','paid_addon_account_review','paid_addon_subscription_review') and resolved_at is not null;
  end if;
end $$;

create or replace function editorlm_private.renewal_payment_resolution_preview(p_purchase uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare payment editorlm_private.settled_purchases; coverage jsonb; proof jsonb; proofs jsonb:='[]'::jsonb;
  item record; result_ jsonb;
begin
  select * into payment from editorlm_private.settled_purchases where id=p_purchase and editorlm_private.payment_requires_refund_review(id);
  if not found then raise exception 'renewal_payment_review_missing'; end if;
  perform editorlm_private.require_payment_environment(payment.environment);
  if payment.assignment_id is not null or exists(select 1 from editorlm_private.paid_period_receipts where purchase_id=payment.id)
    or exists(select 1 from editorlm_private.paid_credit_allocations where environment=payment.environment and transaction_id=payment.transaction_id)
    then raise exception 'renewal_payment_rights_review_required'; end if;
  coverage:=editorlm_private.purchase_refund_coverage(payment.id);
  if coverage->>'disposition'<>'withdrawn_full_payment'
    or exists(select 1 from editorlm_private.refund_credit_work where purchase_id=payment.id and state<>'done')
    then raise exception 'renewal_payment_full_refund_required'; end if;
  for item in select environment,adjustment_id from editorlm_private.refund_credit_decisions where purchase_id=payment.id
    union select environment,adjustment_id from editorlm_private.refund_credit_reversals where purchase_id=payment.id
    order by environment,adjustment_id loop
    proof:=editorlm_private.fresh_adjustment_proof(item.environment,item.adjustment_id,payment.id);
    proofs:=proofs||jsonb_build_array(proof-'projection');
  end loop;
  if proofs='[]'::jsonb then raise exception 'renewal_payment_full_refund_required'; end if;
  result_:=jsonb_build_object('purchase_id',payment.id,'account_id',payment.account_id,'environment',payment.environment,
    'transaction_id',payment.transaction_id,'subscription_id',payment.subscription_id,'amount_minor',payment.facts->>'amount_minor',
    'refund_minor',coverage->>'refunded_minor','facts_sha256',payment.facts_sha256,
    'refund_basis',editorlm_private.refund_basis(payment.id),'proofs',proofs);
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create or replace function public.admin_get_editorlm_renewal_payment_queue(p_environment text,p_offset integer default 0,p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare total_ integer; rows_ jsonb;
begin
  perform editorlm_private.require_admin();
  perform editorlm_private.require_payment_environment(p_environment);
  if p_offset is null or p_offset not between 0 and 1000000 or p_limit is null or p_limit not between 1 and 100
    then raise exception 'renewal_payment_review_invalid'; end if;
  select count(*) into total_ from editorlm_private.settled_purchases p where p.environment=p_environment and editorlm_private.payment_requires_refund_review(p.id)
    and not editorlm_private.renewal_payment_resolution_current(p.id);
  select coalesce(jsonb_agg(x.value order by x.id),'[]'::jsonb) into rows_ from (
    select p.id,jsonb_build_object('purchase_id',p.id,'account_id',p.account_id,'transaction_id',p.transaction_id,
      'environment',p.environment,'amount_minor',p.facts->>'amount_minor','recorded_at',p.recorded_at,
      'refund_minor',c->>'refunded_minor','coverage',c->>'disposition') value
    from editorlm_private.settled_purchases p
    cross join lateral editorlm_private.purchase_refund_coverage(p.id) c
    where p.environment=p_environment and editorlm_private.payment_requires_refund_review(p.id) and not editorlm_private.renewal_payment_resolution_current(p.id)
    order by p.id offset p_offset limit p_limit
  ) x;
  return jsonb_build_object('total',total_,'items',rows_);
end $$;

create or replace function public.admin_resolve_editorlm_renewal_payment(p_purchase uuid,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior text; owner_ uuid;
  action_ text:=editorlm_private.billing_action('resolve_renewal_payment',jsonb_build_array(p_purchase,p_preview_sha256));
  preview_ jsonb; result_ jsonb; at_ timestamptz;
begin
  prior:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action_,p_reason);
  if prior is not null then return prior::jsonb; end if;
  if p_purchase is null or (p_preview_sha256 ~ '^[a-f0-9]{64}$') is not true then raise exception 'renewal_payment_review_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  select account_id into owner_ from editorlm_private.settled_purchases where id=p_purchase and editorlm_private.payment_requires_refund_review(id);
  if not found then raise exception 'renewal_payment_review_missing'; end if;
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  preview_:=editorlm_private.renewal_payment_resolution_preview(p_purchase);
  if preview_->>'preview_sha256' is distinct from p_preview_sha256 then raise exception 'renewal_payment_review_stale'; end if;
  insert into editorlm_private.renewal_payment_resolutions(action_id,purchase_id,actor_id,reason,preview)
    values(p_action_id,p_purchase,actor,btrim(p_reason),preview_) returning recorded_at into at_;
  update public.editorlm_incidents set resolved_at=at_ where operation_key=editorlm_private.payment_review_incident_key(p_purchase)
    and code in ('paid_renewal_terms_review','paid_account_closed','paid_addon_account_review','paid_addon_subscription_review') and resolved_at is null;
  result_:=jsonb_build_object('action_id',p_action_id,'purchase_id',p_purchase,'preview_sha256',p_preview_sha256,
    'state','recorded','recorded_at',at_);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action_,p_reason,result_);
end $$;
