// Real accounting acceptance: free lots only; no paid allocation simulation.
const assert = require('node:assert/strict');
async function testFreeAllocations({ sql, asRole, check }) {
  const id = n => `aa000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const admin = id(1), account = id(2), sent = id(3), uncertain = id(4), adjusted = id(5), trial = id(6);
  let number = 100;
  const next = () => id(number++);
  const call = text => asRole('authenticated', admin, text, 'aal2');
  const worker = text => asRole('service_role', admin, text);
  const later = days => new Date(Date.now() + days * 86400000).toISOString();
  const grant = (target, amount, days, action = next()) => call(`select public.admin_grant_editorlm_tokens('${target}',${amount},'${later(days)}','${action}','allocation fixture')`).then(JSON.parse);
  const reserve = (target, request, amount, original = null) => worker(`select public.reserve_embedding_request('${target}','${request}',${amount},1,repeat('a',64),${original ? `'${original}'` : 'null'})`).then(JSON.parse);
  const dispatch = (target, request, held) => worker(`select public.begin_embedding_dispatch('${target}','${request}','${held.attempt_id}')`);
  const release = (target, request, held) => worker(`select public.release_embedding_request('${target}','${request}','${held.attempt_id}')`);
  const settle = (target, request, held, amount, valid = true) => worker(`select public.complete_embedding_request('${target}','${request}','${held.attempt_id}',${amount},'measured',${valid})`).then(JSON.parse);
  const credit = target => asRole('authenticated', target, 'select public.get_current_editorlm_credit()').then(JSON.parse);
  const expire = () => worker('select public.expire_editorlm_free_allocations()').then(JSON.parse);
  const old = JSON.parse(await sql('select row_to_json(c) from public.embedding_service_config c'));
  await sql(`update public.embedding_service_config set signup_enabled=false,grants_enabled=false,legacy_entitlement_fallback_enabled=true,provider_paused=false;
    insert into auth.users(id,email,email_confirmed_at) values ${[admin, account, sent, uncertain, adjusted, trial].map((value, i) => `('${value}','free-${i}@example.invalid',now())`).join(',')};
    update public.editorlm_accounts set status='active' where id in ('${admin}','${account}','${sent}','${uncertain}','${adjusted}','${trial}');
    insert into public.editorlm_admins(account_id) values('${admin}');`);
  try {
    await check('free gifts require administrator MFA and explicit expiry; retries cannot mint twice', async () => {
      const action = next(), ending = later(1);
      const statement = `select public.admin_grant_editorlm_tokens('${account}',100,'${ending}','${action}','allocation fixture')`;
      for (const role of ['anon', 'service_role', 'editorlm_account_web']) await assert.rejects(asRole(role, admin, statement, 'aal2'), /permission denied/);
      await assert.rejects(asRole('authenticated', admin, statement), /admin_mfa_required/);
      const results = await Promise.all([call(statement), call(statement)]);
      assert.equal(results[0], results[1]);
      await assert.rejects(call(statement.replace(',100,', ',101,')), /action_conflict/);
      await assert.rejects(grant(account, 10, -1), /invalid_free_allocation/);
      await grant(account, 200, 2);
      assert.equal((await credit(account)).available_tokens, 300);
      for (const table of ['editorlm_free_allocations', 'editorlm_request_allocations']) {
        await assert.rejects(asRole('authenticated', admin, `select * from public.${table}`), /permission denied/);
        await assert.rejects(worker(`select * from public.${table}`), /permission denied/);
      }
      await assert.rejects(asRole('authenticated', admin, 'select public.expire_editorlm_free_allocations()'), /permission denied/);
    });
    await check('reservations use earliest expiry, cannot overspend and cannot dispatch expired funding', async () => {
      const request = next(), held = await reserve(account, request, 150);
      assert.equal(held.remaining_tokens, 150);
      const funding = JSON.parse(await sql(`select jsonb_agg(jsonb_build_array(a.tokens,f.tokens) order by a.expires_at) from public.editorlm_request_allocations f
        join public.editorlm_free_allocations a on a.id=f.allocation_id where f.request_id='${request}'`));
      assert.deepEqual(funding, [[100, 100], [200, 50]]);
      assert.equal((await reserve(account, next(), 151)).error, 'allowance_exhausted');
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${account}' and tokens=100`);
      assert.equal(await dispatch(account, request, held), 'f');
      assert.equal(await release(account, request, held), 't');
      assert.equal(await release(account, request, held), 't');
      assert.equal((await credit(account)).available_tokens, 200);
      const retry = await reserve(account, request, 150);
      assert.notEqual(retry.attempt_id, held.attempt_id);
      await assert.rejects(release(account, request, held), /embedding_attempt_stale/);
      assert.equal(await release(account, request, retry), 't');
      assert.equal((await expire()).failed_accounts, 0);
    });
    await check('dispatched usage survives expiry and concurrent cleanup cancels only the remainder once', async () => {
      await grant(sent, 100, 1); await grant(sent, 100, 2);
      const request = next(), held = await reserve(sent, request, 150);
      assert.equal(await dispatch(sent, request, held), 't');
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${sent}'`);
      assert.equal((await credit(sent)).available_tokens, 0); // correct even without cleanup
      const result = await Promise.all([settle(sent, request, held, 120), expire()]);
      assert.equal(result[0].charged_tokens, 120);
      assert.equal((await settle(sent, request, held, 120)).charged_tokens, 120);
      assert.equal((await credit(sent)).reserved_tokens, 0);
      assert.equal(await sql(`select allowance_tokens||':'||used_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${sent}'`), '120:120:0');
      assert.equal(await sql(`select sum(cancelled_tokens)||':'||sum(used_tokens) from public.editorlm_free_allocations where account_id='${sent}'`), '80:120');
      assert.equal((await expire()).cancelled_tokens, 0);
      // An uncharged recovery is recorded but never reserves an allocation.
      const recoveryId = next(), recovery = await reserve(sent, recoveryId, 150, request);
      assert.equal(recovery.should_execute, true);
      assert.equal(await dispatch(sent, recoveryId, recovery), 't');
      assert.equal((await settle(sent, recoveryId, recovery, 120)).charged_tokens, 0);
      assert.equal(await sql(`select count(*) from public.editorlm_request_allocations where request_id='${recoveryId}'`), '0');
    });
    await check('uncertain requests retain holds; definite rejection expires released funding and anomalies do not charge', async () => {
      await grant(uncertain, 200, 1);
      const request = next(), held = await reserve(uncertain, request, 150);
      await dispatch(uncertain, request, held);
      await worker(`select public.mark_embedding_uncertain('${uncertain}','${request}','${held.attempt_id}')`);
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${uncertain}'`);
      await expire();
      assert.equal((await credit(uncertain)).reserved_tokens, 150);
      assert.equal(await release(uncertain, request, held), 'f');
      await assert.rejects(worker(`select public.reject_embedding_dispatch('${uncertain}','${request}','${held.attempt_id}',500)`), /provider_rejection_unknown/);
      assert.equal(await worker(`select public.reject_embedding_dispatch('${uncertain}','${request}','${held.attempt_id}',429)`), 't');
      assert.equal((await credit(uncertain)).available_tokens, 0);
      assert.equal((await credit(uncertain)).reserved_tokens, 0);
      await grant(uncertain, 100, 1);
      const anomalyId = next(), anomaly = await reserve(uncertain, anomalyId, 100);
      await dispatch(uncertain, anomalyId, anomaly);
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${uncertain}'`);
      assert.equal((await settle(uncertain, anomalyId, anomaly, 100, false)).charged_tokens, 0);
      assert.equal((await credit(uncertain)).available_tokens, 0);
    });
    await check('manual adjustment and legacy credit coexist without double expiry or record conversion', async () => {
      await grant(adjusted, 100, 1);
      await call(`select public.admin_adjust_editorlm_credit('${adjusted}',50,'${next()}','legacy fixture')`);
      await call(`select public.admin_adjust_editorlm_credit('${adjusted}',-30,'${next()}','allocation correction')`);
      const request = next(), held = await reserve(adjusted, request, 100);
      await dispatch(adjusted, request, held);
      assert.equal((await settle(adjusted, request, held, 90)).charged_tokens, 90);
      assert.equal((await credit(adjusted)).available_tokens, 30); // untouched legacy remainder
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${adjusted}'`);
      await expire();
      assert.equal((await credit(adjusted)).available_tokens, 30);
      assert.equal(await sql(`select count(*) from public.editorlm_free_allocations where account_id='${adjusted}'`), '1');
    });
    await check('manual removal excludes expired credit and retries preserve the original adjustment', async () => {
      const expired = await grant(adjusted, 100, 1);
      await grant(adjusted, 60, 2);
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where id='${expired.allocation_id}'`);
      assert.equal((await credit(adjusted)).available_tokens, 90);
      await assert.rejects(call(`select public.admin_adjust_editorlm_credit('${adjusted}',-91,'${next()}','excess removal')`), /insufficient_available_credit/);
      const statement = `select public.admin_adjust_editorlm_credit('${adjusted}',-20,'${next()}','valid removal')`;
      const results = await Promise.all([call(statement), call(statement)]);
      assert.equal(results[0], results[1]);
      assert.equal((await credit(adjusted)).available_tokens, 70);
      assert.equal(await sql(`select cancelled_tokens from public.editorlm_free_allocations where id='${expired.allocation_id}'`), '100');
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${adjusted}'`);
      const before = await credit(adjusted);
      assert.equal(await call(statement), results[0]);
      assert.deepEqual(await credit(adjusted), before);
      await expire();
      assert.equal((await credit(adjusted)).available_tokens, 30);
    });
    await check('trial expiry cancels its own grant, keeps an independent gift and always reconciles the ledger', async () => {
      const track = next(), plan = next(), assignment = next();
      await call(`select public.admin_put_editorlm_track('${track}','Free fixture',true,true,0,'${next()}','fixture')`);
      await call(`select public.admin_put_editorlm_plan('${plan}','${track}','Short trial','trial',500,'day',1,array[]::text[],true,true,0,'${next()}','fixture')`);
      const assigned = JSON.parse(await call(`select public.admin_assign_editorlm_plan('${trial}','${plan}',1,'${assignment}','fixture')`));
      await sql(`select editorlm_private.post_free_credit('${next()}','${trial}','trial',500,'${assigned.ends_at}','trial:${trial}','Trial fixture',null,'${assignment}')`);
      const newEnd = later(2);
      await call(`select public.admin_extend_editorlm_trial('${assignment}','${assigned.ends_at}','${newEnd}','${next()}','Extend active trial')`);
      assert.equal(await sql(`select expires_at='${newEnd}'::timestamptz from public.editorlm_free_allocations where account_id='${trial}' and kind='trial'`), 't');
      await grant(trial, 200, 3);
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${trial}' and kind='trial'`);
      assert.equal((await credit(trial)).available_tokens, 200);
      const display = JSON.parse(await asRole('authenticated', trial, 'select public.get_current_editorlm_billing()'));
      assert.equal(display.overview.available_tokens, 200, 'Expired tokens disappear before maintenance runs');
      assert.equal(display.account.allowance_tokens - display.account.used_tokens - display.account.reserved_tokens, 200);
      assert.equal(display.plan.assignment.name, 'Short trial');
      assert.equal(display.plan_active, true);
      assert.equal(display.plan.as_of, display.overview.as_of);
      assert.ok(Date.parse(display.next_change_at) > Date.parse(display.plan.as_of));
      assert.equal(await asRole('authenticated', trial, 'select allowance_tokens-used_tokens-reserved_tokens from public.get_current_editorlm_account()'), '700',
        'The old app contract remains unchanged');
      for (const role of ['anon', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, trial, 'select public.get_current_editorlm_billing()'), /permission denied/);
      }
      const held = await reserve(trial, next(), 201);
      assert.equal(held.error, 'allowance_exhausted');
      assert.equal((await credit(trial)).available_tokens, 200);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
      assert.equal(await sql(`select count(*) from public.editorlm_free_allocations a where reserved_tokens<>(select coalesce(sum(f.tokens),0)
        from public.editorlm_request_allocations f where f.allocation_id=a.id and f.charged_tokens is null)`), '0');
      await sql(`update public.editorlm_plan_assignments set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' where id='${assignment}'`);
      const ended = JSON.parse(await asRole('authenticated', trial, 'select public.get_current_editorlm_billing()'));
      assert.equal(ended.plan_active, false);
      assert.equal(ended.plan.assignment.status, 'expired');
      assert.equal(ended.overview.available_tokens, 200, 'A separate unexpired gift survives but does not restore plan access');
      const expiredEnd = await sql(`select ends_at from public.editorlm_plan_assignments where id='${assignment}'`);
      await call(`select public.admin_extend_editorlm_trial('${assignment}','${expiredEnd}','${later(4)}','${next()}','Renew access after expiry')`);
      assert.equal((await credit(trial)).available_tokens, 200);
      assert.equal(await sql(`select cancelled_tokens from public.editorlm_free_allocations where account_id='${trial}' and kind='trial'`), '500');
    });
    await check('closure retires free gifts and retention removes allocation references without changing other accounts', async () => {
      const before = await credit(account);
      const closed = JSON.parse(await asRole('authenticated', trial, `select public.request_editorlm_account_closure('${next()}','credit-cancellation-v1',true,200)`));
      assert.equal(closed.state, 'closed_auth_cleanup_pending');
      assert.equal(await sql(`select sum(tokens-used_tokens-reserved_tokens-cancelled_tokens) from public.editorlm_free_allocations where account_id='${trial}'`), '0');
      await sql(`delete from auth.users where id='${trial}';
        update public.editorlm_account_closures set auth_cleanup_pending=false where account_id='${trial}';
        update public.editorlm_accounts set deleted_at=now()-interval '2 years',retention_until=now()-interval '1 year' where id='${trial}';`);
      const purged = JSON.parse(await sql(`select editorlm_private.purge_closed_free_account('${trial}','${admin}','${next()}','${trial}','Fixture retention',true)`));
      assert.equal(purged.state, 'purged');
      assert.equal(await sql(`select count(*) from public.editorlm_free_allocations where account_id='${trial}'`), '0');
      assert.deepEqual(await credit(account), before);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
  } finally {
    await sql(`update public.embedding_service_config set signup_enabled=${old.signup_enabled},grants_enabled=${old.grants_enabled},
      legacy_entitlement_fallback_enabled=${old.legacy_entitlement_fallback_enabled},provider_paused=${old.provider_paused}`);
  }
}
module.exports = { testFreeAllocations };
