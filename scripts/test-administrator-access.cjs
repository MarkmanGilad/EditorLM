// Real PostgreSQL fixture; only invoked by the localhost-only account runner.
const assert = require('node:assert/strict');
async function testAdministratorAccess({ sql, asRole, check }) {
  const id = n => `87000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const owner = id(1), member = id(2), track = id(3), plan = id(4);
  const call = statement => asRole('authenticated', owner, statement, 'aal2');
  const snapshot = (who = owner, version = '_v2') => asRole('authenticated', who,
    `select public.get_current_editorlm_billing${version}()`).then(JSON.parse);
  const worker = statement => asRole('service_role', owner, statement);
  const reserve = n => worker(`select public.reserve_embedding_request('${owner}','${id(n)}',100,1,repeat('a',64))`).then(JSON.parse);
  const capability = () => asRole('authenticated', owner, "select public.authorize_capability_request('medical.il-disability','1.4.0')");
  const before = JSON.parse(await sql('select row_to_json(c) from public.embedding_service_config c'));
  const oldAccount = await sql("select pg_get_functiondef('public.get_current_editorlm_account()'::regprocedure)");
  try {
    await sql(`update public.embedding_service_config set legacy_entitlement_fallback_enabled=false,provider_paused=false,grants_enabled=false;
      insert into auth.users(id,email,email_confirmed_at) values('${owner}','administrator-fixture@example.invalid',now()),('${member}','member-fixture@example.invalid',now());
      update public.editorlm_accounts set status='active' where id in ('${owner}','${member}');
      insert into public.editorlm_admins(account_id) values('${owner}');
      select editorlm_private.post_credit('${owner}','admin_manual_grant',1000,'administrator-fixture-initial','fixture');`);
    await check('administrator access is protected, requires verified active identity and preserves old billing contracts', async () => {
      for (const role of ['anon','service_role','editorlm_account_web']) {
        await assert.rejects(asRole(role, owner, 'select public.get_current_editorlm_billing_v2()'), /permission denied/);
      }
      await assert.rejects(call(`select editorlm_private.administrator_access('${owner}')`), /permission denied/);
      const actual = await snapshot(), old = await snapshot(owner, '');
      assert.equal(actual.plan.administrator_access, true);
      assert.equal(actual.plan.assignment, null);
      assert.equal(actual.plan.legacy_fallback, false);
      assert.equal(actual.plan_active, true);
      assert.equal(actual.plan.service_allowed, true);
      assert.equal(actual.next_change_at, null);
      assert.equal(actual.account.allowance_tokens, 1000);
      assert.equal(old.plan_active, false);
      assert.equal(old.plan.service_allowed, false);
      assert.equal(old.plan.assignment, null);
      assert.equal((await snapshot(member)).plan.administrator_access, false);
      const forged = JSON.parse(await asRole('authenticated', member, 'select public.get_current_editorlm_billing_v2()', 'aal2', 'admin'));
      assert.equal(forged.plan.administrator_access, false);
      assert.equal(forged.plan_active, false);
      assert.equal(await sql("select pg_get_functiondef('public.get_current_editorlm_account()'::regprocedure)"), oldAccount);
    });
    await check('administrator trial dates and expertise expiration do not govern access or offer another trial', async () => {
      await call(`select public.admin_put_editorlm_track('${track}','Internal fixture',true,true,0,'${id(10)}','fixture')`);
      await call(`select public.admin_put_editorlm_plan('${plan}','${track}','Old trial','trial',500,'day',1,array['medical.il-disability'],true,true,0,'${id(11)}','fixture')`);
      await call(`select public.admin_assign_editorlm_plan('${owner}','${plan}',1,'${id(12)}','fixture')`);
      assert.equal(await sql(`select editorlm_private.trial_transfer_context('${owner}') is null`), 't');
      const preview = JSON.parse(await asRole('editorlm_account_web', owner,
        `select editorlm_web.preview_trial('${owner}','administrator-fixture@example.invalid',repeat('a',64),false)`));
      assert.equal(preview.state, 'existing_account');
      await sql(`update public.editorlm_plan_assignments set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where account_id='${owner}';
        update public.account_capability_entitlements set eligible=false,expires_at=now()-interval '1 day' where account_id='${owner}';
        update public.skill_entitlements set expires_at=now()-interval '1 day' where account_id='${owner}';`);
      assert.equal((await snapshot()).plan.administrator_access, true);
      assert.equal((await snapshot()).next_change_at, null);
      assert.equal((await snapshot(owner,'')).plan.assignment.status, 'expired');
      assert.equal((await snapshot(owner,'')).plan.service_allowed, false);
      assert.equal(await capability(), 'allowed');
      assert.equal(await sql(`select count(*) from public.credit_ledger where account_id='${owner}'`), '1');
    });
    await check('administrator token gifts still expire without ending administrator access', async () => {
      const end = new Date(Date.now()+3600000).toISOString();
      await call(`select public.admin_grant_editorlm_tokens('${owner}',50,'${end}','${id(14)}','fixture')`);
      assert.equal(Date.parse((await snapshot()).next_change_at),Date.parse(end));
      assert.equal((await snapshot()).overview.available_tokens,1050);
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${owner}'`);
      const expired = await snapshot();
      assert.equal(expired.overview.available_tokens,1000);
      assert.equal(expired.plan.administrator_access,true);
      assert.equal(expired.plan.service_allowed,true);
      assert.equal(expired.next_change_at,null);
      assert.equal(await sql(`select editorlm_private.expire_free_allocations('${owner}')`),'50');
    });
    await check('administrator suspension, unverified email, disabled skills and revoked releases remain enforced', async () => {
      await sql(`update public.editorlm_accounts set status='suspended' where id='${owner}'`);
      assert.equal((await snapshot()).plan.administrator_access, false);
      assert.equal(await capability(), 'capability_entitlement_required');
      await sql(`update public.editorlm_accounts set status='active' where id='${owner}'; update auth.users set email_confirmed_at=null where id='${owner}'`);
      assert.equal(await sql(`select editorlm_private.administrator_access('${owner}')`), 'f');
      await sql(`update auth.users set email_confirmed_at=now() where id='${owner}'; update public.skill_entitlements set enabled=false where account_id='${owner}'`);
      assert.equal((await snapshot()).plan_active, true);
      assert.equal((await snapshot()).plan.service_allowed, false);
      assert.equal(await capability(), 'capability_entitlement_required');
      await sql(`update public.skill_entitlements set enabled=true where account_id='${owner}'`);
      // Revocation is intentionally irreversible. Observe it inside a rolled-back
      // fixture transaction instead of weakening the release guard to restore it.
      assert.equal(await sql(`begin;
        update public.capability_releases set status='revoked',revoked_at=now() where capability_id='medical.il-disability' and version='1.4.0';
        set local role authenticated; set local "request.jwt.claims"='{"sub":"${owner}","role":"authenticated","aal":"aal1"}';
        select public.authorize_capability_request('medical.il-disability','1.4.0'); rollback;`), 'capability_release_revoked');
      await assert.rejects(asRole('authenticated', owner, `select public.admin_set_editorlm_account_access('${member}','suspend','${id(13)}','fixture')`), /admin_mfa_required/);
    });
    await check('administrator funding is finite; provider pause and role revocation stop new work but allow settlement', async () => {
      const sent = await reserve(20), waiting = await reserve(21);
      assert.equal(sent.error, undefined);
      await sql('update public.embedding_service_config set provider_paused=true');
      assert.equal(await worker(`select public.begin_embedding_dispatch('${owner}','${id(20)}','${sent.attempt_id}')`), 'f');
      await sql('update public.embedding_service_config set provider_paused=false');
      assert.equal(await worker(`select public.begin_embedding_dispatch('${owner}','${id(20)}','${sent.attempt_id}')`), 't');
      await sql(`update public.editorlm_admins set enabled=false where account_id='${owner}'`);
      assert.equal((await snapshot()).plan.administrator_access, false);
      assert.equal((await reserve(22)).error, 'entitlement_required');
      assert.equal(await worker(`select public.begin_embedding_dispatch('${owner}','${id(21)}','${waiting.attempt_id}')`), 'f');
      const settle = () => worker(`select public.complete_embedding_request('${owner}','${id(20)}','${sent.attempt_id}',60,'measured')`).then(JSON.parse);
      assert.equal((await settle()).charged_tokens, 60);
      assert.equal((await settle()).charged_tokens, 60);
      await worker(`select public.release_embedding_request('${owner}','${id(21)}','${waiting.attempt_id}')`);
      await sql(`update public.editorlm_admins set enabled=true where account_id='${owner}';
        select editorlm_private.post_credit('${owner}','adjustment',-940,'administrator-fixture-zero','fixture');`);
      assert.equal((await snapshot()).overview.available_tokens, 0);
      assert.equal((await snapshot()).plan.service_allowed, true);
      assert.equal((await reserve(23)).error, 'allowance_exhausted');
      assert.equal(await sql(`select sum(delta_tokens) from public.credit_ledger where account_id='${owner}'`), '0');
    });
  } finally {
    await sql(`update public.embedding_service_config set legacy_entitlement_fallback_enabled=${before.legacy_entitlement_fallback_enabled},provider_paused=${before.provider_paused},grants_enabled=${before.grants_enabled}`);
  }
}
module.exports = { testAdministratorAccess };
