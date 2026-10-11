-- Fresh-only owner-authorized completion of an already confirmed closure.
-- No caller chooses an account, balance, resource result or retention period.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regprocedure('editorlm_private.finalize_credit_account_closure(uuid,uuid)') is null
    then raise exception 'closure_finalization_requires_fresh_installation'; end if;
end $$;

create function public.finish_editorlm_credit_account_closure(p_action_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' as $$
declare owner_ uuid:=auth.uid();
begin
  if auth.role() is distinct from 'authenticated' or owner_ is null or p_action_id is null
    then raise exception 'closure_action_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  perform 1 from public.editorlm_accounts a join auth.users u on u.id=a.auth_user_id
    where a.id=owner_ and a.auth_user_id=owner_ and u.email_confirmed_at is not null
      and a.status in ('closing','deleted') for update of a;
  if not found then raise exception 'closure_not_pending'; end if;
  -- The existing primitive locks the entitlement and original consent, checks
  -- every financial/resource/legal blocker and posts one exact cancellation.
  -- An acknowledged closure is returned unchanged after response loss.
  perform editorlm_private.record_authenticated_request();
  return editorlm_private.finalize_credit_account_closure(owner_,p_action_id);
end $$;
revoke all on function public.finish_editorlm_credit_account_closure(uuid)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
grant execute on function public.finish_editorlm_credit_account_closure(uuid) to authenticated;
