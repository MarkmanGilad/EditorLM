const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const { createHmac } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { prepareBaseline } = require('./prepare-accounts-baseline.cjs');

async function testCreditAccounting({ sql, database, check }) {
  assert.match(database, /^editorlm_billing_test_[a-f0-9]{16}$/);
  const fresh = database + '_credits';
  const query = statement => sql(statement, fresh);
  const id = n => `bd000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const admin = id(1), user = id(2), other = id(3), track = id(4), plan = id(5);
  const role = (name, subject, statement, aal='aal1') => query(`begin; set local role ${name};
    set local "request.jwt.claims"='${JSON.stringify({role:name,sub:subject,aal})}'; ${statement}; commit;`);
  const manage = statement => role('authenticated', admin, statement, 'aal2');
  const worker = statement => role('service_role', user, statement);
  const reserve = (account, request, tokens, recovery=null) => worker(`select public.reserve_embedding_request(
    '${account}','${id(request)}',${tokens},1,repeat('a',64),${recovery ? "'"+id(recovery)+"'" : 'null'})`).then(JSON.parse);
  const dispatch = (account, request, attempt) => worker(`select public.begin_embedding_dispatch('${account}','${id(request)}','${attempt}')`);
  const settle = (account, request, attempt, tokens, basis='measured') => worker(`select public.complete_embedding_request(
    '${account}','${id(request)}','${attempt}',${tokens===null?'null':tokens},'${basis}')`).then(JSON.parse);
  const release = (account, request, attempt) => worker(`select public.release_embedding_request('${account}','${id(request)}','${attempt}')`);
  const grant = (account, credits, action) => manage(`select public.admin_grant_editorlm_credits(
    '${account}','${credits}','2030-01-01T00:00:00Z','${id(action)}','Synthetic credit gift')`).then(JSON.parse);
  const price = (credits, revision, action, enabled=true) => manage(`select public.admin_put_editorlm_credit_rate(
    'embedding','text-embedding-3-large','${credits}',${enabled},${revision},'${id(action)}','Synthetic price')`);
  let created = false;
  try {
    await sql(`create database ${fresh}`, 'postgres'); created=true;
    await query(`create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
      grant usage on schema auth to anon,authenticated,service_role;`);
    const baseline = await prepareBaseline(resolve(__dirname, '..'), {ledgerUnit:'microcredits'});
    await query(baseline.sql);
    if (process.env.EDITORLM_TEST_PYTHON) {
      await check('additional NEW administrator preserves existing admin, MFA and customer accounts', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-new-credit-administrator.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '55439'],
          {encoding:'utf8',windowsHide:true,timeout:120000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'additional administrator checks failed'));
        assert.match(result.stdout, /PASS 16 additional-administrator checks/);
      });
      await check('first administrator initialization is isolated, verified, atomic and preserves MFA', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-first-credit-admin.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '55439'],
          {encoding:'utf8',windowsHide:true,timeout:120000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'first administrator checks failed'));
        assert.match(result.stdout, /PASS 15 first-administrator checks/);
      });
    }
    await require('./test-purchase-intents.cjs').testPurchaseDeployment({query,role,check});
    await check('credit startup contract is readable only through the narrow website function', async () => {
      const contract = 'select editorlm_web.credit_accounting_contract()';
      assert.deepEqual(JSON.parse(await role('editorlm_account_web', user, contract)),
        {balance_unit:'microcredits',units_per_credit:'1000000'});
      for (const caller of ['anon','authenticated','service_role']) {
        await assert.rejects(role(caller, user, contract), /permission denied/);
      }
      await assert.rejects(role('editorlm_account_web', user, 'select * from editorlm_private.accounting_contract'), /permission denied/);
    });
    if (process.env.EDITORLM_TEST_PYTHON) {
      await check('actual website login validates credit schema and rejects legacy, missing contract and excess authority', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-startup.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:30000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'credit startup probe failed'));
        assert.match(result.stdout, /PASS local credit startup authority/);
      });
    }
    await check('credit installation is fresh-only with one ledger, zero default grants and closed checkout', async () => {
      assert.equal(baseline.manifest.kind, 'editorlm-fresh-credit-accounts');
      assert.equal(await query("select unit from editorlm_private.accounting_contract"), 'microcredits');
      assert.equal(await query("select signup_grant_tokens||':'||signup_enabled||':'||grants_enabled||':'||checkout_enabled from public.embedding_service_config"), '0:false:false:false');
      assert.equal(await query('select count(*) from editorlm_private.credit_rate_versions'), '0');
      const contract = readFileSync(resolve(__dirname, '../gateway/supabase/credit-baseline.sql'), 'utf8');
      await assert.rejects(query(contract), /credit_contract_requires_fresh_installation/);
      assert.equal(await query('select count(*) from public.credit_ledger'), '0');
    });
    await query(`insert into auth.users values('${admin}','admin@example.invalid',now()),('${user}','user@example.invalid',now()),('${other}','other@example.invalid',now());
      update public.editorlm_accounts set status='active'; insert into public.editorlm_admins(account_id) values('${admin}');`);
    await manage(`select public.admin_put_editorlm_track('${track}','Credit trial',true,true,0,'${id(10)}','Synthetic track')`);
    const createPlan = (credits, revision, action) => manage(`select public.admin_put_editorlm_credit_plan('${plan}','${track}',
      'Credit trial','trial','${credits}','day',14,array[]::text[],true,true,${revision},'${id(action)}','Synthetic plan')`).then(JSON.parse);
    await createPlan('400',0,11);
    for (const [account, action] of [[user,12],[other,13]]) {
      await manage(`select public.admin_assign_editorlm_plan('${account}','${plan}',1,'${id(action)}','Synthetic access')`);
    }

    if (process.env.EDITORLM_TEST_PYTHON) {
      await check('transcription duration settles once at each provider rate and releases unused holds', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON, [
          resolve(__dirname, 'verify-transcription-credit.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '55439',
        ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
        assert.equal(result.status, 0, result.stderr || 'transcription credit verification failed');
      });
    }
    await check('credit plan and gift administration are explicit, exact and do not reinterpret earlier versions', async () => {
      const updated = await createPlan('500',1,14);
      assert.equal(updated.before.credits, '400'); assert.equal(updated.after.credits, '500');
      assert.equal('tokens' in updated.after, false);
      assert.equal(await query(`select plan_revision from public.editorlm_plan_assignments where account_id='${user}'`), '1');
      const saved = await grant(user,'1',15);
      assert.equal(saved.credits, '1'); assert.equal(saved.unit, 'credits');
      assert.deepEqual(await grant(user,'1',15), saved);
      assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${user}'`), '1000000');
      await assert.rejects(manage(`select public.admin_grant_editorlm_tokens('${user}',100,now()+interval '1 day','${id(16)}','Wrong unit')`), /permission denied/);
      await assert.rejects(role('authenticated',other,`select public.admin_grant_editorlm_credits('${other}','1',now()+interval '1 day','${id(17)}','Not admin')`,'aal2'),/admin_required/);
      await assert.rejects(reserve(user,20,10), /credit_rate_unavailable/);
      assert.equal(await query(`select reserved_tokens from public.embedding_entitlements where account_id='${user}'`), '0');
    });

    await check('uncertain credit administration confirms only the same actor, exact proposal and operation', async () => {
      const payload={id:plan,track_id:track,name:'Credit trial',kind:'trial',credits:'500',duration_unit:'day',
        duration_count:14,capability_ids:[],public:true,active:true,expected_revision:1,deployment:'unconfigured',machine_resource:'',disk_gib:0};
      const receipt=(action,data,operation,reason='Synthetic plan',actor=admin)=>role('authenticated',actor,
        `select public.admin_get_editorlm_credit_admin_operation('${action}','${JSON.stringify(data)}'::jsonb,'${id(operation)}','${reason}')`,'aal2').then(JSON.parse);
      const saved=await receipt('credit_plan',payload,14);
      assert.equal(saved.state,'committed'); assert.equal(saved.result.unit,'credits');
      assert.equal(saved.result.after.credits,'500'); assert.equal(saved.result.before.credits,'400');
      assert.equal((await receipt('credit_plan',payload,999)).state,'not_confirmed');
      for (const change of [{credits:'501'},{duration_count:15},{name:'Other'},{capability_ids:['medical.il-disability']},{expected_revision:0},
                            {deployment:'customer'},{machine_resource:'standard'},{disk_gib:16}]) {
        await assert.rejects(receipt('credit_plan',{...payload,...change},14),/action_conflict/);
      }
      await assert.rejects(receipt('credit_plan',payload,14,'Different reason'),/action_conflict/);
      await query(`insert into public.editorlm_admins(account_id) values('${other}')`);
      try { await assert.rejects(receipt('credit_plan',payload,14,'Synthetic plan',other),/action_conflict/); }
      finally { await query(`delete from public.editorlm_admins where account_id='${other}'`); }
      const gift={account_id:user,credits:'1',expires_at:'2030-01-01T00:00:00Z'};
      assert.equal((await receipt('credits',gift,15,'Synthetic credit gift')).result.credits,'1');
      await assert.rejects(receipt('credits',{...gift,account_id:other},15,'Synthetic credit gift'),/action_conflict/);
      await assert.rejects(receipt('credits',{...gift,credits:'2'},15,'Synthetic credit gift'),/action_conflict/);
      await assert.rejects(receipt('credits',{...gift,credits:1},15,'Synthetic credit gift'),/invalid_credit_amount/);
      assert.equal(await query(`select count(*) from public.credit_ledger where account_id='${user}'`),'1');
    });

    await price('30',0,21);
    await check('embedding reserves credits, pins price and settles actual tokens once in the original ledger', async () => {
      const held = await reserve(user,22,10);
      assert.equal(held.should_execute,true); assert.equal(held.remaining_credit_units,'999700');
      assert.equal(await query(`select reserved_tokens||':'||reserved_credit_units from public.embedding_requests where request_id='${id(22)}'`),'10:300');
      assert.equal(await dispatch(user,22,held.attempt_id),'t');
      await price('60',1,23);
      const results=await Promise.all([settle(user,22,held.attempt_id,5),settle(user,22,held.attempt_id,5)]);
      assert.deepEqual(results[0],results[1]); assert.equal(results[0].charged_credit_units,'150');
      assert.equal(results[0].charged_tokens,5);
      assert.equal(await query(`select count(*)||':'||sum(delta_tokens) from public.credit_ledger where account_id='${user}' and kind='embedding_usage'`),'1:-150');
      assert.equal(await query(`select used_tokens||':'||reserved_tokens from public.editorlm_free_allocations where account_id='${user}'`),'150:0');
      assert.equal(await query(`select measured_quantity from editorlm_private.credit_usage_totals where account_id='${user}' and revision=1`),'5');
      const state=JSON.parse(await worker(`select public.get_embedding_request_state('${user}','${id(22)}')`));
      assert.equal(state.charged_credit_units,'150');
      await assert.rejects(settle(user,22,held.attempt_id,6),/embedding_settlement_conflict/);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });

    await check('simultaneous credit reservations cannot overspend and release frees the actual credit hold', async () => {
      await grant(other,'0.006',30);
      const attempts=await Promise.all([reserve(other,31,100),reserve(other,32,100)]);
      assert.equal(attempts.filter(item=>item.should_execute).length,1);
      assert.equal(attempts.filter(item=>item.error==='allowance_exhausted').length,1);
      const index=attempts.findIndex(item=>item.should_execute), held=attempts[index], request=31+index;
      assert.equal(await query(`select reserved_tokens from public.embedding_entitlements where account_id='${other}'`),'6000');
      assert.equal(await release(other,request,held.attempt_id),'t');
      assert.equal(await release(other,request,held.attempt_id),'t');
      assert.equal(await query(`select reserved_tokens from public.embedding_entitlements where account_id='${other}'`),'0');
      const retried=await reserve(other,request,100);
      assert.notEqual(retried.attempt_id,held.attempt_id);
      await assert.rejects(release(other,request,held.attempt_id),/embedding_attempt_stale/);
      await release(other,request,retried.attempt_id);
    });

    await check('fractional usage accumulates per account and price version instead of rounding every fragment', async () => {
      await price('0.000001',2,40);
      const charges=[];
      for (const request of [41,42,43]) {
        const held=await reserve(user,request,1); await dispatch(user,request,held.attempt_id);
        charges.push((await settle(user,request,held.attempt_id,1)).charged_credit_units);
      }
      assert.deepEqual(charges,['1','0','0']);
      assert.equal(await query(`select measured_quantity from editorlm_private.credit_usage_totals where account_id='${user}' and revision=3`),'3');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });

    await check('unknown outcomes keep credit holds, anomalies do not charge and recovery cannot double debit', async () => {
      await price('30',3,50);
      const held=await reserve(user,51,100); await dispatch(user,51,held.attempt_id);
      assert.equal(await worker(`select public.mark_embedding_uncertain('${user}','${id(51)}','${held.attempt_id}')`),'reconciliation_pending');
      assert.equal(await release(user,51,held.attempt_id),'f');
      assert.equal(await query(`select reserved_tokens from public.embedding_entitlements where account_id='${user}'`),'3000');
      const result=await settle(user,51,held.attempt_id,null,'unknown');
      assert.equal(result.state,'anomaly'); assert.equal(result.charged_credit_units,'0');
      assert.equal(await query(`select count(*) from editorlm_private.credit_usage_totals where revision=4`),'0');
      // Existing paid result recovery is still provider-funded, even if the
      // current price is disabled. It does not acquire a new customer hold.
      await price('30',4,52,false);
      const recovery=await reserve(user,53,10,22); await dispatch(user,53,recovery.attempt_id);
      assert.equal((await settle(user,53,recovery.attempt_id,5)).charged_credit_units,'0');
      await assert.rejects(reserve(user,54,10,22),/embedding_recovery_already_used/);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });

    await check('credit snapshots expose exact units and cannot silently use token-labelled financial endpoints', async () => {
      const snapshot=JSON.parse(await role('authenticated',user,'select public.get_current_editorlm_credit_billing()'));
      assert.equal(snapshot.balance_unit,'microcredits');
      assert.equal(snapshot.units_per_credit,'1000000');
      assert.equal(snapshot.overview.used_credit_units,'151');
      assert.equal(snapshot.overview.available_credit_units,'999849');
      assert.equal('used_tokens' in snapshot.overview,false);
      assert.equal(snapshot.plan.assignment.credit_units,'400000000');
      await assert.rejects(role('authenticated',user,'select public.get_current_editorlm_billing_v2()'),/permission denied/);
      await assert.rejects(role('authenticated',user,'select public.admin_get_editorlm_credit_plans(null)','aal2'),/admin_required/);
      const catalog=JSON.parse(await manage(`select public.admin_get_editorlm_credit_plans('${user}')`));
      assert.equal(catalog.plans[0].credit_units,'500000000');
      assert.equal(catalog.account.credit.used_credit_units,'151');
      assert.equal(catalog.account.credit.allocations[0].credit_units,'1000000');
    });

    await check('credit history separates money from measured usage and preserves ownership and pagination', async () => {
      const history=JSON.parse(await role('authenticated',user,'select public.get_editorlm_credit_ledger_history()'));
      assert.equal(history.balance_unit,'microcredits'); assert.equal(history.units_per_credit,'1000000');
      assert.ok(history.rows.length>0);
      assert.ok(history.rows.every(row=>typeof row.delta_credit_units==='string' && !('delta_tokens' in row)));
      assert.equal(history.rows.reduce((sum,row)=>sum+BigInt(row.delta_credit_units),0n),999849n);
      const page=JSON.parse(await role('authenticated',user,'select public.get_editorlm_credit_ledger_history(null,1)'));
      const next=JSON.parse(await role('authenticated',user,`select public.get_editorlm_credit_ledger_history(${page.rows[0].id},1)`));
      assert.ok(next.rows[0].id<page.rows[0].id);
      const historyOther=JSON.parse(await role('authenticated',other,'select public.get_editorlm_credit_ledger_history()'));
      assert.ok(historyOther.rows.every(row=>!history.rows.some(own=>own.id===row.id)));
      const usage=JSON.parse(await role('authenticated',user,'select public.get_editorlm_credit_usage_history()'));
      const measured=usage.rows.find(row=>row.request_id===id(22));
      assert.equal(measured.actual_tokens,5); assert.equal(measured.charged_tokens,5);
      assert.equal(measured.charged_credit_units,'150');
      assert.ok(usage.rows.filter(row=>row.is_recovery || row.usage_basis==='unknown').every(row=>row.charged_credit_units==='0'));
      const usagePage=JSON.parse(await role('authenticated',user,'select public.get_editorlm_credit_usage_history(null,null,1)'));
      const last=usagePage.rows[0];
      const usageNext=JSON.parse(await role('authenticated',user,`select public.get_editorlm_credit_usage_history('${last.completed_at}','${last.request_id}',1)`));
      assert.equal(usageNext.rows.length,1); assert.notEqual(usageNext.rows[0].request_id,last.request_id);
      const usageOther=JSON.parse(await role('authenticated',other,'select public.get_editorlm_credit_usage_history()'));
      assert.ok(usageOther.rows.every(row=>!usage.rows.some(own=>own.request_id===row.request_id)));
      await assert.rejects(role('anon',user,'select public.get_editorlm_credit_ledger_history()'),/permission denied/);
      await assert.rejects(worker('select public.get_editorlm_credit_usage_history()'),/permission denied/);
      await assert.rejects(role('authenticated',user,'select public.get_editorlm_credit_usage_history(null,null,0)'),/invalid_history_cursor/);
    });

    await check('expiry preserves dispatched credit funding, charges its source and cancels only the unused remainder', async () => {
      await price('30',5,60);
      const held=await reserve(other,61,100); await dispatch(other,61,held.attempt_id);
      await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${other}';
        select editorlm_private.expire_free_allocations('${other}');`);
      assert.equal(await query(`select allowance_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${other}'`),'3000:3000');
      assert.equal((await settle(other,61,held.attempt_id,50)).charged_credit_units,'1500');
      assert.equal(await query(`select allowance_tokens-used_tokens-reserved_tokens from public.embedding_entitlements where account_id='${other}'`),'0');
      assert.equal(await query(`select used_tokens||':'||reserved_tokens||':'||cancelled_tokens from public.editorlm_free_allocations where account_id='${other}'`),'1500:0:4500');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });

    await check('a failed ledger commit rolls back the usage counter and keeps the same credit reservation recoverable', async () => {
      const held=await reserve(user,70,10); await dispatch(user,70,held.attempt_id);
      await query(`create function editorlm_private.synthetic_credit_failure() returns trigger language plpgsql as $$
        begin if new.kind='embedding_usage' then raise exception 'synthetic_credit_failure'; end if; return new; end; $$;
        create trigger synthetic_credit_failure before insert on public.credit_ledger for each row execute function editorlm_private.synthetic_credit_failure();`);
      await assert.rejects(settle(user,70,held.attempt_id,5),/synthetic_credit_failure/);
      assert.equal(await query(`select reserved_tokens from public.embedding_entitlements where account_id='${user}'`),'300');
      assert.equal(await query(`select count(*) from editorlm_private.credit_usage_totals where account_id='${user}' and revision=6`),'0');
      await query('drop trigger synthetic_credit_failure on public.credit_ledger; drop function editorlm_private.synthetic_credit_failure();');
      assert.equal((await settle(user,70,held.attempt_id,5)).charged_credit_units,'150');
      assert.equal(await query(`select measured_quantity from editorlm_private.credit_usage_totals where account_id='${user}' and revision=6`),'5');
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });
    await check('credit trial offers and grants use the same administrator version and preserve consent and single redemption', async () => {
      const account=id(201), second=id(202), email='credit-trial@example.invalid';
      const web=statement=>role('editorlm_account_web',admin,statement);
      const preview=()=>web(`select editorlm_web.preview_credit_trial('${account}','${email}')`).then(JSON.parse);
      const identity=[{key_id:'credit-test',
        digest:createHmac('sha256',Buffer.alloc(32,7)).update('editorlm-trial-email-v1\0'+email).digest('hex'),
        key_check:createHmac('sha256',Buffer.alloc(32,7)).update('editorlm-trial-key-check-v1').digest('hex')}];
      const activateSql=(revision,terms='credit-terms-v1')=>`select editorlm_web.activate_credit_trial('${account}','${email}','${id(205)}','default',null,
        '${plan}',${revision},'${terms}','credit-privacy-v1',now()-interval '1 second','${JSON.stringify(identity)}'::jsonb,'credit-test')`;
      await createPlan('400.125001',2,203);
      await manage(`select public.admin_set_editorlm_default_trial('${plan}','${id(204)}','Credit trial default')`);
      await query('update public.embedding_service_config set signup_enabled=true,grants_enabled=true');
      await assert.rejects(manage(`select public.admin_enable_editorlm_credit_trials('trial-terms-2026-10-03-v1','credit-privacy-v1','${id(206)}','Credit consent')`),/trial_terms_required/);
      for (const version of ['cloud-trial-terms-2026-10-10-draft1','cloud-trial-privacy-2026-10-10-draft1','Cloud_Candidate_HE_EN']) {
        await assert.rejects(manage(`select public.admin_enable_editorlm_credit_trials('${version}','credit-privacy-v1','${id(206)}','Credit consent')`),/trial_terms_required/);
        await assert.rejects(manage(`select public.admin_enable_editorlm_credit_trials('credit-terms-v1','${version}','${id(206)}','Credit consent')`),/trial_terms_required/);
      }
      const enabled=JSON.parse(await manage(`select public.admin_enable_editorlm_credit_trials('credit-terms-v1','credit-privacy-v1','${id(207)}','Credit consent')`));
      assert.equal(enabled.balance_unit,'microcredits');
      await query(`insert into auth.users values('${account}','${email}',now()),('${second}','credit-second@example.invalid',now())`);
      const offered=await preview();
      assert.equal(offered.offers[0].credit_units,'400125001'); assert.equal(offered.offers[0].revision,3);
      assert.equal(offered.balance_unit,'microcredits'); assert.equal('tokens' in offered.offers[0],false);
      await assert.rejects(web(`select editorlm_web.preview_trial('${account}','${email}')`),/permission denied/);
      await assert.rejects(web(`select editorlm_web.preview_credit_trial('${account}','someone-else@example.invalid')`),/account_unverified/);
      for(const name of ['anon','authenticated','service_role']) await assert.rejects(role(name,account,activateSql(3)),/permission denied/);
      await assert.rejects(web(activateSql(3,'trial-terms-2026-10-03-v1')),/trial_terms_required/);
      await assert.rejects(web(activateSql(3,'cloud-trial-terms-2026-10-10-draft1')),/trial_terms_required/);
      await createPlan('500.5',3,208);
      await assert.rejects(web(activateSql(3)),/plan_revision_conflict/);
      assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${account}'`),'0');
      const current=await preview(); assert.equal(current.offers[0].credit_units,'500500000');
      const [first,retry]=await Promise.all([web(activateSql(4)),web(activateSql(4))]);
      assert.deepEqual(JSON.parse(first),JSON.parse(retry));
      assert.equal(JSON.parse(first).credit_units,'500500000');
      assert.equal(await query(`select count(*) from public.credit_ledger where account_id='${account}'`),'1');
      assert.equal(await query(`select terms_version||':'||privacy_version from public.editorlm_trial_activations where account_id='${account}'`),'credit-terms-v1:credit-privacy-v1');
      await createPlan('600',4,209);
      assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${account}'`),'500500000');
      assert.deepEqual(JSON.parse(await web(activateSql(4))),JSON.parse(first));
      await query('update public.embedding_service_config set default_trial_plan_id=null');
      await assert.rejects(web(`select editorlm_web.preview_credit_trial('${second}','credit-second@example.invalid')`),/trial_offer_unavailable|plan_unavailable/);
      assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${second}'`),'0');
      await manage(`select public.admin_set_editorlm_default_trial('${plan}','${id(210)}','Restore credit trial default')`);
      const invitedPlan=id(211);
      await manage(`select public.admin_put_editorlm_credit_plan('${invitedPlan}','${track}','Invited credit trial','trial','999','day',7,array[]::text[],false,true,0,'${id(212)}','Invitation plan')`);
      await manage(`select public.admin_create_editorlm_trial_invitation('${email}','${invitedPlan}',now()+interval '1 day','${id(213)}','Invitation')`);
      const transfer=await preview(); assert.equal(transfer.state,'trial_transfer_available');
      const transferred=JSON.parse(await web(`select editorlm_web.transfer_credit_trial('${account}','${email}','${id(214)}','invitation',null,'${invitedPlan}',1,
        '${JSON.stringify(transfer.current)}'::jsonb,'credit-terms-v1','credit-privacy-v1',now()-interval '1 second')`));
      assert.equal(transferred.credit_units,'0'); assert.equal(transferred.ends_at,JSON.parse(first).ends_at);
      assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${account}'`),'500500000');
      assert.equal(await query(`select count(*) from public.credit_ledger where account_id='${account}'`),'1');
    });
    await require('./test-machine-credit.cjs').testMachineCredit({query,manage,worker,role,check,plan});
    await require('./test-ocr-credit.cjs').testOcrCredit({query,manage,worker,role,check,plan});
    await require('./test-ocr-policy.cjs').testOcrPolicy({query,manage,worker,role,check,plan});
    await require('./test-ocr-consent.cjs').testOcrConsent({query,manage,role,check,plan});
    await require('./test-payment-events.cjs').testPaymentEvents({query,role,check});
    await require('./test-paid-funding.cjs').testPaidFunding({query,manage,worker,role,check,plan});
    await require('./test-credit-periods.cjs').testCreditPeriods({query,role,check});
    await require('./test-sales-catalog.cjs').testSalesCatalog({query,manage,role,check});
    await require('./test-purchase-intents.cjs').testPurchaseIntents({query,manage,role,check});
    await require('./test-payment-settlement.cjs').testPaymentSettlement({query,manage,role,check});
    await require('./test-credit-admin-dashboard.cjs').testCreditAdminDashboard({query,manage,role,check});
    await require('./test-credit-admin-actions.cjs').testCreditAdminActions({query,manage,role,check,plan});
    if (process.env.EDITORLM_TEST_PYTHON) {
      await check('real purchase website binds displayed consent, blocks forged forms and recovers one committed request without charging', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-purchase-website.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'purchase website probe failed'));
        assert.match(result.stdout, /PASS local purchase website and real SQL consent recovery without payment/);
        assert.match(result.stdout, /PASS local Paddle checkout with encrypted SQL dispatch and one synthetic transaction/);
      });
      await check('lost Paddle customer and checkout replies recover through persisted pagination without a repeated provider POST', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-checkout-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432', '--reconcile'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'checkout recovery probe failed'));
        assert.match(result.stdout, /PASS lost customer and transaction replies recover through durable pagination and SQL receipts without another POST/);
      });
      await check('signed Paddle HTTP and authoritative GET settle one paid allocation through a separate narrow worker despite lost replies', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-payment-worker.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          // Five fresh 64-module fixtures took 56.8s in an isolated run.
          // Keep a bounded allowance for loaded local Windows PostgreSQL.
          {encoding:'utf8',windowsHide:true,timeout:120000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'payment worker probe failed'));
        assert.match(result.stdout, /PASS signed HTTP and authoritative Paddle GET grant exactly one paid credit allocation through narrow worker/);
        assert.match(result.stdout, /PASS topup SQL rollback preserves funds and a reclaimed lease settles once without duplicate credit/);
        assert.match(result.stdout, /PASS recurring payment grants only the current paid month once with checkout disabled/);
        assert.match(result.stdout, /PASS lifecycle preserves paid funds and rejects stale reads while recovering a lost committed reply/);
        assert.match(result.stdout, /PASS final provider cancellation remains terminal despite duplicate and contradictory active events/);
        assert.match(result.stdout, /PASS paid webhook restores an uncertain checkout and settles once after a lost recovery commit without owner retry/);
        assert.match(result.stdout, /PASS reconciliation finds a paid transaction without a webhook, resumes durable pages and settles once despite a later delivery/);
        assert.match(result.stdout, /PASS MFA deferred-change HTTP\/SQL recheck survives late audit failure and lost replies, queues once and only worker GET can confirm without money or another send/);
        assert.match(result.stdout, /PASS payment arriving before configuration event verifies the pending change, settles once, preserves future credits and tolerates the later original event/);
        assert.match(result.stdout, /PASS old initial-payment event after paid renewal uses historical financial terms and current provider terms without rewinding price or duplicating funds/);
        assert.match(result.stdout, /PASS deferred renewal preparation, provider preview, consent, ownership, mutual exclusion, rollback and recovery preserve all paid rights: year/);
        assert.match(result.stdout, /PASS renewal replacement preserves parent\/paid history, restores withdrawn commercial terms with new legal consent, rolls back atomically and never charges/);
        assert.match(result.stdout, /PASS replacement payment settles once; superseded-price payments in either order retain verified money for review without rights, paid-window changes or duplicate incidents/);
        assert.match(result.stdout, /PASS full-refund renewal review uses fresh proof, MFA HTTP\/SQL consent and durable receipts; partial coverage, stale views and audit failure cannot close it, while reversal reopens without rights/);
        assert.match(result.stdout, /PASS terminal subscription read closes pending renewal only through paid-coverage-authorized lifecycle receipt; rollback, lost replies and immutable history preserve money and never resend/);
        assert.match(result.stdout, /PASS three successive renewal replacements through real HTTP consent and SQL preserve paid rights, recover lost replies, keep one future contract and reject old receipt rewinds/);
        assert.match(result.stdout, /PASS replacement effective-date allocation and every paid monthly boundary grant once through restricted SQL scheduling without future credits or provider writes/);
        assert.match(result.stdout, /PASS paid annual to monthly change waits for the annual end, preserves the annual purchase and grants the new monthly period once/);
        assert.match(result.stdout, /PASS add-on preparation binds owned paid terms and complete quote, preserves durable consent through failures and replay, and grants no money or rights/);
        assert.match(result.stdout, /PASS add-on HTTP review preserves one quote and consent, rejects forged forms, and never charges or grants rights/);
        assert.match(result.stdout, /PASS owned add-on catalog filters private expired disabled incompatible and unconfirmed offers and paginates without leaking provider data or granting rights/);
        assert.match(result.stdout, /PASS internal add-on dispatch commits one immutable permit before synthetic PATCH, recovers lost replies without resend and keeps expired uncertainty blocking closure without granting rights/);
        assert.match(result.stdout, /PASS authoritative add-on payment reads bind prorated terms to one immutable SQL receipt, roll back late failures and replay without replacing evidence or granting rights/);
        assert.match(result.stdout, /PASS paid add-on capability settlement rolls back late entitlement failure, grants once without credits, preserves review decisions and obeys account subscription expiry and dunning access/);
        assert.match(result.stdout, /PASS cloud add-on resource projection preserves base identity and running base size, expands only paid quota, rejects conflicts and returns to base after synthetic rights end/);
        assert.match(result.stdout, /PASS current storage quota through controller HTTP and restricted SQL: exact binding, downgrade without changing capacity, denial, conflicts and no ledger writes/);
        assert.match(result.stdout, /PASS physical disk observation receipt through controller HTTP and restricted SQL: exact binding, immutable evidence, lost response, retained capacity only/);
        assert.match(result.stdout, /PASS retained disk rebind after quota downgrade: signed exact prior evidence, stable replay, fresh instance assertion and unchanged logical quota/);
        assert.match(result.stdout, /PASS verified add-on provider contract preserves all owned items and latest correlation through account review without changing historical paid terms or granting access/);
        assert.match(result.stdout, /PASS actual add-on worker atomically records payment access and event receipt, rolls back late failure, recovers lost replies and acknowledges only the same paid identity without granting credits/);
        assert.match(result.stdout, /PASS durable add-on discovery survives late failure and lost receipts, restarts empty and paged scans, queues one verified payment and retains conflict or canceled outcomes without resend/);
        assert.match(result.stdout, /PASS addon website purchase commits exact permission before one synthetic send, rejects changed quotes and closed checkout, recovers lost replies without resend and grants no premature access/);
        assert.match(result.stdout, /PASS recurring invoice evidence binds every historical item and aggregate cash credit to one immutable receipt, rolls back late failure and replays without changing paid rights or base allocations/);
        assert.match(result.stdout, /PASS recurring invoice settlement atomically posts base and addon paid periods, retains line amounts and aggregate funding, prevents early access, rolls back late failure and replays without duplicate grants/);
        assert.match(result.stdout, /PASS real recurring worker preserves whole multi-item invoice evidence through restricted SQL and recovers a lost committed reply without duplicate base or addon grants/);
        assert.match(result.stdout, /PASS private invoice refund positions preserve each paid line across MFA full partial repeated refunds, reversals and audited corrections without changing base money/);
        assert.match(result.stdout, /PASS invoice addon-only refund HTTP consent binds every line, survives late SQL failure and lost replies, withdraws and restores only its paid entitlement with zero base credit movement/);
        assert.match(result.stdout, /PASS standalone addon refund reversal correction and dispute use the shared worker and MFA HTTP journal, retain their own purchase, preserve base credits and require separate reviewed reactivation/);
        assert.match(result.stdout, /PASS standalone addon paid review reuses fresh refund proofs, MFA HTTP consent and immutable shared resolution receipts without granting access or credits/);
        assert.match(result.stdout, /PASS addon canceled-unpaid worker binds the prior payment and complete unchanged item set, atomically records scan and proof, rolls back late failure and recovers a lost reply before MFA resolution/);
        assert.match(result.stdout, /PASS deferred addon removal binds owner consent and one-use full-item permission, preserves paid rights and historical invoices, and changes only future provider terms/);
        assert.match(result.stdout, /PASS removal selector and real owner HTTP\/SQL recover a lost preparation, bind displayed addon consent and send one exact no-bill request without changing paid rights/);
        assert.match(result.stdout, /PASS confirmed addon removal restores the original contract through fresh HTTP consent and one-use SQL permission, preserves superseded invoice terms, and recovers lost replies without money or rights changes/);
        for (const items of ['removed','restored']) assert.ok(result.stdout.includes(`PASS deferred renewal payment ${items} items settles through the real restricted worker, rolls back late failure, recovers lost replies and grants only future paid item rights`));
        assert.match(result.stdout, /PASS full-item upgrade captures immutable owned paid lines, binds preview and consent, rolls back late quote failure and grants one complete send without changing funding/);
        assert.match(result.stdout, /PASS complete upgrade invoice settles base and addon periods atomically, preserves line refunds and history, and recovers lost worker replies/);
        assert.match(result.stdout, /PASS upgrade invoice refunds preserve addon-only zero credit effects and limit chargeback corrections to the exact paid base line/);
        assert.match(result.stdout, /PASS full-item upgrade renewals retain exact cash and credit with no early allocation or repeated deduction; a second upgrade binds every source to the first invoice/);
        assert.match(result.stdout, /PASS 100-item upgrade invoice accepts complete bounded pagination evidence and rejects missing or excessive response receipts/);
      });
      await check('old checkout and subscription reconciliation survives lost progress and needs neither webhooks nor owner retry', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-payment-worker.py'), process.env.EDITORLM_TEST_PGPORT || '5432', '--recheck'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'payment recheck probe failed'));
        assert.match(result.stdout, /PASS old unresolved checkout resumes durable read-only pages and known transaction and subscription rechecks need no webhook/);
        assert.match(result.stdout, /PASS authoritative unpaid cancellation resolves an old uncertain checkout without granting or resending/);
        assert.match(result.stdout, /PASS ambiguous old checkout stays visible for attention without another POST or a credit grant/);
      });
      await check('independent billing monitor has no financial authority and durable notices survive provider and SQL uncertainty', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-payment-monitor.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'payment monitor probe failed'));
        assert.match(result.stdout, /PASS independent monitor detects stale worker and scan, deduplicates conditions and sends recovery without financial authority/);
        assert.match(result.stdout, /PASS notice outbox pins payload and route, survives lost replies and late SQL failure, retries with backoff and stops before expired provider deduplication/);
      });
      await check('real sales website and SQL preserve approved terms, recover lost replies and require provider confirmation without changing funding', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-sales-admin.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'sales website probe failed'));
        assert.match(result.stdout, /PASS local sales website and real catalog SQL/);
      });
      await check('catalog admin synchronizes with durable send fences and verified recovery without opening checkout', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-catalog-sync.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'catalog sync probe failed'));
        assert.match(result.stdout, /PASS catalog service resolves both uncertain POSTs through matching inventory and fresh GETs without another creation/);
        assert.match(result.stdout, /PASS catalog admin HTTP preview consent MFA CSRF replay recovery and confirmation through real SQL without publication/);
        assert.match(result.stdout, /PASS existing Sandbox product and price are linked through admin HTTP without provider creation and changed price is refused/);
      });
      await check('checkout administrator opens only with fresh verified readiness and can close during payment health failure', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-checkout-control.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'checkout control probe failed'));
        assert.match(result.stdout, /PASS late audit failure rolls back admission and revision; lost opening reply replays once and cannot reopen after closure/);
        assert.match(result.stdout, /PASS real checkout admin HTTP binds reviewed legal policy MFA CSRF and staged GET proofs; lost replies recover without reopening or charging/);
        assert.match(result.stdout, /PASS readiness requires subscription and topup offers with an active plan track and full rates before opening/);
      });
      await check('unified public trials preserve one shared balance, cloud controls and audited repeat-safe extensions', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-desktop-trial.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stdout + result.stderr || String(result.error || 'desktop trial probe failed'));
        assert.match(result.stdout, /PASS more than eight users can enroll/);
        assert.match(result.stdout, /PASS exhausted allowance keeps editor entitlement/);
        assert.match(result.stdout, /PASS real desktop admin website uses MFA/);
        assert.match(result.stdout, /PASS unified/);
      });
      await check('populated credit update preserves existing records, pending work, rollback and replay', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-public-trial-update.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:120000});
        assert.equal(result.status, 0, result.stdout + result.stderr || String(result.error || 'public trial update probe failed'));
        assert.match(result.stdout, /PASS populated credit update preserves/);
        assert.match(result.stdout, /PASS held embedding OCR and machine work settles/);
      });
      await check('managed service admissions record content-free usage before delivery without credit charges', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-managed-usage.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'managed usage probe failed'));
        assert.match(result.stdout, /PASS real managed service HTTP and SQL record before delivery; lost replies remain recorded and retries never charge/);
        assert.match(result.stdout, /PASS existing skill rate limit remains effective and visible without per-call charges/);
      });
      await check('provider cost evidence is versioned with MFA reviewed units and immutable history without charging customers', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-cost-catalog.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'cost catalog probe failed'));
        assert.match(result.stdout, /PASS real cost administrator HTTP and SQL bind reviewed units provenance MFA CSRF and lost replies without repricing history/);
        assert.match(result.stdout, /PASS estimate snapshot pins the offered plan and coherent cost versions behind MFA with exact shared allocation and no financial writes/);
        assert.match(result.stdout, /PASS addon estimate keeps pinned base infrastructure adds storage once and shares credits and one combined renewal fee/);
        assert.match(result.stdout, /PASS real resource client HTTP and SQL recover one sample after a lost receipt and retain unknown absent ambiguous and missing price evidence/);
        assert.match(result.stdout, /PASS resource period snapshot retains historical price transitions and MFA authority with explicit incomplete coverage and no financial writes/);
        assert.match(result.stdout, /PASS real monthly resource website shows exact per-kind settled credits hours historical supplier sources and partial coverage behind MFA without financial writes/);
      });
      await check('Paddle signed HTTP deliveries commit through the narrow inbox writer before acknowledgment', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-paddle-webhook.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'Paddle inbox probe failed'));
        assert.match(result.stdout, /PASS local Paddle HTTP signature and durable SQL inbox/);
      });
      await check('cloud retention policy preserves MFA, immutable history and one audited website change after a lost SQL reply', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-cloud-retention-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'cloud retention policy probe failed'));
        assert.match(result.stdout, /PASS cloud retention real website and SQL/);
        assert.match(result.stdout, /PASS controller retention policy HTTP and restricted SQL/);
      });
      await check('trial retention preserves legal and entitlement guards, historical policy, notices and one concurrent dispatch', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-trial-retention-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'trial retention journal probe failed'));
        assert.match(result.stdout, /PASS standard 90-day retention/);
        assert.match(result.stdout, /PASS legal holds/);
        assert.match(result.stdout, /PASS concurrent dispatchers/);
        assert.match(result.stdout, /PASS restricted trial worker uses verified recipients/);
        assert.match(result.stdout, /PASS trial removal serializes concurrent grants/);
        assert.match(result.stdout, /PASS signed trial-resource HTTP and restricted SQL/);
      });
      await check('storage warning policy preserves MFA, immutable history and one audited website change after a lost SQL reply', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-storage-warnings-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'storage warning policy probe failed'));
        assert.match(result.stdout, /PASS storage warning real website and SQL/);
      });
      await check('idle timing policy preserves MFA, immutable history and one audited website change after a lost SQL reply', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-idle-policy-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'idle timing policy probe failed'));
        assert.match(result.stdout, /PASS idle policy real website and SQL/);
        assert.match(result.stdout, /PASS controller idle policy HTTP, restricted SQL/);
      });
      await check('outage grace policy preserves MFA, immutable history and controller-owned cached duration', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-grace-policy-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'grace policy probe failed'));
        assert.match(result.stdout, /PASS grace policy real website and SQL/);
        assert.match(result.stdout, /PASS controller grace policy HTTP, restricted SQL/);
      });
      await check('credit warning thresholds preserve MFA, immutable history and one audited change after a lost reply', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-warnings-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'credit warning policy probe failed'));
        assert.match(result.stdout, /PASS credit warning policy real website and SQL/);
        assert.match(result.stdout, /PASS machine balance warning SQL/);
        assert.match(result.stdout, /PASS controller warning policy/);
      });
      for (const mode of ['stopped', 'archived']) {
        await check(`${mode} compute-tier and storage change recovers authenticated binding and charges only the new verified tier`, async () => {
          const args = [resolve(__dirname, 'verify-compute-change-isolated.py'), process.env.EDITORLM_TEST_PGPORT || '5432'];
          if (mode === 'archived') args.push('archived');
          const result = spawnSync(process.env.EDITORLM_TEST_PYTHON, args,
            {encoding:'utf8',windowsHide:true,timeout:60000});
          assert.equal(result.status, 0, result.stderr || String(result.error || 'compute-tier change probe failed'));
          assert.match(result.stdout, new RegExp(`PASS ${mode} tier and disk change through owner-authenticated HTTP and restricted SQL`));
        });
      }
      await check('credit closure website persists encrypted consent and replays one accepted action after a lost SQL reply', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-closure-website.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'credit closure website probe failed'));
        assert.match(result.stdout, /PASS local credit closure website encrypted consent and authenticated SQL recovery/);
        assert.match(result.stdout, /PASS manual owner closure finalization preserves resource blockers, rolls back late failure and recovers committed cancellation without duplicate debits/);
      });
      await check('real website signup and trial consent commit credits once, then validate isolated cloud entry and one-use handoff without Paddle', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-signup.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'credit signup probe failed'));
        assert.match(result.stdout, /PASS local website registration and credit trial/);
      });
      await check('real credit administrator website reads exact balances and recovers one audited removal after a lost reply', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-admin-dashboard.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'credit dashboard probe failed'));
        assert.match(result.stdout, /PASS local credit administrator website and authenticated SQL/);
      });
      await check('dual-authenticated controller inventory binds owner, resources and binding revision through the real HTTP and SQL gates', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-closure-inventory.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:60000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'closure inventory probe failed'));
        assert.match(result.stdout, /PASS local closure inventory HTTP and authenticated SQL/);
        assert.match(result.stdout, /PASS authenticated closure resource receipts require owner consent and exact retained inventory, roll back late failure and recover lost committed replies without deleting resources or closing accounts/);
        assert.match(result.stdout, /PASS financially closed owner recovers only the exact committed resource receipt without new ledger or resource results/);
      });
      await check('encrypted populated credit backup restores balances, receipts, consent and SQL authority without provider replay', async () => {
        const result = spawnSync(process.env.EDITORLM_TEST_PYTHON,
          [resolve(__dirname, 'verify-credit-recovery.py'), fresh, process.env.EDITORLM_TEST_PGPORT || '5432'],
          {encoding:'utf8',windowsHide:true,timeout:180000});
        assert.equal(result.status, 0, result.stderr || String(result.error || 'credit recovery probe failed'));
        assert.match(result.stdout, /PASS encrypted fresh-credit dump\/restore preserves populated ledger/);
        assert.match(result.stdout, /PASS restored financial reconciliation and runtime-role write refusals/);
      });
    }
    await check('project-copy lookup is verified-owner scoped, excludes deleted recipients and uses the credit contract', async () => {
      // Complete the synthetic Auth shape for this final lookup check. The real
      // Supabase Auth table already includes this soft-deletion column.
      await query(`alter table auth.users add column deleted_at timestamptz;
        insert into auth.users(id,email,email_confirmed_at) values
          ('${id(9901)}','transfer-sender@example.invalid',now()),
          ('${id(9902)}','transfer-recipient@example.invalid',now()),
          ('${id(9903)}','transfer-unverified@example.invalid',null);
        update public.editorlm_accounts set status='active' where id in ('${id(9901)}','${id(9902)}','${id(9903)}');`);
      const lookup = email => role('authenticated', id(9901), `select public.resolve_editorlm_transfer_recipient('${email}')`);
      assert.equal(await lookup('TRANSFER-RECIPIENT@example.invalid'), id(9902));
      assert.equal(await lookup('missing@example.invalid'), '');
      assert.equal(await lookup('transfer-unverified@example.invalid'), '');
      for (const caller of ['anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor']) {
        await assert.rejects(role(caller, id(9901), "select public.resolve_editorlm_transfer_recipient('transfer-recipient@example.invalid')"), /permission denied/);
      }
      await query(`update auth.users set deleted_at=now() where id='${id(9902)}'`);
      assert.equal(await lookup('transfer-recipient@example.invalid'), '');
      await query(`update public.editorlm_accounts set status='suspended' where id='${id(9901)}'`);
      await assert.rejects(lookup('transfer-recipient@example.invalid'), /cloud_access_unavailable/);
      await assert.rejects(role('authenticated', id(9903), "select public.resolve_editorlm_transfer_recipient('transfer-recipient@example.invalid')"), /authentication_required/);
    });
  } finally {
    if (created) await sql(`drop database ${fresh} with (force)`, 'postgres');
  }
}

module.exports = { testCreditAccounting };
