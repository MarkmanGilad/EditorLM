const assert = require('node:assert/strict');

async function testOcrConsent({query,manage,role,check,plan}) {
  const id = n=>`bc100000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const service=id(1), owner=id(2), other=id(3);
  const deployment='credits-new-azure:'+'y'.repeat(20)+':https://test-account.editorlm.com';
  const terms='cloud-trial-terms-2026-10-12-v1', privacy='cloud-trial-privacy-2026-10-12-v1';
  const get=`select public.get_editorlm_ocr_consent('${service}','${deployment}')`;
  const accept=(action,revision=1,t=terms)=>`select public.accept_editorlm_ocr_consent('${service}','${deployment}','${id(action)}',${revision},'${t}','${privacy}')`;
  const read=()=>role('authenticated',owner,get).then(JSON.parse);
  const balance=()=>query(`select allowance_tokens||':'||used_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${owner}'`);
  const rev=await query(`select revision from public.editorlm_plans where id='${plan}'`);
  await query(`insert into auth.users values('${owner}','consent-owner@example.invalid',now()),('${other}','consent-other@example.invalid',now());
    update public.editorlm_accounts set status='active' where id in ('${owner}','${other}');
    update public.embedding_service_config set provider_paused=false where singleton;
    select editorlm_private.configure_ocr_service('${service}',1,'${deployment}','consent-read','${terms}','${privacy}','northeurope',true);`);
  await manage(`select public.admin_assign_editorlm_plan('${owner}','${plan}',${rev},'${id(4)}','Synthetic consent access')`);
  await manage(`select public.admin_grant_editorlm_credits('${owner}','1',now()+interval '1 day','${id(5)}','Synthetic consent credit');
    select public.admin_put_editorlm_credit_rate('ocr','consent-read','300',true,0,'${id(6)}','Synthetic consent price');`);
  const before=await balance();
  await check('standalone OCR agreement is explicit and cannot create a trial, role or balance change',async()=>{
    assert.equal((await read()).accepted,false);
    await assert.rejects(query(`select editorlm_private.admit_ocr_service('${service}','${deployment}','${owner}')`),/ocr_consent_required/);
    assert.equal(JSON.parse(await role('authenticated',owner,accept(10))).accepted,true);
    assert.equal((await read()).accepted,true);
    assert.equal(await balance(),before);
    assert.equal(await query(`select count(*) from public.editorlm_trial_activations where account_id='${owner}'`),'0');
    assert.equal(await query(`select count(*) from public.editorlm_admins where account_id='${owner}'`),'0');
    const admitted=JSON.parse(await query(`select editorlm_private.admit_ocr_service('${service}','${deployment}','${owner}')`));
    assert.equal(admitted.consent_source,'account_consent');assert.equal(admitted.consent_action_id,id(10));
  });
  await check('OCR agreement replays are immutable, owner-bound, and unavailable to anonymous or service roles',async()=>{
    const stamp=await query(`select accepted_at from editorlm_private.ocr_account_consents where action_id='${id(10)}'`);
    await role('authenticated',owner,accept(10));
    assert.equal(await query(`select accepted_at from editorlm_private.ocr_account_consents where action_id='${id(10)}'`),stamp);
    await assert.rejects(role('authenticated',other,accept(10)),/ocr_consent_conflict/);
    await assert.rejects(role('authenticated',owner,accept(10,1,'other-terms')),/ocr_consent_conflict/);
    for(const caller of ['anon','service_role','editorlm_account_web']) await assert.rejects(role(caller,owner,accept(11)),/permission denied/);
    await assert.rejects(query(`update editorlm_private.ocr_account_consents set accepted_at=now() where action_id='${id(10)}'`),/ocr_policy_immutable/);
    await assert.rejects(role('authenticated',owner,'select * from editorlm_private.ocr_account_consents'),/permission denied/);
  });
  await check('OCR jobs retain a genuine standalone agreement and stale forms cannot approve a new policy',async()=>{
    const receipt=JSON.parse(await query(`select editorlm_private.reserve_ocr_service_job('${service}','${deployment}','${owner}','${id(20)}',repeat('a',64),1,'auto')`));
    assert.equal(receipt.state,'reserved');
    assert.equal(await query(`select consent_source from editorlm_private.ocr_credit_jobs where id='${id(20)}'`),'account_consent');
    await query(`select editorlm_private.configure_ocr_service('${service}',2,'${deployment}','consent-read','${terms}','${privacy}','northeurope',true)`);
    assert.equal((await read()).accepted,false);
    await assert.rejects(role('authenticated',owner,accept(12)),/ocr_consent_changed/);
    assert.equal(JSON.parse(await role('authenticated',owner,accept(10))).accepted,false);
    await assert.rejects(query(`select editorlm_private.dispatch_ocr_service_job('${service}','${deployment}','${owner}','${id(20)}',false)`),/ocr_consent_required/);
    assert.equal(JSON.parse(await role('authenticated',owner,accept(12,2))).accepted,true);
    await assert.rejects(query(`select editorlm_private.dispatch_ocr_service_job('${service}','${deployment}','${owner}','${id(20)}',false)`),/ocr_consent_changed/);
    await query(`select editorlm_private.release_ocr_service_job('${service}','${deployment}','${owner}','${id(20)}','not_submitted',null)`);
    assert.equal(await balance(),before);
  });
}
module.exports={testOcrConsent};
