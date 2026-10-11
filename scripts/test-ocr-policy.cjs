const assert = require('node:assert/strict');

// Metadata-only fixtures on the calling suite's fresh localhost credit DB.
// No provider, document, network adapter or runtime role is enabled here.
async function testOcrPolicy({query,manage,worker,role,check,plan}) {
  const id=n=>`b9000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const service=id(1), foreign=id(2);
  const deployment='credits-new-azure:'+ 'z'.repeat(20)+':https://test-account.editorlm.com';
  let action=1000;
  const revision=await query(`select revision from public.editorlm_plans where id='${plan}'`);
  const configSql=(rev,enabled=true,terms='ocr-terms-v1',privacy='ocr-privacy-v1',region='northeurope',target=deployment)=>
    `select editorlm_private.configure_ocr_service('${service}',${rev},'${target}','policy-read','${terms}','${privacy}','${region}',${enabled})`;
  const configure=(...args)=>query(configSql(...args));
  async function account(n,credits='10',consent=true) {
    const user=id(n);
    await query(`insert into auth.users values('${user}','ocr-policy-${n}@example.invalid',now());
      update public.editorlm_accounts set status='active' where id='${user}'`);
    await manage(`select public.admin_assign_editorlm_plan('${user}','${plan}',${revision},'${id(action++)}','Synthetic OCR policy access')`);
    await manage(`select public.admin_grant_editorlm_credits('${user}','${credits}',now()+interval '1 day','${id(action++)}','Synthetic OCR policy funding')`);
    if(consent) await query(`insert into public.editorlm_trial_activations
      (account_id,action_id,terms_version,privacy_version,accepted_at,result)
      values('${user}','${id(action++)}','ocr-terms-v1','ocr-privacy-v1',now(),'{}')`);
    return user;
  }
  const admit=user=>query(`select editorlm_private.admit_ocr_service('${service}','${deployment}','${user}')`).then(JSON.parse);
  const reserveSql=(user,n,pages=2,svc=service)=>`select editorlm_private.reserve_ocr_service_job(
    '${svc}','${deployment}','${user}','${id(n)}',repeat('a',64),${pages},'auto')`;
  const reserve=(...args)=>query(reserveSql(...args)).then(JSON.parse);
  const dispatch=(user,n,uncertain='false')=>query(`select editorlm_private.dispatch_ocr_service_job(
    '${service}','${deployment}','${user}','${id(n)}',${uncertain})`).then(JSON.parse);
  const record=(user,n,pages=1,hash='b')=>query(`select editorlm_private.record_ocr_delivery(
    '${service}','${deployment}','${user}','${id(n)}',${pages},repeat('${hash}',64))`);
  const capture=(user,n,hash='b')=>query(`select editorlm_private.capture_ocr_service_job(
    '${service}','${deployment}','${user}','${id(n)}',repeat('${hash}',64))`).then(JSON.parse);
  const release=(user,n,outcome='not_submitted',hash=null)=>query(`select editorlm_private.release_ocr_service_job(
    '${service}','${deployment}','${user}','${id(n)}','${outcome}',${hash===null?'null':`repeat('${hash}',64)`})`).then(JSON.parse);
  const claim=(user,n,attempt,uncertain=false)=>query(`select editorlm_private.claim_ocr_service_attempt(
    '${service}','${deployment}','${user}','${id(n)}','${id(attempt)}',${uncertain})`).then(JSON.parse);
  const reject=(user,n,attempt,hash='c')=>query(`select editorlm_private.reject_ocr_service_attempt(
    '${service}','${deployment}','${user}','${id(n)}','${id(attempt)}',repeat('${hash}',64))`).then(JSON.parse);
  const balance=user=>query(`select allowance_tokens||':'||used_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${user}'`);
  const reconciled=async()=>assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
  await manage(`select public.admin_put_editorlm_credit_rate('ocr','policy-read','300',true,0,'${id(action++)}','Synthetic policy rate')`);

  await check('OCR policy and delivery helpers expose no authority to ordinary runtime roles',async()=>{
    const functions=['guard_ocr_policy','configure_ocr_service','admit_ocr_service','owned_ocr_service_job',
      'reserve_ocr_service_job','dispatch_ocr_service_job','record_ocr_delivery','capture_ocr_service_job','release_ocr_service_job',
      'claim_ocr_service_attempt','reject_ocr_service_attempt','admit_ocr_service_upload'];
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      assert.equal(await query(`select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='editorlm_private' and p.proname in (${functions.map(x=>`'${x}'`).join(',')})
        and has_function_privilege('${caller}',p.oid,'EXECUTE')`),'0');
      await assert.rejects(role(caller,id(3),'select * from editorlm_private.ocr_delivery_receipts'),/permission denied/);
      await assert.rejects(role(caller,id(3),'select * from editorlm_private.ocr_dispatch_attempts'),/permission denied/);
    }
    assert.equal(await query('select count(*) from editorlm_private.ocr_service_policies'),'0');
  });
  await check('OCR service policy is versioned and cannot silently reuse consent for another region or deployment',async()=>{
    await assert.rejects(configure(1,true,'ocr-terms-v1','ocr-privacy-v1','northeurope',deployment.replace('test-account','app')),/ocr_policy_invalid/);
    await assert.rejects(configure(1,true,'candidate-terms','ocr-privacy-v1'),/trial_terms_required/);
    await Promise.all([configure(1),configure(1)]);
    await configure(2,false);await configure(1);
    assert.equal(await query(`select revision from editorlm_private.ocr_service_policies where service_id='${service}'`),'2');
    await assert.rejects(configure(2,true),/ocr_policy_conflict/);
    await assert.rejects(configure(4),/ocr_policy_conflict/);
    await assert.rejects(configure(3,true,'ocr-terms-v1','ocr-privacy-v1','westeurope'),/ocr_consent_scope_conflict/);
    await assert.rejects(configure(3,true,'ocr-terms-v1','ocr-privacy-v1','northeurope',deployment.replace('test-account','other-account')),/ocr_policy_conflict/);
    await assert.rejects(query(`update editorlm_private.ocr_service_policy_versions set enabled=true where service_id='${service}'`),/ocr_policy_immutable/);
    await configure(3);
  });
  await check('OCR admission requires recorded matching agreement and does not treat plan gifts as consent',async()=>{
    const user=await account(10,'10',false);
    await assert.rejects(admit(user),/ocr_consent_required/);
    await query(`insert into public.editorlm_trial_activations(account_id,action_id,terms_version,privacy_version,accepted_at,result)
      values('${user}','${id(action++)}','other-terms','ocr-privacy-v1',now(),'{}')`);
    await assert.rejects(admit(user),/ocr_consent_required/);
    // Synthetic malformed/future receipt: never accepted as agreement now.
    await query(`update public.editorlm_trial_activations set terms_version='ocr-terms-v1',accepted_at=now()+interval '1 day' where account_id='${user}'`);
    await assert.rejects(admit(user),/ocr_consent_required/);
    await query(`update public.editorlm_trial_activations set accepted_at=now() where account_id='${user}'`);
    const admission=await admit(user);
    assert.equal(admission.region,'northeurope');assert.equal(admission.policy_revision,3);
    assert.equal(admission.consent_source,'trial_activation');
    await query('update public.embedding_service_config set provider_paused=true');
    await assert.rejects(admit(user),/ocr_service_unavailable/);
    await query('update public.embedding_service_config set provider_paused=false');
    await assert.rejects(query(`select editorlm_private.admit_ocr_service('${foreign}','${deployment}','${user}')`),/ocr_service_not_allowed/);
  });
  await check('OCR dispatch uses its own fully reserved funds and revalidates consent without a nullable bypass',async()=>{
    const user=await account(20,'0.6');
    const [first,replay]=await Promise.all([reserve(user,21),reserve(user,21)]);
    assert.deepEqual(first,replay);assert.equal(await balance(user),'600000:0:600000');
    await assert.rejects(admit(user),/allowance_exhausted/);
    await assert.rejects(reserve(user,22,1),/allowance_exhausted/);
    await assert.rejects(reserve(user,21,2,foreign),/ocr_service_not_allowed/);
    await assert.rejects(dispatch(user,21,'null'),/ocr_dispatch_conflict/);
    await query('update public.embedding_service_config set provider_paused=true');
    await assert.rejects(dispatch(user,21),/ocr_service_unavailable/);
    await query('update public.embedding_service_config set provider_paused=false');
    const attempts=await Promise.all([dispatch(user,21),dispatch(user,21)]);
    assert.equal(attempts.filter(x=>x.dispatch_permitted).length,1);
    await assert.rejects(capture(user,21),/ocr_delivery_required/);
    await record(user,21,2);assert.equal((await capture(user,21)).charged_credit_units,'600000');
    assert.equal(await balance(user),'600000:600000:0');await reconciled();
  });
  await check('an OCR policy change bars old unsent work but preserves reservation recovery',async()=>{
    const user=await account(30);await reserve(user,31);
    await configure(4);
    assert.equal((await reserve(user,31)).state,'reserved');
    await assert.rejects(dispatch(user,31),/ocr_consent_changed/);
    await assert.rejects(record(user,31),/ocr_delivery_invalid/);
    await release(user,31);
    await reconciled();
  });
  await check('latest recorded trial transfer replaces old OCR consent and unsent jobs cannot reuse it',async()=>{
    const user=await account(40);await reserve(user,41);
    const assignment=await query(`select id from public.editorlm_plan_assignments where account_id='${user}' order by created_at desc limit 1`);
    const transfer=id(action++);
    await query(`insert into editorlm_private.trial_transfers(action_id,account_id,assignment_id,request,before_terms,after_terms,accepted_at,result)
      values('${transfer}','${user}','${assignment}',jsonb_build_array('default',null,'${plan}',1,'{}'::jsonb,'ocr-terms-v2','ocr-privacy-v2',now()),'{}','{}',now(),'{}')`);
    await assert.rejects(admit(user),/ocr_consent_required/);
    await assert.rejects(dispatch(user,41),/ocr_consent_required/);
    await configure(5,true,'ocr-terms-v2','ocr-privacy-v2','westeurope');
    const admission=await admit(user);assert.equal(admission.consent_action_id,transfer);
    assert.equal(admission.consent_source,'trial_transfer');assert.equal(admission.region,'westeurope');
    await assert.rejects(dispatch(user,41),/ocr_consent_changed/);
    await release(user,41);
    await reserve(user,42);assert.equal((await dispatch(user,42)).dispatch_permitted,true);
    await record(user,42);await capture(user,42);await reconciled();
    await configure(6);
  });
  await check('OCR release is service-bound and uncertain submissions require a reconciliation receipt',async()=>{
    const user=await account(60),other=await account(61);
    await reserve(user,62);
    await assert.rejects(release(other,62),/ocr_service_not_allowed/);
    const first=await release(user,62);
    assert.deepEqual(await release(user,62),first);
    assert.equal(await balance(user),'10000000:0:0');
    await reserve(user,63);await dispatch(user,63);await dispatch(user,63,'true');
    await assert.rejects(release(user,63),/ocr_settlement_conflict/);
    await assert.rejects(release(user,63,'provider_failed','c'),/ocr_settlement_conflict/);
    await assert.rejects(release(user,63,'reconciled_failure'),/invalid_ocr_settlement/);
    assert.equal(await balance(user),'10000000:0:600000');
    const resolved=await release(user,63,'reconciled_failure','c');
    assert.deepEqual(await release(user,63,'reconciled_failure','c'),resolved);
    await assert.rejects(release(user,63,'reconciled_failure','d'),/ocr_settlement_conflict/);
    assert.equal(await balance(user),'10000000:0:0');await reconciled();
  });
  await check('OCR delivery attestation is immutable and settlement survives revoked policy and account suspension',async()=>{
    const user=await account(50),other=await account(51);
    await reserve(user,52);await dispatch(user,52);await dispatch(user,52,'true');
    await assert.rejects(record(other,52),/ocr_service_not_allowed/);
    await assert.rejects(record(user,52,3),/ocr_delivery_invalid/);
    await Promise.all([record(user,52),record(user,52)]);
    await assert.rejects(record(user,52,2),/ocr_delivery_conflict/);
    await assert.rejects(record(user,52,1,'c'),/ocr_delivery_conflict/);
    await assert.rejects(capture(user,52,'c'),/ocr_delivery_required/);
    await assert.rejects(release(user,52,'reconciled_failure','c'),/ocr_delivery_already_recorded/);
    await assert.rejects(query(`delete from editorlm_private.ocr_delivery_receipts where job_id='${id(52)}'`),/ocr_policy_immutable/);
    await configure(7,false);
    await query(`update public.editorlm_accounts set status='suspended' where id='${user}';
      update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${user}';
      select editorlm_private.expire_free_allocations('${user}')`);
    const [first,replay]=await Promise.all([capture(user,52),capture(user,52)]);
    assert.deepEqual(first,replay);assert.equal(first.charged_credit_units,'300000');
    assert.equal(await balance(user),'300000:300000:0');
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='ocr-usage:${id(52)}'`),'1');
    await reconciled();
  });
  await check('OCR web SQL wrapper is least-privilege and validates action-specific metadata before accounting',async()=>{
    await configure(8);
    const user=id(10);
    const intent={account_id:user,id:id(70),payload_sha256:'a'.repeat(64),pages:2,locale:'auto'};
    const command=(action,payload,svc=service)=>`select editorlm_web.ocr_credit_operation('${svc}','${deployment}','${action}','${JSON.stringify(payload)}'::jsonb)`;
    for(const caller of ['anon','authenticated','service_role'])await assert.rejects(role(caller,user,command('reserve',intent)),/permission denied/);
    const call=(action,payload,svc=service)=>role('editorlm_account_web',user,command(action,payload,svc)).then(JSON.parse);
    for(const change of [{pages:true},{pages:17},{pages:'2'},{locale:'../secret'},{document:'private'},{consent:true}]) {
      await assert.rejects(call('reserve',{...intent,...change}),/ocr_request_invalid/);
    }
    const first=await call('reserve',intent);assert.equal(first.service_id,service);assert.equal(first.deployment_id,deployment);
    assert.equal(first.receipt.reserved_credit_units,'600000');
    assert.deepEqual(await call('reserve',intent),first);
    const key={account_id:user,id:id(70)};
    await assert.rejects(call('receipt',key,foreign),/ocr_service_not_allowed/);
    await assert.rejects(call('dispatch',{...key,attempt_id:id(71),uncertain:null}),/ocr_request_invalid/);
    assert.equal((await call('dispatch',{...key,attempt_id:id(71),uncertain:false})).receipt.dispatch_permitted,true);
    assert.equal((await call('receipt',key)).receipt.state,'dispatched');
    await call('delivery',{...key,pages:1,result_sha256:'b'.repeat(64)});
    await assert.rejects(call('capture',{...key,pages:1,result_sha256:'b'.repeat(64)}),/ocr_request_invalid/);
    assert.equal((await call('capture',{...key,result_sha256:'b'.repeat(64)})).receipt.charged_credit_units,'300000');
    await reconciled();
  });
  await check('OCR definitive rejection renews one attempt under the same hold and old rejection replay cannot reset newer work',async()=>{
    const user=await account(80,'0.6');await reserve(user,81);
    const permitted=await Promise.all([claim(user,81,82),claim(user,81,82)]);
    assert.equal(permitted.filter(x=>x.dispatch_permitted).length,1);
    await assert.rejects(claim(user,81,83),/ocr_attempt_conflict/);
    const [rejected,replayed]=await Promise.all([reject(user,81,82),reject(user,81,82)]);
    assert.deepEqual(rejected,replayed);assert.equal(rejected.provider_status,429);
    assert.equal(await balance(user),'600000:0:600000');
    await manage(`select public.admin_put_editorlm_credit_rate('ocr','policy-read','900',true,1,'${id(action++)}','Synthetic price change after rejection')`);
    const second=await claim(user,81,83);assert.equal(second.dispatch_permitted,true);
    assert.equal(second.rate_revision,1);assert.equal(second.reserved_credit_units,'600000');
    assert.deepEqual(await reject(user,81,82),rejected);
    assert.equal(await query(`select state||':'||active_attempt_id from editorlm_private.ocr_credit_jobs where id='${id(81)}'`),'dispatched:'+id(83));
    const old=await claim(user,81,82);assert.equal(old.dispatch_permitted,false);assert.equal(old.attempt_state,'rejected');
    await assert.rejects(claim(user,81,82,true),/ocr_attempt_conflict/);
    await assert.rejects(reject(user,81,82,'d'),/ocr_attempt_conflict/);
    assert.equal((await claim(user,81,83)).dispatch_permitted,false);
    await record(user,81);await assert.rejects(reject(user,81,83),/ocr_attempt_conflict/);
    assert.equal((await capture(user,81)).charged_credit_units,'300000');
    assert.deepEqual(await reject(user,81,82),rejected);
    assert.equal((await claim(user,81,83)).state,'settled');
    assert.equal(await balance(user),'600000:300000:0');
    await manage(`select public.admin_put_editorlm_credit_rate('ocr','policy-read','300',true,2,'${id(action++)}','Restore synthetic policy rate')`);
    await reconciled();
  });
  await check('uncertain or foreign OCR attempts cannot renew a provider send permit',async()=>{
    const user=await account(90),other=await account(94);await reserve(user,91);await reserve(other,95);
    await claim(user,91,92);
    const uncertain=await claim(user,91,92,true);assert.equal(uncertain.attempt_state,'uncertain');
    assert.equal(uncertain.dispatch_permitted,false);
    await assert.rejects(reject(user,91,92),/ocr_attempt_conflict/);
    await assert.rejects(claim(user,91,93),/ocr_attempt_conflict/);
    await assert.rejects(claim(other,95,92),/ocr_attempt_conflict/);
    await assert.rejects(reject(other,91,92),/ocr_service_not_allowed/);
    assert.equal(await balance(user),'10000000:0:600000');
    await record(user,91);await capture(user,91);await release(other,95);await reconciled();
  });
  await check('renewed OCR attempts recheck policy without discarding the original held funding',async()=>{
    const user=await account(100);await reserve(user,101);await claim(user,101,102);await reject(user,101,102);
    await configure(9,false);
    await assert.rejects(claim(user,101,103),/ocr_service_not_allowed/);
    assert.equal(await query(`select count(*) from editorlm_private.ocr_dispatch_attempts where attempt_id='${id(103)}'`),'0');
    await configure(10);
    await assert.rejects(claim(user,101,103),/ocr_consent_changed/);
    assert.equal(await balance(user),'10000000:0:600000');
    await release(user,101);assert.equal(await balance(user),'10000000:0:0');await reconciled();
  });
  await check('an OCR attempt write failure rolls back dispatch state and leaves the same reservation recoverable',async()=>{
    const user=await account(110);await reserve(user,111);
    await query(`create function editorlm_private.test_fail_ocr_attempt() returns trigger language plpgsql as $$
      begin if new.job_id='${id(111)}'::uuid then raise exception 'synthetic_attempt_write_failure'; end if;return new;end $$;
      create trigger test_fail_ocr_attempt before insert on editorlm_private.ocr_dispatch_attempts for each row
      execute function editorlm_private.test_fail_ocr_attempt()`);
    try {await assert.rejects(claim(user,111,112),/synthetic_attempt_write_failure/);}
    finally {await query('drop trigger test_fail_ocr_attempt on editorlm_private.ocr_dispatch_attempts;drop function editorlm_private.test_fail_ocr_attempt()');}
    assert.equal(await query(`select state||':'||(active_attempt_id is null) from editorlm_private.ocr_credit_jobs where id='${id(111)}'`),'reserved:true');
    assert.equal(await query(`select count(*) from editorlm_private.ocr_dispatch_attempts where attempt_id='${id(112)}'`),'0');
    assert.equal(await balance(user),'10000000:0:600000');
    assert.equal((await claim(user,111,112)).dispatch_permitted,true);
    await record(user,111);await capture(user,111);await reconciled();
  });
  await check('OCR upload admission uses only its own valid hold at zero free balance and rejects expired or foreign funding',async()=>{
    const user=await account(120,'0.6'),other=await account(124);
    const upload=(owner,n)=>role('editorlm_account_web',owner,`select editorlm_web.ocr_credit_operation(
      '${service}','${deployment}','upload','${JSON.stringify({account_id:owner,id:id(n)})}'::jsonb)`).then(JSON.parse);
    assert.equal((await upload(user,121)).receipt.policy_revision,10);
    await reserve(user,121);await assert.rejects(admit(user),/allowance_exhausted/);
    assert.equal((await upload(user,121)).receipt.policy_revision,10);
    await assert.rejects(upload(user,122),/allowance_exhausted/);
    await assert.rejects(upload(other,121),/ocr_service_not_allowed/);
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${user}'`);
    await assert.rejects(upload(user,121),/allowance_exhausted/);
    await release(user,121);await reconciled();
  });
}

module.exports={testOcrPolicy};
