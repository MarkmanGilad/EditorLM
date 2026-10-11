-- Fresh credit installation only: recipient authorization stays in the new account project.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'fresh_credit_baseline_required'; end if;
end $$;

create function public.resolve_editorlm_transfer_recipient(p_email text)
returns uuid
language plpgsql security definer set search_path = '' volatile
as $$
declare recipient uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from auth.users where id=auth.uid()
      and email_confirmed_at is not null and deleted_at is null
  ) then
    raise exception 'authentication_required' using errcode='42501';
  end if;
  if (public.get_current_editorlm_credit_billing() #>> '{overview,status}') is distinct from 'active' then
    raise exception 'cloud_access_unavailable' using errcode='42501';
  end if;
  if p_email is null or length(p_email)>254 then
    raise exception 'transfer_request_invalid' using errcode='22023';
  end if;
  select id into recipient from auth.users
    where lower(email)=lower(p_email) and email_confirmed_at is not null and deleted_at is null;
  return recipient;
end;
$$;
revoke all on function public.resolve_editorlm_transfer_recipient(text)
  from public, anon, authenticated, service_role, editorlm_account_web, editorlm_payment_worker, editorlm_payment_monitor;
grant execute on function public.resolve_editorlm_transfer_recipient(text) to authenticated;

