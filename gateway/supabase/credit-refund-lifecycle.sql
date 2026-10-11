-- Fresh-only exception for an authoritative early subscription end after all
-- affected paid coverage has been fully refunded. Never cancels at the provider.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'refund_lifecycle_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.subscription_refund_end_receipts (
  read_id uuid primary key references editorlm_private.subscription_results(read_id),
  basis jsonb not null check(jsonb_typeof(basis)='object'),
  recorded_at timestamptz not null default clock_timestamp()
);
create trigger subscription_refund_end_immutable before update or delete
  on editorlm_private.subscription_refund_end_receipts for each statement
  execute function editorlm_private.guard_payment_event();
create trigger subscription_refund_end_no_truncate before truncate
  on editorlm_private.subscription_refund_end_receipts for each statement
  execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.subscription_refund_end_receipts
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.refund_subscription_end_basis(
  p_owner uuid,p_environment text,p_subscription text,p_read_begun timestamptz,p_end timestamptz
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare subscription_ editorlm_private.payment_subscriptions; covered_ boolean; latest_ timestamptz; purchases_ jsonb;
begin
  if p_owner is null or p_read_begun is null or not isfinite(p_read_begun)
    or p_end is null or not isfinite(p_end) then return null; end if;
  select * into subscription_ from editorlm_private.payment_subscriptions
    where account_id=p_owner and environment=p_environment and subscription_id=p_subscription;
  if not found or p_end>=subscription_.paid_until then return null; end if;
  -- A source read predating the refund/reversal cannot authorize the early
  -- end. Request a fresh read rather than reinterpreting its earlier evidence.
  with affected as materialized (
    select p.*,least(p.paid_end,r.effective_at) effective_end
      from editorlm_private.settled_purchases p
      left join editorlm_private.paid_purchase_replacements r on r.old_purchase_id=p.id
      where p.account_id=p_owner and p.environment=p_environment and p.subscription_id=p_subscription and p.kind='base'
        and least(p.paid_end,r.effective_at)>p_end
  ) select bool_and(editorlm_private.purchase_refund_coverage(p.id)->>'disposition'='withdrawn_full_payment'
        and not exists(select 1 from editorlm_private.refund_credit_decisions d
          where d.purchase_id=p.id and d.recorded_at>p_read_begun)
        and not exists(select 1 from editorlm_private.refund_credit_reversals r
          where r.purchase_id=p.id and r.recorded_at>p_read_begun)),
      max(p.effective_end),jsonb_agg(jsonb_build_object('purchase_id',p.id,'refund_basis',editorlm_private.refund_basis(p.id),
        'coverage',editorlm_private.purchase_refund_coverage(p.id),'paid_start',p.paid_start,'effective_end',p.effective_end) order by p.id)
    into covered_,latest_,purchases_ from affected p;
  if covered_ is distinct from true or latest_<subscription_.paid_until then return null; end if;
  if not exists(select 1 from editorlm_private.settled_purchases p where p.account_id=p_owner
    and p.environment=p_environment and p.subscription_id=p_subscription and p.kind='base' and p.paid_at<=p_end)
    then return null; end if;
  return jsonb_build_object('account_id',p_owner,'environment',p_environment,'subscription_id',p_subscription,
    'paid_until',subscription_.paid_until,'effective_at',p_end,'purchases',purchases_);
end $$;
revoke all on function editorlm_private.refund_subscription_end_basis(uuid,text,text,timestamptz,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
