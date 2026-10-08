-- Access/extension requests are separate from credit requests. No files, free
-- text or automatic grant enters this route; the existing administrator acts.
create table public.editorlm_trial_access_requests (
  id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  status text not null default 'pending' check(status in ('pending','resolved','declined','closed')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index editorlm_trial_access_one_pending on public.editorlm_trial_access_requests(account_id) where status='pending';
create index editorlm_trial_access_queue on public.editorlm_trial_access_requests(created_at,id) where status='pending';
create table editorlm_private.trial_access_request_receipts (
  action_id uuid primary key,
  account_id uuid not null references public.editorlm_accounts(id) on delete cascade,
  request_id uuid not null references public.editorlm_trial_access_requests(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index trial_access_receipt_account_time on editorlm_private.trial_access_request_receipts(account_id,created_at);

create function public.request_editorlm_trial_access(p_action_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid; receipt editorlm_private.trial_access_request_receipts%rowtype;
begin
  perform editorlm_private.record_authenticated_request();
  if p_action_id is null then raise exception 'invalid_action'; end if;
  perform editorlm_private.active_account(auth.uid());
  -- Serialize an operation ID even if two different owners submit it.
  perform pg_advisory_xact_lock(hashtextextended('trial-access:'||p_action_id::text,0));
  select * into receipt from editorlm_private.trial_access_request_receipts where action_id=p_action_id;
  if found then
    if receipt.account_id<>auth.uid() then raise exception 'action_conflict'; end if;
    return receipt.request_id;
  end if;
  if (select count(*) from editorlm_private.trial_access_request_receipts where account_id=auth.uid() and created_at>now()-interval '1 day')>=30
    then raise exception 'trial_request_rate_limited'; end if;
  select id into result from public.editorlm_trial_access_requests where account_id=auth.uid() and status='pending';
  if result is null then
    result:=p_action_id;
    insert into public.editorlm_trial_access_requests(id,account_id) values(result,auth.uid());
  end if;
  insert into editorlm_private.trial_access_request_receipts(action_id,account_id,request_id) values(p_action_id,auth.uid(),result);
  return result;
end;
$$;

create function public.get_current_editorlm_trial_request() returns jsonb
language plpgsql security definer set search_path='' volatile as $$
begin
  perform editorlm_private.record_authenticated_request();
  if auth.uid() is null or not exists(select 1 from public.editorlm_accounts where id=auth.uid() and auth_user_id=auth.uid() and status<>'deleted')
    then raise exception 'account_not_found'; end if;
  return (select jsonb_build_object('id',id,'status',status,'created_at',created_at,'resolved_at',resolved_at)
    from public.editorlm_trial_access_requests where account_id=auth.uid() order by created_at desc,id desc limit 1);
end;
$$;

create function public.admin_get_editorlm_trial_requests(p_after_at timestamptz default null,p_after_id uuid default null,p_limit integer default 25) returns jsonb
language plpgsql security definer set search_path='' stable as $$
declare actor uuid:=editorlm_private.require_admin();
begin
  if p_limit is null or p_limit not between 1 and 100 or (p_after_at is null)<>(p_after_id is null)
    or p_after_at is not null and not isfinite(p_after_at) then raise exception 'invalid_page_size'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by created_at,id),'[]'::jsonb) from (
    select q.id,q.account_id,q.created_at,u.email from public.editorlm_trial_access_requests q
      join public.editorlm_accounts a on a.id=q.account_id join auth.users u on u.id=a.auth_user_id
    where q.status='pending' and (p_after_at is null or (q.created_at,q.id)>(p_after_at,p_after_id))
    order by q.created_at,q.id limit p_limit) r);
end;
$$;

create function public.admin_close_editorlm_trial_request(p_request_id uuid,p_action_id uuid,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=editorlm_private.billing_admin_begin(p_action_id,p_reason); target uuid; previous text; state text;
  action text:=editorlm_private.billing_action('close_trial_request',jsonb_build_array(p_request_id));
begin
  select account_id into target from public.editorlm_trial_access_requests where id=p_request_id;
  if target is null then raise exception 'trial_request_unavailable'; end if;
  previous:=editorlm_private.get_admin_operation_result('billing:'||p_action_id::text,actor,target,action,p_reason);
  if previous is not null then return previous::jsonb; end if;
  perform 1 from public.editorlm_accounts where id=target for update;
  select status into state from public.editorlm_trial_access_requests where id=p_request_id for update;
  if state<>'pending' then raise exception 'trial_request_already_handled'; end if;
  update public.editorlm_trial_access_requests set status='declined',resolved_at=now() where id=p_request_id;
  return editorlm_private.billing_admin_finish(p_action_id,actor,target,action,p_reason,
    jsonb_build_object('request_id',p_request_id,'status','declined'));
end;
$$;

create function editorlm_private.resolve_trial_access_request() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.revoked_at is null and new.starts_at<=now() and new.ends_at>now()
    and (tg_op='INSERT' or new.ends_at>old.ends_at)
    and exists(select 1 from public.editorlm_plan_versions where plan_id=new.plan_id and revision=new.plan_revision and kind='trial') then
    update public.editorlm_trial_access_requests set status='resolved',resolved_at=now() where account_id=new.account_id and status='pending';
  end if;
  return new;
end;
$$;
create trigger on_editorlm_trial_access_granted after insert or update on public.editorlm_plan_assignments
  for each row execute function editorlm_private.resolve_trial_access_request();

create function editorlm_private.close_trial_access_request() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status in ('closing','deleted') then
    update public.editorlm_trial_access_requests set status='closed',resolved_at=now() where account_id=new.id and status='pending';
  end if;
  return new;
end;
$$;
create trigger on_editorlm_trial_access_closed after update of status on public.editorlm_accounts
  for each row execute function editorlm_private.close_trial_access_request();

alter table public.editorlm_trial_access_requests enable row level security;
revoke all on public.editorlm_trial_access_requests,editorlm_private.trial_access_request_receipts from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on all functions in schema editorlm_private from public,anon,authenticated,service_role,editorlm_account_web;
revoke all on function public.request_editorlm_trial_access(uuid),public.get_current_editorlm_trial_request(),
  public.admin_get_editorlm_trial_requests(timestamptz,uuid,integer),public.admin_close_editorlm_trial_request(uuid,uuid,text)
  from public,anon,authenticated,service_role,editorlm_account_web;
grant execute on function public.request_editorlm_trial_access(uuid),public.get_current_editorlm_trial_request(),
  public.admin_get_editorlm_trial_requests(timestamptz,uuid,integer),public.admin_close_editorlm_trial_request(uuid,uuid,text) to authenticated;
