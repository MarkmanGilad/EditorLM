-- Fresh-only, audited release after source-bound money and rights disposition.
-- This never activates an account or fabricates a provider cancellation.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'dispute_resolution_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.payment_dispute_resolutions (
  action_id uuid primary key,
  environment text not null check(environment in ('sandbox','live')),
  original_adjustment text not null,
  account_id uuid not null references public.editorlm_accounts(id),
  actor_id uuid not null,
  reason text not null check(length(btrim(reason)) between 1 and 300),
  preview jsonb not null,
  recorded_at timestamptz not null default clock_timestamp()
);
create trigger payment_dispute_resolution_immutable before update or delete
  on editorlm_private.payment_dispute_resolutions for each statement
  execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.payment_dispute_resolutions
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Administrator-selected warning/reversal pair. Warnings never create a
-- refund decision, debit, or credit restoration. Do not guess a pair by date.
create function editorlm_private.warning_resolution_purchase(p_environment text,p_original text,p_reversal text) returns uuid
language plpgsql stable security definer set search_path=pg_catalog as $$
declare original_ editorlm_private.payment_adjustment_observations;
  reversal_ editorlm_private.payment_adjustment_observations; items_ jsonb; reverse_items_ jsonb;
begin
  select * into original_ from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_original order by provider_updated_at desc limit 1;
  if not found or original_.projection->>'action'<>'chargeback_warning'
    then raise exception 'dispute_reversal_required'; end if;
  select * into reversal_ from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_reversal order by provider_updated_at desc limit 1;
  if not found or reversal_.purchase_id<>original_.purchase_id
    then raise exception 'dispute_reversal_required'; end if;
  if exists(select 1 from public.editorlm_incidents where operation_key in
    ('payment-adjustment:'||p_environment||':'||p_original,'payment-adjustment:'||p_environment||':'||p_reversal)
    and code='payment_adjustment_observation_conflict' and resolved_at is null)
    then raise exception 'dispute_reversal_required'; end if;
  if exists(select 1 from editorlm_private.payment_dispute_resolutions
    where environment=p_environment and preview->>'reversal_adjustment'=p_reversal and original_adjustment<>p_original)
    then raise exception 'dispute_reversal_required'; end if;
  if p_original=p_reversal then
    -- A first observation may already be reversed when delivery was delayed.
    -- It releases a warning only, so no historic monetary decision is needed.
    if original_.projection->>'status'<>'reversed' or exists(
      select 1 from editorlm_private.effective_adjustment_observations o
        where o.environment=p_environment and o.adjustment_id=p_original and o.projection->>'status'='approved'
          and o.provider_updated_at<original_.provider_updated_at
          and o.projection-array['status','updated_at']<>original_.projection-array['status','updated_at'])
      then raise exception 'dispute_reversal_required'; end if;
  else
    if original_.projection->>'status' not in ('approved','reversed') or reversal_.projection->>'status'<>'approved'
      or reversal_.projection->>'action'<>'chargeback_warning_reverse'
      or (reversal_.projection->>'created_at')::timestamptz<(original_.projection->>'created_at')::timestamptz
      or original_.projection-array['id','action','status','created_at','updated_at','items']
        <>reversal_.projection-array['id','action','status','created_at','updated_at','items']
      then raise exception 'dispute_reversal_required'; end if;
    select jsonb_agg(i-'id' order by (i-'id')::text) into items_ from jsonb_array_elements(original_.projection->'items') i;
    select jsonb_agg(i-'id' order by (i-'id')::text) into reverse_items_ from jsonb_array_elements(reversal_.projection->'items') i;
    if items_ is distinct from reverse_items_ then raise exception 'dispute_reversal_required'; end if;
  end if;
  return original_.purchase_id;
end $$;

create function editorlm_private.dispute_resolution_preview(p_environment text,p_original text,p_reversal text default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare decision editorlm_private.refund_credit_decisions; purchase editorlm_private.settled_purchases;
  holds_ jsonb; result_ jsonb; basis_ text; coverage_ jsonb;
begin
  if (p_environment in ('sandbox','live') and p_original ~ '^adj_[a-z0-9]{26}$'
    and (p_reversal is null or p_reversal ~ '^adj_[a-z0-9]{26}$')) is not true
    then raise exception 'dispute_resolution_invalid'; end if;
  select * into decision from editorlm_private.refund_credit_decisions
    where environment=p_environment and adjustment_id=p_original and source='provider_chargeback';
  if p_reversal is null then
    if not found then raise exception 'dispute_reversal_required'; end if;
    select * into purchase from editorlm_private.settled_purchases where id=decision.purchase_id;
  else
    select * into purchase from editorlm_private.settled_purchases
      where id=editorlm_private.warning_resolution_purchase(p_environment,p_original,p_reversal);
  end if;
  coverage_:=editorlm_private.purchase_refund_coverage(purchase.id);
  if coverage_->>'disposition'='review_required'
    then raise exception 'dispute_reversal_required'; end if;
  if exists(select 1 from (
      select distinct on (adjustment_id) * from editorlm_private.effective_adjustment_observations
        where purchase_id=purchase.id order by adjustment_id,provider_updated_at desc
    ) o where o.projection->>'action' in ('refund','chargeback') and o.projection->>'status'='approved'
      and not exists(select 1 from editorlm_private.refund_credit_decisions d
        where d.environment=o.environment and d.adjustment_id=o.adjustment_id))
    then raise exception 'dispute_financial_review_pending'; end if;
  basis_:=editorlm_private.refund_basis(purchase.id);
  if exists(select 1 from editorlm_private.refund_credit_decisions where purchase_id=purchase.id) and (
    not exists(select 1 from editorlm_private.refund_credit_work where purchase_id=purchase.id and state='done')
    or exists(select 1 from editorlm_private.paid_credit_allocations a
      where a.environment=purchase.environment and a.transaction_id=purchase.transaction_id and a.line_id=purchase.line_id
        and (a.reserved_units>0 or not exists(select 1 from editorlm_private.refund_credit_effects e
          where e.allocation_id=a.id and e.basis_sha256=basis_))))
    then raise exception 'dispute_financial_review_pending'; end if;
  if exists(select 1 from editorlm_private.subscription_upgrade_preparations u
    where u.account_id=purchase.account_id and u.environment=p_environment and u.subscription_id=purchase.subscription_id
      and (u.state in ('dispatching','uncertain','observed') or u.state in ('waiting','quoted','accepted') and u.expires_at>clock_timestamp()))
    then raise exception 'dispute_financial_review_pending'; end if;
  -- Release exactly this verified chain; other warnings/disputes keep their
  -- own holds and prevent the separate administrator reactivation.
  select coalesce(jsonb_agg(jsonb_build_object('adjustment_id',h.adjustment_id,
      'observed_at',h.observed_at,'observation_sha256',h.projection_sha256) order by h.adjustment_id),'[]'::jsonb)
    into holds_ from editorlm_private.payment_dispute_holds h
    where h.environment=p_environment and h.purchase_id=purchase.id and h.resolved_at is null
      and (h.adjustment_id=p_original or h.adjustment_id=p_reversal or exists(select 1 from editorlm_private.refund_credit_reversals r
        where r.original_action=decision.action_id and r.environment=h.environment and r.adjustment_id=h.adjustment_id));
  if jsonb_array_length(holds_)=0 then raise exception 'dispute_resolution_not_needed'; end if;
  result_:=jsonb_build_object('environment',p_environment,'original_adjustment',p_original,'reversal_adjustment',p_reversal,
    'purchase_id',purchase.id,'account_id',purchase.account_id,
    'account_status',(select status from public.editorlm_accounts where id=purchase.account_id),
    'refund_basis',basis_,'holds',holds_,'entitlement_disposition',coverage_->>'disposition',
    'refunded_minor',coverage_->>'refunded_minor','denominator_minor',coverage_->>'denominator_minor');
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create function public.admin_preview_editorlm_dispute_resolution(p_environment text,p_original text,p_reversal text default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.dispute_resolution_preview(p_environment,p_original,p_reversal);
end $$;

create function public.admin_resolve_editorlm_dispute(p_environment text,p_original text,p_preview_sha256 text,p_action_id uuid,p_reason text,p_reversal text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior_ text; preview_ jsonb; result_ jsonb;
  action_ text:=editorlm_private.billing_action('dispute_resolution',jsonb_build_array(p_environment,p_original,p_preview_sha256,p_reversal));
  owner_ uuid; unresolved_ integer;
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if prior_ is not null then return prior_::jsonb; end if;
  perform editorlm_private.require_payment_environment(p_environment);
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||least(p_original,p_reversal)));
  if p_reversal is not null then
    perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||greatest(p_original,p_reversal)));
  end if;
  select p.account_id into owner_ from editorlm_private.effective_adjustment_observations o
    join editorlm_private.settled_purchases p on p.id=o.purchase_id
    where o.environment=p_environment and o.adjustment_id=p_original order by o.provider_updated_at desc limit 1;
  if not found then raise exception 'dispute_reversal_required'; end if;
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  preview_:=editorlm_private.dispute_resolution_preview(p_environment,p_original,p_reversal);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'dispute_preview_changed'; end if;
  insert into editorlm_private.payment_dispute_resolutions(action_id,environment,original_adjustment,account_id,actor_id,reason,preview)
    values(p_action_id,p_environment,p_original,owner_,actor_,btrim(p_reason),preview_);
  update editorlm_private.payment_dispute_holds h set resolved_at=clock_timestamp()
    where h.environment=p_environment and h.account_id=owner_ and h.resolved_at is null
      and exists(select 1 from jsonb_array_elements(preview_->'holds') e where e->>'adjustment_id'=h.adjustment_id
        and (e->>'observed_at')::timestamptz=h.observed_at and e->>'observation_sha256'=h.projection_sha256);
  update public.editorlm_incidents i set resolved_at=clock_timestamp()
    where i.account_id=owner_ and i.code='payment_dispute_review_required' and i.resolved_at is null
      and exists(select 1 from jsonb_array_elements(preview_->'holds') e
        where i.operation_key='payment-dispute:'||p_environment||':'||(e->>'adjustment_id'));
  select count(*) into unresolved_ from editorlm_private.payment_dispute_holds where account_id=owner_ and resolved_at is null;
  result_:=jsonb_build_object('action_id',p_action_id,'environment',p_environment,'original_adjustment',p_original,'reversal_adjustment',p_reversal,
    'account_id',owner_,'preview_sha256',p_preview_sha256,'released_holds',jsonb_array_length(preview_->'holds'),
    'remaining_holds',unresolved_,'account_status',preview_->>'account_status');
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_dispute_resolution_operation(p_environment text,p_original text,p_preview_sha256 text,p_action_id uuid,p_reason text,p_reversal text default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); prior_ text;
  action_ text:=editorlm_private.billing_action('dispute_resolution',jsonb_build_array(p_environment,p_original,p_preview_sha256,p_reversal));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when prior_ is null then jsonb_build_object('state','not_confirmed')
    else jsonb_build_object('state','committed','result',prior_::jsonb) end;
end $$;
revoke all on function editorlm_private.warning_resolution_purchase(text,text,text),editorlm_private.dispute_resolution_preview(text,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_dispute_resolution(text,text,text),
  public.admin_resolve_editorlm_dispute(text,text,text,uuid,text,text),public.admin_get_editorlm_dispute_resolution_operation(text,text,text,uuid,text,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_dispute_resolution(text,text,text),
  public.admin_resolve_editorlm_dispute(text,text,text,uuid,text,text),public.admin_get_editorlm_dispute_resolution_operation(text,text,text,uuid,text,text) to authenticated;
