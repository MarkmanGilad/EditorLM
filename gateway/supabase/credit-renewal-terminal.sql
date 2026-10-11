-- Fresh baseline only. A verified terminal subscription makes outstanding
-- next-renewal requests inapplicable, without guessing their earlier outcome.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or to_regclass('editorlm_private.renewal_payment_resolutions') is null
    then raise exception 'renewal_terminal_requires_fresh_installation'; end if;
end $$;

alter table editorlm_private.renewal_change_preparations drop constraint renewal_change_preparations_state_check;
alter table editorlm_private.renewal_change_preparations add constraint renewal_change_preparations_state_check
  check(state in ('waiting','quoted','accepted','cancelled','expired','dispatching','uncertain','observed',
    'rejected','scheduled','applied','superseded','subscription_ended'));

create or replace function editorlm_private.guard_renewal_preparation() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op<>'UPDATE' or (to_jsonb(new)-'state') is distinct from (to_jsonb(old)-'state')
    or (new.state<>old.state and not ((old.state='waiting' and new.state in ('quoted','cancelled','expired'))
      or (old.state='quoted' and new.state in ('accepted','cancelled','expired'))
      or (old.state='accepted' and new.state in ('cancelled','expired','dispatching'))
      or (old.state='dispatching' and new.state in ('uncertain','observed','rejected'))
      or (old.state in ('dispatching','uncertain','observed') and new.state='scheduled')
      or (old.state='scheduled' and new.state in ('applied','superseded'))
      or (old.state in ('waiting','quoted','accepted','dispatching','uncertain','observed','scheduled')
        and new.state='subscription_ended')))
    then raise exception 'renewal_preparation_immutable'; end if;
  return new;
end $$;

create table editorlm_private.renewal_change_endings (
  preparation_id uuid primary key references editorlm_private.renewal_change_preparations(id),
  read_id uuid not null references editorlm_private.subscription_results(read_id),
  previous_state text not null,
  ended_at timestamptz not null check(isfinite(ended_at)),
  recorded_at timestamptz not null default clock_timestamp()
);
create trigger renewal_ending_immutable before update or delete or truncate on editorlm_private.renewal_change_endings
  for each statement execute function editorlm_private.guard_payment_event();
revoke all on editorlm_private.renewal_change_endings
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

create function editorlm_private.finish_ended_renewal_changes() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare ticket editorlm_private.subscription_reads; sub editorlm_private.payment_subscriptions;
  item editorlm_private.renewal_change_preparations;
begin
  if new.observation->>'state' is distinct from 'ended' then return new; end if;
  select * into ticket from editorlm_private.subscription_reads where id=new.read_id;
  select * into sub from editorlm_private.payment_subscriptions
    where (environment,subscription_id,account_id)=(ticket.environment,ticket.subscription_id,ticket.account_id);
  if not found or sub.state<>'ended' or sub.ended_at is null
    or new.result->>'state' is distinct from 'ended'
    or sub.ended_at is distinct from (new.observation->>'ended_at')::timestamptz
    then raise exception 'renewal_terminal_receipt_invalid'; end if;
  -- apply_subscription_observation already holds the account lock and has
  -- validated ownership, lease, current revision and paid-period protection.
  for item in select * from editorlm_private.renewal_change_preparations
    where (environment,subscription_id,account_id)=(sub.environment,sub.subscription_id,sub.account_id)
      and state in ('waiting','quoted','accepted','dispatching','uncertain','observed','scheduled')
    order by created_at,id for update loop
    insert into editorlm_private.renewal_change_endings(preparation_id,read_id,previous_state,ended_at)
      values(item.id,new.read_id,item.state,sub.ended_at);
    update editorlm_private.renewal_change_preparations set state='subscription_ended' where id=item.id;
  end loop;
  return new;
end $$;
create trigger finish_ended_renewal_changes after insert on editorlm_private.subscription_results
  for each row execute function editorlm_private.finish_ended_renewal_changes();
revoke all on function editorlm_private.finish_ended_renewal_changes()
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
