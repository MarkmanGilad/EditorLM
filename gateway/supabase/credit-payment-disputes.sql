-- Fresh credit installations only. A provider dispute blocks new access;
-- its warning is never treated as proof of a refund or a credit debit.
do $$ begin
  if to_regclass('editorlm_private.baseline_installation') is not null
    or exists(select 1 from auth.users) or exists(select 1 from public.editorlm_accounts)
    or not exists(select 1 from editorlm_private.accounting_contract where unit='microcredits')
    then raise exception 'disputes_require_fresh_installation'; end if;
end $$;

create table editorlm_private.payment_dispute_holds (
  environment text not null,adjustment_id text not null,
  purchase_id uuid not null references editorlm_private.settled_purchases(id),
  account_id uuid not null references public.editorlm_accounts(id),
  observed_at timestamptz not null,projection_sha256 text not null check(projection_sha256 ~ '^[a-f0-9]{64}$'),
  opened_at timestamptz not null default clock_timestamp(),resolved_at timestamptz,last_credit_attempt_at timestamptz,
  primary key(environment,adjustment_id),
  foreign key(environment,adjustment_id,observed_at)
    references editorlm_private.payment_adjustment_observations(environment,adjustment_id,provider_updated_at)
);
create index payment_dispute_account on editorlm_private.payment_dispute_holds(account_id) where resolved_at is null;
revoke all on editorlm_private.payment_dispute_holds
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;

-- Only a confirmed provider chargeback creates the mandatory source-bound
-- debit. Warning and reversal observations remain distinct review evidence.
create function editorlm_private.record_chargeback_credits(p_environment text,p_adjustment text) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare observation editorlm_private.payment_adjustment_observations; preview_ jsonb;
begin
  select * into observation from editorlm_private.effective_adjustment_observations
    where environment=p_environment and adjustment_id=p_adjustment order by provider_updated_at desc limit 1;
  if not found or observation.projection->>'action'<>'chargeback' or observation.projection->>'status'<>'approved' then return; end if;
  if exists(select 1 from editorlm_private.refund_credit_decisions where environment=p_environment and adjustment_id=p_adjustment) then return; end if;
  preview_:=editorlm_private.refund_credit_preview(p_environment,p_adjustment,'cancel_unused');
  insert into editorlm_private.refund_credit_decisions(action_id,environment,adjustment_id,observed_at,observation_sha256,
    purchase_id,actor_id,choice,source,refund_minor,denominator_minor,preview_sha256,reason)
    values(gen_random_uuid(),p_environment,p_adjustment,observation.provider_updated_at,observation.projection_sha256,
      observation.purchase_id,null,'cancel_unused','provider_chargeback',
      (preview_->>'refund_minor')::bigint,(preview_->>'denominator_minor')::bigint,preview_->>'preview_sha256','Provider confirmed chargeback');
  insert into editorlm_private.refund_credit_work(purchase_id,state) values(observation.purchase_id,'queued')
    on conflict(purchase_id) do update set state='queued',requested_at=clock_timestamp();
  perform editorlm_private.apply_purchase_refunds(observation.purchase_id);
end $$;

create function editorlm_private.apply_due_chargebacks(p_limit integer) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare candidate record;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'refund_limit_invalid'; end if;
  perform 1 from public.embedding_service_config where singleton for share;
  for candidate in select h.* from editorlm_private.payment_dispute_holds h
    join public.editorlm_accounts a on a.id=h.account_id
    join editorlm_private.adjustment_observation_versions o on (o.environment,o.adjustment_id,o.provider_updated_at)=(h.environment,h.adjustment_id,h.observed_at) and o.projection_sha256=h.projection_sha256
    where o.projection->>'action'='chargeback' and o.projection->>'status'='approved'
      and not exists(select 1 from editorlm_private.refund_credit_decisions d where d.environment=h.environment and d.adjustment_id=h.adjustment_id)
    order by h.last_credit_attempt_at nulls first,h.environment,h.adjustment_id limit p_limit for update of a skip locked loop
    update editorlm_private.payment_dispute_holds set last_credit_attempt_at=clock_timestamp()
      where environment=candidate.environment and adjustment_id=candidate.adjustment_id;
    begin
      perform editorlm_private.record_chargeback_credits(candidate.environment,candidate.adjustment_id);
      update public.editorlm_incidents set resolved_at=clock_timestamp()
        where operation_key='paid-review:chargeback:'||candidate.environment||':'||candidate.adjustment_id
          and code='chargeback_credit_review_required' and resolved_at is null;
    exception when others then
      insert into public.editorlm_incidents(operation_key,account_id,code)
        values('paid-review:chargeback:'||candidate.environment||':'||candidate.adjustment_id,candidate.account_id,'chargeback_credit_review_required')
        on conflict(operation_key) do update set resolved_at=null;
    end;
  end loop;
end $$;

create function editorlm_private.observe_payment_dispute() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare owner_ uuid; latest_ editorlm_private.payment_adjustment_observations;
begin
  if new.projection->>'action' not in ('chargeback','chargeback_reverse','chargeback_warning','chargeback_warning_reverse') then
    return new;
  end if;
  select account_id into owner_ from editorlm_private.settled_purchases where id=new.purchase_id;
  -- The event writer already owns this lock, before the event/observation.
  perform 1 from public.editorlm_accounts where id=owner_ for update;
  select * into latest_ from editorlm_private.effective_adjustment_observations
    where environment=new.environment and adjustment_id=new.adjustment_id order by provider_updated_at desc limit 1;
  if latest_.provider_updated_at<>new.provider_updated_at then return new; end if;
  insert into editorlm_private.payment_dispute_holds(environment,adjustment_id,purchase_id,account_id,observed_at,projection_sha256)
    values(new.environment,new.adjustment_id,new.purchase_id,owner_,new.provider_updated_at,new.projection_sha256)
    on conflict(environment,adjustment_id) do update set observed_at=excluded.observed_at,
      projection_sha256=excluded.projection_sha256,resolved_at=null;
  -- Closing/deleted identities must never be revived by provider events.
  update public.editorlm_accounts set status='suspended',updated_at=clock_timestamp()
    where id=owner_ and status in ('active','invited');
  insert into public.editorlm_incidents(operation_key,account_id,code,metrics)
    values('payment-dispute:'||new.environment||':'||new.adjustment_id,owner_,'payment_dispute_review_required',
      jsonb_build_object('environment',new.environment,'adjustment_id',new.adjustment_id,'purchase_id',new.purchase_id))
    on conflict(operation_key) do update set resolved_at=null,code=excluded.code;
  -- Reviewing evidence can re-establish a dispute hold, but the review is not
  -- consent to post money. Normal chargeback reconciliation remains separate.
  if tg_nargs>0 and tg_argv[0]='review_only' then return new; end if;
  begin
    perform editorlm_private.record_chargeback_credits(new.environment,new.adjustment_id);
  exception when others then
    -- Preserve the suspension/evidence even when contradictory money or a
    -- failed ledger write prevents the financial part. No partial debit.
    insert into public.editorlm_incidents(operation_key,account_id,code)
      values('paid-review:chargeback:'||new.environment||':'||new.adjustment_id,owner_,'chargeback_credit_review_required')
      on conflict(operation_key) do update set resolved_at=null;
  end;
  return new;
end $$;
create trigger payment_adjustment_dispute after insert on editorlm_private.payment_adjustment_observations
  for each row execute function editorlm_private.observe_payment_dispute();

-- Existing administrator/reactivation and account-closing routes cannot bypass
-- unresolved financial evidence. A later reviewed disposition must clear the
-- hold under the account lock before the separate administrator reactivation.
create function editorlm_private.guard_payment_dispute_access() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.status in ('active','deleted') and old.status is distinct from new.status and exists(
    select 1 from editorlm_private.payment_dispute_holds where account_id=new.id and resolved_at is null)
    then raise exception 'payment_dispute_review_required'; end if;
  return new;
end $$;
create trigger payment_dispute_access before update of status on public.editorlm_accounts
  for each row execute function editorlm_private.guard_payment_dispute_access();
revoke all on function editorlm_private.observe_payment_dispute(),editorlm_private.guard_payment_dispute_access(),
  editorlm_private.record_chargeback_credits(text,text),editorlm_private.apply_due_chargebacks(integer)
  from public,anon,authenticated,service_role,editorlm_account_web,editorlm_payment_worker,editorlm_payment_monitor;
