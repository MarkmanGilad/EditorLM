const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

async function testTrialActivation({ sql, asRole, check, database, postgresTool, pgDump, pgRestore }) {
  const id = n => `bb000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let number = 100;
  const next = () => id(number++);
  const admin = id(1), track = id(2), plan = id(3), privatePlan = id(4);
  const call = query => asRole('authenticated', admin, query, 'aal2');
  const web = query => asRole('editorlm_account_web', admin, query);
  const worker = query => asRole('service_role', admin, query);
  const quote = value => value === null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'";
  const identity = (email, versions = ['v1']) => versions.map(key => ({ key_id: key,
    digest: createHmac('sha256', Buffer.alloc(32, key === 'v1' ? 1 : 2)).update('editorlm-trial-email-v1\0' + email.toLowerCase()).digest('hex'),
    key_check: createHmac('sha256', Buffer.alloc(32, key === 'v1' ? 1 : 2)).update('editorlm-trial-key-check-v1').digest('hex') }));
  const users = new Map();
  const create = async (email, verified = true) => {
    const account = next(); users.set(account, email);
    await sql(`insert into auth.users(id,email,email_confirmed_at) values('${account}',${quote(email)},${verified ? 'now()' : 'null'})`);
    return account;
  };
  const preview = (account, group = null) => web(`select editorlm_web.preview_trial('${account}',${quote(users.get(account))},${quote(group)})`).then(JSON.parse);
  const activateSql = (account, options = {}) => {
    const offer = options.offer || { plan_id: plan, revision: 1, selection: 'default' };
    const keys = options.keys === undefined ? identity(users.get(account)) : options.keys;
    return `select editorlm_web.activate_trial('${account}',${quote(users.get(account))},'${options.action || next()}',${quote(offer.selection)},
      ${quote(options.group || null)},'${offer.plan_id}',${offer.revision},${quote(options.terms === undefined ? 'terms-v1' : options.terms)},'privacy-v1',
      now()-interval '1 second',${quote(JSON.stringify(keys))}::jsonb,${quote(options.active || 'v1')})`;
  };
  const activate = (account, options) => web(activateSql(account, options)).then(JSON.parse);
  const amount = account => sql(`select allowance_tokens from public.embedding_entitlements where account_id='${account}'`);
  const before = JSON.parse(await sql('select to_jsonb(c) from public.embedding_service_config c'));
  await sql(`update public.embedding_service_config set signup_enabled=false,grants_enabled=false,legacy_entitlement_fallback_enabled=true;
    insert into auth.users values('${admin}','trial-admin@example.invalid',now());
    update public.editorlm_accounts set status='active' where id='${admin}';
    insert into public.editorlm_admins(account_id) values('${admin}');`);
  try {
    await call(`select public.admin_put_editorlm_track('${track}','Website trials',true,true,0,'${next()}','fixture')`);
    for (const [target, visible, caps] of [[plan, true, 'array[]::text[]'], [privatePlan, false, "array['medical.il-disability']"]]) {
      await call(`select public.admin_put_editorlm_plan('${target}','${track}','Website trial','trial',500000,'month',1,${caps},${visible},true,0,'${next()}','fixture')`);
    }
    await call(`select public.admin_set_editorlm_default_trial('${plan}','${next()}','fixture')`);
    const legacyGrantId = next();
    const legacyGrant = `select public.admin_adjust_editorlm_credit('${admin}',25,'${legacyGrantId}','Legacy fixture')`;
    const legacyEntry = await call(legacyGrant);
    await check('website cutover requires launch configuration, MFA and disables legacy grants permanently', async () => {
      const enable = `select public.admin_enable_editorlm_web_trials('terms-v1','privacy-v1','${next()}','Public trial cutover')`;
      await assert.rejects(call(enable), /trial_launch_not_ready/);
      await sql('update public.embedding_service_config set signup_enabled=true,grants_enabled=true');
      await call(`select public.admin_set_editorlm_legacy_fallback(false,'${next()}','fixture')`);
      await assert.rejects(asRole('authenticated', admin, enable), /admin_mfa_required/);
      assert.equal(await call(enable), await call(enable));
      assert.equal(await call(legacyGrant), legacyEntry, 'Retrying a pre-cutover receipt does not create another grant');
      await assert.rejects(call(`select public.admin_adjust_editorlm_credit('${admin}',25,'${next()}','Forbidden new legacy grant')`), /expiring_grant_required/);
      await assert.rejects(call(legacyGrant.replace(',25,', ',26,')), /credit_operation_conflict/);
      await call(`select public.admin_adjust_editorlm_credit('${admin}',-5,'${next()}','Adjustment remains available')`);
      assert.equal(await amount(admin), '20');
      await assert.rejects(call(`select public.admin_set_editorlm_legacy_fallback(true,'${next()}','fixture')`), /trial_legacy_fallback_forbidden/);
      const fresh = await create('unverified-trial@example.invalid', false);
      await sql(`update auth.users set email_confirmed_at=now() where id='${fresh}'; update auth.users set email_confirmed_at=email_confirmed_at where id='${fresh}'`);
      assert.equal(await amount(fresh), '0');
      assert.equal(await sql(`select status from public.editorlm_accounts where id='${fresh}'`), 'invited');
    });
    await check('free-trial administration stays independent of checkout and unrelated operations preserve it', async () => {
      // Synthetic checkout state only: no provider, checkout endpoint or live money.
      await sql('update public.embedding_service_config set checkout_enabled=true');
      const operation = next();
      const enable = `select public.admin_enable_editorlm_web_trials('terms-v1','privacy-v1','${operation}','Free access beside checkout')`;
      assert.equal(await call(enable), await call(enable));
      const configure = (changes, action = next()) => sql(`select editorlm_private.configure_editorlm_operations(
        '${admin}','${action}','${JSON.stringify(changes)}'::jsonb,'Independent flags fixture')`);
      const beforeAccount = await sql(`select to_jsonb(e) from public.embedding_entitlements e where account_id='${admin}'`);
      await configure({ provider_paused: true });
      assert.equal(await sql('select checkout_enabled from public.embedding_service_config'), 't');
      await configure({ signup_enabled: false });
      assert.equal(await sql('select checkout_enabled from public.embedding_service_config'), 't');
      await configure({ signup_enabled: true });
      assert.equal(await call(enable), await call(enable));
      assert.equal(await sql(`select to_jsonb(e) from public.embedding_entitlements e where account_id='${admin}'`), beforeAccount);
      await configure({ checkout_enabled: false });
      assert.equal(await sql('select web_trial_mode and signup_enabled and grants_enabled and not checkout_enabled from public.embedding_service_config'), 't');
      // Never enable a real checkout just by separating the flags.
      await assert.rejects(configure({ checkout_enabled: true }), /paid_checkout_not_implemented/);
      await sql(`update public.embedding_service_config set provider_paused=${before.provider_paused}`);
    });
    let first;
    await check('only the narrow account-web role may activate; forged identities and missing terms cannot mint credit', async () => {
      first = await create('first-trial@example.invalid');
      const operation = activateSql(first);
      for (const role of ['anon', 'authenticated', 'service_role']) await assert.rejects(asRole(role, first, operation), /permission denied/);
      await assert.rejects(web(`select editorlm_web.preview_trial('${first}','somebody-else@example.invalid',null)`), /account_unverified/);
      await assert.rejects(activate(first, { terms: null }), /trial_terms_required/);
      await assert.rejects(activate(first, { keys: [] }), /trial_identity_unavailable/);
      await assert.rejects(activate(first, { keys: null }), /trial_identity_unavailable/);
      assert.equal(await amount(first), '0');
      for (const table of ['editorlm_trial_activations', 'editorlm_trial_invitations', 'editorlm_trial_groups']) {
        await assert.rejects(web(`select * from public.${table}`), /permission denied/);
      }
      await assert.rejects(web("select editorlm_web.report_trial_identity_failure('arbitrary_failure')"), /invalid_trial_failure/);
      await web("select editorlm_web.report_trial_identity_failure('trial_identity_key_missing')");
      await web("select editorlm_web.report_trial_identity_failure('trial_identity_key_missing')");
      assert.equal(await sql("select metrics->>'occurrences' from public.editorlm_incidents where code='trial_identity_key_missing'"), '2');
      await assert.rejects(asRole('authenticated', first, "select editorlm_web.report_trial_identity_failure('trial_identity_key_missing')"), /permission denied/);
    });
    await check('two verified callbacks commit one selected grant and terms receipt, never the legacy two-million grant', async () => {
      const available = await preview(first);
      assert.equal(available.offers[0].tokens, 500000);
      assert.equal(available.terms_version, 'terms-v1');
      const result = await Promise.all([activate(first), activate(first)]);
      assert.deepEqual(result[0], result[1]);
      assert.equal(result[0].state, 'trial_activated');
      assert.equal(await amount(first), '500000');
      await sql(`update auth.users set email_confirmed_at=email_confirmed_at where id='${first}'`);
      assert.equal(await amount(first), '500000');
      assert.equal(await sql(`select count(*) from public.credit_ledger where account_id='${first}' and kind='signup_free_grant'`), '1');
      assert.equal(await sql(`select count(*) from public.editorlm_plan_assignments where account_id='${first}'`), '1');
      assert.equal(await sql(`select terms_version||':'||privacy_version from public.editorlm_trial_activations where account_id='${first}'`), 'terms-v1:privacy-v1');
      assert.equal((await preview(first)).state, 'existing_account');
      assert.deepEqual(await activate(first, { keys: null }), result[0]);
      assert.equal(await sql(`select ends_at=(starts_at at time zone 'UTC'+interval '1 month') at time zone 'UTC'
        from public.editorlm_plan_assignments where account_id='${first}'`), 't');
    });
    await check('existing trial transfer requires the verified owner, exact current terms and narrow website authority', async () => {
      const moving = await create('transfer-trial@example.invalid');
      await activate(moving);
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(moving))},'${privatePlan}',now()+interval '1 day','${next()}','Requested transfer')`);
      const offered = await preview(moving), action = next();
      assert.equal(offered.state, 'trial_transfer_available');
      assert.equal(offered.current.plan_id, plan);
      assert.equal(offered.offers[0].selection, 'invitation');
      assert.equal(offered.current.transfer_sequence, 0);
      const accepted = await sql("select now()-interval '1 second'");
      const operation = (options = {}) => `select editorlm_web.transfer_trial('${moving}',${quote(options.email || users.get(moving))},'${options.action || action}',
        'invitation',null,'${privatePlan}',1,${quote(JSON.stringify(options.expected || offered.current))}::jsonb,
        ${quote(options.terms === undefined ? 'terms-v1' : options.terms)},'privacy-v1',${quote(accepted)}::timestamptz)`;
      for (const role of ['anon','authenticated','service_role']) await assert.rejects(asRole(role, moving, operation(), 'aal2'), /permission denied/);
      await assert.rejects(web(operation({ email: 'different@example.invalid' })), /account_unverified/);
      await assert.rejects(web(operation({ terms: null })), /trial_terms_required/);
      await assert.rejects(web(operation({ expected: { ...offered.current, transfer_sequence: 5 } })), /trial_transfer_conflict/);
      assert.equal(await amount(moving), '500000');
      assert.equal(await sql(`select plan_id from public.editorlm_plan_assignments where account_id='${moving}'`), plan);
      const allocations = await sql(`select jsonb_agg(to_jsonb(a)) from public.editorlm_free_allocations a where account_id='${moving}'`);
      const ledger = await sql(`select count(*) from public.credit_ledger where account_id='${moving}'`);
      const moved = await Promise.all([web(operation()), web(operation())]);
      assert.equal(moved[0], moved[1]);
      const result = JSON.parse(moved[0]);
      assert.equal(result.state, 'trial_transferred');
      assert.equal(result.tokens, 0);
      assert.equal(result.assignment_id, offered.current.assignment_id);
      assert.equal(result.starts_at, offered.current.starts_at);
      assert.equal(result.ends_at, offered.current.ends_at);
      assert.equal(await sql(`select count(*) from editorlm_private.trial_transfers where account_id='${moving}'`), '1');
      assert.equal(await sql(`select count(*) from public.credit_ledger where account_id='${moving}'`), ledger);
      assert.equal(await sql(`select jsonb_agg(to_jsonb(a)) from public.editorlm_free_allocations a where account_id='${moving}'`), allocations);
      const current = JSON.parse(await asRole('authenticated', moving, 'select public.get_current_editorlm_plan()'));
      assert.equal(current.assignment.plan_id, privatePlan);
      assert.deepEqual(current.assignment.capability_ids, ['medical.il-disability']);
      await assert.rejects(web(operation({ action: next() })), /trial_transfer_conflict/);
      await assert.rejects(web(operation({ terms: 'different-version' })), /trial_transfer_conflict/);
      assert.equal((await preview(moving)).state, 'existing_account');
    });
    await check('two existing trials cannot consume the final group transfer twice or reset their trial clocks', async () => {
      const members = [await create('transfer-group-one@example.invalid'), await create('transfer-group-two@example.invalid')];
      for (const member of members) await activate(member);
      const hash = '4'.repeat(64), group = next();
      await call(`select public.admin_create_editorlm_trial_group('Transfer group','${hash}','${privatePlan}',now()+interval '1 day',1,'${group}','Requested transfer group')`);
      const offers = await Promise.all(members.map(member => preview(member, hash)));
      const operations = members.map((member, i) => `select editorlm_web.transfer_trial('${member}',${quote(users.get(member))},'${next()}',
        'group','${hash}','${privatePlan}',1,${quote(JSON.stringify(offers[i].current))}::jsonb,'terms-v1','privacy-v1',now()-interval '1 second')`);
      const results = await Promise.allSettled(operations.map(operation => web(operation)));
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      assert.match(results.find(result => result.status === 'rejected').reason.message, /trial_group_unavailable/);
      assert.equal(await sql(`select redemptions from public.editorlm_trial_groups where id='${group}'`), '1');
      for (let i = 0; i < members.length; i++) {
        const current = JSON.parse(await asRole('authenticated', members[i], 'select public.get_current_editorlm_plan()'));
        assert.equal(new Date(current.assignment.ends_at).getTime(), new Date(offers[i].current.ends_at).getTime());
        assert.equal(await amount(members[i]), '500000');
      }
    });
    await check('changed or expired trial terms reject an old transfer approval without consuming its invitation', async () => {
      const account = await create('transfer-expiry@example.invalid'); await activate(account);
      const invitation = next();
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(account))},'${privatePlan}',now()+interval '1 day','${invitation}','Requested transfer')`);
      const offered = await preview(account);
      const operation = `select editorlm_web.transfer_trial('${account}',${quote(users.get(account))},'${next()}',
        'invitation',null,'${privatePlan}',1,${quote(JSON.stringify(offered.current))}::jsonb,'terms-v1','privacy-v1',now()-interval '1 second')`;
      await call(`select public.admin_extend_editorlm_trial('${offered.current.assignment_id}',${quote(offered.current.ends_at)}::timestamptz,
        ${quote(offered.current.ends_at)}::timestamptz+interval '1 day','${next()}','Separate approved extension')`);
      await assert.rejects(web(operation), /trial_transfer_conflict/);
      assert.equal(await sql(`select redeemed_at is null from public.editorlm_trial_invitations where id='${invitation}'`), 't');
      await sql(`update public.editorlm_plan_assignments set starts_at=now()-interval '2 days',ends_at=now()-interval '1 day'
        where id='${offered.current.assignment_id}'`);
      assert.equal((await preview(account)).state, 'existing_account');
      await assert.rejects(web(operation), /trial_transfer_conflict/);
      assert.equal(await sql(`select plan_id from public.editorlm_plan_assignments where account_id='${account}'`), plan);
      assert.equal(await sql(`select count(*) from editorlm_private.trial_transfers where account_id='${account}'`), '0');
    });
    await check('transfer receipt failure rolls back rights and offer consumption together', async () => {
      const account = await create('transfer-rollback@example.invalid'); await activate(account);
      const invitation = next();
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(account))},'${privatePlan}',now()+interval '1 day','${invitation}','Requested transfer')`);
      const offered = await preview(account), action = next(), accepted = await sql("select now()-interval '1 second'");
      const operation = `select editorlm_web.transfer_trial('${account}',${quote(users.get(account))},'${action}',
        'invitation',null,'${privatePlan}',1,${quote(JSON.stringify(offered.current))}::jsonb,'terms-v1','privacy-v1',${quote(accepted)}::timestamptz)`;
      await sql(`create function public.fail_transfer_fixture() returns trigger language plpgsql as $$ begin
        if new.account_id='${account}' then raise exception 'transfer_fixture_failure'; end if; return new; end $$;
        create trigger fail_transfer_fixture before insert on editorlm_private.trial_transfers for each row execute function public.fail_transfer_fixture()`);
      try { await assert.rejects(web(operation), /transfer_fixture_failure/); }
      finally { await sql('drop trigger fail_transfer_fixture on editorlm_private.trial_transfers; drop function public.fail_transfer_fixture()'); }
      assert.equal(await sql(`select plan_id from public.editorlm_plan_assignments where account_id='${account}'`), plan);
      assert.equal(await sql(`select redeemed_at is null from public.editorlm_trial_invitations where id='${invitation}'`), 't');
      assert.equal(await amount(account), '500000');
      assert.equal(JSON.parse(await web(operation)).state, 'trial_transferred');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('account deletion retains the email HMAC for one year; repeats do not reset retention or consume a grant', async () => {
      await asRole('authenticated', first, `select public.request_editorlm_account_closure('${next()}','credit-cancellation-v1',true,500000)`);
      const retained = await sql(`select retention_until from editorlm_private.trial_redemptions where account_id='${first}'`);
      assert.equal(await sql(`select r.retention_until=a.deleted_at+interval '1 year' from editorlm_private.trial_redemptions r
        join public.editorlm_accounts a on a.id=r.account_id where a.id='${first}'`), 't');
      await sql(`delete from auth.users where id='${first}'`);
      const again = await create('FIRST-trial@example.invalid');
      assert.equal((await activate(again)).state, 'trial_already_used');
      assert.equal(await amount(again), '0');
      assert.equal(await sql(`select count(*) from public.editorlm_plan_assignments where account_id='${again}'`), '0');
      assert.equal(await sql(`select retention_until from editorlm_private.trial_redemptions where account_id='${first}'`), retained);
      assert.equal(JSON.parse(await asRole('authenticated', again, 'select public.get_current_editorlm_plan()')).service_allowed, false);
      // Expiry is honored even if the cleanup task has not run.
      await sql(`update editorlm_private.trial_redemptions set retention_until=now()-interval '1 second' where account_id='${first}'`);
      const afterYear = await create('first-trial@example.invalid');
      assert.equal((await activate(afterYear)).state, 'trial_activated');
      assert.equal(await amount(afterYear), '500000');
    });
    await check('rotation requires all unexpired key versions and rejects changed bytes under a retained key ID', async () => {
      const account = await create('rotated-trial@example.invalid');
      await assert.rejects(activate(account, { keys: identity(users.get(account), ['v2']), active: 'v2' }), /trial_identity_key_missing/);
      const changed = identity(users.get(account)); changed[0].key_check = 'f'.repeat(64);
      await assert.rejects(activate(account, { keys: changed }), /trial_identity_key_changed/);
      assert.equal((await activate(account, { keys: identity(users.get(account), ['v1', 'v2']), active: 'v2' })).state, 'trial_activated');
      const newAccount = await create('another-rotated@example.invalid');
      await assert.rejects(activate(newAccount), /trial_identity_key_missing/);
      assert.equal((await activate(newAccount, { keys: identity(users.get(newAccount), ['v1', 'v2']) })).state, 'trial_activated');
      // Remaining scenarios model both service replicas holding the full ring.
    });
    const fullKeys = account => identity(users.get(account), ['v1', 'v2']);
    await check('invitation is bound to verified email and conflicting group requires explicit plan choice', async () => {
      const account = await create('invited-trial@example.invalid'), other = await create('other-invited@example.invalid');
      const invite = next(), group = next(), hash = 'c'.repeat(64);
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(account))},'${privatePlan}',now()+interval '2 days','${invite}','fixture')`);
      await call(`select public.admin_create_editorlm_trial_group('General group','${hash}','${plan}',now()+interval '2 days',5,'${group}','fixture')`);
      await assert.rejects(activate(other, { offer: { plan_id: privatePlan, revision: 1, selection: 'invitation' }, keys: fullKeys(other) }), /trial_offer_unavailable/);
      const choice = await preview(account, hash);
      assert.equal(choice.choice_required, true);
      assert.deepEqual(choice.offers.map(o => o.selection), ['invitation', 'group']);
      const activation = await activate(account, { offer: choice.offers[0], group: hash, keys: fullKeys(account) });
      assert.equal(activation.plan_id, privatePlan);
      assert.equal(await sql(`select redeemed_by from public.editorlm_trial_invitations where id='${invite}'`), account);
      assert.equal(await sql(`select redemptions from public.editorlm_trial_groups where id='${group}'`), '0');
      assert.equal(await asRole('authenticated', account, "select public.authorize_capability_request('medical.il-disability','1.4.0')"), 'allowed');
      assert.deepEqual(await activate(account, { group: 'd'.repeat(64), keys: null }), activation);
    });
    await check('two users competing for the final group redemption cannot both receive it', async () => {
      const group = next(), hash = 'e'.repeat(64);
      await call(`select public.admin_create_editorlm_trial_group('Last place','${hash}','${plan}',now()+interval '2 days',1,'${group}','fixture')`);
      const accounts = [await create('last-a@example.invalid'), await create('last-b@example.invalid')];
      const offered = await Promise.all(accounts.map(account => preview(account, hash)));
      const results = await Promise.allSettled(accounts.map((account, i) => activate(account, { offer: offered[i].offers[0], group: hash, keys: fullKeys(account) })));
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      assert.match(results.find(r => r.status === 'rejected').reason.message, /trial_group_unavailable/);
      assert.equal(await sql(`select redemptions from public.editorlm_trial_groups where id='${group}'`), '1');
      assert.equal(await sql(`select sum(allowance_tokens) from public.embedding_entitlements where account_id in ('${accounts[0]}','${accounts[1]}')`), '500000');
    });
    await check('expired/revoked codes and changed approval terms cannot silently become a default trial', async () => {
      const account = await create('expired-code@example.invalid'), hash = 'a'.repeat(64), group = next();
      await assert.rejects(preview(account, 'f'.repeat(64)), /trial_group_unavailable/);
      await call(`select public.admin_create_editorlm_trial_group('Revoked','${hash}','${plan}',now()+interval '2 days',1,'${group}','fixture')`);
      const offered = (await preview(account, hash)).offers[0];
      await call(`select public.admin_revoke_editorlm_trial_offer('group','${group}',1,'${next()}','fixture')`);
      await assert.rejects(activate(account, { offer: offered, group: hash, keys: fullKeys(account) }), /trial_group_unavailable/);
      await assert.rejects(activate(account, { terms: 'old-terms', keys: fullKeys(account) }), /trial_terms_required/);
      assert.equal(await amount(account), '0');
      const invitation = next();
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(account))},'${privatePlan}',now()+interval '1 day','${invitation}','fixture')`);
      await call(`select public.admin_revoke_editorlm_trial_offer('invitation','${invitation}',1,'${next()}','fixture')`);
      await assert.rejects(preview(account), /trial_invitation_unavailable/);
      const general = JSON.parse(await web(`select editorlm_web.preview_trial('${account}',${quote(users.get(account))},null,true)`));
      assert.equal(general.offers[0].selection, 'default');
      assert.equal((await activate(account, { offer: general.offers[0], keys: fullKeys(account) })).state, 'trial_activated');
      const stale = await create('stale-plan-trial@example.invalid');
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(stale))},'${privatePlan}',now()+interval '1 day','${next()}','fixture')`);
      const staleOffer = (await preview(stale)).offers[0];
      await call(`select public.admin_put_editorlm_plan('${privatePlan}','${track}','Updated private trial','trial',600000,'month',1,array['medical.il-disability'],false,true,1,'${next()}','fixture')`);
      await assert.rejects(activate(stale, { offer: staleOffer, keys: fullKeys(stale) }), /plan_revision_conflict/);
      assert.equal(await amount(stale), '0');
      assert.equal((await preview(stale)).offers[0].tokens, 600000);
      // Creating a new offer after expiry preserves the expired offer history.
      await sql(`update public.editorlm_trial_invitations set expires_at=now()-interval '1 second' where email=${quote(users.get(stale))}`);
      await call(`select public.admin_create_editorlm_trial_invitation(${quote(users.get(stale))},'${privatePlan}',now()+interval '1 day','${next()}','Replacement fixture')`);
      assert.equal(await sql(`select count(*) from public.editorlm_trial_invitations where email=${quote(users.get(stale))}`), '2');
    });
    await check('a failure during grant rolls back identity, assignment and activation, then retries exactly once', async () => {
      const account = await create('rollback-trial@example.invalid');
      await sql(`create function public.fail_trial_fixture() returns trigger language plpgsql as $$ begin
        if new.account_id='${account}' then raise exception 'trial_fixture_failure'; end if; return new; end $$;
        create trigger fail_trial_fixture before insert on public.credit_ledger for each row execute function public.fail_trial_fixture()`);
      const action = next(), options = { action, keys: fullKeys(account) };
      await assert.rejects(activate(account, options), /trial_fixture_failure/);
      assert.equal(await amount(account), '0');
      assert.equal(await sql(`select count(*) from editorlm_private.trial_redemptions where account_id='${account}'`), '0');
      assert.equal(await sql(`select count(*) from public.editorlm_plan_assignments where account_id='${account}'`), '0');
      await sql('drop trigger fail_trial_fixture on public.credit_ledger; drop function public.fail_trial_fixture()');
      assert.equal((await activate(account, options)).state, 'trial_activated');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
      await asRole('authenticated', account, `select public.request_editorlm_account_closure('${next()}','credit-cancellation-v1',true,500000)`);
      await sql(`delete from auth.users where id='${account}';
        update editorlm_private.trial_redemptions set retention_until=now()-interval '1 second' where account_id='${account}'`);
      assert.equal(await worker('select public.cleanup_editorlm_trial_identities()'), '1');
      assert.equal(await worker('select public.cleanup_editorlm_trial_identities()'), '0');
    });
    await check('closing signup leaves existing sessions independent and never re-enables the old Auth grant', async () => {
      await sql('update public.embedding_service_config set signup_enabled=false');
      const account = await create('signup-paused@example.invalid');
      await assert.rejects(preview(account), /trial_signup_closed/);
      await assert.rejects(activate(account, { keys: fullKeys(account) }), /trial_signup_closed/);
      assert.equal(await amount(account), '0');
      assert.equal(await worker('select public.cleanup_editorlm_trial_identities()'), '0');
      await assert.rejects(asRole('authenticated', admin, 'select public.cleanup_editorlm_trial_identities()'), /permission denied/);
    });
    await check('offer inventory is MFA-only, paginates stably and never returns raw codes or hashes', async () => {
      const query = 'select public.admin_get_editorlm_trial_offers(null,null,1)';
      for (const role of ['anon', 'service_role', 'editorlm_account_web']) await assert.rejects(asRole(role, admin, query), /permission denied/);
      await assert.rejects(asRole('authenticated', admin, query), /admin_mfa_required/);
      await assert.rejects(asRole('authenticated', first, query, 'aal2'), /admin_required/);
      await assert.rejects(call("select public.admin_get_editorlm_trial_offers(now(),null,1)"), /invalid_page_size/);
      const firstPage = JSON.parse(await call(query));
      assert.equal(firstPage.length, 1);
      const item = firstPage[0];
      assert.ok(['invitation', 'group'].includes(item.kind));
      assert.equal(item.code_hash, undefined);
      assert.equal(item.code, undefined);
      const nextPage = JSON.parse(await call(`select public.admin_get_editorlm_trial_offers(${quote(item.created_at)},'${item.id}',1)`));
      assert.equal(nextPage.length, 1);
      assert.notEqual(nextPage[0].id, item.id);
      const all = JSON.parse(await call('select public.admin_get_editorlm_trial_offers()'));
      assert.deepEqual(all.slice(0, 2).map(row => row.id), [item.id, nextPage[0].id]);
      assert.ok(all.some(row => row.revoked));
      assert.ok(all.some(row => row.redemptions > 0));
    });
    await check('trial maintenance health is worker-only and exposes unresolved alert counts without private identities', async () => {
      const query = 'select public.get_editorlm_trial_maintenance_health()';
      for (const role of ['anon', 'authenticated', 'editorlm_account_web']) {
        await assert.rejects(asRole(role, admin, query, 'aal2'), /permission denied/);
      }
      const before = JSON.parse(await worker(query));
      assert.deepEqual(Object.keys(before).sort(), ['enabled', 'pending_expiry_accounts', 'pending_identity_rows', 'unresolved_expiry_alerts', 'unresolved_identity_alerts'].sort());
      assert.equal(before.enabled, true);
      await sql(`insert into public.editorlm_incidents(operation_key,code,account_id) values
        ('maintenance-test-identity','trial_identity_key_missing','${first}'),
        ('maintenance-test-expiry','free_allocation_expiry_failed','${first}'),
        ('maintenance-test-other','other_fixture','${first}')`);
      const after = JSON.parse(await worker(query));
      assert.equal(after.unresolved_identity_alerts, before.unresolved_identity_alerts + 1);
      assert.equal(after.unresolved_expiry_alerts, before.unresolved_expiry_alerts + 1);
      assert.ok(!JSON.stringify(after).includes(first));
      await sql("update public.editorlm_incidents set resolved_at=now() where operation_key in ('maintenance-test-identity','maintenance-test-expiry')");
      assert.deepEqual(JSON.parse(await worker(query)), before);
    });
    await check('scheduled worker performs real bounded cleanup once and preserves unresolved alerts for operator review', async () => {
      const account = await create('maintenance-worker@example.invalid'), redemption = next();
      await sql(`update public.editorlm_accounts set status='active' where id='${account}'`);
      const gift = JSON.parse(await call(`select public.admin_grant_editorlm_tokens('${account}',123,now()+interval '1 day','${next()}','Scheduled cleanup fixture')`));
      await sql(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where id='${gift.allocation_id}';
        insert into editorlm_private.trial_redemptions(id,account_id,retention_until) values('${redemption}','${account}',now()-interval '1 second')`);
      const { maintain } = require('./billing-trial-maintenance.cjs');
      const rpc = async (name, args) => {
        assert.ok(['get_editorlm_trial_maintenance_health','expire_editorlm_free_allocations','cleanup_editorlm_trial_identities'].includes(name));
        if (args.p_limit !== undefined) assert.ok(Number.isInteger(args.p_limit) && args.p_limit > 0 && args.p_limit <= 1000);
        return JSON.parse(await worker(`select public.${name}(${args.p_limit === undefined ? '' : args.p_limit})`));
      };
      const result = await maintain(rpc);
      assert.equal(result.cancelled_tokens, 123);
      assert.equal(result.removed_identity_rows, 1);
      assert.equal(result.pending_identity_rows, 0);
      assert.equal(result.pending_expiry_accounts, 0);
      assert.equal(result.status, 'attention_required'); // Earlier missing-key incident was deliberately not acknowledged.
      assert.equal(await amount(account), '0');
      assert.equal(await sql(`select count(*) from editorlm_private.trial_redemptions where id='${redemption}'`), '0');
      const repeated = await maintain(rpc);
      assert.equal(repeated.cancelled_tokens, 0);
      assert.equal(repeated.removed_identity_rows, 0);
      assert.equal(repeated.unresolved_identity_alerts, result.unresolved_identity_alerts);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'), '0');
    });
    await check('website mail routing is private, permits existing login during signup closure and checks blocked new domains', async () => {
      const policy = email => web(`select editorlm_web.signin_policy(${quote(email)})`).then(JSON.parse);
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await assert.rejects(asRole(role, first, "select editorlm_web.signin_policy('first-trial@example.invalid')"), /permission denied/);
      }
      assert.equal((await policy('new-closed@example.invalid')).send_allowed, false);
      assert.equal((await policy(users.get(first))).send_allowed, true);
      assert.equal((await policy(users.get(first))).create_user, false);
      await sql("update public.embedding_service_config set signup_enabled=true; insert into public.editorlm_blocked_grant_domains(domain) values('blocked-website.invalid')");
      assert.equal((await policy('new-open@example.invalid')).create_user, true);
      assert.equal((await policy('new@blocked-website.invalid')).send_allowed, false);
      await call(`select public.admin_create_editorlm_trial_invitation('invited@blocked-website.invalid','${privatePlan}',now()+interval '1 day','${next()}','fixture')`);
      assert.equal((await policy('invited@blocked-website.invalid')).send_allowed, true);
      assert.equal((await policy('new@blocked-website.invalid')).send_allowed, false);
      await assert.rejects(policy('Invalid@Example.invalid'), /sign_in_request_invalid/);
    });
    const recoveryAccount = [...users].find(([, email]) => email === 'rotated-trial@example.invalid')[0];
    await require('./test-trial-recovery.cjs').testTrialRecovery({
      sql, check, database, postgresTool, pgDump, pgRestore,
      account: recoveryAccount, email: users.get(recoveryAccount), plan,
      identityKeys: fullKeys(recoveryAccount),
    });
  } finally {
    // Operator-only fixture teardown; no public operation can undo cutover.
    await sql(`update public.embedding_service_config set signup_enabled=${before.signup_enabled},grants_enabled=${before.grants_enabled},
      legacy_entitlement_fallback_enabled=${before.legacy_entitlement_fallback_enabled},web_trial_mode=${before.web_trial_mode},
      trial_terms_version=${quote(before.trial_terms_version)},trial_privacy_version=${quote(before.trial_privacy_version)},
      default_trial_plan_id=${quote(before.default_trial_plan_id)}`);
  }
}
module.exports = { testTrialActivation };
