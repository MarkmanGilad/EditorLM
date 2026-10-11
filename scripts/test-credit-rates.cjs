const assert = require('node:assert/strict');

async function testCreditRates({ sql, asRole, check }) {
  const id = n => `bc000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const admin = id(1), ordinary = id(2);
  const call = query => asRole('authenticated', admin, query, 'aal2');
  const rate = (kind, resource, credits, revision, action, enabled = true) =>
    `select public.admin_put_editorlm_credit_rate('${kind}','${resource}','${credits}',${enabled},${revision},'${id(action)}','Synthetic rate acceptance')`;
  const delta = (before, after, price, basis) =>
    sql(`select editorlm_private.credit_usage_delta(${before},${after},${price},${basis})`);
  const before = await sql(`select jsonb_build_object('config',(select to_jsonb(c) from public.embedding_service_config c),
    'balances',(select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e))`);

  await check('credit amounts retain six exact decimal places and reject rounding or unsafe values', async () => {
    for (const [amount, units, display] of [
      ['0', '0', '0'], ['0.000001', '1', '0.000001'], ['12.340000', '12340000', '12.34'],
      ['9223372036854.775807', '9223372036854775807', '9223372036854.775807'],
    ]) {
      assert.equal(await sql(`select editorlm_private.credit_units('${amount}')`), units);
      assert.equal(await sql(`select editorlm_private.credit_text(${units})`), display);
    }
    for (const value of ['-1', '+1', ' 1', '1 ', '01', '.1', '1.', '1e3', 'NaN', 'Infinity', '0.0000001', '1\n']) {
      await assert.rejects(sql(`select editorlm_private.credit_units('${value}')`), /invalid_credit_amount/);
    }
    await assert.rejects(sql("select editorlm_private.credit_units('9223372036854.775808')"), /credit_amount_overflow/);
    await assert.rejects(sql('select editorlm_private.credit_units(null)'), /invalid_credit_amount/);
    await assert.rejects(sql('select editorlm_private.credit_text(-1)'), /invalid_credit_amount/);
  });

  await check('cumulative usage charges tiny embedding and split machine time exactly without rounding drift', async () => {
    assert.equal(await delta(0, 1, 30000000, 1000000), '30');
    assert.equal(await delta(0, 1000000, 30000000, 1000000), '30000000');
    assert.equal(await delta(0, 60000000, 40000000, 3600000000), '666667');
    assert.equal(await delta(60000000, 120000000, 40000000, 3600000000), '666667');
    assert.equal(await delta(120000000, 180000000, 40000000, 3600000000), '666666');
    // Aggregation stays in SQL, so this checks sixty fragments against one
    // hour without introducing JavaScript number precision into the assertion.
    assert.equal(await sql(`select sum(editorlm_private.credit_usage_delta(
      n::bigint*60000000,(n::bigint+1)*60000000,40000000,3600000000))
      from generate_series(0,59) n`), '40000000');
    assert.equal(await delta(60, 60, 1, 3600000000), '0');
    assert.equal(await delta(0, 1, 1, 3600000000), '1');
    assert.equal(await delta(1, 2, 1, 3600000000), '0');
    // Ordinary numeric division can round this quotient to 1 before ceil.
    assert.equal(await delta(0, '9223372036854775807', 1, '9223372036854775806'), '2');
    assert.equal(await delta(0, '9223372036854775807', '9223372036854775807', '9223372036854775807'), '9223372036854775807');
    for (const args of [[-1, 1, 1, 1], [2, 1, 1, 1], [0, 1, 0, 1], [0, 1, 1, 0], [0, 'null', 1, 1]]) {
      await assert.rejects(delta(...args), /invalid_credit_usage/);
    }
    await assert.rejects(delta(0, '9223372036854775807', 2, 1), /credit_amount_overflow/);
  });

  await check('credit rates start unconfigured and private arithmetic cannot be called by clients', async () => {
    assert.equal(await sql('select count(*) from editorlm_private.credit_rate_versions'), '0');
    await assert.rejects(sql("select editorlm_private.active_credit_rate('embedding','text-embedding-3-large')"), /credit_rate_unavailable/);
    for (const role of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
      await assert.rejects(asRole(role, ordinary, 'select editorlm_private.credit_units(\'10\')'), /permission denied/);
      await assert.rejects(asRole(role, ordinary, 'select * from editorlm_private.credit_rate_versions'), /permission denied/);
    }
    const after = await sql(`select jsonb_build_object('config',(select to_jsonb(c) from public.embedding_service_config c),
      'balances',(select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e))`);
    assert.equal(after, before);
  });

  await sql(`insert into auth.users values('${admin}','credit-admin@example.invalid',now()),
    ('${ordinary}','credit-user@example.invalid',now());
    update public.editorlm_accounts set status='active' where id in ('${admin}','${ordinary}');
    insert into public.editorlm_admins(account_id) values('${admin}');`);

  await check('credit rate changes require administrator MFA and bind retries to the whole operation', async () => {
    const command = rate('embedding', 'text-embedding-3-large', '30', 0, 10);
    await assert.rejects(asRole('authenticated', ordinary, command, 'aal2'), /admin_required/);
    await assert.rejects(asRole('authenticated', admin, command), /admin_mfa_required/);
    for (const role of ['anon', 'service_role', 'editorlm_account_web']) {
      await assert.rejects(asRole(role, admin, command, 'aal2'), /permission denied/);
    }
    const first = await call(command);
    assert.equal(await call(command), first);
    assert.equal(JSON.parse(first).credits, '30');
    await assert.rejects(call(rate('embedding', 'text-embedding-3-large', '31', 0, 10)), /action_conflict/);
    await assert.rejects(call(rate('embedding', 'text-embedding-3-large', '31', 0, 11)), /credit_rate_revision_conflict/);
    assert.equal(await sql("select count(*) from editorlm_private.credit_rate_versions"), '1');
    assert.equal(await sql(`select count(*) from public.editorlm_admin_audit where operation_key='billing:${id(10)}'`), '1');
    const recover = command.replace('admin_put_editorlm_credit_rate', 'admin_get_editorlm_credit_rate_operation');
    assert.deepEqual(JSON.parse(await call(recover)), {state: 'committed', result: JSON.parse(first)});
    await assert.rejects(call(recover.replace("'30'", "'31'")), /action_conflict/);
    await assert.rejects(call(recover.replace('Synthetic rate acceptance', 'Other reason')), /action_conflict/);
    assert.deepEqual(JSON.parse(await call(recover.replace(id(10), id(999)))), {state: 'not_confirmed'});
    await assert.rejects(asRole('authenticated', ordinary, recover, 'aal2'), /admin_required/);
    await assert.rejects(asRole('authenticated', admin, recover), /admin_mfa_required/);
  });

  await check('concurrent rate writers preserve immutable versions and disabling has no fallback rate', async () => {
    const writes = await Promise.allSettled([
      call(rate('embedding', 'text-embedding-3-large', '31', 1, 12)),
      call(rate('embedding', 'text-embedding-3-large', '32', 1, 13)),
    ]);
    assert.equal(writes.filter(item => item.status === 'fulfilled').length, 1);
    assert.match(writes.find(item => item.status === 'rejected').reason.message, /credit_rate_revision_conflict/);
    assert.equal(await sql("select rate_units from editorlm_private.credit_rate_versions where revision=1"), '30000000');
    for (const statement of [
      'update editorlm_private.credit_rate_versions set rate_units=1 where revision=1',
      'delete from editorlm_private.credit_rate_versions where revision=1',
      'truncate editorlm_private.credit_rate_versions cascade',
    ]) await assert.rejects(sql(statement), /credit_rate_version_immutable/);
    const command = rate('machine', 'standard', '40', 0, 14);
    await call(command);
    const selected = JSON.parse(await sql("select editorlm_private.active_credit_rate('machine','standard')"));
    assert.equal(selected.rate_units, '40000000');
    assert.equal(selected.basis_quantity, '3600000000');
    await call(rate('machine', 'standard', '41', 1, 15, false));
    await assert.rejects(sql("select editorlm_private.active_credit_rate('machine','standard')"), /credit_rate_unavailable/);
    // A retained reservation revision must still yield the original hour cost.
    assert.equal(await sql(`select editorlm_private.credit_usage_delta(0,3600000000,rate_units,basis_quantity)
      from editorlm_private.credit_rate_versions where kind='machine' and resource='standard' and revision=1`), '40000000');
    assert.equal(await sql(`select ever_paid from public.editorlm_accounts where id='${admin}'`), 'f');
  });

  await check('administrator rate catalog is bounded, exact, stable and inaccessible without MFA', async () => {
    const query = 'select public.admin_get_editorlm_credit_rates(0,1)';
    for (const role of ['anon', 'service_role', 'editorlm_account_web']) {
      await assert.rejects(asRole(role, admin, query, 'aal2'), /permission denied/);
    }
    await assert.rejects(asRole('authenticated', ordinary, query, 'aal2'), /admin_required/);
    await assert.rejects(asRole('authenticated', admin, query), /admin_mfa_required/);
    const first = JSON.parse(await call(query));
    const second = JSON.parse(await call('select public.admin_get_editorlm_credit_rates(1,1)'));
    assert.equal(first.total, 2);
    assert.equal(first.rows.length, 1);
    assert.equal(first.rows[0].kind, 'embedding');
    assert.equal(typeof first.rows[0].credits, 'string');
    assert.deepEqual(second.rows, [{kind: 'machine', resource: 'standard', revision: 2, enabled: false, credits: '41', per: 'hour'}]);
    assert.deepEqual(JSON.parse(await call('select public.admin_get_editorlm_credit_rates(2,1)')).rows, []);
    for (const args of ['-1,1', '0,101', '1000001,1', 'null,1']) {
      await assert.rejects(call(`select public.admin_get_editorlm_credit_rates(${args})`), /invalid_credit_rate/);
    }
  });
}

module.exports = { testCreditRates };
