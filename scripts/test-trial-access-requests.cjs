const assert = require('node:assert/strict');
async function testTrialAccessRequests({ sql, asRole, check }) {
  const id = n => `cc000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const admin = id(1), user = id(2), other = id(3), closing = id(4), track = id(5), plan = id(6);
  let sequence = 100; const next = () => id(sequence++);
  const call = statement => asRole('authenticated', admin, statement, 'aal2');
  const request = (account, action) => asRole('authenticated', account, `select public.request_editorlm_trial_access('${action}')`);
  const status = account => asRole('authenticated', account, 'select public.get_current_editorlm_trial_request()').then(value => value ? JSON.parse(value) : null);
  const before = JSON.parse(await sql('select to_jsonb(c) from public.embedding_service_config c'));
  await sql(`update public.embedding_service_config set signup_enabled=false,grants_enabled=false;
    insert into auth.users(id,email,email_confirmed_at) values ${[admin,user,other,closing].map((account,i) => `('${account}','trial-request-${i}@example.invalid',now())`).join(',')};
    update public.editorlm_accounts set status='active' where id in ('${admin}','${user}','${other}','${closing}');
    insert into public.editorlm_admins(account_id) values('${admin}')`);
  try {
    await call(`select public.admin_put_editorlm_track('${track}','Request fixture',true,true,0,'${next()}','fixture')`);
    await call(`select public.admin_put_editorlm_plan('${plan}','${track}','Request trial','trial',100,'day',7,array[]::text[],true,true,0,'${next()}','fixture')`);
    const one = next(), alias = next(); let pending;
    await check('trial access requests are owner-bound, share one pending request and never grant access or credit', async () => {
      for (const role of ['anon','service_role','editorlm_account_web']) {
        await assert.rejects(asRole(role,user,`select public.request_editorlm_trial_access('${one}')`), /permission denied/);
        await assert.rejects(asRole(role,user,'select public.get_current_editorlm_trial_request()'), /permission denied/);
      }
      const rows = await Promise.all([request(user,one),request(user,alias)]);
      assert.equal(rows[0], rows[1]); pending = rows[0];
      assert.equal((await status(user)).id,pending); assert.equal(await status(other),null);
      await assert.rejects(request(other,one), /action_conflict/);
      assert.equal(await sql(`select count(*) from public.editorlm_trial_access_requests where account_id='${user}'`),'1');
      assert.equal(await sql(`select count(*) from public.editorlm_plan_assignments where account_id='${user}'`),'0');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${user}'`),'0');
    });
    let assignment;
    await check('a token gift cannot resolve an access request; assigning a trial resolves it without a token grant', async () => {
      await call(`select public.admin_grant_editorlm_tokens('${user}',10,now()+interval '1 day','${next()}','Separate gift')`);
      assert.equal((await status(user)).status,'pending');
      assignment = JSON.parse(await call(`select public.admin_assign_editorlm_plan('${user}','${plan}',1,'${next()}','Requested access')`));
      assert.equal((await status(user)).status,'resolved');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${user}'`),'10');
      assert.equal(await request(user,one),pending); assert.equal(await request(user,alias),pending);
      assert.equal(await sql(`select count(*) from public.editorlm_trial_access_requests where account_id='${user}' and status='pending'`),'0');
    });
    await check('trial extension resolves its pending request atomically while an unchanged period does not', async () => {
      await request(user,next());
      await sql(`update public.editorlm_plan_assignments set ends_at=ends_at where id='${assignment.assignment_id}'`);
      assert.equal((await status(user)).status,'pending');
      const extend = `select public.admin_extend_editorlm_trial('${assignment.assignment_id}','${assignment.ends_at}',
        '${assignment.ends_at}'::timestamptz+interval '1 day','${next()}','Requested extension')`;
      assert.equal(await call(extend),await call(extend));
      assert.equal((await status(user)).status,'resolved');
      assert.equal(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${user}'`),'10');
    });
    await check('pending access queue requires administrator MFA and paginates without exposing another user status', async () => {
      await request(user,next()); await request(other,next()); await request(closing,next());
      const query = 'select public.admin_get_editorlm_trial_requests(null,null,1)';
      for (const role of ['anon','service_role','editorlm_account_web']) await assert.rejects(asRole(role,admin,query,'aal2'), /permission denied/);
      await assert.rejects(asRole('authenticated',user,query,'aal2'), /admin_required/);
      await assert.rejects(asRole('authenticated',admin,query), /admin_mfa_required/);
      const first = JSON.parse(await call(query));
      const second = JSON.parse(await call(`select public.admin_get_editorlm_trial_requests('${first[0].created_at}','${first[0].id}',1)`));
      assert.notEqual(first[0].id,second[0].id);
      const all = JSON.parse(await call('select public.admin_get_editorlm_trial_requests()'));
      assert.deepEqual(all.slice(0,2).map(row => row.id),[first[0].id,second[0].id]);
      assert.equal(all.length,3);
    });
    await check('audited closure does not grant access and old request retries cannot reopen a handled request', async () => {
      const original = await status(other), action = next();
      const close = `select public.admin_close_editorlm_trial_request('${original.id}','${action}','No extension approved')`;
      await assert.rejects(asRole('authenticated',other,close,'aal2'), /admin_required/);
      await sql(`create function public.fail_request_fixture() returns trigger language plpgsql as $$ begin
        if new.operation_key='billing:${action}' then raise exception 'request_fixture_failure'; end if; return new; end $$;
        create trigger fail_request_fixture before insert on public.editorlm_admin_audit for each row execute function public.fail_request_fixture()`);
      try { await assert.rejects(call(close), /request_fixture_failure/); }
      finally { await sql('drop trigger fail_request_fixture on public.editorlm_admin_audit; drop function public.fail_request_fixture()'); }
      assert.equal((await status(other)).status,'pending');
      assert.equal(await call(close),await call(close));
      assert.equal((await status(other)).status,'declined');
      assert.equal(await request(other,original.id),original.id);
      await assert.rejects(call(close.replace(action,next())), /trial_request_already_handled/);
      assert.equal(await sql(`select count(*) from public.editorlm_plan_assignments where account_id='${other}'`),'0');
    });
    await check('account closure closes its access request and request receipts are bounded while retries remain safe', async () => {
      const previous = await status(closing);
      await asRole('authenticated',closing,`select public.request_editorlm_account_closure('${next()}','credit-cancellation-v1',true,0)`);
      assert.equal(await sql(`select status from public.editorlm_trial_access_requests where id='${previous.id}'`),'closed');
      const count = Number(await sql(`select count(*) from editorlm_private.trial_access_request_receipts where account_id='${user}'`));
      for (let i=count;i<30;i++) await request(user,next());
      await assert.rejects(request(user,next()), /trial_request_rate_limited/);
      assert.equal(await request(user,one),pending);
      assert.equal(await sql(`select count(*) from editorlm_private.trial_access_request_receipts where account_id='${user}'`),'30');
    });
  } finally {
    await sql(`update public.embedding_service_config set signup_enabled=${before.signup_enabled},grants_enabled=${before.grants_enabled}`);
  }
}
module.exports = { testTrialAccessRequests };
