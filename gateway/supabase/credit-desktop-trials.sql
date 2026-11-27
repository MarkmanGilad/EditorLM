-- Fresh credit baseline only. No deployed account, balance or schema migration.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from public.editorlm_accounts) then raise exception 'desktop_trial_requires_fresh_installation'; end if;
end $$;

create table editorlm_private.desktop_trial_policy (
  singleton boolean primary key default true check(singleton),
  plan_id uuid not null references public.editorlm_plans(id),
  revision integer not null check(revision>0),
  enabled boolean not null,
  target_units bigint not null check(target_units between 1 and 1000000000000),
  terms_version text not null,
  privacy_version text not null,
  includes_cloud boolean not null default false
);
revoke all on editorlm_private.desktop_trial_policy from public,anon,authenticated,service_role,editorlm_account_web;

create table editorlm_private.desktop_trial_accounts (
  account_id uuid primary key references public.editorlm_accounts(id),
  assignment_id uuid not null unique references public.editorlm_plan_assignments(id),
  includes_cloud boolean not null default false
);
revoke all on editorlm_private.desktop_trial_accounts from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.desktop_trial_settings(p_settings public.embedding_service_config)
returns public.embedding_service_config language plpgsql set search_path='' as $$
declare policy editorlm_private.desktop_trial_policy%rowtype;
begin
  select * into policy from editorlm_private.desktop_trial_policy where singleton for share;
  if not found or not policy.enabled then raise exception 'trial_signup_closed'; end if;
  p_settings.trial_terms_version:=policy.terms_version;
  p_settings.trial_privacy_version:=policy.privacy_version;
  -- Only this local composite changes. General/cloud signup settings are untouched.
  p_settings.web_trial_mode:=true;
  p_settings.signup_enabled:=true;
  p_settings.grants_enabled:=true;
  return p_settings;
end $$;

create function editorlm_web.desktop_signin_policy(p_email text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare known boolean:=false; allowed boolean:=false; opened boolean; plan uuid;
begin
  select d.plan_id into plan from editorlm_private.desktop_trial_policy d
    join public.editorlm_plans p on p.id=d.plan_id join public.editorlm_tracks t on t.id=p.track_id
    join public.editorlm_plan_versions v on v.plan_id=p.id and v.revision=p.revision
    where d.singleton and d.enabled and p.active and p.is_public and t.active and t.is_public
      and v.kind='trial' and v.deployment=case when d.includes_cloud then 'cloud' else 'customer' end;
  opened:=plan is not null;
  if p_email is not null then
    if length(p_email)>254 or p_email<>lower(btrim(p_email)) or p_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+$'
      then raise exception 'sign_in_request_invalid'; end if;
    known:=exists(select 1 from auth.users where lower(email)=p_email and email_confirmed_at is not null);
    allowed:=opened and (not exists(select 1 from public.editorlm_blocked_grant_domains where domain=split_part(p_email,'@',2))
      or exists(select 1 from public.editorlm_trial_invitations where email=p_email and plan_id=plan
        and revoked_at is null and redeemed_by is null and expires_at>now()));
  end if;
  return jsonb_build_object('web_trial_mode',true,'registration_open',opened,'send_allowed',known or allowed,'create_user',not known and allowed);
end $$;

create function editorlm_web.preview_desktop_credit_trial(p_account_id uuid,p_verified_email text,p_group_hash text default null,p_general boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; embedding jsonb; ocr jsonb; machine jsonb; resource text;
begin
  result:=editorlm_private.credit_trial_result(editorlm_private.preview_trial(p_account_id,p_verified_email,p_group_hash,p_general,true));
  if result->>'state'<>'existing_account' then
    embedding:=editorlm_private.active_credit_rate('embedding','text-embedding-3-large');
    ocr:=editorlm_private.active_credit_rate('ocr','azure-read');
    result:=result||jsonb_build_object('usage_rates',jsonb_build_array(
      jsonb_build_object('kind','embedding','credits',editorlm_private.credit_text((embedding->>'rate_units')::bigint),'per','million_tokens','revision',(embedding->>'revision')::integer),
      jsonb_build_object('kind','ocr','credits',editorlm_private.credit_text((ocr->>'rate_units')::bigint),'per','thousand_pages','revision',(ocr->>'revision')::integer)));
    select v.machine_resource into resource from editorlm_private.desktop_trial_policy d
      join public.editorlm_plans p on p.id=d.plan_id join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
      where d.singleton and d.includes_cloud;
    if resource is not null then
      machine:=editorlm_private.active_credit_rate('machine',resource);
      result:=jsonb_set(result,'{usage_rates}',result->'usage_rates'||jsonb_build_array(jsonb_build_object(
        'kind','machine','credits',editorlm_private.credit_text((machine->>'rate_units')::bigint),'per','hour','revision',(machine->>'revision')::integer)));
    end if;
  end if;
  return result;
end $$;

create function editorlm_web.activate_desktop_credit_trial(p_account_id uuid,p_verified_email text,p_action_id uuid,p_selection text,
  p_group_hash text,p_plan_id uuid,p_plan_revision integer,p_terms_version text,p_privacy_version text,
  p_accepted_at timestamptz,p_identity_keys jsonb,p_active_key_id text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform editorlm_private.require_credit_trial_terms(p_terms_version,p_privacy_version);
  if not (p_terms_version like 'desktop-trial-terms-%' and p_privacy_version like 'desktop-trial-privacy-%')
    and not (p_terms_version like 'public-trial-terms-%' and p_privacy_version like 'public-trial-privacy-%')
    then raise exception 'trial_terms_required'; end if;
  result:=editorlm_private.credit_trial_result(editorlm_private.activate_trial(p_account_id,p_verified_email,p_action_id,p_selection,
    p_group_hash,p_plan_id,p_plan_revision,p_terms_version,p_privacy_version,p_accepted_at,p_identity_keys,p_active_key_id,true));
  if result->>'state'='trial_activated' and exists(select 1 from public.editorlm_trial_activations
    where account_id=p_account_id and action_id=p_action_id) then
    insert into editorlm_private.desktop_trial_accounts(account_id,assignment_id,includes_cloud)
      select p_account_id,(result->>'assignment_id')::uuid,includes_cloud from editorlm_private.desktop_trial_policy where singleton
      on conflict do nothing;
  end if;
  return result;
end $$;

create function public.admin_put_editorlm_desktop_trial(p_plan_id uuid,p_target_credits text,p_enabled boolean,
  p_terms_version text,p_privacy_version text,p_expected_revision integer,p_action_id uuid,p_reason text,
  p_includes_cloud boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; rev integer; units bigint;
  action text:=editorlm_private.billing_action('desktop_trial_policy',jsonb_build_array(p_plan_id,p_target_credits,p_enabled,p_terms_version,p_privacy_version,p_expected_revision,p_includes_cloud));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform 1 from public.embedding_service_config where singleton for update;
  perform editorlm_private.require_credit_trial_terms(p_terms_version,p_privacy_version);
  if p_includes_cloud is null then raise exception 'invalid_desktop_trial'; end if;
  if (p_includes_cloud and (p_terms_version not like 'public-trial-terms-%' or p_privacy_version not like 'public-trial-privacy-%'))
    or (not p_includes_cloud and (p_terms_version not like 'desktop-trial-terms-%' or p_privacy_version not like 'desktop-trial-privacy-%'))
    then raise exception 'trial_terms_required'; end if;
  units:=editorlm_private.credit_units(p_target_credits);
  if units not between 1 and 1000000000000 or p_enabled is null or p_expected_revision is null
    then raise exception 'invalid_desktop_trial'; end if;
  if p_enabled and not exists(select 1 from public.editorlm_plans p join public.editorlm_tracks t on t.id=p.track_id
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
    where p.id=p_plan_id and p.active and p.is_public and t.active and t.is_public and v.kind='trial'
      and v.deployment=case when p_includes_cloud then 'cloud' else 'customer' end
      and v.tokens>0 and v.duration_unit='month' and v.duration_count=1)
    then raise exception 'plan_unavailable'; end if;
  if p_enabled then
    perform editorlm_private.active_credit_rate('embedding','text-embedding-3-large');
    perform editorlm_private.active_credit_rate('ocr','azure-read');
    if p_includes_cloud then
      perform editorlm_private.active_credit_rate('machine',(select v.machine_resource from public.editorlm_plans p
        join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision) where p.id=p_plan_id));
    end if;
  end if;
  select revision into rev from editorlm_private.desktop_trial_policy where singleton for update;
  if coalesce(rev,0)<>p_expected_revision then raise exception 'plan_revision_conflict'; end if;
  insert into editorlm_private.desktop_trial_policy values(true,p_plan_id,p_expected_revision+1,p_enabled,units,p_terms_version,p_privacy_version,p_includes_cloud)
    on conflict(singleton) do update set plan_id=excluded.plan_id,revision=excluded.revision,enabled=excluded.enabled,
      target_units=excluded.target_units,terms_version=excluded.terms_version,privacy_version=excluded.privacy_version,includes_cloud=excluded.includes_cloud;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('revision',p_expected_revision+1,'plan_id',p_plan_id,'enabled',p_enabled,'target_credit_units',units::text,'includes_cloud',p_includes_cloud));
end $$;

create function public.admin_set_editorlm_desktop_free_access(p_account_id uuid,p_enabled boolean,p_capability_ids text[],
  p_expected_revision integer,p_action_id uuid,p_reason text,p_cloud_assignment_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; rev integer;
  action text:=editorlm_private.billing_action('desktop_free_access',jsonb_build_array(p_enabled,p_capability_ids,p_expected_revision,p_cloud_assignment_id));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,p_account_id,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_enabled then perform editorlm_private.active_account(p_account_id);
  else
    perform 1 from public.editorlm_accounts where id=p_account_id for update;
    if not found then raise exception 'account_not_found'; end if;
  end if;
  if p_enabled is null or p_expected_revision is null or p_capability_ids is null or cardinality(p_capability_ids)>100
    or exists(select 1 from unnest(p_capability_ids) c where c is null or p_enabled and not exists(
      select 1 from public.capability_catalog k where k.capability_id=c and k.active))
    or cardinality(p_capability_ids)<>(select count(distinct c) from unnest(p_capability_ids) c)
    then raise exception 'invalid_desktop_trial'; end if;
  select revision into rev from editorlm_private.desktop_free_access where account_id=p_account_id for update;
  if coalesce(rev,0)<>p_expected_revision then raise exception 'plan_revision_conflict'; end if;
  if p_enabled and p_cloud_assignment_id is not null and not exists(select 1 from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    where a.id=p_cloud_assignment_id and a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and v.deployment='cloud')
    then raise exception 'plan_unavailable'; end if;
  insert into editorlm_private.desktop_free_access(account_id,enabled,revision,capability_ids,changed_by,reason,cloud_assignment_id)
    values(p_account_id,p_enabled,p_expected_revision+1,p_capability_ids,actor,btrim(p_reason),p_cloud_assignment_id)
    on conflict(account_id) do update set enabled=excluded.enabled,revision=excluded.revision,capability_ids=excluded.capability_ids,
      changed_by=excluded.changed_by,changed_at=now(),reason=excluded.reason,cloud_assignment_id=excluded.cloud_assignment_id;
  return editorlm_private.billing_admin_finish(p_action_id,actor,p_account_id,action,p_reason,
    jsonb_build_object('account_id',p_account_id,'enabled',p_enabled,'revision',p_expected_revision+1,'capability_ids',p_capability_ids,'cloud_assignment_id',p_cloud_assignment_id));
end $$;

-- Free access grants only selected professional packages and no administrator or VM authority.
create or replace function editorlm_private.managed_access_allowed(p_account_id uuid) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.desktop_unmetered(p_account_id) or (editorlm_private.active_verified_account(p_account_id)
    and editorlm_private.plan_access_allowed(p_account_id)
    and exists(select 1 from public.skill_entitlements s where s.account_id=p_account_id and s.enabled
      and (editorlm_private.administrator_access(p_account_id) or s.expires_at is null or s.expires_at>now())))
$$;

-- Retain the existing complete capability gate, adding only the selected free rights.
alter function editorlm_private.plan_capability_allowed(uuid,text) rename to metered_plan_capability_allowed;
revoke all on function editorlm_private.metered_plan_capability_allowed(uuid,text) from public,anon,authenticated,service_role,editorlm_account_web;
create function editorlm_private.plan_capability_allowed(p_account_id uuid,p_capability_id text) returns boolean
language sql security definer set search_path='' stable as $$
  select editorlm_private.metered_plan_capability_allowed(p_account_id,p_capability_id)
    or (editorlm_private.desktop_unmetered(p_account_id) and exists(select 1 from editorlm_private.desktop_free_access d
      join public.capability_catalog c on c.capability_id=p_capability_id and c.active
      where d.account_id=p_account_id and d.enabled and p_capability_id=any(d.capability_ids)))
$$;

create table editorlm_private.desktop_trial_campaigns (
  id uuid primary key, actor_id uuid not null references public.editorlm_accounts(id), reason text not null,
  created_at timestamptz not null default now(), target_end timestamptz not null,
  target_units bigint not null check(target_units between 1 and 1000000000000),
  cohort_hash text not null, state text not null default 'running' check(state in ('running','finished','stopped'))
);
create table editorlm_private.desktop_trial_campaign_items (
  campaign_id uuid not null references editorlm_private.desktop_trial_campaigns(id),
  account_id uuid not null references public.editorlm_accounts(id),
  assignment_id uuid not null references public.editorlm_plan_assignments(id),
  plan_id uuid not null,
  plan_revision integer not null,
  grant_id uuid not null unique default gen_random_uuid(),
  state text not null default 'pending' check(state in ('pending','completed','skipped','failed')),
  result jsonb,
  primary key(campaign_id,account_id)
);
revoke all on editorlm_private.desktop_trial_campaigns,editorlm_private.desktop_trial_campaign_items
  from public,anon,authenticated,service_role,editorlm_account_web;

create function editorlm_private.desktop_trial_cohort() returns table(account_id uuid,assignment_id uuid,ends_at timestamptz)
language sql set search_path='' stable as $$
  select distinct on (a.account_id) a.account_id,a.id,a.ends_at from public.editorlm_plan_assignments a
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
    join editorlm_private.desktop_trial_accounts activation on activation.account_id=a.account_id and activation.assignment_id=a.id
    where a.revoked_at is null and a.starts_at<=now() and v.kind='trial'
      and v.deployment=case when activation.includes_cloud then 'cloud' else 'customer' end
      and editorlm_private.active_verified_account(a.account_id)
      and not editorlm_private.administrator_access(a.account_id) and not editorlm_private.desktop_unmetered(a.account_id)
      and not exists(select 1 from public.editorlm_plan_assignments other where other.account_id=a.account_id and other.id<>a.id
        and other.revoked_at is null and other.ends_at>now())
    order by a.account_id,a.created_at desc,a.id
$$;

create function public.admin_preview_editorlm_desktop_campaign(p_target_credits text,p_account_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.require_admin(); units bigint:=editorlm_private.credit_units(p_target_credits); result jsonb;
begin
  if units not between 1 and 1000000000000 then raise exception 'invalid_desktop_trial'; end if;
  select jsonb_build_object('count',count(*),'target_credit_units',units::text,
    'estimated_add_credit_units',coalesce(sum(greatest(0,units-(f.credit->>'available_tokens')::bigint-(f.credit->>'reserved_tokens')::bigint)),0)::text,
    'cohort_hash',encode(sha256(convert_to(coalesce(string_agg(account_id::text||':'||assignment_id::text||':'||extract(epoch from ends_at)::text,'|' order by account_id),''),'UTF8')),'hex'))
    into result from editorlm_private.desktop_trial_cohort() c
      cross join lateral (select editorlm_private.free_credit_snapshot(c.account_id) credit) f
      where p_account_id is null or account_id=p_account_id;
  return result;
end $$;

create function public.admin_start_editorlm_desktop_campaign(p_target_credits text,p_cohort_hash text,p_action_id uuid,p_reason text,p_account_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text; preview jsonb; ending timestamptz;
  action text:=editorlm_private.billing_action('desktop_trial_campaign',jsonb_build_array(p_target_credits,p_cohort_hash,p_account_id));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  -- The existing activation path takes this same lock: freeze membership at approval.
  perform 1 from public.embedding_service_config where singleton for update;
  preview:=public.admin_preview_editorlm_desktop_campaign(p_target_credits,p_account_id);
  if p_cohort_hash is distinct from preview->>'cohort_hash' then raise exception 'desktop_cohort_changed'; end if;
  ending:=(now() at time zone 'UTC'+interval '1 month') at time zone 'UTC';
  insert into editorlm_private.desktop_trial_campaigns(id,actor_id,reason,target_end,target_units,cohort_hash)
    values(p_action_id,actor,btrim(p_reason),ending,(preview->>'target_credit_units')::bigint,p_cohort_hash);
  insert into editorlm_private.desktop_trial_campaign_items(campaign_id,account_id,assignment_id,plan_id,plan_revision)
    select p_action_id,c.account_id,c.assignment_id,a.plan_id,a.plan_revision from editorlm_private.desktop_trial_cohort() c
      join public.editorlm_plan_assignments a on a.id=c.assignment_id where p_account_id is null or c.account_id=p_account_id;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    preview||jsonb_build_object('campaign_id',p_action_id,'target_end',ending));
end $$;

create function editorlm_web.run_desktop_trial_campaigns(p_limit integer default 25) returns integer
language plpgsql security definer set search_path='' as $$
declare item record; assignment public.editorlm_plan_assignments%rowtype; available bigint; delta bigint; ending timestamptz; processed integer:=0;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid_desktop_trial'; end if;
  for item in select i.*,c.actor_id,c.reason,c.target_units,c.target_end from editorlm_private.desktop_trial_campaign_items i
    join editorlm_private.desktop_trial_campaigns c on c.id=i.campaign_id
    where i.state='pending' and c.state='running' and editorlm_private.administrator_access(c.actor_id)
    order by c.created_at,i.account_id limit p_limit for update of i skip locked loop
    begin
      perform editorlm_private.active_account(item.account_id);
      select * into assignment from public.editorlm_plan_assignments where id=item.assignment_id for update;
      if assignment.revoked_at is not null or editorlm_private.desktop_unmetered(item.account_id)
        or (assignment.plan_id,assignment.plan_revision) is distinct from (item.plan_id,item.plan_revision)
        or editorlm_private.administrator_access(item.account_id) or exists(select 1 from public.editorlm_plan_assignments a
          where a.account_id=item.account_id and a.id<>item.assignment_id and a.revoked_at is null and a.ends_at>now())
        then
        update editorlm_private.desktop_trial_campaign_items set state='skipped',result=jsonb_build_object('reason','eligibility_changed')
          where campaign_id=item.campaign_id and account_id=item.account_id;
      else
        -- Expire first: extending the clock must never resurrect expired credit.
        perform editorlm_private.expire_free_allocations(item.account_id);
        ending:=greatest(assignment.ends_at,item.target_end);
        if ending<=now() then raise exception 'desktop_campaign_expired'; end if;
        update public.editorlm_plan_assignments set ends_at=ending where id=item.assignment_id;
        perform editorlm_private.sync_plan_capabilities(item.account_id);
        select allowance_tokens-used_tokens into available from public.embedding_entitlements where account_id=item.account_id for update;
        delta:=greatest(0,item.target_units-available);
        if delta>0 then perform editorlm_private.post_free_credit(item.grant_id,item.account_id,'manual',delta,ending,
          'desktop-campaign:'||item.campaign_id::text||':'||item.account_id::text,item.reason,item.actor_id); end if;
        update editorlm_private.desktop_trial_campaign_items set state='completed',result=jsonb_build_object(
          'before_end',assignment.ends_at,'ends_at',ending,'added_credit_units',delta::text)
          where campaign_id=item.campaign_id and account_id=item.account_id;
        insert into public.editorlm_admin_audit(operation_key,actor_id,target_id,action,reason,result)
          values('desktop-campaign:'||item.campaign_id::text||':'||item.account_id::text,item.actor_id,item.account_id,
            'desktop_trial_campaign',item.reason,jsonb_build_object('ends_at',ending,'added_credit_units',delta::text));
      end if;
    exception when others then
      -- Roll back this account's extension and grant together. Never retain raw DB errors.
      update editorlm_private.desktop_trial_campaign_items set state='failed',result=jsonb_build_object('reason','account_update_failed')
        where campaign_id=item.campaign_id and account_id=item.account_id;
    end;
    processed:=processed+1;
  end loop;
  update editorlm_private.desktop_trial_campaigns c set state='finished' where state='running'
    and not exists(select 1 from editorlm_private.desktop_trial_campaign_items i where i.campaign_id=c.id and i.state='pending');
  return processed;
end $$;

create function public.admin_get_editorlm_desktop_trials(p_account_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  return jsonb_build_object('policy',(select to_jsonb(p) from editorlm_private.desktop_trial_policy p),
    'free_access',(select to_jsonb(f) from editorlm_private.desktop_free_access f where account_id=p_account_id),
    'cloud_assignment',(select jsonb_build_object('id',a.id,'name',v.name) from public.editorlm_plan_assignments a
      join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
      where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and v.deployment='cloud'
      order by a.created_at desc,a.id limit 1),
    'campaigns',coalesce((select jsonb_agg(to_jsonb(c)) from (select c.id,c.created_at,c.target_end,c.target_units::text,
      c.state,(select jsonb_object_agg(state,n) from (select state,count(*) n from editorlm_private.desktop_trial_campaign_items
        where campaign_id=c.id group by state) counts) counts from editorlm_private.desktop_trial_campaigns c order by c.created_at desc limit 20) c),'[]'::jsonb));
end $$;

create function public.admin_control_editorlm_desktop_campaign(p_campaign_id uuid,p_resume boolean,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('desktop_campaign_control',jsonb_build_array(p_campaign_id,p_resume));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_resume is null then raise exception 'invalid_desktop_trial'; end if;
  perform 1 from editorlm_private.desktop_trial_campaigns where id=p_campaign_id for update;
  if not found then raise exception 'invalid_desktop_trial'; end if;
  if p_resume then
    update editorlm_private.desktop_trial_campaign_items set state='pending',result=null where campaign_id=p_campaign_id and state='failed';
  end if;
  update editorlm_private.desktop_trial_campaigns set state=case when p_resume then 'running' else 'stopped' end where id=p_campaign_id;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,jsonb_build_object('campaign_id',p_campaign_id,'resumed',p_resume));
end $$;

revoke all on function editorlm_private.desktop_trial_settings(public.embedding_service_config),
  editorlm_private.desktop_trial_cohort(),editorlm_private.plan_capability_allowed(uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function editorlm_web.preview_desktop_credit_trial(uuid,text,text,boolean),
  editorlm_web.desktop_signin_policy(text),
  editorlm_web.activate_desktop_credit_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text),
  editorlm_web.run_desktop_trial_campaigns(integer) from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.preview_desktop_credit_trial(uuid,text,text,boolean),
  editorlm_web.desktop_signin_policy(text),
  editorlm_web.activate_desktop_credit_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text),
  editorlm_web.run_desktop_trial_campaigns(integer) to editorlm_account_web;
revoke all on function public.admin_put_editorlm_desktop_trial(uuid,text,boolean,text,text,integer,uuid,text,boolean),
  public.admin_set_editorlm_desktop_free_access(uuid,boolean,text[],integer,uuid,text,uuid),
  public.admin_preview_editorlm_desktop_campaign(text,uuid),public.admin_start_editorlm_desktop_campaign(text,text,uuid,text,uuid),
  public.admin_get_editorlm_desktop_trials(uuid),public.admin_control_editorlm_desktop_campaign(uuid,boolean,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_put_editorlm_desktop_trial(uuid,text,boolean,text,text,integer,uuid,text,boolean),
  public.admin_set_editorlm_desktop_free_access(uuid,boolean,text[],integer,uuid,text,uuid),
  public.admin_preview_editorlm_desktop_campaign(text,uuid),public.admin_start_editorlm_desktop_campaign(text,text,uuid,text,uuid),
  public.admin_get_editorlm_desktop_trials(uuid),public.admin_control_editorlm_desktop_campaign(uuid,boolean,uuid,text) to authenticated;
