begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

insert into auth.users (id, email, aud, role, encrypted_password, created_at, updated_at)
values ('79000000-0000-4000-8000-000000000001', 'capabilities@example.invalid', 'authenticated', 'authenticated', '', now(), now());
select is((select status::text from public.editorlm_accounts where id = '79000000-0000-4000-8000-000000000001'), 'invited', 'capability provisioning preserves invitation-only signup');
update public.editorlm_accounts set status = 'active'
where id = '79000000-0000-4000-8000-000000000001';
select set_config('request.jwt.claim.sub', '79000000-0000-4000-8000-000000000001', true);

select ok(exists(select 1 from public.skill_entitlements where account_id = auth.uid()), 'active account receives core skill eligibility');
select ok(exists(select 1 from public.account_capability_entitlements where account_id = auth.uid() and capability_id = 'medical.il-disability'), 'active account receives optional eligibility, not project activation');
insert into public.capability_releases (capability_id, version, status, signed_envelope)
values ('medical.il-disability', '999.0.0', 'published', '{"fixture":"database lifecycle only"}');
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'allowed', 'eligible published version allowed');
set local role authenticated;
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'allowed', 'authenticated role can call the authorization RPC');
reset role;
update public.account_capability_entitlements set expires_at = now() - interval '1 minute' where account_id = auth.uid() and capability_id = 'medical.il-disability';
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'capability_entitlement_required', 'expired capability access is denied');
update public.account_capability_entitlements set expires_at = null, eligible = false where account_id = auth.uid() and capability_id = 'medical.il-disability';
update public.editorlm_accounts set status = 'active' where id = auth.uid();
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'capability_entitlement_required', 'reprovisioning never overrides disabled eligibility');
select is((select count(*) from public.account_capability_entitlements where account_id = auth.uid() and capability_id = 'medical.il-disability'), 1::bigint, 'repeated provisioning is idempotent');
update public.account_capability_entitlements set eligible = true where account_id = auth.uid() and capability_id = 'medical.il-disability';
update public.editorlm_accounts set status = 'suspended' where id = auth.uid();
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'capability_entitlement_required', 'suspended accounts lose access');
update public.editorlm_accounts set status = 'active' where id = auth.uid();
select set_config('request.jwt.claim.sub', '', true);
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'unauthenticated', 'missing account identity is denied');
select set_config('request.jwt.claim.sub', '79000000-0000-4000-8000-000000000001', true);
select throws_ok($$update public.capability_releases set signed_envelope = '{}' where capability_id = 'medical.il-disability' and version = '999.0.0'$$, 'P0001', 'capability_release_immutable', 'published bytes cannot be changed');
select throws_ok($$delete from public.capability_releases where capability_id = 'medical.il-disability' and version = '999.0.0'$$, 'P0001', 'capability_release_immutable', 'release history cannot be deleted');
select throws_ok($$truncate public.capability_releases$$, 'P0001', 'capability_release_immutable', 'release history cannot be truncated');
insert into public.capability_catalog (capability_id, category) values ('expertise.trigger-test', 'expertise');
select ok(not exists(select 1 from public.account_capability_entitlements where account_id = auth.uid() and capability_id = 'expertise.trigger-test'), 'catalog insertion does not grant new expertise to every active account');
update public.skill_entitlements set enabled = false where account_id = auth.uid();
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'capability_entitlement_required', 'base entitlement remains mandatory');
update public.skill_entitlements set enabled = true where account_id = auth.uid();
update public.capability_releases set status = 'revoked', revoked_at = now() where capability_id = 'medical.il-disability' and version = '999.0.0';
select is(public.authorize_capability_request('medical.il-disability', '999.0.0'), 'capability_release_revoked', 'revocation stops authorization');
select throws_ok($$update public.capability_releases set status = 'published', revoked_at = null where capability_id = 'medical.il-disability' and version = '999.0.0'$$, 'P0001', 'capability_release_revoked', 'revocation is irreversible');
select ok(not exists(select 1 from public.list_capability_releases() where version = '999.0.0'), 'revoked version is not advertised');
select ok(not has_table_privilege('authenticated', 'public.capability_releases', 'INSERT'), 'client cannot publish releases directly');
select ok(not has_table_privilege('authenticated', 'public.account_capability_entitlements', 'SELECT'), 'client cannot read other accounts eligibility');
select ok(not has_table_privilege('authenticated', 'public.capability_catalog', 'SELECT'), 'client cannot read the catalog table directly');

select * from finish();
rollback;
