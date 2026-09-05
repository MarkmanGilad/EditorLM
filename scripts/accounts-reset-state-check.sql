-- Read-only diagnostic after an uncertain or failed beta replacement.
-- Safe whether the old schema, the new schema or neither exists.
-- No user identities, invitation addresses, tokens or function bodies returned.
select
  current_setting('server_version') as postgres_version,
  current_user::text as database_role,
  (select count(*) from auth.users) as auth_users,
  to_regclass('public.editorlm_accounts')::text as accounts_table,
  to_regclass('public.editorlm_invites')::text as invitations_table,
  to_regclass('public.capability_releases')::text as releases_table,
  to_regclass('editorlm_private.baseline_installation')::text as baseline_receipt,
  to_regclass('editorlm_private.beta_reset_installation')::text as replacement_receipt,
  (select count(*) from pg_catalog.pg_tables where schemaname='public') as public_table_count,
  (select count(*) from pg_catalog.pg_attribute
    where attrelid=to_regclass('public.editorlm_accounts') and attname='auth_user_id' and not attisdropped
  ) as new_account_identity_column,
  coalesce((select jsonb_agg(jsonb_build_object('name', t.tgname, 'enabled', t.tgenabled::text)
    order by t.tgname) from pg_catalog.pg_trigger t
    where t.tgrelid='auth.users'::regclass and not t.tgisinternal), '[]'::jsonb) as auth_triggers,
  coalesce((select jsonb_agg(jsonb_build_object('name', e.evtname, 'event', e.evtevent,
    'enabled', e.evtenabled::text, 'function', e.evtfoid::regprocedure::text)
    order by e.evtname) from pg_catalog.pg_event_trigger e), '[]'::jsonb) as ddl_event_triggers;
