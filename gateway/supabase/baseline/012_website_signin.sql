-- Website-owned PKCE and consent are encrypted, short-lived flow records.
-- Extending the discriminator does not rewrite or convert existing records.
alter table editorlm_web.records drop constraint records_purpose_check;
alter table editorlm_web.records add constraint records_purpose_check check (purpose in (
  'email_signin','email_view','desktop_handoff','browser_flow','browser_candidate',
  'browser_session','mfa_setup','website_signin','website_trial','desktop_signin','desktop_candidate'));

-- Only the restricted website role may inspect routing policy. Never expose
-- account-existence or domain decisions through an anonymous HTTP response.
create function editorlm_web.signin_policy(p_email text default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,editorlm_private as $$
declare settings public.embedding_service_config%rowtype; known boolean:=false; allowed boolean:=false;
begin
  select * into settings from public.embedding_service_config where singleton;
  if p_email is not null then
    if length(p_email)>254 or p_email<>lower(btrim(p_email)) or p_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+$'
      then raise exception 'sign_in_request_invalid'; end if;
    known:=exists(select 1 from auth.users where lower(email)=p_email and email_confirmed_at is not null);
    allowed:=settings.signup_enabled and settings.grants_enabled
      and (not exists(select 1 from public.editorlm_blocked_grant_domains where domain=split_part(p_email,'@',2))
        or exists(select 1 from public.editorlm_trial_invitations where email=p_email
          and revoked_at is null and redeemed_by is null and expires_at>statement_timestamp()));
  end if;
  return jsonb_build_object('web_trial_mode',settings.web_trial_mode,
    'registration_open',settings.signup_enabled and settings.grants_enabled,
    'send_allowed',known or allowed,'create_user',not known and allowed);
end;
$$;
revoke all on function editorlm_web.signin_policy(text) from public,anon,authenticated,service_role;
grant execute on function editorlm_web.signin_policy(text) to editorlm_account_web;
