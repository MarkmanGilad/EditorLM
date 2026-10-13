-- OCR accounting functions over the existing shared balance/request journal.
-- No table/enum alteration, balance conversion, historical backfill or migration.
-- Historical internal ledger kind remains embedding_usage; reason/model expose
-- the actual OCR operation. Customer price: 50 tokens per delivered OCR page.

create function public.get_ocr_token_status() returns jsonb
language plpgsql security definer set search_path='' as $$
declare e public.embedding_entitlements%rowtype;
begin
  if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception 'unauthenticated'; end if;
  perform editorlm_private.active_account(auth.uid());
  perform editorlm_private.expire_free_allocations(auth.uid());
  select * into strict e from public.embedding_entitlements where account_id=auth.uid();
  return jsonb_build_object('allowed',editorlm_private.plan_access_allowed(auth.uid()),
    'remainingTokens',greatest(0,e.allowance_tokens-e.used_tokens-e.reserved_tokens),
    'tokensPerPage',50,'priceVersion','ocr-tokens-50-2026-10-11');
end;
$$;

create function public.ocr_token_request(p_account_id uuid,p_request_id uuid,p_action text,p_pages integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.embedding_requests%rowtype; result jsonb; amount integer; digest text;
begin
  perform editorlm_private.require_worker();
  if p_account_id is null or p_request_id is null or p_action is null
    or p_action not in ('reserve','dispatch','capture','release')
    or (p_action in ('reserve','capture') and (p_pages is null or p_pages not between 1 and 16))
    or (p_action in ('dispatch','release') and p_pages is not null) then raise exception 'invalid_ocr_request'; end if;
  -- Keep the same lock order as embedding and account lifecycle actions.
  perform 1 from public.embedding_service_config where singleton for update;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  select * into r from public.embedding_requests where account_id=p_account_id and request_id=p_request_id for update;
  if found and (r.model<>'azure-document-intelligence-prebuilt-read' or r.reservation_policy<>'ocr-pages-50-v1')
    then raise exception 'ocr_request_conflict'; end if;
  if p_action='reserve' then
    amount:=p_pages*50;
    digest:=encode(sha256(convert_to(jsonb_build_array('ocr-tokens-50-2026-10-11',p_account_id,p_request_id,p_pages)::text,'UTF8')),'hex');
    result:=public.reserve_embedding_request(p_account_id,p_request_id,amount,p_pages,digest,null,'ocr-v1');
    if result ? 'error' then return result; end if;
    if (result->>'should_execute')::boolean then
      -- Provider estimate is the previously reviewed North Europe S0 snapshot:
      -- $1.50/1,000 pages = 1,500 microUSD/page. It is NOT the customer tariff.
      update public.embedding_requests set model='azure-document-intelligence-prebuilt-read',
        pricing_version='ocr-tokens-50-2026-10-11',reservation_policy='ocr-pages-50-v1',
        input_microusd_per_million_tokens=30000000
        where account_id=p_account_id and request_id=p_request_id;
    end if;
    return result;
  end if;
  if r.account_id is null then
    if p_action='release' then return jsonb_build_object('released',true); end if;
    raise exception 'ocr_request_not_found';
  end if;
  if p_action='dispatch' then
    perform editorlm_private.active_account(p_account_id);
    if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error','entitlement_required'); end if;
    if r.state='dispatched' then return jsonb_build_object('dispatched',true); end if;
    return jsonb_build_object('dispatched',public.begin_embedding_dispatch(p_account_id,p_request_id,r.attempt_id));
  end if;
  if p_action='capture' then
    amount:=p_pages*50;
    if r.reserved_tokens<>amount or r.chunk_count<>p_pages then raise exception 'ocr_request_conflict'; end if;
    if r.state='completed' then return jsonb_build_object('chargedTokens',r.customer_charged_tokens); end if;
    if r.state not in ('dispatched','reconciliation_pending') then raise exception 'ocr_not_dispatched'; end if;
    update public.embedding_entitlements set reserved_tokens=reserved_tokens-r.reserved_tokens,updated_at=now() where account_id=p_account_id;
    perform editorlm_private.post_credit(p_account_id,'embedding_usage',-amount::bigint,
      'ocr-usage:'||p_account_id::text||':'||p_request_id::text,
      'OCR: '||p_pages::text||' pages at 50 tokens per page');
    update public.embedding_requests set state='completed',actual_tokens=amount,usage_basis='measured',
      customer_charged_tokens=amount,provider_cost_microusd=p_pages::numeric*1500,cost_basis='estimated',
      failure_code=null,completed_at=now() where account_id=p_account_id and request_id=p_request_id;
    perform editorlm_private.enforce_editorlm_spend_limits(0,p_account_id,p_request_id);
    return jsonb_build_object('chargedTokens',amount);
  end if;
  -- Called only on a definite failed/pre-submit outcome; unknown submissions
  -- retain their hold and job ID for reconciliation, never an automatic retry.
  if r.state in ('released','completed') then return jsonb_build_object('released',r.state='released'); end if;
  if r.state not in ('reserved','dispatched','reconciliation_pending') then raise exception 'ocr_release_conflict'; end if;
  update public.embedding_entitlements set reserved_tokens=reserved_tokens-r.reserved_tokens,updated_at=now() where account_id=p_account_id;
  update public.embedding_requests set state='released',customer_charged_tokens=0,
    provider_cost_microusd=case when r.dispatched_at is null then 0 else r.chunk_count::numeric*1500 end,
    cost_basis='estimated',failure_code='ocr_failed_no_customer_charge',completed_at=now()
    where account_id=p_account_id and request_id=p_request_id;
  return jsonb_build_object('released',true);
end;
$$;

revoke all on function public.get_ocr_token_status(),public.ocr_token_request(uuid,uuid,text,integer)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_ocr_token_status() to authenticated;
grant execute on function public.ocr_token_request(uuid,uuid,text,integer) to service_role;
