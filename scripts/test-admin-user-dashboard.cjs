// Real PostgreSQL fixture for the read-only administrator user dashboard.
const assert = require('node:assert/strict');
async function testAdminUserDashboard({ sql, asRole, check }) {
  const id = n => `89000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const owner = id(1), member = id(2), track = id(3), plan = id(4), other = id(5), otherPlan = id(6);
  const users = { trial: id(11), never: id(12), inactive: id(13), paused: id(14), expired: id(15), waiting: id(16), closed: id(17) };
  const domain = '@dashboard-fixture.invalid';
  const admin = statement => asRole('authenticated', owner, statement, 'aal2');
  const list = (args = {}) => {
    const value = (key, fallback) => args[key] === undefined ? fallback : args[key] === null ? 'null' : typeof args[key] === 'string' ? `'${args[key]}'` : String(args[key]);
    return admin(`select public.admin_list_editorlm_accounts(${value('filter', "'all'")},${value('threshold', 'null')}::bigint,${value('days', 'null')}::integer,`
      + `${value('track', 'null')}::uuid,${value('search', `'${domain}'`)},${value('deleted', 'false')},${value('sort', "'created'")},${value('offset', 0)},${value('limit', 50)})`).then(JSON.parse);
  };
  const emails = result => result.rows.map(row => row.email).sort();
  const of = (...keys) => keys.map(key => `${key}${domain}`).sort();
  const summary = () => admin('select public.admin_get_editorlm_user_summary()').then(JSON.parse);
  const worker = statement => asRole('service_role', owner, statement);
  const before = JSON.parse(await sql('select row_to_json(c) from public.embedding_service_config c'));
  try {
    await sql(`update public.embedding_service_config set legacy_entitlement_fallback_enabled=false,provider_paused=false;
      insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner${domain}',now()),('${member}','member${domain}',now());
      update public.editorlm_accounts set status='active' where id in ('${owner}','${member}');
      insert into public.editorlm_admins(account_id) values('${owner}');`);
    const initial = await summary();
    await sql(`insert into auth.users(id,email,email_confirmed_at) values ${Object.entries(users).map(([key, value]) => `('${value}','${key}${domain}',now())`).join(',')};
      update public.editorlm_accounts set status='active' where id in (${Object.values(users).map(value => `'${value}'`).join(',')});`);
    await admin(`select public.admin_put_editorlm_track('${track}','Dashboard fixture',true,true,0,'${id(20)}','fixture')`);
    await admin(`select public.admin_put_editorlm_track('${other}','Dashboard other',false,true,0,'${id(21)}','fixture')`);
    await admin(`select public.admin_put_editorlm_plan('${plan}','${track}','Fixture trial','trial',1000,'month',1,array[]::text[],true,true,0,'${id(22)}','fixture')`);
    await admin(`select public.admin_put_editorlm_plan('${otherPlan}','${other}','Other trial','trial',500,'month',1,array[]::text[],false,true,0,'${id(23)}','fixture')`);
    for (const [n, key] of ['trial', 'inactive', 'paused', 'expired'].entries()) {
      await admin(`select public.admin_assign_editorlm_plan('${users[key]}','${key === 'paused' ? otherPlan : plan}',1,'${id(30 + n)}','fixture')`);
    }
    // Existing administrators can retain a historical trial without depending on it.
    await admin(`select public.admin_assign_editorlm_plan('${owner}','${plan}',1,'${id(34)}','fixture')`);
    await sql(`update public.editorlm_plan_assignments set ends_at=now()+interval '3 days' where account_id='${owner}'`);
    const end = new Date(Date.now() + 30 * 86400000).toISOString();
    await admin(`select public.admin_grant_editorlm_tokens('${users.trial}',5000,'${end}','${id(35)}','fixture')`);
    await admin(`select public.admin_grant_editorlm_tokens('${users.inactive}',5000,'${end}','${id(36)}','fixture')`);
    const use = async (account, n, tokens) => {
      const reserved = JSON.parse(await worker(`select public.reserve_embedding_request('${account}','${id(n)}',${tokens},1,repeat('b',64))`));
      assert.equal(reserved.error, undefined);
      assert.equal(await worker(`select public.begin_embedding_dispatch('${account}','${id(n)}','${reserved.attempt_id}')`), 't');
      return JSON.parse(await worker(`select public.complete_embedding_request('${account}','${id(n)}','${reserved.attempt_id}',${tokens},'measured')`));
    };
    const charged = (await use(users.trial, 40, 300)).charged_tokens;
    await use(users.inactive, 41, 200);
    await sql(`update public.embedding_requests set completed_at=now()-interval '20 days',dispatched_at=now()-interval '20 days',created_at=now()-interval '20 days' where request_id='${id(41)}';
      update public.editorlm_plan_assignments set ends_at=now()+interval '3 days' where account_id='${users.trial}';
      update public.editorlm_plan_assignments set starts_at=now()-interval '40 days',ends_at=now()-interval '1 day' where account_id='${users.expired}';
      update public.editorlm_accounts set status='suspended' where id='${users.paused}';
      insert into public.editorlm_trial_access_requests(id,account_id) values('${id(50)}','${users.waiting}');
      update public.editorlm_accounts set status='deleted',deleted_at=now(),retention_until=now()+interval '1 year' where id='${users.closed}';`);

    await check('administrator user list requires an enabled MFA administrator and validates every filter', async () => {
      await assert.rejects(asRole('authenticated', owner, `select public.admin_get_editorlm_user_summary()`, 'aal1'), /admin_mfa_required/);
      await assert.rejects(asRole('authenticated', member, `select public.admin_get_editorlm_user_summary()`, 'aal2'), /admin_required/);
      await assert.rejects(asRole('authenticated', member, `select public.admin_list_editorlm_accounts('all',null,null,null,null,false,'created',0,50)`, 'aal2'), /admin_required/);
      for (const role of ['anon', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, owner, 'select public.admin_get_editorlm_user_summary()', 'aal2'), /permission denied/);
        await assert.rejects(asRole(role, owner, `select public.admin_list_editorlm_accounts('all',null,null,null,null,false,'created',0,50)`, 'aal2'), /permission denied/);
      }
      for (const bad of [{ filter: 'everything' }, { sort: 'email' }, { limit: 0 }, { limit: 101 }, { offset: -1 }, { filter: 'low_balance' },
        { filter: 'trial_ending' }, { filter: 'inactive', days: 0 }, { search: '  ' }, { deleted: null }]) {
        await assert.rejects(list(bad), /invalid_account_list/);
      }
    });
    await check('administrator user list shows every non-deleted account with the same balance as the plan screen', async () => {
      const all = await list();
      assert.deepEqual(emails(all), of('owner', 'member', 'trial', 'never', 'inactive', 'paused', 'expired', 'waiting'));
      assert.equal(all.total, 8);
      const ownerRow = all.rows.find(row => row.id === owner);
      assert.equal(ownerRow.administrator, true);
      assert.equal(ownerRow.plan_name, null);
      assert.equal(ownerRow.plan_ends_at, null);
      assert.deepEqual(emails(await list({ deleted: true })), of('owner', 'member', ...Object.keys(users)));
      for (const row of all.rows) {
        assert.equal(row.available_tokens, Number(await sql(`select (editorlm_private.free_credit_snapshot('${row.id}')->>'available_tokens')`)));
        assert.equal(row.administrator, row.id === owner);
      }
      const trial = all.rows.find(row => row.id === users.trial);
      assert.equal(trial.plan_name, 'Fixture trial');
      assert.equal(trial.track_name, 'Dashboard fixture');
      assert.equal(trial.plan_status, 'active');
      assert.equal(trial.used_7d, charged);
      assert.ok(trial.used_tokens >= charged);
      assert.ok(trial.last_used_at);
      assert.equal(trial.reserved_tokens, 0);
      assert.equal(all.rows.find(row => row.id === users.inactive).used_7d, 0);
      assert.equal(all.rows.find(row => row.id === users.expired).plan_status, 'expired');
      assert.equal(all.rows.find(row => row.id === users.waiting).pending_request, true);
      assert.equal(all.rows.find(row => row.id === users.never).plan_name, null);
      assert.deepEqual(emails(await list({ search: `trial${domain}` })), of('trial'));
      assert.deepEqual(emails(await list({ search: users.never })), of('never'));
      assert.deepEqual(emails(await list({ track: other })), of('paused'));
    });
    await check('administrator user filters find low balances, ending trials, unused, inactive, expired, paused and waiting accounts', async () => {
      assert.deepEqual(emails(await list({ filter: 'low_balance', threshold: 0 })), []);
      assert.deepEqual(emails(await list({ filter: 'low_balance', threshold: 1000000000000 })), of('member', 'trial', 'never', 'inactive', 'expired', 'waiting'));
      const trialBalance = (await list({ search: `trial${domain}` })).rows[0].available_tokens;
      assert.ok(!emails(await list({ filter: 'low_balance', threshold: trialBalance })).includes(`trial${domain}`));
      assert.ok(emails(await list({ filter: 'low_balance', threshold: trialBalance + 1 })).includes(`trial${domain}`));
      assert.deepEqual(emails(await list({ filter: 'trial_ending', days: 7 })), of('trial'));
      assert.deepEqual(emails(await list({ filter: 'trial_ending', days: 2 })), []);
      assert.deepEqual(emails(await list({ filter: 'never_used' })), of('member', 'never', 'expired', 'waiting'));
      assert.deepEqual(emails(await list({ filter: 'inactive', days: 14 })), of('inactive'));
      assert.deepEqual(emails(await list({ filter: 'inactive', days: 30 })), []);
      assert.deepEqual(emails(await list({ filter: 'expired' })), of('expired'));
      assert.deepEqual(emails(await list({ filter: 'suspended' })), of('paused'));
      assert.deepEqual(emails(await list({ filter: 'pending' })), of('waiting'));
      assert.deepEqual(emails(await list({ filter: 'administrators' })), of('owner'));
    });
    await check('administrator user sorting and pages are stable and complete', async () => {
      assert.equal((await list({ sort: 'used' })).rows[0].id, users.trial);
      assert.equal((await list({ sort: 'last_used' })).rows[1].id, users.inactive);
      assert.equal((await list({ sort: 'trial_end' })).rows[0].id, users.expired);
      const available = (await list({ sort: 'available' })).rows.map(row => row.available_tokens);
      assert.deepEqual(available, [...available].sort((a, b) => a - b));
      const seen = [];
      for (let offset = 0; offset < 8; offset += 3) {
        const page = await list({ offset, limit: 3 });
        assert.equal(page.total, 8);
        seen.push(...page.rows.map(row => row.id));
      }
      assert.deepEqual(seen, (await list()).rows.map(row => row.id));
      assert.equal(new Set(seen).size, 8);
      assert.deepEqual((await list({ offset: 8, limit: 3 })).rows, []);
    });
    await check('administrator summary counts customers only and changes nothing', async () => {
      const after = await summary();
      assert.equal(after.registered - initial.registered, 6);
      assert.equal(after.registered_7d - initial.registered_7d, 6);
      assert.equal(after.trial_started - initial.trial_started, 4);
      assert.equal(after.used_once - initial.used_once, 2);
      assert.equal(after.active_7d - initial.active_7d, 1);
      assert.equal(after.trials_ending_7d - initial.trials_ending_7d, 1);
      assert.equal(after.pending_requests - initial.pending_requests, 1);
      assert.ok(after.month_tokens - initial.month_tokens >= charged);
      assert.ok(Date.parse(after.month_start) <= Date.now());
      const audit = await sql('select count(*) from public.editorlm_admin_audit');
      await list(); await summary();
      assert.equal(await sql('select count(*) from public.editorlm_admin_audit'), audit);
    });
    await check('skill and account requests update last used with zero token charges, without touching another user', async () => {
      await admin(`select public.admin_assign_editorlm_plan('${users.never}','${plan}',1,'${id(61)}','activity fixture')`);
      const beforeActivity = await summary();
      const balance = await sql(`select row_to_json(e) from public.embedding_entitlements e where account_id='${users.never}'`);
      const ledger = await sql(`select count(*) from public.credit_ledger where account_id='${users.never}'`);
      const otherActivity = await sql(`select last_request_at from public.editorlm_accounts where id='${users.trial}'`);
      assert.equal(await asRole('authenticated', users.never, 'select public.authorize_skill_request()'), 'allowed');
      const first = (await list({search:users.never})).rows[0];
      assert.ok(Date.now() - Date.parse(first.last_used_at) < 10000);
      assert.equal(first.used_tokens, 0);
      assert.equal(first.used_7d, 0);
      assert.equal(first.cost_microusd, 0);
      assert.ok(!emails(await list({filter:'never_used'})).includes(`never${domain}`));
      assert.equal((await list({sort:'last_used'})).rows[0].id, users.never);
      const afterActivity = await summary();
      assert.equal(afterActivity.used_once, beforeActivity.used_once + 1);
      assert.equal(afterActivity.active_7d, beforeActivity.active_7d + 1);
      assert.equal(afterActivity.month_tokens, beforeActivity.month_tokens);
      assert.equal(afterActivity.month_cost_microusd, beforeActivity.month_cost_microusd);
      // Each existing service entry point refreshes server time independently.
      for (const call of ['get_current_editorlm_account()', 'get_current_editorlm_billing_v2()',
        'authorize_capability_transport_request()', 'get_editorlm_usage_history()', 'get_editorlm_credit_history()']) {
        await sql(`update public.editorlm_accounts set last_request_at=now()-interval '30 days' where id='${users.never}'`);
        assert.equal(await sql(`select provolatile from pg_proc where proname='${call.split('(')[0]}' and pronamespace='public'::regnamespace`), 'v', `PostgREST must use a writable transaction for ${call}`);
        await asRole('authenticated', users.never, `select public.${call}`);
        assert.ok(Date.now() - Date.parse((await list({search:users.never})).rows[0].last_used_at) < 10000, call);
      }
      assert.equal(await sql(`select row_to_json(e) from public.embedding_entitlements e where account_id='${users.never}'`), balance);
      assert.equal(await sql(`select count(*) from public.credit_ledger where account_id='${users.never}'`), ledger);
      assert.equal(await sql(`select last_request_at from public.editorlm_accounts where id='${users.trial}'`), otherActivity);
      const activity = await sql(`select last_request_at from public.editorlm_accounts where id='${users.never}'`);
      await list({search:users.never}); await summary();
      assert.equal(await sql(`select last_request_at from public.editorlm_accounts where id='${users.never}'`), activity);
      for (const role of ['anon','authenticated','service_role','editorlm_account_web']) {
        await assert.rejects(asRole(role, users.never, 'select editorlm_private.record_authenticated_request()'), /permission denied/);
        await assert.rejects(asRole(role, users.never, `update public.editorlm_accounts set last_request_at=now() where id='${users.trial}'`), /permission denied/);
      }
      // Worker identities and missing subjects must never impersonate activity.
      await asRole('authenticated', users.never, 'select public.get_current_editorlm_account()', 'aal1', 'service_role');
      assert.equal(await sql(`select last_request_at from public.editorlm_accounts where id='${users.never}'`), activity);
      assert.equal(await asRole('authenticated', null, 'select public.authorize_skill_request()'), 'unauthenticated');
      assert.equal(await sql(`select last_request_at from public.editorlm_accounts where id='${users.never}'`), activity);
    });
  } finally {
    // Later fixtures count the shared pending-request queue; close only this fixture's request.
    await sql(`update public.editorlm_trial_access_requests set status='closed',resolved_at=now() where id='${id(50)}' and status='pending'`);
    await sql(`update public.embedding_service_config set legacy_entitlement_fallback_enabled=${before.legacy_entitlement_fallback_enabled},provider_paused=${before.provider_paused}`);
  }
}
module.exports = { testAdminUserDashboard };
