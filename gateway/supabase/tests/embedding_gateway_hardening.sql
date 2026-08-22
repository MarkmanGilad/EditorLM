begin;

create extension if not exists pgtap with schema extensions;
select plan(23);

insert into auth.users (
  id, email, aud, role, encrypted_password, created_at, updated_at
) values (
  '77000000-0000-4000-8000-000000000001',
  'stage7-gateway-test@example.invalid',
  'authenticated',
  'authenticated',
  '',
  now(),
  now()
);

update public.editorlm_accounts
  set status = 'active'
  where id = '77000000-0000-4000-8000-000000000001';
update public.embedding_entitlements
  set allowance_tokens = 10000
  where account_id = '77000000-0000-4000-8000-000000000001';

select set_config('request.jwt.claim.sub', '77000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

create temp table first_reservation as
  select * from public.reserve_embedding_request(
    '77000000-0000-4000-8000-000000000101', 100, 1
  );
select is((select should_execute from first_reservation), true, 'new reservation may execute');
select is((select state::text from first_reservation), 'reserved', 'new request is reserved');
select is(
  (select reserved_tokens from public.embedding_entitlements where account_id = auth.uid()),
  100::bigint,
  'new reservation updates the entitlement'
);

select lives_ok(
  $$select public.release_embedding_request('77000000-0000-4000-8000-000000000101')$$,
  'reserved request can be released'
);
select is(
  (select state::text from public.embedding_requests where account_id = auth.uid() and request_id = '77000000-0000-4000-8000-000000000101'),
  'released',
  'released request records its state'
);
select is(
  (select reserved_tokens from public.embedding_entitlements where account_id = auth.uid()),
  0::bigint,
  'release returns the reservation'
);

create temp table retry_reservation as
  select * from public.reserve_embedding_request(
    '77000000-0000-4000-8000-000000000101', 120, 2
  );
select is((select should_execute from retry_reservation), true, 'released retry obtains a fresh executable reservation');
select is(
  (select reserved_tokens from public.embedding_entitlements where account_id = auth.uid()),
  120::bigint,
  'released retry reserves its new amount'
);

create temp table duplicate_reservation as
  select * from public.reserve_embedding_request(
    '77000000-0000-4000-8000-000000000101', 120, 2
  );
select is((select should_execute from duplicate_reservation), false, 'second in-flight reservation cannot execute');
select is(
  (select reserved_tokens from public.embedding_entitlements where account_id = auth.uid()),
  120::bigint,
  'in-flight duplicate does not reserve twice'
);

select lives_ok(
  $$select public.complete_embedding_request('77000000-0000-4000-8000-000000000101', 100)$$,
  'reserved request can settle within its reservation'
);
select results_eq(
  $$select state::text, actual_tokens from public.embedding_requests where account_id = auth.uid() and request_id = '77000000-0000-4000-8000-000000000101'$$,
  $$values ('completed'::text, 100::integer)$$,
  'successful settlement completes the request once'
);
select results_eq(
  $$select used_tokens, reserved_tokens from public.embedding_entitlements where account_id = auth.uid()$$,
  $$values (100::bigint, 0::bigint)$$,
  'successful settlement moves only actual usage'
);

create temp table completed_duplicate as
  select * from public.reserve_embedding_request(
    '77000000-0000-4000-8000-000000000101', 120, 2
  );
select is((select should_execute from completed_duplicate), false, 'completed request cannot execute again');

create temp table capped_reservation as
  select * from public.reserve_embedding_request(
    '77000000-0000-4000-8000-000000000102', 10, 1
  );
select throws_like(
  $$select public.complete_embedding_request('77000000-0000-4000-8000-000000000102', 11)$$,
  '%exceeds its safe reservation%',
  'actual usage above reservation is rejected'
);
select results_eq(
  $$select state::text, reserved_tokens from public.embedding_requests where account_id = auth.uid() and request_id = '77000000-0000-4000-8000-000000000102'$$,
  $$values ('reserved'::text, 10::integer)$$,
  'failed over-settlement leaves the reservation recoverable'
);

select is(
  (select min(remaining) from (select public.consume_embedding_rate_limit() as remaining from generate_series(1, 30)) attempts),
  0,
  'thirty beta attempts are accepted in one window'
);
select throws_like(
  $$select public.consume_embedding_rate_limit()$$,
  '%rate limit exceeded%',
  'the thirty-first beta attempt is rejected'
);

create temp table recovery_reservation as
  select * from public.reserve_embedding_recovery(
    '77000000-0000-4000-8000-000000000101',
    '77000000-0000-4000-8000-000000000103',
    120,
    2
  );
select is((select should_execute from recovery_reservation), true, 'one lost-response recovery may execute');
select results_eq(
  $$select used_tokens, reserved_tokens from public.embedding_entitlements where account_id=auth.uid()$$,
  $$values (100::bigint, 10::bigint)$$,
  'EditorLM-funded recovery does not reserve user allowance'
);
select lives_ok(
  $$select public.complete_embedding_request('77000000-0000-4000-8000-000000000103', 100)$$,
  'EditorLM-funded recovery can complete'
);
select results_eq(
  $$select used_tokens, reserved_tokens from public.embedding_entitlements where account_id=auth.uid()$$,
  $$values (100::bigint, 10::bigint)$$,
  'EditorLM-funded recovery does not settle against user allowance'
);
select throws_like(
  $$select * from public.reserve_embedding_recovery('77000000-0000-4000-8000-000000000101', '77000000-0000-4000-8000-000000000104', 120, 2)$$,
  '%embedding_requests_one_recovery%',
  'a completed request receives at most one EditorLM-funded recovery'
);

select * from finish();
rollback;
