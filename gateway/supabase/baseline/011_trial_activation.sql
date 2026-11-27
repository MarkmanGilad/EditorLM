-- Website trial activation is a separate trusted-server capability. No runtime
-- role gets direct table/credit access, and no existing account is converted.
alter table public.embedding_service_config
  add column web_trial_mode boolean not null default false,
  add column trial_terms_version text check (length(trial_terms_version) between 1 and 120),
  add column trial_privacy_version text check (length(trial_privacy_version) between 1 and 120);

create table editorlm_private.trial_identity_keys (
  key_id text primary key check (key_id ~ '^[a-zA-Z0-9_-]{1,64}$'),
  key_check text not null check (key_check ~ '^[a-f0-9]{64}$')
);
-- Deliberately no account FK: deleting an account must not erase eligibility.
create table editorlm_private.trial_redemptions (
  id uuid primary key,
  account_id uuid not null,
  redeemed_at timestamptz not null default now(),
  retention_until timestamptz
);
create index trial_redemption_account on editorlm_private.trial_redemptions(account_id);
create index trial_redemption_expiry on editorlm_private.trial_redemptions(retention_until) where retention_until is not null;
create table editorlm_private.trial_identities (
  key_id text not null references editorlm_private.trial_identity_keys(key_id),
  email_hmac text not null check (email_hmac ~ '^[a-f0-9]{64}$'),
  redemption_id uuid not null references editorlm_private.trial_redemptions(id) on delete cascade,
  primary key(key_id,email_hmac)
);
create table public.editorlm_trial_activations (
  account_id uuid primary key references public.editorlm_accounts(id) on delete cascade,
  action_id uuid not null unique,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null,
  activated_at timestamptz not null default now(),
  result jsonb not null
);
create table editorlm_private.trial_transfers (
  action_id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  assignment_id uuid not null references public.editorlm_plan_assignments(id) on delete cascade,
  request jsonb not null,
  before_terms jsonb not null,
  after_terms jsonb not null,
  accepted_at timestamptz not null,
  applied_at timestamptz not null default now(),
  result jsonb not null
);
create index trial_transfer_assignment on editorlm_private.trial_transfers(assignment_id);
create table public.editorlm_trial_invitations (
  id uuid primary key,
  created_at timestamptz not null default now(),
  email text not null check (email=lower(btrim(email)) and length(email) between 3 and 254),
  plan_id uuid not null references public.editorlm_plans(id),
  expires_at timestamptz not null check (isfinite(expires_at)),
  revoked_at timestamptz,
  redeemed_by uuid references public.editorlm_accounts(id) on delete cascade,
  redeemed_at timestamptz,
  revision integer not null default 1 check (revision>0)
);
create unique index editorlm_trial_invitation_pending_email on public.editorlm_trial_invitations(email)
  where redeemed_by is null and revoked_at is null;
create table public.editorlm_trial_groups (
  id uuid primary key,
  created_at timestamptz not null default now(),
  name text not null check (length(btrim(name)) between 1 and 120),
  code_hash text not null unique check (code_hash ~ '^[a-f0-9]{64}$'),
  plan_id uuid not null references public.editorlm_plans(id),
  expires_at timestamptz not null check (isfinite(expires_at)),
  max_redemptions integer not null check (max_redemptions between 1 and 100000),
  redemptions integer not null default 0 check (redemptions>=0 and redemptions<=max_redemptions),
  revoked_at timestamptz,
  revision integer not null default 1 check (revision>0)
);

create function public.admin_enable_editorlm_web_trials(p_terms_version text,p_privacy_version text,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('enable_web_trials',jsonb_build_array(p_terms_version,p_privacy_version));
  settings public.embedding_service_config%rowtype;
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  select * into settings from public.embedding_service_config where singleton;
  if p_terms_version is null or length(btrim(p_terms_version)) not between 1 and 120
    or p_privacy_version is null or length(btrim(p_privacy_version)) not between 1 and 120 then raise exception 'trial_terms_required'; end if;
  if settings.legacy_entitlement_fallback_enabled or not settings.signup_enabled or not settings.grants_enabled
    or not exists(select 1 from public.editorlm_plans p join public.editorlm_tracks t on t.id=p.track_id
      join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
      where p.id=settings.default_trial_plan_id and p.active and p.is_public and t.active and t.is_public and v.kind='trial')
    then raise exception 'trial_launch_not_ready'; end if;
  -- One-way cutover. Closing signup later uses signup_enabled; it never restores
  -- the old Auth-trigger grant or public legacy entitlement exception.
  update public.embedding_service_config set web_trial_mode=true,trial_terms_version=btrim(p_terms_version),
    trial_privacy_version=btrim(p_privacy_version),updated_at=now() where singleton;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('web_trial_mode',true,'terms_version',btrim(p_terms_version),'privacy_version',btrim(p_privacy_version)));
end;
$$;

create function public.admin_create_editorlm_trial_invitation(p_email text,p_plan_id uuid,p_expires_at timestamptz,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('trial_invitation',jsonb_build_array(p_email,p_plan_id,p_expires_at));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_email is null or p_email<>lower(btrim(p_email)) or p_email !~ '^[^[:space:]@<>]{1,64}@[^[:space:]@<>]{1,189}$'
    or length(p_email)>254 or p_expires_at is null or not isfinite(p_expires_at) or p_expires_at<=now()
    or p_expires_at>now()+interval '1 year' then raise exception 'invalid_trial_invitation'; end if;
  if not exists(select 1 from public.editorlm_plans p join public.editorlm_tracks t on t.id=p.track_id
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
    where p.id=p_plan_id and p.active and t.active and v.kind='trial') then raise exception 'plan_unavailable'; end if;
  if exists(select 1 from public.editorlm_trial_invitations where email=p_email and redeemed_by is null and revoked_at is null and expires_at>now())
    then raise exception 'trial_invitation_exists'; end if;
  -- An expired offer can be replaced without reviving it or erasing its history.
  update public.editorlm_trial_invitations set revoked_at=now(),revision=revision+1
    where email=p_email and redeemed_by is null and revoked_at is null and expires_at<=now();
  insert into public.editorlm_trial_invitations(id,email,plan_id,expires_at) values(p_action_id,p_email,p_plan_id,p_expires_at);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('invitation_id',p_action_id,'plan_id',p_plan_id,'expires_at',p_expires_at));
end;
$$;

create function public.admin_create_editorlm_trial_group(p_name text,p_code_hash text,p_plan_id uuid,p_expires_at timestamptz,
  p_max_redemptions integer,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('trial_group',jsonb_build_array(p_name,p_code_hash,p_plan_id,p_expires_at,p_max_redemptions));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_name is null or length(btrim(p_name)) not between 1 and 120 or p_code_hash is null or p_code_hash !~ '^[a-f0-9]{64}$'
    or p_expires_at is null or not isfinite(p_expires_at) or p_expires_at<=now() or p_expires_at>now()+interval '1 year'
    or p_max_redemptions is null or p_max_redemptions not between 1 and 100000 then raise exception 'invalid_trial_group'; end if;
  if not exists(select 1 from public.editorlm_plans p join public.editorlm_tracks t on t.id=p.track_id
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
    where p.id=p_plan_id and p.active and t.active and v.kind='trial') then raise exception 'plan_unavailable'; end if;
  insert into public.editorlm_trial_groups(id,name,code_hash,plan_id,expires_at,max_redemptions)
    values(p_action_id,btrim(p_name),p_code_hash,p_plan_id,p_expires_at,p_max_redemptions);
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('group_id',p_action_id,'plan_id',p_plan_id,'expires_at',p_expires_at,'max_redemptions',p_max_redemptions));
end;
$$;

create function public.admin_revoke_editorlm_trial_offer(p_kind text,p_id uuid,p_expected_revision integer,p_action_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); previous text;
  action text:=editorlm_private.billing_action('revoke_trial_offer',jsonb_build_array(p_kind,p_id,p_expected_revision));
begin
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,null,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  if p_kind='invitation' then
    update public.editorlm_trial_invitations set revoked_at=coalesce(revoked_at,now()),revision=revision+1
      where id=p_id and revision=p_expected_revision;
  elsif p_kind='group' then
    update public.editorlm_trial_groups set revoked_at=coalesce(revoked_at,now()),revision=revision+1
      where id=p_id and revision=p_expected_revision;
  else raise exception 'invalid_trial_offer'; end if;
  if not found then raise exception 'plan_revision_conflict'; end if;
  return editorlm_private.billing_admin_finish(p_action_id,actor,null,action,p_reason,
    jsonb_build_object('offer_id',p_id,'revoked',true,'revision',p_expected_revision+1));
end;
$$;

create function public.admin_get_editorlm_trial_offers(p_before_at timestamptz default null,p_before_id uuid default null,p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin(); result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 100 or (p_before_at is null)<>(p_before_id is null)
    or p_before_at is not null and not isfinite(p_before_at) then raise exception 'invalid_page_size'; end if;
  select coalesce(jsonb_agg(to_jsonb(offers) order by created_at desc,id desc),'[]'::jsonb) into result from (
    select o.*,v.name as plan_name from (
      select 'invitation'::text as kind,id,created_at,email as name,plan_id,expires_at,revision,
        revoked_at is not null as revoked,case when redeemed_at is null then 0 else 1 end as redemptions,1 as max_redemptions
        from public.editorlm_trial_invitations
      union all
      select 'group',id,created_at,name,plan_id,expires_at,revision,revoked_at is not null,redemptions,max_redemptions
        from public.editorlm_trial_groups
    ) o join public.editorlm_plans p on p.id=o.plan_id
      join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
    where p_before_at is null or (o.created_at,o.id)<(p_before_at,p_before_id)
    order by o.created_at desc,o.id desc limit p_limit
  ) offers;
  return result;
end;
$$;

create function editorlm_private.verified_trial_account(p_account_id uuid,p_verified_email text) returns text
language plpgsql security definer set search_path='' as $$
declare state public.editorlm_account_status; email text;
begin
  select a.status,lower(btrim(u.email)) into state,email from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=p_account_id and u.email_confirmed_at is not null for update of a;
  if not found or p_verified_email is null or email<>lower(btrim(p_verified_email)) then raise exception 'account_unverified'; end if;
  if state in ('suspended','closing','deleted') then raise exception 'account_inactive'; end if;
  return email;
end;
$$;

create function editorlm_private.trial_offer(p_verified_email text,p_group_hash text,p_selection text,p_desktop boolean) returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare invitation public.editorlm_trial_invitations%rowtype; group_row public.editorlm_trial_groups%rowtype;
  selected uuid; offer_id uuid; result jsonb;
begin
  if p_selection is null or p_selection not in ('default','invitation','group') then raise exception 'trial_choice_required'; end if;
  select * into invitation from public.editorlm_trial_invitations where email=lower(btrim(p_verified_email))
    and revoked_at is null and expires_at>now() and redeemed_by is null;
  if p_group_hash is not null then
    select * into group_row from public.editorlm_trial_groups where code_hash=p_group_hash
      and revoked_at is null and expires_at>now() and redemptions<max_redemptions;
    if not found then raise exception 'trial_group_unavailable'; end if;
  end if;
  if p_selection='invitation' then selected:=invitation.plan_id; offer_id:=invitation.id;
  elsif p_selection='group' then selected:=group_row.plan_id; offer_id:=group_row.id;
  else
    -- A user may explicitly choose general signup by clearing the offer first.
    if p_group_hash is not null then raise exception 'trial_choice_required'; end if;
    if p_desktop then
      select plan_id into selected from editorlm_private.desktop_trial_policy where singleton and enabled;
    else
      select default_trial_plan_id into selected from public.embedding_service_config where singleton;
    end if;
  end if;
  if selected is null then raise exception 'trial_offer_unavailable'; end if;
  select jsonb_build_object('plan_id',p.id,'revision',v.revision,'name',v.name,'tokens',v.tokens,
    'duration_unit',v.duration_unit,'duration_count',v.duration_count,'capability_ids',v.capability_ids,
    'selection',p_selection,'offer_id',offer_id)
    into result from public.editorlm_plans p join public.editorlm_tracks t on t.id=p.track_id
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision)
    where p.id=selected and p.active and t.active and v.kind='trial'
      and (p_selection<>'default' or (p.is_public and t.is_public));
  if p_desktop then
    if not exists(select 1 from editorlm_private.desktop_trial_policy d
      join public.editorlm_plan_versions v on v.plan_id=d.plan_id and v.revision=(result->>'revision')::integer
      where d.singleton and d.enabled and d.plan_id=selected
        and v.deployment=case when d.includes_cloud then 'cloud' else 'customer' end)
      then raise exception 'trial_offer_unavailable'; end if;
  end if;
  if result is null then raise exception 'plan_unavailable'; end if;
  return result;
end;
$$;

create function editorlm_private.trial_offer(p_verified_email text,p_group_hash text,p_selection text) returns jsonb
language sql security definer set search_path='' stable as $$
  select editorlm_private.trial_offer(p_verified_email,p_group_hash,p_selection,false)
$$;

create function editorlm_private.trial_transfer_context(p_account_id uuid) returns jsonb
language sql security definer set search_path='' set timezone='UTC' stable as $$
  select jsonb_build_object('assignment_id',a.id,'plan_id',a.plan_id,'revision',a.plan_revision,
    'starts_at',a.starts_at,'ends_at',a.ends_at,'name',v.name,'capability_ids',v.capability_ids,
    'transfer_sequence',(select count(*) from editorlm_private.trial_transfers where assignment_id=a.id))
  from public.editorlm_plan_assignments a join public.editorlm_plan_versions v
    on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
  where a.account_id=p_account_id and a.revoked_at is null and a.starts_at<=now() and a.ends_at>now() and v.kind='trial'
    and not exists(select 1 from public.editorlm_plan_assignments other where other.account_id=a.account_id
      and other.id<>a.id and other.revoked_at is null and other.ends_at>now());
$$;

create function editorlm_private.preview_trial_transfer(p_account_id uuid,p_email text,p_group_hash text,p_general boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare current_terms jsonb; offers jsonb:='[]'::jsonb; offer jsonb; settings public.embedding_service_config%rowtype;
begin
  current_terms:=editorlm_private.trial_transfer_context(p_account_id);
  select * into settings from public.embedding_service_config where singleton;
  if p_general or current_terms is null or not settings.web_trial_mode or not settings.signup_enabled or not settings.grants_enabled then
    return jsonb_build_object('state','existing_account'); end if;
  if exists(select 1 from public.editorlm_trial_invitations where email=p_email and revoked_at is null and expires_at>now() and redeemed_by is null) then
    offer:=editorlm_private.trial_offer(p_email,null,'invitation');
    if (offer->>'plan_id',offer->>'revision') is distinct from (current_terms->>'plan_id',current_terms->>'revision') then
      offers:=offers||jsonb_build_array(offer); end if;
  end if;
  if p_group_hash is not null then
    offer:=editorlm_private.trial_offer(p_email,p_group_hash,'group');
    if (offer->>'plan_id',offer->>'revision') is distinct from (current_terms->>'plan_id',current_terms->>'revision')
      and not exists(select 1 from jsonb_array_elements(offers) x where x->>'plan_id'=offer->>'plan_id') then
      offers:=offers||jsonb_build_array(offer); end if;
  end if;
  if jsonb_array_length(offers)=0 then return jsonb_build_object('state','existing_account'); end if;
  return jsonb_build_object('state','trial_transfer_available','current',current_terms,'offers',offers,
    'terms_version',settings.trial_terms_version,'privacy_version',settings.trial_privacy_version,
    'choice_required',jsonb_array_length(offers)>1);
end;
$$;

create function editorlm_web.transfer_trial(p_account_id uuid,p_verified_email text,p_action_id uuid,p_selection text,
  p_group_hash text,p_plan_id uuid,p_plan_revision integer,p_expected jsonb,p_terms_version text,p_privacy_version text,p_accepted_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare settings public.embedding_service_config%rowtype; email text; previous editorlm_private.trial_transfers%rowtype;
  current_terms jsonb; offer jsonb; result jsonb; request jsonb;
begin
  select * into settings from public.embedding_service_config where singleton for update;
  email:=editorlm_private.verified_trial_account(p_account_id,p_verified_email);
  if p_action_id is null then raise exception 'trial_terms_required'; end if;
  request:=jsonb_build_array(p_selection,p_group_hash,p_plan_id,p_plan_revision,p_expected,p_terms_version,p_privacy_version,p_accepted_at);
  select * into previous from editorlm_private.trial_transfers where action_id=p_action_id;
  if found then
    if previous.account_id<>p_account_id or previous.request<>request then raise exception 'trial_transfer_conflict'; end if;
    return previous.result;
  end if;
  if not settings.web_trial_mode or not settings.signup_enabled or not settings.grants_enabled then raise exception 'trial_signup_closed'; end if;
  if p_selection is null or p_selection not in ('invitation','group') or p_terms_version is null or p_privacy_version is null
    or p_terms_version is distinct from settings.trial_terms_version or p_privacy_version is distinct from settings.trial_privacy_version
    or p_accepted_at is null or not isfinite(p_accepted_at) or p_accepted_at>now() or p_accepted_at<now()-interval '15 minutes'
    then raise exception 'trial_terms_required'; end if;
  if not exists(select 1 from public.editorlm_accounts where id=p_account_id and status='active') then raise exception 'account_inactive'; end if;
  current_terms:=editorlm_private.trial_transfer_context(p_account_id);
  if current_terms is null or current_terms is distinct from p_expected then raise exception 'trial_transfer_conflict'; end if;
  offer:=editorlm_private.trial_offer(email,p_group_hash,p_selection);
  if p_plan_id is distinct from (offer->>'plan_id')::uuid or p_plan_revision is distinct from (offer->>'revision')::integer
    then raise exception 'plan_revision_conflict'; end if;
  if (offer->>'plan_id',offer->>'revision') is not distinct from (current_terms->>'plan_id',current_terms->>'revision')
    then raise exception 'trial_transfer_conflict'; end if;
  -- Update rights under the original trial clock and allocation identity. The
  -- immutable versions and this consent receipt retain both sets of terms.
  update public.editorlm_plan_assignments set plan_id=p_plan_id,plan_revision=p_plan_revision
    where id=(current_terms->>'assignment_id')::uuid;
  perform editorlm_private.sync_plan_capabilities(p_account_id);
  if p_selection='invitation' then update public.editorlm_trial_invitations set redeemed_by=p_account_id,redeemed_at=now() where id=(offer->>'offer_id')::uuid;
  else update public.editorlm_trial_groups set redemptions=redemptions+1 where id=(offer->>'offer_id')::uuid; end if;
  result:=jsonb_build_object('state','trial_transferred','assignment_id',current_terms->>'assignment_id','plan_id',p_plan_id,
    'revision',p_plan_revision,'starts_at',current_terms->>'starts_at','ends_at',current_terms->>'ends_at','tokens',0);
  insert into editorlm_private.trial_transfers(action_id,account_id,assignment_id,request,before_terms,after_terms,accepted_at,result)
    values(p_action_id,p_account_id,(current_terms->>'assignment_id')::uuid,request,current_terms,offer,p_accepted_at,result);
  return result;
end;
$$;

create function editorlm_private.preview_trial(p_account_id uuid,p_verified_email text,p_group_hash text,p_general boolean,p_desktop boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_email text; settings public.embedding_service_config%rowtype; invitation_id uuid; invitation_plan uuid; group_plan uuid;
  result jsonb; offers jsonb:='[]'::jsonb;
begin
  select * into settings from public.embedding_service_config where singleton for share;
  v_email:=editorlm_private.verified_trial_account(p_account_id,p_verified_email);
  if p_general is null or (p_general and p_group_hash is not null) then raise exception 'trial_choice_required'; end if;
  if exists(select 1 from public.editorlm_accounts where id=p_account_id and status='active') then
    return editorlm_private.preview_trial_transfer(p_account_id,v_email,p_group_hash,p_general); end if;
  if p_desktop then settings:=editorlm_private.desktop_trial_settings(settings); end if;
  if not settings.web_trial_mode or not settings.signup_enabled or not settings.grants_enabled then raise exception 'trial_signup_closed'; end if;
  if p_general then
    return jsonb_build_object('state','trial_available','offers',jsonb_build_array(editorlm_private.trial_offer(v_email,null,'default',p_desktop)),
      'terms_version',settings.trial_terms_version,'privacy_version',settings.trial_privacy_version,'choice_required',false);
  end if;
  select id,plan_id into invitation_id,invitation_plan from public.editorlm_trial_invitations where email=v_email
    and revoked_at is null and expires_at>now() and redeemed_by is null;
  if invitation_id is null and p_group_hash is null and exists(select 1 from public.editorlm_trial_invitations where email=v_email)
    then raise exception 'trial_invitation_unavailable'; end if;
  if invitation_id is not null then offers:=offers||jsonb_build_array(editorlm_private.trial_offer(v_email,null,'invitation',p_desktop)); end if;
  if p_group_hash is not null then
    result:=editorlm_private.trial_offer(v_email,p_group_hash,'group',p_desktop);
    group_plan:=(result->>'plan_id')::uuid;
    if invitation_id is null or group_plan<>invitation_plan then offers:=offers||jsonb_build_array(result); end if;
  end if;
  if jsonb_array_length(offers)=0 then offers:=jsonb_build_array(editorlm_private.trial_offer(v_email,null,'default',p_desktop)); end if;
  return jsonb_build_object('state','trial_available','offers',offers,'terms_version',settings.trial_terms_version,
    'privacy_version',settings.trial_privacy_version,'choice_required',jsonb_array_length(offers)>1);
end;
$$;

create function editorlm_private.activate_trial(p_account_id uuid,p_verified_email text,p_action_id uuid,p_selection text,
  p_group_hash text,p_plan_id uuid,p_plan_revision integer,p_terms_version text,p_privacy_version text,
  p_accepted_at timestamptz,p_identity_keys jsonb,p_active_key_id text,p_desktop boolean) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare email text; settings public.embedding_service_config%rowtype; previous jsonb; offer jsonb; ending timestamptz;
  item jsonb; known_check text; blocked boolean; restricted boolean; result jsonb; identity_digest text;
begin
  select * into settings from public.embedding_service_config where singleton for update;
  email:=editorlm_private.verified_trial_account(p_account_id,p_verified_email);
  select a.result into previous from public.editorlm_trial_activations a where account_id=p_account_id;
  if found then return previous; end if;
  -- Login never grants again and does not depend on the HMAC secret being loaded.
  if exists(select 1 from public.editorlm_accounts where id=p_account_id and status='active') then
    return jsonb_build_object('state','existing_account'); end if;
  if p_desktop then settings:=editorlm_private.desktop_trial_settings(settings); end if;
  if not settings.web_trial_mode or not settings.signup_enabled or not settings.grants_enabled then raise exception 'trial_signup_closed'; end if;
  if p_action_id is null or p_terms_version is null or p_privacy_version is null or p_terms_version is distinct from settings.trial_terms_version
    or p_privacy_version is distinct from settings.trial_privacy_version or p_accepted_at is null or not isfinite(p_accepted_at)
    or p_accepted_at>now() or p_accepted_at<now()-interval '15 minutes' then raise exception 'trial_terms_required'; end if;
  offer:=editorlm_private.trial_offer(email,p_group_hash,p_selection,p_desktop);
  if p_plan_id is distinct from (offer->>'plan_id')::uuid or p_plan_revision is distinct from (offer->>'revision')::integer
    then raise exception 'plan_revision_conflict'; end if;
  if p_identity_keys is null or jsonb_typeof(p_identity_keys)<>'array' then raise exception 'trial_identity_unavailable'; end if;
  if jsonb_array_length(p_identity_keys) not between 1 and 10 or p_active_key_id is null
    or not exists(select 1 from jsonb_array_elements(p_identity_keys) x where x->>'key_id'=p_active_key_id)
    or (select count(distinct x->>'key_id') from jsonb_array_elements(p_identity_keys) x)<>jsonb_array_length(p_identity_keys)
    then raise exception 'trial_identity_unavailable'; end if;
  for item in select value from jsonb_array_elements(p_identity_keys) loop
    if jsonb_typeof(item)<>'object' or item->>'key_id' is null or item->>'key_id' !~ '^[a-zA-Z0-9_-]{1,64}$'
      or item->>'digest' is null or item->>'digest' !~ '^[a-f0-9]{64}$'
      or item->>'key_check' is null or item->>'key_check' !~ '^[a-f0-9]{64}$' then raise exception 'trial_identity_unavailable'; end if;
    select key_check into known_check from editorlm_private.trial_identity_keys where key_id=item->>'key_id';
    if found and known_check<>item->>'key_check' then raise exception 'trial_identity_key_changed'; end if;
    insert into editorlm_private.trial_identity_keys(key_id,key_check) values(item->>'key_id',item->>'key_check') on conflict do nothing;
  end loop;
  if exists(select 1 from editorlm_private.trial_identities i join editorlm_private.trial_redemptions r on r.id=i.redemption_id
    where (r.retention_until is null or r.retention_until>now()) and not exists(
      select 1 from jsonb_array_elements(p_identity_keys) x where x->>'key_id'=i.key_id)) then raise exception 'trial_identity_key_missing'; end if;
  select exists(select 1 from jsonb_array_elements(p_identity_keys) x join editorlm_private.trial_identities i
    on i.key_id=x->>'key_id' and i.email_hmac=x->>'digest' join editorlm_private.trial_redemptions r on r.id=i.redemption_id
    where r.retention_until is null or r.retention_until>now()) into blocked;
  -- A blocked domain does not silently grant through an alternate public route.
  restricted:=p_selection<>'invitation' and exists(select 1 from public.editorlm_blocked_grant_domains where domain=split_part(email,'@',2));
  if blocked or restricted then result:=jsonb_build_object('state',case when blocked then 'trial_already_used' else 'trial_not_available' end);
  else
    -- Expired identities do not block even when scheduled cleanup was delayed.
    delete from editorlm_private.trial_redemptions r where r.retention_until<=now() and exists(
      select 1 from editorlm_private.trial_identities i join jsonb_array_elements(p_identity_keys) x
        on i.key_id=x->>'key_id' and i.email_hmac=x->>'digest' where i.redemption_id=r.id);
    insert into editorlm_private.trial_redemptions(id,account_id) values(p_action_id,p_account_id);
    select x->>'digest' into identity_digest from jsonb_array_elements(p_identity_keys) x where x->>'key_id'=p_active_key_id;
    insert into editorlm_private.trial_identities(key_id,email_hmac,redemption_id) values(p_active_key_id,identity_digest,p_action_id);
    ending:=(now() at time zone 'UTC'+case when offer->>'duration_unit'='month' then make_interval(months=>(offer->>'duration_count')::integer)
      else make_interval(days=>(offer->>'duration_count')::integer) end) at time zone 'UTC';
    insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source)
      values(p_action_id,p_account_id,p_plan_id,p_plan_revision,now(),ending,case when p_selection='default' then 'signup' else 'invitation' end);
    if (offer->>'tokens')::bigint>0 then
      perform editorlm_private.post_free_credit(p_action_id,p_account_id,'trial',(offer->>'tokens')::bigint,ending,
        'trial:'||p_account_id::text,'Verified website trial',null,p_action_id);
    end if;
    if p_selection='invitation' then update public.editorlm_trial_invitations set redeemed_by=p_account_id,redeemed_at=now() where id=(offer->>'offer_id')::uuid;
    elsif p_selection='group' then update public.editorlm_trial_groups set redemptions=redemptions+1 where id=(offer->>'offer_id')::uuid; end if;
    result:=jsonb_build_object('state','trial_activated','assignment_id',p_action_id,'plan_id',p_plan_id,'revision',p_plan_revision,
      'tokens',(offer->>'tokens')::bigint,'starts_at',now(),'ends_at',ending);
  end if;
  update public.editorlm_accounts set status='active',updated_at=now() where id=p_account_id;
  perform editorlm_private.sync_plan_capabilities(p_account_id);
  insert into public.editorlm_trial_activations(account_id,action_id,terms_version,privacy_version,accepted_at,result)
    values(p_account_id,p_action_id,p_terms_version,p_privacy_version,p_accepted_at,result);
  return result;
end;
$$;

create function editorlm_web.preview_trial(p_account_id uuid,p_verified_email text,p_group_hash text default null,p_general boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
begin return editorlm_private.preview_trial(p_account_id,p_verified_email,p_group_hash,p_general,false); end $$;

create function editorlm_web.activate_trial(p_account_id uuid,p_verified_email text,p_action_id uuid,p_selection text,
  p_group_hash text,p_plan_id uuid,p_plan_revision integer,p_terms_version text,p_privacy_version text,
  p_accepted_at timestamptz,p_identity_keys jsonb,p_active_key_id text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin return editorlm_private.activate_trial(p_account_id,p_verified_email,p_action_id,p_selection,p_group_hash,p_plan_id,
  p_plan_revision,p_terms_version,p_privacy_version,p_accepted_at,p_identity_keys,p_active_key_id,false); end $$;

create function editorlm_private.retain_trial_identity() returns trigger
language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  if old.deleted_at is null and new.deleted_at is not null then
    update editorlm_private.trial_redemptions set retention_until=new.deleted_at+interval '1 year'
      where account_id=new.id and retention_until is null;
  end if;
  return new;
end;
$$;
create trigger on_editorlm_trial_identity_retention after update of deleted_at on public.editorlm_accounts
  for each row execute function editorlm_private.retain_trial_identity();

create function public.cleanup_editorlm_trial_identities(p_limit integer default 100) returns integer
language plpgsql security definer set search_path='' as $$
declare removed integer;
begin
  perform editorlm_private.require_worker();
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'invalid_page_size'; end if;
  with selected as (select id from editorlm_private.trial_redemptions where retention_until<=now()
    order by retention_until,id limit p_limit for update skip locked)
    delete from editorlm_private.trial_redemptions where id in (select id from selected);
  get diagnostics removed=row_count;
  return removed;
end;
$$;

create function editorlm_web.report_trial_identity_failure(p_code text) returns void
language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  if p_code is null or p_code not in ('trial_identity_unavailable','trial_identity_key_changed','trial_identity_key_missing')
    then raise exception 'invalid_trial_failure'; end if;
  -- Fixed, bounded operational metadata only: no email, digest or secret.
  insert into public.editorlm_incidents(operation_key,code,metrics)
    values('trial-identity:'||p_code||':'||current_date::text,p_code,jsonb_build_object('occurrences',1))
    on conflict(operation_key) do update set resolved_at=null,
      metrics=jsonb_build_object('occurrences',least(2147483647,coalesce((public.editorlm_incidents.metrics->>'occurrences')::bigint,0)+1));
end;
$$;

-- Only aggregate trial-maintenance signals leave the worker boundary. Neither
-- identity material nor account IDs are returned to the scheduler's logs.
create function public.get_editorlm_trial_maintenance_health() returns jsonb
language plpgsql security definer set search_path='' stable as $$
begin
  perform editorlm_private.require_worker();
  return jsonb_build_object(
    'enabled',(select web_trial_mode from public.embedding_service_config where singleton),
    'pending_expiry_accounts',(select count(*) from public.editorlm_accounts a where a.status not in ('closing','deleted')
      and exists(select 1 from public.editorlm_free_allocations f where f.account_id=a.id and f.expires_at<=now()
        and f.tokens>f.used_tokens+f.reserved_tokens+f.cancelled_tokens)),
    'pending_identity_rows',(select count(*) from editorlm_private.trial_redemptions where retention_until<=now()),
    'unresolved_expiry_alerts',(select count(*) from public.editorlm_incidents where resolved_at is null and code='free_allocation_expiry_failed'),
    'unresolved_identity_alerts',(select count(*) from public.editorlm_incidents where resolved_at is null
      and code in ('trial_identity_unavailable','trial_identity_key_changed','trial_identity_key_missing')));
end;
$$;

alter table public.editorlm_trial_activations enable row level security;
alter table public.editorlm_trial_invitations enable row level security;
alter table public.editorlm_trial_groups enable row level security;
revoke all on public.editorlm_trial_activations,public.editorlm_trial_invitations,public.editorlm_trial_groups,
  editorlm_private.trial_identity_keys,editorlm_private.trial_redemptions,editorlm_private.trial_identities,editorlm_private.trial_transfers
  from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on all functions in schema editorlm_private from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function editorlm_web.preview_trial(uuid,text,text,boolean),editorlm_web.report_trial_identity_failure(text),
  editorlm_web.activate_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.preview_trial(uuid,text,text,boolean),editorlm_web.report_trial_identity_failure(text),
  editorlm_web.activate_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text) to editorlm_account_web;
revoke all on function editorlm_web.transfer_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamptz)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function editorlm_web.transfer_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamptz) to editorlm_account_web;
revoke all on function public.admin_get_editorlm_trial_offers(timestamptz,uuid,integer) from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_get_editorlm_trial_offers(timestamptz,uuid,integer) to authenticated;
revoke all on function public.admin_enable_editorlm_web_trials(text,text,uuid,text),
  public.admin_create_editorlm_trial_invitation(text,uuid,timestamptz,uuid,text),
  public.admin_create_editorlm_trial_group(text,text,uuid,timestamptz,integer,uuid,text),
  public.admin_revoke_editorlm_trial_offer(text,uuid,integer,uuid,text),public.cleanup_editorlm_trial_identities(integer)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.admin_enable_editorlm_web_trials(text,text,uuid,text),
  public.admin_create_editorlm_trial_invitation(text,uuid,timestamptz,uuid,text),
  public.admin_create_editorlm_trial_group(text,text,uuid,timestamptz,integer,uuid,text),
  public.admin_revoke_editorlm_trial_offer(text,uuid,integer,uuid,text) to authenticated;
grant execute on function public.cleanup_editorlm_trial_identities(integer) to service_role;
revoke all on function public.get_editorlm_trial_maintenance_health() from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.get_editorlm_trial_maintenance_health() to service_role;
