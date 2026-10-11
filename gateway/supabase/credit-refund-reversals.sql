-- Fresh-only refund counter-adjustments; no provider write or access release.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'refund_reversals_require_fresh_installation'; end if;
end $$;

create function editorlm_private.refund_reversal_preview(p_environment text,p_original text,p_reversal text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare decision editorlm_private.refund_credit_decisions; purchase editorlm_private.settled_purchases;
  original_ editorlm_private.payment_adjustment_observations; current_ editorlm_private.payment_adjustment_observations;
  reverse_ editorlm_private.payment_adjustment_observations; amount_ bigint; remaining_ bigint; net_ bigint; allocations_ jsonb; result_ jsonb;
begin
  if (p_environment in ('sandbox','live') and p_original ~ '^adj_[a-z0-9]{26}$' and p_reversal ~ '^adj_[a-z0-9]{26}$') is not true
    then raise exception 'refund_review_invalid'; end if;
  select * into decision from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_original;
  if not found then raise exception 'refund_original_decision_required'; end if;
  select * into purchase from editorlm_private.settled_purchases where id=decision.purchase_id;
  original_:=editorlm_private.refund_original_observation(decision.action_id);
  select * into current_ from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_original order by provider_updated_at desc limit 1;
  select * into reverse_ from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_reversal order by provider_updated_at desc limit 1;
  if not found or reverse_.purchase_id<>decision.purchase_id then raise exception 'refund_reversal_evidence_required'; end if;
  if exists(select 1 from editorlm_private.refund_credit_reversals where environment=p_environment and adjustment_id=p_reversal)
    then raise exception 'refund_reversal_already_recorded'; end if;
  if exists(select 1 from public.editorlm_incidents where operation_key in
      ('payment-adjustment:'||p_environment||':'||p_original,'payment-adjustment:'||p_environment||':'||p_reversal)
      and code='payment_adjustment_observation_conflict' and resolved_at is null)
    then raise exception 'refund_evidence_conflict'; end if;
  if p_original=p_reversal then
    if reverse_.projection->>'status'<>'reversed'
      or reverse_.projection-array['status','updated_at']<>original_.projection-array['status','updated_at']
      then raise exception 'refund_reversal_evidence_required'; end if;
    amount_:=editorlm_private.refund_effective_minor(decision.action_id);
  else
    if original_.projection->>'action'<>'chargeback' or reverse_.projection->>'action'<>'chargeback_reverse'
      or reverse_.projection->>'status'<>'approved'
      or current_.projection-'updated_at'<>original_.projection-'updated_at'
      or (reverse_.projection->>'created_at')::timestamptz<(original_.projection->>'created_at')::timestamptz
      then raise exception 'refund_reversal_evidence_required'; end if;
    select coalesce(sum((item->>'total_minor')::bigint),0) into amount_
      from jsonb_array_elements(reverse_.projection->'items') item where item->>'line_id'=purchase.line_id;
  end if;
  remaining_:=editorlm_private.refund_effective_minor(decision.action_id);
  if amount_<0 or amount_>remaining_ or (amount_=0 and not purchase.facts ? 'invoice_reference')
    then raise exception 'refund_reversal_amount_invalid'; end if;
  select coalesce(sum(editorlm_private.refund_effective_minor(action_id)) filter(where choice='cancel_unused'),0)
    into net_ from editorlm_private.refund_credit_decisions where purchase_id=purchase.id;
  net_:=net_-case when decision.choice='cancel_unused' then amount_ else 0 end;
  select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'expires_at',a.expires_at,
      'credit_units',a.credit_units::text,'used_units',a.used_units::text,'reserved_units',a.reserved_units::text,
      'cancelled_units',a.cancelled_units::text,
      'refunded_units',coalesce((select sum(e.cancelled_units-e.restored_units-e.forfeited_units)
        from editorlm_private.refund_credit_effects e where e.allocation_id=a.id),0)::text,
      'target_units',floor(a.credit_units::numeric*net_/decision.denominator_minor)::bigint::text) order by a.id),'[]'::jsonb)
    into allocations_ from editorlm_private.paid_credit_allocations a where a.account_id=purchase.account_id
      and a.environment=purchase.environment and a.transaction_id=purchase.transaction_id and a.line_id=purchase.line_id;
  result_:=jsonb_build_object('environment',p_environment,'original_adjustment',p_original,'reversal_adjustment',p_reversal,
    'original_action',decision.action_id,'purchase_id',purchase.id,'account_id',purchase.account_id,
    'original_sha256',current_.projection_sha256,'reversal_sha256',reverse_.projection_sha256,
    'reversal_minor',amount_::text,'remaining_minor',remaining_::text,'denominator_minor',decision.denominator_minor::text,
    'cumulative_cancel_minor',net_::text,'allocations',allocations_,
    'account_status',(select status from public.editorlm_accounts where id=purchase.account_id));
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

create function public.admin_preview_editorlm_refund_reversal(p_environment text,p_original text,p_reversal text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
begin
  perform editorlm_private.require_admin();
  return editorlm_private.refund_reversal_preview(p_environment,p_original,p_reversal);
end $$;

create function public.admin_reverse_editorlm_refund(p_environment text,p_original text,p_reversal text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); prior_ text; preview_ jsonb;
  action_ text:=editorlm_private.billing_action('refund_reversal',jsonb_build_array(p_environment,p_original,p_reversal,p_preview_sha256));
  observation editorlm_private.payment_adjustment_observations; purchase_ uuid; applied_ jsonb; restored_ bigint; forfeited_ bigint; result_ jsonb;
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  if prior_ is not null then return prior_::jsonb; end if;
  perform editorlm_private.require_payment_environment(p_environment);
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||least(p_original,p_reversal)));
  perform pg_advisory_xact_lock(hashtext('editorlm:adjustment:'||p_environment||':'||greatest(p_original,p_reversal)));
  select purchase_id into purchase_ from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_original;
  if not found then raise exception 'refund_original_decision_required'; end if;
  perform 1 from public.editorlm_accounts where id=(select account_id from editorlm_private.settled_purchases where id=purchase_) for update;
  preview_:=editorlm_private.refund_reversal_preview(p_environment,p_original,p_reversal);
  if p_preview_sha256 is distinct from preview_->>'preview_sha256' then raise exception 'refund_preview_changed'; end if;
  select * into observation from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_reversal order by provider_updated_at desc limit 1;
  insert into editorlm_private.refund_credit_reversals(action_id,original_action,environment,adjustment_id,observed_at,
    observation_sha256,purchase_id,reversal_minor,actor_id,reason,preview_sha256)
    values(p_action_id,(preview_->>'original_action')::uuid,p_environment,p_reversal,observation.provider_updated_at,
      observation.projection_sha256,purchase_,(preview_->>'reversal_minor')::bigint,actor_,btrim(p_reason),p_preview_sha256);
  insert into editorlm_private.refund_credit_work(purchase_id,state) values(purchase_,'queued')
    on conflict(purchase_id) do update set state='queued',requested_at=clock_timestamp();
  applied_:=editorlm_private.apply_purchase_refunds(purchase_);
  select coalesce(sum(restored_units),0),coalesce(sum(forfeited_units),0) into restored_,forfeited_
    from editorlm_private.refund_credit_effects where purchase_id=purchase_ and basis_sha256=editorlm_private.refund_basis(purchase_);
  result_:=jsonb_build_object('action_id',p_action_id,'environment',p_environment,'original_adjustment',p_original,
    'reversal_adjustment',p_reversal,'purchase_id',purchase_,'preview_sha256',p_preview_sha256,
    'result',applied_||jsonb_build_object('restored_units',restored_::text,'forfeited_units',forfeited_::text));
  return editorlm_private.billing_admin_finish(p_action_id,actor_,null,action_,p_reason,result_);
end $$;

create function public.admin_get_editorlm_refund_reversal_operation(p_environment text,p_original text,p_reversal text,p_preview_sha256 text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_ uuid:=editorlm_private.require_admin(); prior_ text;
  action_ text:=editorlm_private.billing_action('refund_reversal',jsonb_build_array(p_environment,p_original,p_reversal,p_preview_sha256));
begin
  prior_:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor_,null,action_,p_reason);
  return case when prior_ is null then jsonb_build_object('state','not_confirmed')
    else jsonb_build_object('state','committed','result',prior_::jsonb) end;
end $$;

revoke all on function editorlm_private.refund_reversal_preview(text,text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
revoke all on function public.admin_preview_editorlm_refund_reversal(text,text,text),
  public.admin_reverse_editorlm_refund(text,text,text,text,uuid,text),public.admin_get_editorlm_refund_reversal_operation(text,text,text,text,uuid,text)
  from public,anon,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.admin_preview_editorlm_refund_reversal(text,text,text),
  public.admin_reverse_editorlm_refund(text,text,text,text,uuid,text),public.admin_get_editorlm_refund_reversal_operation(text,text,text,text,uuid,text) to authenticated;
