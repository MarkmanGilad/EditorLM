if (require.main === module) require('./test-report.cjs').superviseEntry('test-trial-recovery');
// Restore populated synthetic trial records, not just an empty billing schema.
// Invoked only by the localhost runner while its trial fixtures are still active.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve, sep, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');

async function testTrialRecovery({ sql, check, database, postgresTool, pgDump, pgRestore,
  account, email, plan, identityKeys }) {
  assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
  const restored = `${database}_trial_restore`;
  const directory = fs.mkdtempSync(join(tmpdir(), 'editorlm-trial-restore-'));
  const backup = join(directory, 'synthetic.dump');
  const fingerprint = fs.readFileSync(join(__dirname, 'accounts-restore-fingerprint.sql'), 'utf8');
  const inspect = name => sql(fingerprint, name).then(JSON.parse);
  const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
  const run = statement => sql(statement, restored);
  const role = (name, subject, statement) => run(`begin; set local role ${name};
    set local "request.jwt.claims"=${quote(JSON.stringify({ sub: subject, role: name, aal: 'aal1' }))};
    ${statement}; commit;`);
  const web = statement => role('editorlm_account_web', account, statement);
  const worker = statement => role('service_role', account, statement);
  let created = false;
  try {
    const before = await inspect(database);
    const populated = [
      'public.editorlm_plans', 'public.editorlm_plan_versions', 'public.editorlm_plan_assignments',
      'public.editorlm_free_allocations', 'public.editorlm_trial_activations',
      'public.editorlm_trial_invitations', 'public.editorlm_trial_groups',
      'editorlm_private.trial_redemptions', 'editorlm_private.trial_identities',
      'editorlm_private.trial_identity_keys', 'editorlm_private.trial_transfers',
    ];
    await check('trial recovery includes populated plans, allowances, consent, offers and retained identities', async () => {
      for (const table of populated) {
        const item = before.find(row => row.kind === 'table' && row.item === table);
        assert.ok(item && item.value.rows > 0, `Missing populated recovery fixture: ${table}`);
      }
      await postgresTool(pgDump, ['--format=custom', `--file=${backup}`, `--dbname=${database}`]);
      await sql(`create database ${restored}`, 'postgres'); created = true;
      await postgresTool(pgRestore, ['--exit-on-error', '--single-transaction', `--dbname=${restored}`, backup]);
      assert.deepEqual(await inspect(restored), before, 'Data, sequences, owners, grants and structure survive restore');
      assert.deepEqual(await inspect(database), before, 'Dump/restore must not change the source');
    });
    await check('restored trial replay keeps the consent receipt and cannot grant a second allowance', async () => {
      const receipt = JSON.parse(await run(`select result from public.editorlm_trial_activations where account_id='${account}'`));
      const retry = await web(`select editorlm_web.activate_trial('${account}',${quote(email)},'${randomUUID()}',
        'default',null,'${plan}',1,'terms-v1','privacy-v1',now(),null,null)`);
      assert.deepEqual(JSON.parse(retry), receipt);
      assert.deepEqual(await inspect(restored), before, 'Idempotent activation must not write after recovery');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
      for (const name of ['anon', 'authenticated', 'service_role', 'editorlm_account_web']) {
        await assert.rejects(role(name, account, 'select * from editorlm_private.trial_identities'), /permission denied/);
        await assert.rejects(role(name, account, 'select * from public.editorlm_trial_activations'), /permission denied/);
      }
    });
    await check('restored identity keys fail closed and still prevent a new trial after account closure', async () => {
      const balance = await run(`select allowance_tokens-used_tokens-reserved_tokens from public.embedding_entitlements where account_id='${account}'`);
      assert.match(balance, /^[0-9]+$/);
      await role('authenticated', account, `select public.request_editorlm_account_closure('${randomUUID()}',
        'credit-cancellation-v1',true,${balance})`);
      const retention = await run(`select retention_until from editorlm_private.trial_redemptions where account_id='${account}'`);
      assert.ok(retention);
      await run(`delete from auth.users where id='${account}'`);
      const again = randomUUID();
      await run(`insert into auth.users(id,email,email_confirmed_at) values('${again}',${quote(email)},now())`);
      const activation = keys => `select editorlm_web.activate_trial('${again}',${quote(email)},'${randomUUID()}',
        'default',null,'${plan}',1,'terms-v1','privacy-v1',now(),${quote(JSON.stringify(keys))}::jsonb,'v2')`;
      await assert.rejects(web(activation(identityKeys.filter(key => key.key_id === 'v2'))), /trial_identity_key_missing/);
      const changed = structuredClone(identityKeys); changed.find(key => key.key_id === 'v2').key_check = 'f'.repeat(64);
      await assert.rejects(web(activation(changed)), /trial_identity_key_changed/);
      assert.equal(JSON.parse(await web(activation(identityKeys))).state, 'trial_already_used');
      assert.equal(await run(`select allowance_tokens from public.embedding_entitlements where account_id='${again}'`), '0');
      assert.equal(await run(`select count(*) from public.editorlm_plan_assignments where account_id='${again}'`), '0');
      assert.equal(await run(`select retention_until from editorlm_private.trial_redemptions where account_id='${account}'`), retention);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
      assert.deepEqual(await inspect(database), before, 'Recovery exercises must touch only the restored database');
    });
  } finally {
    if (created) await sql(`drop database ${restored}`, 'postgres');
    const target = resolve(directory);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith('editorlm-trial-restore-'));
    fs.rmSync(target, { recursive: true, force: true });
  }
}
module.exports = { testTrialRecovery };
