// Called by the existing localhost-only PostgreSQL acceptance runner.
// All identities and data below are disposable fixtures, never production.
const assert = require('node:assert/strict');

async function testBillingPlans({ sql, asRole, check }) {
  const id = n => `88000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const admin = id(1), general = id(2), medical = id(3), legacy = id(4);
  const call = statement => asRole('authenticated', admin, statement, 'aal2');
  const member = (account, statement) => asRole('authenticated', account, statement);
  const worker = statement => asRole('service_role', admin, statement);
  const track = id(10), simple = id(11), professional = id(12);
  let operation = 100;
  const next = () => id(operation++);
  const put = (plan, revision, caps, name = 'Trial', active = true) =>
    `select public.admin_put_editorlm_plan('${plan}','${track}','${name}','trial',500000,'month',1,${caps},true,${active},${revision},'${next()}','fixture')`;
  const assignment = (account, plan, revision = 1, action = next()) =>
    `select public.admin_assign_editorlm_plan('${account}','${plan}',${revision},'${action}','fixture')`;
  const decision = account => member(account, "select public.authorize_capability_request('medical.il-disability','1.4.0')");
  const snapshot = account => member(account, 'select public.get_current_editorlm_plan()').then(JSON.parse);
  const beforeConfig = await sql('select legacy_entitlement_fallback_enabled from public.embedding_service_config where singleton');
  const oldContract = await sql("select pg_get_functiondef('public.get_current_editorlm_account()'::regprocedure)");
  await sql(`insert into auth.users(id,email,email_confirmed_at) values
    ('${admin}','plan-admin@example.invalid',now()),('${general}','plan-general@example.invalid',now()),
    ('${medical}','plan-medical@example.invalid',now()),('${legacy}','plan-legacy@example.invalid',now());
    update public.editorlm_accounts set status='active' where id in ('${admin}','${general}','${medical}','${legacy}');
    insert into public.editorlm_admins(account_id) values('${admin}');
    update public.embedding_service_config set legacy_entitlement_fallback_enabled=true,provider_paused=false where singleton;`);
  try {
    await check('billing RPCs deny anonymous, worker, web role and non-MFA/non-admin callers', async () => {
      const toggle = `select public.admin_set_editorlm_legacy_fallback(false,'${next()}','fixture')`;
      for (const role of ['anon', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, toggle, 'aal2'), /permission denied/);
      }
      await assert.rejects(member(admin, toggle), /admin_mfa_required/);
      await assert.rejects(asRole('authenticated', general, toggle, 'aal2'), /admin_required/);
      for (const table of ['editorlm_tracks', 'editorlm_plans', 'editorlm_plan_versions', 'editorlm_plan_assignments', 'editorlm_capability_grants']) {
        await assert.rejects(member(admin, `select * from public.${table}`), /permission denied/);
        await assert.rejects(worker(`select * from public.${table}`), /permission denied/);
      }
      await assert.rejects(member(general, `select editorlm_private.plan_access_allowed('${medical}')`), /permission denied/);
    });
    await check('admin creates versioned trial plans, rejects stale updates and infrastructure products', async () => {
      await call(`select public.admin_put_editorlm_track('${track}','General',true,true,0,'${next()}','fixture')`);
      await call(put(simple, 0, 'array[]::text[]'));
      await call(put(professional, 0, "array['medical.il-disability']"));
      await assert.rejects(call(put(simple, 0, 'array[]::text[]')), /plan_revision_conflict/);
      await assert.rejects(call(put(id(13), 0, "array['editorlm.core']")), /invalid_plan_capabilities/);
      await assert.rejects(call(put(id(13), 0, "array['missing.capability']")), /invalid_plan_capabilities/);
      await assert.rejects(call(put(id(13), 0, 'array[null]::text[]')), /invalid_plan_capabilities/);
      await assert.rejects(sql(`update public.editorlm_plan_versions set tokens=1 where plan_id='${simple}'`), /plan_version_immutable/);
    });
    await check('assignment is idempotent, has no duplicate credit and preserves the old account contract', async () => {
      const used = await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${medical}'`);
      const action = next(), request = assignment(medical, professional, 1, action);
      const results = await Promise.all([call(request), call(request)]);
      assert.equal(results[0], results[1]);
      await assert.rejects(call(assignment(medical, simple, 1, action)), /action_conflict/);
      await call(assignment(general, simple));
      assert.equal(await decision(general), 'capability_entitlement_required');
      assert.equal(await decision(medical), 'allowed');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${medical}'`), used);
      assert.equal(await sql("select pg_get_functiondef('public.get_current_editorlm_account()'::regprocedure)"), oldContract);
      const account = await member(medical, 'select row_to_json(a) from public.get_current_editorlm_account() a');
      assert.equal(Object.keys(JSON.parse(account)).length, 7);
      assert.equal((await snapshot(general)).assignment.plan_id, simple);
      assert.equal((await snapshot(medical)).assignment.plan_id, professional);
      assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='billing:${action}'`), '1');
      assert.equal(JSON.parse(await call(`select public.admin_get_editorlm_plan_operation('${action}')`)).state, 'committed');
      await assert.rejects(call(assignment(medical, professional)), /plan_assignment_exists/);
    });
    await check('default trial must remain public and active; admin catalog is private and versioned', async () => {
      const action = next();
      await call(`select public.admin_set_editorlm_default_trial('${simple}','${action}','fixture')`);
      await assert.rejects(call(put(simple, 1, 'array[]::text[]', 'Disabled', false)), /default_trial_plan_required/);
      await assert.rejects(call(`select public.admin_put_editorlm_track('${track}','General',false,true,1,'${next()}','fixture')`), /default_trial_plan_required/);
      await assert.rejects(member(general, 'select public.admin_get_editorlm_plans()'), /admin_mfa_required/);
      const catalog = JSON.parse(await call(`select public.admin_get_editorlm_plans('${medical}')`));
      assert.equal(catalog.default_trial_plan_id, simple);
      assert.equal(catalog.account.assignment.plan_id, professional);
      assert.ok(catalog.plans.some(row => row.id === simple && row.tokens === 500000));
      assert.ok(!catalog.capability_ids.includes('editorlm.core'));
      const create = catalog.history.find(row => row.action === 'put_plan');
      assert.equal(create.result.before, null);
      assert.equal(create.result.after.tokens, 500000);
    });
    await check('editing or disabling a plan does not rewrite assigned terms', async () => {
      await call(put(professional, 1, 'array[]::text[]', 'Changed', false));
      assert.equal((await snapshot(medical)).assignment.name, 'Trial');
      assert.equal((await snapshot(medical)).assignment.tokens, 500000);
      assert.equal(await decision(medical), 'allowed');
      await assert.rejects(call(assignment(legacy, professional, 2)), /plan_unavailable/);
    });
    await check('fallback switch is audited and cannot revive assigned expired accounts', async () => {
      assert.equal((await snapshot(legacy)).service_allowed, true);
      const action = next();
      await call(`select public.admin_set_editorlm_legacy_fallback(false,'${action}','Public trial gate')`);
      assert.equal((await snapshot(legacy)).service_allowed, false);
      assert.equal((await snapshot(medical)).service_allowed, true);
      assert.equal(await member(legacy, 'select public.authorize_capability_transport_request()'), 'allowed');
      assert.equal(await member(legacy, "select public.authorize_capability_request('editorlm.core','1.4.0')"), 'allowed');
      await call(`select public.admin_set_editorlm_legacy_fallback(true,'${next()}','fixture')`);
      await sql(`update public.editorlm_plan_assignments set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where account_id='${medical}';
        update public.account_capability_entitlements set expires_at=null where account_id='${medical}';`);
      assert.equal((await snapshot(medical)).service_allowed, false);
      assert.equal((await snapshot(medical)).legacy_fallback, false);
      assert.equal(await decision(medical), 'capability_entitlement_required');
      const catalog = JSON.parse(await member(medical, 'select coalesce(jsonb_agg(r),\'[]\'::jsonb) from public.list_capability_releases() r'));
      assert.ok(catalog.some(r => r.category === 'core'));
      assert.ok(!catalog.some(r => r.category === 'expertise'));
      // Replay of an old off receipt must not change the later on setting.
      await call(`select public.admin_set_editorlm_legacy_fallback(false,'${action}','Public trial gate')`);
      assert.equal(await sql('select legacy_entitlement_fallback_enabled from public.embedding_service_config where singleton'), 't');
    });
    await check('trial extension refreshes capability expiry without minting tokens; suspension overrides it', async () => {
      const current = (await snapshot(medical)).assignment;
      const tokens = await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${medical}'`);
      const ending = new Date(Date.now() + 86400000).toISOString(), action = next();
      const request = `select public.admin_extend_editorlm_trial('${current.assignment_id}','${current.ends_at}','${ending}','${action}','fixture')`;
      assert.equal(await call(request), await call(request));
      assert.equal(await decision(medical), 'allowed');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${medical}'`), tokens);
      assert.equal(await sql(`select expires_at is not null from public.account_capability_entitlements where account_id='${medical}' and capability_id='medical.il-disability'`), 't');
      await call(`select public.admin_set_editorlm_account_access('${medical}','suspend','${next()}','fixture')`);
      assert.equal((await snapshot(medical)).service_allowed, false);
      assert.equal(await member(medical, "select public.authorize_capability_request('editorlm.core','1.4.0')"), 'capability_entitlement_required');
      await call(`select public.admin_set_editorlm_account_access('${medical}','reactivate','${next()}','fixture')`);
      assert.equal((await snapshot(medical)).service_allowed, true);
    });
    await check('professional gifts are source-bound, expire independently and never replace valid plan rights', async () => {
      const gift1 = next(), gift2 = next();
      const end1 = new Date(Date.now() + 86400000).toISOString(), end2 = new Date(Date.now() + 172800000).toISOString();
      const grant = (account, action, end) => `select public.admin_grant_editorlm_capability('${account}','medical.il-disability','${end}','${action}','fixture')`;
      await assert.rejects(member(general, grant(general, gift1, end1)), /admin_mfa_required/);
      assert.equal(await call(grant(general, gift1, end1)), await call(grant(general, gift1, end1)));
      await call(grant(general, gift2, end2));
      assert.equal(await decision(general), 'allowed');
      await sql(`update public.editorlm_capability_grants set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where id='${gift1}'`);
      assert.equal(await decision(general), 'allowed');
      await call(`select public.admin_revoke_editorlm_capability_grant('${gift2}','${next()}','fixture')`);
      assert.equal(await decision(general), 'capability_entitlement_required');
      const medicalGift = next();
      await call(grant(medical, medicalGift, end2));
      await call(`select public.admin_revoke_editorlm_capability_grant('${medicalGift}','${next()}','fixture')`);
      assert.equal(await decision(medical), 'allowed');
    });
    await check('new expertise is not granted automatically and expiry respects dispatch boundaries', async () => {
      await sql("insert into public.capability_catalog(capability_id,category) values('expertise.billing-fixture','expertise')");
      assert.equal(await sql("select count(*) from public.account_capability_entitlements where capability_id='expertise.billing-fixture'"), '0');
      await call(`select public.admin_adjust_editorlm_credit('${general}',1000,'${next()}','fixture')`);
      const reserve = request => worker(`select public.reserve_embedding_request('${general}','${request}',100,1,'${'a'.repeat(64)}')`).then(JSON.parse);
      const sentId = next(), waitingId = next();
      const sent = await reserve(sentId), waiting = await reserve(waitingId);
      assert.equal(await worker(`select public.begin_embedding_dispatch('${general}','${sentId}','${sent.attempt_id}')`), 't');
      await sql(`update public.editorlm_plan_assignments set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where account_id='${general}'`);
      assert.equal((await reserve(next())).error, 'entitlement_required');
      assert.equal(await worker(`select public.begin_embedding_dispatch('${general}','${waitingId}','${waiting.attempt_id}')`), 'f');
      const settle = () => worker(`select public.complete_embedding_request('${general}','${sentId}','${sent.attempt_id}',60,'measured')`).then(JSON.parse);
      assert.equal((await settle()).charged_tokens, 60);
      assert.equal((await settle()).charged_tokens, 60);
      assert.equal(await worker(`select public.release_embedding_request('${general}','${waitingId}','${waiting.attempt_id}')`), 't');
    });
  } finally {
    await sql(`update public.embedding_service_config set legacy_entitlement_fallback_enabled=${beforeConfig === 't'} where singleton`);
  }
}
module.exports = { testBillingPlans };
