-- PROPOSED, NOT APPROVED. Do not add to the baseline list or apply to any database until
-- the owner approves the per-provider price and the consent version (transcription plan,
-- sections 5 and 12). Not exercised against PostgreSQL yet.
--
-- Transcription accounting over the existing shared balance/request journal, parallel to
-- 016_ocr_tokens.sql. One small new table keeps the cumulative charged duration per
-- recording version, so the ledger rounds the recording total once and charges only the
-- difference: splitting into pieces, retries and resumes can never add tokens.
-- Proposed rates: OpenAI 170 tokens per minute; Azure has no approved rate (refused).

create table editorlm_private.transcription_recording_usage (
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  recording_id uuid not null,
  provider text not null check (provider in ('openai','azure')),
  charged_ms bigint not null default 0 check (charged_ms >= 0),
  updated_at timestamptz not null default now(),
  primary key (account_id, recording_id, provider)
);
revoke all on table editorlm_private.transcription_recording_usage from public, anon, authenticated, service_role;

create function editorlm_private.transcription_tokens_per_minute(p_provider text) returns integer
language sql immutable set search_path='' as $$
  select case p_provider when 'openai' then 170 else null end;
$$;

create function public.get_transcription_token_status() returns jsonb
language plpgsql security definer set search_path='' as $$
declare e public.embedding_entitlements%rowtype;
begin
  if auth.role() is distinct from 'authenticated' or auth.uid() is null then raise exception 'unauthenticated'; end if;
  perform editorlm_private.active_account(auth.uid());
  perform editorlm_private.expire_free_allocations(auth.uid());
  select * into strict e from public.embedding_entitlements where account_id=auth.uid();
  return jsonb_build_object('allowed',editorlm_private.plan_access_allowed(auth.uid()),
    'remainingTokens',greatest(0,e.allowance_tokens-e.used_tokens-e.reserved_tokens),
    'tokensPerMinute',jsonb_build_object('openai',editorlm_private.transcription_tokens_per_minute('openai'),
                                         'azure',editorlm_private.transcription_tokens_per_minute('azure')),
    'priceVersion','transcription-tokens-proposed-2026-11-28');
end;
$$;

create function public.transcription_token_request(p_account_id uuid,p_request_id uuid,p_action text,
  p_recording_id uuid default null,p_provider text default null,p_duration_ms integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.embedding_requests%rowtype; result jsonb; rate integer; maximum integer;
  before_ms bigint; after_ms bigint; amount bigint; digest text; v_model text;
begin
  perform editorlm_private.require_worker();
  if p_account_id is null or p_request_id is null or p_action is null
    or p_action not in ('reserve','dispatch','capture','release')
    or (p_action in ('reserve','capture') and (p_recording_id is null or p_provider not in ('openai','azure')
        or p_duration_ms is null or p_duration_ms not between 1 and 3600000))
    or (p_action in ('dispatch','release') and (p_recording_id is not null or p_provider is not null or p_duration_ms is not null))
    then raise exception 'invalid_transcription_request'; end if;
  perform 1 from public.embedding_service_config where singleton for update;
  perform 1 from public.editorlm_accounts where id=p_account_id for update;
  perform 1 from public.embedding_entitlements where account_id=p_account_id for update;
  select * into r from public.embedding_requests where account_id=p_account_id and request_id=p_request_id for update;
  if found and r.reservation_policy not like 'transcription-ms-v1:%' then raise exception 'transcription_request_conflict'; end if;
  if p_action in ('reserve','capture') then
    rate:=editorlm_private.transcription_tokens_per_minute(p_provider);
    if rate is null then return jsonb_build_object('error','entitlement_required'); end if;
    v_model:=case p_provider when 'openai' then 'openai-gpt-transcribe' else 'azure-speech-fast-transcription' end;
    -- ceil(a+d)-ceil(a) <= ceil(d): the per-piece maximum always covers the cumulative delta.
    maximum:=((p_duration_ms::bigint*rate+59999)/60000)::integer;
  end if;
  if p_action='reserve' then
    digest:=encode(sha256(convert_to(jsonb_build_array('transcription-tokens-proposed-2026-11-28',p_account_id,p_request_id,
      p_recording_id,p_provider,p_duration_ms)::text,'UTF8')),'hex');
    result:=public.reserve_embedding_request(p_account_id,p_request_id,greatest(maximum,1),1,digest,null,'transcription-v1');
    if result ? 'error' then return result; end if;
    if (result->>'should_execute')::boolean then
      update public.embedding_requests set model=v_model,pricing_version='transcription-tokens-proposed-2026-11-28',
        reservation_policy='transcription-ms-v1:'||p_provider||':'||p_recording_id::text||':'||p_duration_ms::text
        where account_id=p_account_id and request_id=p_request_id;
    end if;
    return result;
  end if;
  if r.account_id is null then
    if p_action='release' then return jsonb_build_object('released',true); end if;
    raise exception 'transcription_request_not_found';
  end if;
  if p_action='dispatch' then
    perform editorlm_private.active_account(p_account_id);
    if not editorlm_private.plan_access_allowed(p_account_id) then return jsonb_build_object('error','entitlement_required'); end if;
    if r.state='dispatched' then return jsonb_build_object('dispatched',true); end if;
    return jsonb_build_object('dispatched',public.begin_embedding_dispatch(p_account_id,p_request_id,r.attempt_id));
  end if;
  if p_action='capture' then
    if r.reservation_policy<>'transcription-ms-v1:'||p_provider||':'||p_recording_id::text||':'||p_duration_ms::text
      then raise exception 'transcription_request_conflict'; end if;
    if r.state='completed' then return jsonb_build_object('chargedTokens',r.customer_charged_tokens); end if;
    if r.state not in ('dispatched','reconciliation_pending') then raise exception 'transcription_not_dispatched'; end if;
    insert into editorlm_private.transcription_recording_usage(account_id,recording_id,provider)
      values(p_account_id,p_recording_id,p_provider) on conflict do nothing;
    select charged_ms into before_ms from editorlm_private.transcription_recording_usage
      where account_id=p_account_id and recording_id=p_recording_id and provider=p_provider for update;
    after_ms:=before_ms+p_duration_ms;
    amount:=(after_ms*rate+59999)/60000-(before_ms*rate+59999)/60000;
    update editorlm_private.transcription_recording_usage set charged_ms=after_ms,updated_at=now()
      where account_id=p_account_id and recording_id=p_recording_id and provider=p_provider;
    update public.embedding_entitlements set reserved_tokens=reserved_tokens-r.reserved_tokens,updated_at=now() where account_id=p_account_id;
    if amount>0 then
      perform editorlm_private.post_credit(p_account_id,'embedding_usage',-amount,
        'transcription-usage:'||p_account_id::text||':'||p_request_id::text,
        'Transcription: '||p_duration_ms::text||' ms with '||p_provider);
    end if;
    update public.embedding_requests set state='completed',actual_tokens=amount,usage_basis='measured',
      customer_charged_tokens=amount,cost_basis='estimated',failure_code=null,completed_at=now()
      where account_id=p_account_id and request_id=p_request_id;
    perform editorlm_private.enforce_editorlm_spend_limits(0,p_account_id,p_request_id);
    return jsonb_build_object('chargedTokens',amount);
  end if;
  if r.state in ('released','completed') then return jsonb_build_object('released',r.state='released'); end if;
  if r.state not in ('reserved','dispatched','reconciliation_pending') then raise exception 'transcription_release_conflict'; end if;
  update public.embedding_entitlements set reserved_tokens=reserved_tokens-r.reserved_tokens,updated_at=now() where account_id=p_account_id;
  update public.embedding_requests set state='released',customer_charged_tokens=0,cost_basis='estimated',
    failure_code='transcription_failed_no_customer_charge',completed_at=now()
    where account_id=p_account_id and request_id=p_request_id;
  return jsonb_build_object('released',true);
end;
$$;

revoke all on function public.get_transcription_token_status(),
  public.transcription_token_request(uuid,uuid,text,uuid,text,integer)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_transcription_token_status() to authenticated;
grant execute on function public.transcription_token_request(uuid,uuid,text,uuid,text,integer) to service_role;
