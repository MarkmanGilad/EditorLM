-- Authority for the audio worker. Only authenticated account holders may accept a provider.
create table editorlm_private.transcription_consents (
  account_id uuid not null references public.editorlm_accounts(id) on delete restrict,
  provider text not null check (provider in ('azure','openai')),
  policy text not null,
  accepted_at timestamptz not null default now(),
  primary key(account_id,provider,policy)
);
alter table editorlm_private.transcription_consents enable row level security;
revoke all on editorlm_private.transcription_consents from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.transcription_provider_status(p_owner uuid, p_provider text)
returns jsonb language plpgsql set search_path='' as $$
declare price bigint; revision integer; policy text; allowed boolean;
begin
  if p_provider is null or p_provider not in ('openai','azure') then raise exception 'invalid_transcription_provider'; end if;
  perform editorlm_private.active_account(p_owner);
  allowed := editorlm_private.plan_access_allowed(p_owner);
  select v.rate_units,v.revision into price,revision
    from editorlm_private.credit_rates r join editorlm_private.credit_rate_versions v using(kind,resource,revision)
    where r.kind='transcription' and r.resource=p_provider and r.enabled and v.basis_quantity=60000 and v.measure='milliseconds';
  policy := 'audio-v1:'||p_provider||':'||revision;
  return jsonb_build_object('enabled',coalesce(allowed and price=1000000,false),
    'microcreditsPerMinute',price::text,'policy',policy,'consented',exists(
      select 1 from editorlm_private.transcription_consents where account_id=p_owner and provider=p_provider and transcription_consents.policy='audio-v1:'||p_provider||':'||revision));
end;
$$;

create function public.get_editorlm_transcription_status() returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner_id uuid := auth.uid();
begin
  if owner_id is null or not exists(select 1 from public.editorlm_accounts where id=owner_id and auth_user_id=owner_id)
    then raise exception 'authentication_required'; end if;
  return jsonb_build_object('balanceUnit','microcredits','providers',jsonb_build_object(
    'openai',editorlm_private.transcription_provider_status(owner_id,'openai'),
    'azure',editorlm_private.transcription_provider_status(owner_id,'azure')));
end;
$$;

create function public.accept_editorlm_transcription_consent(p_provider text,p_policy text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare status jsonb := public.get_editorlm_transcription_status()->'providers'->p_provider;
begin
  if (status->>'enabled')::boolean is distinct from true or p_policy is null or status->>'policy' is distinct from p_policy
    then raise exception 'transcription_policy_changed'; end if;
  insert into editorlm_private.transcription_consents(account_id,provider,policy)
    values(auth.uid(),p_provider,p_policy) on conflict do nothing;
  return jsonb_build_object('accepted',true,'provider',p_provider,'policy',p_policy);
end;
$$;
revoke all on function editorlm_private.transcription_provider_status(uuid,text),
  public.get_editorlm_transcription_status(),public.accept_editorlm_transcription_consent(text,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_editorlm_transcription_status(),public.accept_editorlm_transcription_consent(text,text) to authenticated;

-- Private settlement entry point; grant execution only to the dedicated worker login when provisioning it.
create function editorlm_web.transcription_worker(p_owner uuid,p_job uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare info jsonb; provider text; entry editorlm_private.transcription_credit_jobs%rowtype;
begin
  if p_owner is null or p_job is null then raise exception 'invalid_transcription_reservation'; end if;
  if p_action='reserve' then
    provider := p_input->>'provider';
    info := editorlm_private.transcription_provider_status(p_owner,provider);
    if (info->>'enabled')::boolean is distinct from true then raise exception 'transcription_provider_unavailable'; end if;
    if (info->>'consented')::boolean is distinct from true then raise exception 'transcription_consent_required'; end if;
    return editorlm_private.reserve_transcription_credit(p_job,p_owner,(p_input->>'recording')::uuid,p_input->>'sha',
      (p_input->>'duration')::integer,provider,info->>'policy',case provider when 'azure' then 'northeurope' else 'openai' end,p_input->>'language');
  end if;
  select * into entry from editorlm_private.transcription_credit_jobs where account_id=p_owner and id=p_job;
  if not found and p_action='not_submitted' then return jsonb_build_object('state','absent'); end if;
  if not found then raise exception 'transcription_reservation_missing'; end if;
  if p_action='dispatch' then
    info := editorlm_private.transcription_provider_status(p_owner,entry.resource);
    if (info->>'consented')::boolean is distinct from true or (info->>'enabled')::boolean is distinct from true or info->>'policy' is distinct from entry.consent_version
      then raise exception 'transcription_consent_required'; end if;
    return editorlm_private.dispatch_transcription_credit(p_owner,p_job);
  end if;
  if p_action in ('delivered','not_submitted','provider_failed') then
    return editorlm_private.finish_transcription_credit(p_owner,p_job,(p_input->>'duration')::integer,p_action,p_input->>'receipt');
  end if;
  raise exception 'invalid_transcription_operation';
end;
$$;
revoke all on function editorlm_web.transcription_worker(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role,editorlm_account_web;
