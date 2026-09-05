-- One inline mail attempt for incidents produced by a verified embedding
-- request. This is not an outbox, retry job, scheduler or delivery webhook.
-- Mail transport failure never rolls back the already committed settlement.

create table editorlm_private.alert_mail_counter (
  singleton boolean primary key default true check (singleton),
  utc_day date not null default (now() at time zone 'UTC')::date,
  attempts integer not null default 0 check (attempts >= 0),
  daily_limit integer not null default 20 check (daily_limit between 1 and 50)
);
insert into editorlm_private.alert_mail_counter(singleton) values(true);
revoke all on editorlm_private.alert_mail_counter from public, anon, authenticated, service_role, editorlm_account_web;

create function public.claim_editorlm_incident_mail(p_account_id uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare counter editorlm_private.alert_mail_counter%rowtype;
  selected_keys text[]; notification uuid := gen_random_uuid(); events jsonb;
begin
  perform editorlm_private.require_worker();
  if p_account_id is null or p_request_id is null then raise exception 'invalid_incident_scope'; end if;
  -- Identity and metrics are taken only from durable server incidents, never
  -- from a caller-supplied email body, recipient, amount or incident code.
  select * into counter from editorlm_private.alert_mail_counter where singleton for update;
  if not found then raise exception 'alert_configuration_invalid'; end if;
  select array_agg(operation_key order by operation_key) into selected_keys from (
    select operation_key from public.editorlm_incidents
    where trigger_account_id = p_account_id and trigger_request_id = p_request_id
      and resolved_at is null and mail_status is null
    order by operation_key limit 5 for update) selected;
  if selected_keys is null then return jsonb_build_object('state', 'none'); end if;
  if counter.utc_day <> current_date then
    update editorlm_private.alert_mail_counter set utc_day = current_date, attempts = 0 where singleton returning * into counter;
  end if;
  if counter.attempts >= counter.daily_limit then
    update public.editorlm_incidents set mail_attempt_id = notification, mail_attempted_at = now(),
      mail_status = 'quota_suppressed', mail_error_code = 'email_quota_exhausted'
      where operation_key = any(selected_keys);
    return jsonb_build_object('state', 'quota_suppressed');
  end if;
  update editorlm_private.alert_mail_counter set attempts = attempts + 1 where singleton;
  update public.editorlm_incidents set mail_attempt_id = notification, mail_attempted_at = now(), mail_status = 'attempting'
    where operation_key = any(selected_keys);
  select jsonb_agg(jsonb_build_object('code', code, 'account_id', account_id,
    'created_at', created_at, 'metrics', metrics) order by operation_key) into events
    from public.editorlm_incidents where operation_key = any(selected_keys);
  return jsonb_build_object('state', 'claimed', 'notification_id', notification, 'events', events);
end;
$$;

create function public.complete_editorlm_incident_mail(
  p_account_id uuid, p_request_id uuid, p_notification_id uuid, p_outcome text
) returns text language plpgsql security definer set search_path = '' as $$
declare previous text;
begin
  perform editorlm_private.require_worker();
  if p_account_id is null or p_request_id is null or p_notification_id is null
    or p_outcome is null or p_outcome not in ('accepted', 'rejected', 'unknown') then raise exception 'invalid_incident_outcome'; end if;
  -- Same global lock as claim; no account/entitlement mutation or lock here.
  perform 1 from editorlm_private.alert_mail_counter where singleton for update;
  select mail_status into previous from public.editorlm_incidents
    where trigger_account_id = p_account_id and trigger_request_id = p_request_id and mail_attempt_id = p_notification_id limit 1;
  if not found then raise exception 'incident_attempt_not_found'; end if;
  if previous <> 'attempting' then
    if previous <> p_outcome then raise exception 'incident_outcome_conflict'; end if;
    return previous;
  end if;
  update public.editorlm_incidents set mail_status = p_outcome,
    -- Acceptance is not proof of delivery. notified_at remains reserved for
    -- verified delivery evidence, not merely the HTTP send response.
    mail_error_code = case p_outcome when 'rejected' then 'provider_rejected'
      when 'unknown' then 'provider_outcome_unknown' else null end
    where trigger_account_id = p_account_id and trigger_request_id = p_request_id and mail_attempt_id = p_notification_id;
  return p_outcome;
end;
$$;

revoke all on function public.claim_editorlm_incident_mail(uuid, uuid) from public, anon, authenticated, editorlm_account_web;
revoke all on function public.complete_editorlm_incident_mail(uuid, uuid, uuid, text) from public, anon, authenticated, editorlm_account_web;
grant execute on function public.claim_editorlm_incident_mail(uuid, uuid) to service_role;
grant execute on function public.complete_editorlm_incident_mail(uuid, uuid, uuid, text) to service_role;
