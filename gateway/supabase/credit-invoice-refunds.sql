-- Fresh-only line accounting over the existing immutable payment and refund
-- journals. These helpers do not issue refunds or create credit allocations.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.subscription_addon_renewals') is null
    then raise exception 'invoice_refunds_require_fresh_installation'; end if;
end $$;

create function editorlm_private.invoice_payment_lines(p_environment text,p_transaction text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare purchase_ editorlm_private.settled_purchases; addon_ record; invoice_ jsonb; lines_ jsonb;
begin
  select * into purchase_ from editorlm_private.settled_purchases
    where environment=p_environment and transaction_id=p_transaction;
  if found then
    select projection into invoice_ from editorlm_private.subscription_renewal_invoices
      where environment=p_environment and transaction_id=p_transaction;
    if found then
      select jsonb_agg(jsonb_build_object('line_id',x->'line_id','kind',x->'kind','amount_minor',x->'amount_minor')
        order by x->>'line_id') into lines_ from jsonb_array_elements(invoice_->'items') x;
    else
      lines_:=jsonb_build_array(jsonb_build_object('line_id',purchase_.line_id,'kind',purchase_.kind,
        'amount_minor',case when purchase_.charge_kind='upgrade' then purchase_.facts->'new_cycle_amount_minor'
          else purchase_.facts->'amount_minor' end));
    end if;
    return jsonb_build_object('environment',p_environment,'transaction_id',p_transaction,'account_id',purchase_.account_id,
      'customer_id',purchase_.facts->'customer_id','subscription_id',purchase_.subscription_id,
      'currency',purchase_.facts->'currency','purchase_id',purchase_.id,'addon_preparation_id',null,'lines',lines_);
  end if;
  select p.projection,a.account_id,a.id into addon_ from editorlm_private.subscription_addon_payments p
    join editorlm_private.subscription_addon_preparations a on a.id=p.preparation_id
    where p.environment=p_environment and p.transaction_id=p_transaction;
  if not found then return null; end if;
  select jsonb_build_array(jsonb_build_object('line_id',addon_.projection->'line_id',
    'kind',a.offer->'kind','amount_minor',addon_.projection->'charge_minor')) into lines_
    from editorlm_private.subscription_addon_preparations a where a.id=addon_.id;
  return jsonb_build_object('environment',p_environment,'transaction_id',p_transaction,'account_id',addon_.account_id,
    'customer_id',addon_.projection->'customer_id','subscription_id',addon_.projection->'subscription_id',
    'currency',addon_.projection->'currency','purchase_id',null,'addon_preparation_id',addon_.id,'lines',lines_);
end $$;

create function editorlm_private.adjustment_line_amount(p_projection jsonb,p_line text)
returns bigint language sql immutable set search_path=pg_catalog as $$
  select coalesce(sum((x->>'total_minor')::bigint),0)::bigint
    from jsonb_array_elements(p_projection->'items') x where x->>'line_id'=p_line
$$;

-- Use only the proof accepted by the original decision or its latest audited
-- correction. Later provider changes cannot silently rewrite a paid position.
create function editorlm_private.refund_line_positions(p_action uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare decision_ editorlm_private.refund_credit_decisions; correction_ editorlm_private.refund_credit_corrections;
  original_ editorlm_private.payment_adjustment_observations; reversal_ editorlm_private.refund_credit_reversals;
  purchase_ editorlm_private.settled_purchases; source_ jsonb; line_ jsonb; proof_ jsonb; reversal_proof_ jsonb;
  total_ bigint; undone_ bigint; net_ bigint; result_ jsonb:='[]'::jsonb; same_reversed_ boolean;
begin
  select * into decision_ from editorlm_private.refund_credit_decisions where action_id=p_action;
  if not found then raise exception 'refund_original_decision_required'; end if;
  select * into strict purchase_ from editorlm_private.settled_purchases where id=decision_.purchase_id;
  source_:=editorlm_private.invoice_payment_lines(purchase_.environment,purchase_.transaction_id);
  original_:=editorlm_private.refund_original_observation(p_action);
  if original_.projection is null then raise exception 'refund_approved_evidence_required'; end if;
  if exists(select 1 from jsonb_array_elements(original_.projection->'items') x
    where not exists(select 1 from jsonb_array_elements(source_->'lines') l where l->>'line_id'=x->>'line_id'))
    then raise exception 'payment_adjustment_owner_mismatch'; end if;
  select * into correction_ from editorlm_private.refund_credit_corrections
    where original_action=p_action order by recorded_at desc,action_id desc limit 1;
  for line_ in select value from jsonb_array_elements(source_->'lines') loop
    total_:=editorlm_private.adjustment_line_amount(original_.projection,line_->>'line_id');
    undone_:=0;same_reversed_:=false;
    for reversal_ in select * from editorlm_private.refund_credit_reversals where original_action=p_action loop
      if correction_.action_id is not null and reversal_.action_id=any(correction_.reversal_actions) then
        -- A same-ID reversal is represented by the corrected root status.
        if reversal_.adjustment_id=decision_.adjustment_id then continue; end if;
        select value into proof_ from jsonb_array_elements(correction_.preview->'evidence')
          where value->>'adjustment_id'=reversal_.adjustment_id;
        select projection into reversal_proof_ from editorlm_private.adjustment_observation_versions
          where (environment,adjustment_id,provider_updated_at,projection_sha256)=
            (decision_.environment,reversal_.adjustment_id,(proof_->>'provider_updated_at')::timestamptz,proof_->>'projection_sha256');
      else
        select projection into reversal_proof_ from editorlm_private.adjustment_observation_versions
          where (environment,adjustment_id,provider_updated_at,projection_sha256)=
            (reversal_.environment,reversal_.adjustment_id,reversal_.observed_at,reversal_.observation_sha256);
      end if;
      if reversal_proof_ is null then raise exception 'refund_reversal_evidence_required'; end if;
      if exists(select 1 from jsonb_array_elements(reversal_proof_->'items') x
        where not exists(select 1 from jsonb_array_elements(source_->'lines') l where l->>'line_id'=x->>'line_id'))
        then raise exception 'payment_adjustment_owner_mismatch'; end if;
      if reversal_.adjustment_id=decision_.adjustment_id then
        if reversal_proof_->>'status'<>'reversed' then raise exception 'refund_reversal_evidence_required'; end if;
        same_reversed_:=true;
      elsif reversal_proof_->>'status'='approved' then
        undone_:=undone_+editorlm_private.adjustment_line_amount(reversal_proof_,line_->>'line_id');
      end if;
    end loop;
    if total_>(line_->>'amount_minor')::bigint or undone_>total_
      or (original_.projection->>'status'='rejected' and undone_>0) then raise exception 'refund_amount_review_required'; end if;
    net_:=case when original_.projection->>'status'='approved' and not same_reversed_ then total_-undone_ else 0 end;
    result_:=result_||jsonb_build_array(line_||jsonb_build_object('refund_minor',net_::text));
  end loop;
  return result_;
end $$;

create function editorlm_private.invoice_refund_coverage(p_environment text,p_transaction text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare source_ jsonb; decision_ editorlm_private.refund_credit_decisions; line_ jsonb; position_ jsonb;
  totals_ jsonb:='{}'::jsonb; result_ jsonb:='[]'::jsonb; review_ boolean:=false; refunded_ bigint; disposition_ text;
begin
  source_:=editorlm_private.invoice_payment_lines(p_environment,p_transaction);
  if source_ is null then raise exception 'payment_purchase_missing'; end if;
  -- Standalone addon decisions need their own owned source binding in the
  -- shared adjustment journal. Never substitute the base purchase's history.
  if source_->>'purchase_id' is null then raise exception 'addon_refund_binding_required'; end if;
  for decision_ in select * from editorlm_private.refund_credit_decisions
    where purchase_id=(source_->>'purchase_id')::uuid loop
    if not editorlm_private.refund_decision_current(decision_.environment,decision_.adjustment_id) then review_:=true; end if;
    for position_ in select value from jsonb_array_elements(editorlm_private.refund_line_positions(decision_.action_id)) loop
      totals_:=totals_||jsonb_build_object(position_->>'line_id',
        coalesce((totals_->>(position_->>'line_id'))::bigint,0)+(position_->>'refund_minor')::bigint);
    end loop;
  end loop;
  for line_ in select value from jsonb_array_elements(source_->'lines') loop
    refunded_:=coalesce((totals_->>(line_->>'line_id'))::bigint,0);
    disposition_:=case when review_ or refunded_>(line_->>'amount_minor')::bigint then 'review_required'
      when refunded_=0 then 'existing_rights_unchanged'
      when refunded_<(line_->>'amount_minor')::bigint then 'retained_partial_payment' else 'withdrawn_full_payment' end;
    result_:=result_||jsonb_build_array(line_||jsonb_build_object('refund_minor',refunded_::text,'disposition',disposition_));
  end loop;
  return result_;
end $$;
revoke all on function editorlm_private.invoice_payment_lines(text,text),editorlm_private.adjustment_line_amount(jsonb,text),
  editorlm_private.refund_line_positions(uuid),editorlm_private.invoice_refund_coverage(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.payment_adjustment_lines_match(p_environment text,p_projection jsonb) returns boolean
language plpgsql stable security definer set search_path=pg_catalog as $$
declare source_ jsonb;
begin
  source_:=editorlm_private.invoice_payment_lines(p_environment,p_projection->>'transaction_id');
  return source_ is not null and not exists(select 1 from jsonb_array_elements(p_projection->'items') x
    where not exists(select 1 from jsonb_array_elements(source_->'lines') l where l->>'line_id'=x->>'line_id'));
end $$;

-- Add the complete financial effect to the exact preview hash approved by the
-- administrator. Credit quantities still refer only to the base line.
create function editorlm_private.with_invoice_refund_preview(p_quote jsonb,p_mode text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare purchase_ editorlm_private.settled_purchases; source_ jsonb; current_ jsonb; line_ jsonb; rows_ jsonb:='[]'::jsonb;
  projection_ jsonb; root_ jsonb; proof_ jsonb; positions_ jsonb; position_ jsonb; decision_ uuid;
  previous_ bigint; next_ bigint; action_old_ bigint; action_new_ bigint; reverse_ bigint; changed_ boolean:=false;
  disposition_ text; result_ jsonb;
begin
  select * into strict purchase_ from editorlm_private.settled_purchases where id=(p_quote->>'purchase_id')::uuid;
  source_:=editorlm_private.invoice_payment_lines(purchase_.environment,purchase_.transaction_id);
  if jsonb_array_length(source_->'lines')=1 and source_->>'addon_preparation_id' is null then return p_quote; end if;
  if p_mode not in ('refund','reversal','correction') then raise exception 'refund_review_invalid'; end if;
  current_:=editorlm_private.invoice_refund_coverage(purchase_.environment,purchase_.transaction_id);
  if p_mode='refund' then
    select projection into projection_ from editorlm_private.effective_adjustment_observations
      where environment=purchase_.environment and adjustment_id=p_quote->>'adjustment_id' order by provider_updated_at desc limit 1;
  else
    decision_:=(p_quote->>'original_action')::uuid;
    if exists(select 1 from editorlm_private.refund_credit_decisions d where d.purchase_id=purchase_.id and d.action_id<>decision_
      and not editorlm_private.refund_decision_current(d.environment,d.adjustment_id)) then raise exception 'refund_evidence_conflict'; end if;
    positions_:=editorlm_private.refund_line_positions(decision_);
    if p_mode='reversal' then
      select projection into projection_ from editorlm_private.effective_adjustment_observations
        where environment=purchase_.environment and adjustment_id=p_quote->>'reversal_adjustment' order by provider_updated_at desc limit 1;
    else
      select value->'projection' into root_ from jsonb_array_elements(p_quote->'evidence')
        where value->>'adjustment_id'=p_quote->>'original_adjustment';
    end if;
  end if;
  for line_ in select value from jsonb_array_elements(current_) loop
    previous_:=(line_->>'refund_minor')::bigint;
    if p_mode='refund' then
      if line_->>'disposition'='review_required' then raise exception 'refund_evidence_conflict'; end if;
      next_:=previous_+editorlm_private.adjustment_line_amount(projection_,line_->>'line_id');
    else
      select value into position_ from jsonb_array_elements(positions_) where value->>'line_id'=line_->>'line_id';
      action_old_:=(position_->>'refund_minor')::bigint;
      if p_mode='reversal' then
        reverse_:=case when p_quote->>'original_adjustment'=p_quote->>'reversal_adjustment' then action_old_
          else editorlm_private.adjustment_line_amount(projection_,line_->>'line_id') end;
        if reverse_>action_old_ then raise exception 'refund_reversal_amount_invalid'; end if;
        next_:=previous_-reverse_;
      else
        action_new_:=editorlm_private.adjustment_line_amount(root_,line_->>'line_id');reverse_:=0;
        for proof_ in select value from jsonb_array_elements(p_quote->'evidence')
          where value->>'adjustment_id'<>p_quote->>'original_adjustment' loop
          if proof_#>>'{projection,status}'='approved' then
            reverse_:=reverse_+editorlm_private.adjustment_line_amount(proof_->'projection',line_->>'line_id');
          end if;
        end loop;
        if action_new_>(line_->>'amount_minor')::bigint or reverse_>action_new_
          or (root_->>'status'='rejected' and reverse_>0) then raise exception 'refund_amount_review_required'; end if;
        action_new_:=case when root_->>'status'='approved' then action_new_-reverse_ else 0 end;
        next_:=previous_-action_old_+action_new_;
      end if;
    end if;
    if next_<0 or next_>(line_->>'amount_minor')::bigint then raise exception 'refund_amount_review_required'; end if;
    changed_:=changed_ or previous_<>next_;
    disposition_:=case when next_=0 then 'existing_rights_unchanged'
      when next_<(line_->>'amount_minor')::bigint then 'retained_partial_payment' else 'withdrawn_full_payment' end;
    rows_:=rows_||jsonb_build_array(jsonb_build_object('line_id',line_->'line_id','kind',line_->'kind',
      'amount_minor',line_->'amount_minor','previous_refund_minor',previous_::text,'refund_minor',next_::text,'disposition',disposition_));
  end loop;
  if p_mode='reversal' and not changed_ then raise exception 'refund_reversal_amount_invalid'; end if;
  result_:=(p_quote-'preview_sha256')||jsonb_build_object('invoice_lines',rows_);
  return result_||jsonb_build_object('preview_sha256',encode(sha256(convert_to(result_::text,'UTF8')),'hex'));
end $$;

alter function editorlm_private.refund_credit_preview(text,text,text) rename to base_refund_credit_preview;
create function editorlm_private.refund_credit_preview(p_environment text,p_adjustment text,p_choice text) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select editorlm_private.with_invoice_refund_preview(editorlm_private.base_refund_credit_preview(p_environment,p_adjustment,p_choice),'refund')
$$;
alter function editorlm_private.refund_reversal_preview(text,text,text) rename to base_refund_reversal_preview;
create function editorlm_private.refund_reversal_preview(p_environment text,p_original text,p_reversal text) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select editorlm_private.with_invoice_refund_preview(editorlm_private.base_refund_reversal_preview(p_environment,p_original,p_reversal),'reversal')
$$;
alter function editorlm_private.refund_correction_preview(text,text) rename to base_refund_correction_preview;
create function editorlm_private.refund_correction_preview(p_environment text,p_original text) returns jsonb
language sql stable security definer set search_path=pg_catalog as $$
  select editorlm_private.with_invoice_refund_preview(editorlm_private.base_refund_correction_preview(p_environment,p_original),'correction')
$$;
revoke all on function editorlm_private.payment_adjustment_lines_match(text,jsonb),editorlm_private.with_invoice_refund_preview(jsonb,text),
  editorlm_private.refund_credit_preview(text,text,text),editorlm_private.refund_reversal_preview(text,text,text),
  editorlm_private.refund_correction_preview(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;


create or replace function editorlm_private.paid_addon_rights(p_owner uuid,p_at timestamptz default statement_timestamp())
returns table(preparation_id uuid,kind text,offer jsonb,paid_end timestamptz,retrying boolean)
language sql stable security definer set search_path=pg_catalog as $$
  with paid as (
    select a.id,a.account_id,a.environment,a.subscription_id,a.offer,
      (p.projection->>'paid_start')::timestamptz starts_at,(p.projection->>'paid_end')::timestamptz ends_at
    from editorlm_private.subscription_addon_preparations a
    join editorlm_private.subscription_addon_payments p on p.preparation_id=a.id
    join editorlm_private.subscription_addon_settlements r on r.preparation_id=a.id and r.disposition='settled'
    where a.account_id=p_owner
    union all
    select r.preparation_id,r.account_id,r.environment,r.subscription_id,r.offer,r.paid_start,r.paid_end
    from editorlm_private.subscription_addon_renewals r
    join editorlm_private.settled_purchases b on b.id=r.purchase_id and b.disposition='settled'
    where r.account_id=p_owner and r.disposition='settled' and exists(
      select 1 from jsonb_array_elements(editorlm_private.invoice_refund_coverage(r.environment,r.transaction_id)) c
      where c->>'line_id'=r.line_id and c->>'disposition' in ('existing_rights_unchanged','retained_partial_payment'))
  )
  select distinct on (p.id) p.id,p.offer->>'kind',p.offer,p.ends_at,
    s.state='retrying' and s.cancel_at is null and s.paid_until=p.ends_at
  from paid p join editorlm_private.payment_subscriptions s
    on (s.environment,s.subscription_id,s.account_id)=(p.environment,p.subscription_id,p.account_id)
  where editorlm_private.active_verified_account(p_owner)
    and s.state in ('active','retrying') and s.ended_at is null and (s.cancel_at is null or s.cancel_at>p_at)
    and p.starts_at<=p_at and (p.ends_at>p_at or (s.state='retrying' and s.paid_until=p.ends_at and s.cancel_at is null))
    and exists(select 1 from editorlm_private.settled_purchases b
      where b.account_id=p_owner and (b.environment,b.subscription_id)=(p.environment,p.subscription_id)
        and b.kind='base' and b.disposition='settled' and editorlm_private.assignment_access_allowed(b.assignment_id,p_at))
    and not exists(select 1 from editorlm_private.payment_dispute_holds h where h.account_id=p_owner and h.resolved_at is null)
  order by p.id,p.ends_at desc
$$;
