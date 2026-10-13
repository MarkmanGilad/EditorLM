// Runs only inside the existing localhost-only, disposable billing test DB.
const assert = require('node:assert/strict');
async function testOcrTokenBilling({sql, asRole, check}) {
  const id=n=>`79000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const a=id(1),b=id(2),c=id(3);
  const worker=q=>asRole('service_role',a,q);
  const action=(owner,job,verb,pages=null)=>worker(`select public.ocr_token_request('${owner}','${job}','${verb}',${pages??'null'})`).then(JSON.parse);
  await sql(`insert into auth.users(id,email,email_confirmed_at) values
    ('${a}','ocr-a@example.invalid',now()),('${b}','ocr-b@example.invalid',now()),('${c}','ocr-c@example.invalid',now());
    update public.editorlm_accounts set status='active' where id in ('${a}','${b}','${c}');
    update public.embedding_service_config set legacy_entitlement_fallback_enabled=true,provider_paused=false where singleton;
    select editorlm_private.post_credit('${a}','admin_manual_grant',500000,'ocr-fixture-a','fixture');
    select editorlm_private.post_credit('${b}','admin_manual_grant',100,'ocr-fixture-b','fixture');
    select editorlm_private.post_credit('${c}','admin_manual_grant',1000,'ocr-fixture-c','fixture');`);
  await check('OCR accounting is server-only; balance status is bound to authenticated account',async()=>{
    for(const role of ['anon','authenticated','editorlm_account_web']) await assert.rejects(asRole(role,a,`select public.ocr_token_request('${a}','${id(10)}','reserve',1)`),/permission denied/);
    const status=JSON.parse(await asRole('authenticated',a,'select public.get_ocr_token_status()'));
    assert.equal(status.allowed,true);assert.equal(status.tokensPerPage,50);assert.ok(status.remainingTokens>=500000);
    await assert.rejects(asRole('anon',a,'select public.get_ocr_token_status()'),/permission denied/);
  });
  await check('OCR debits 50 tokens per page only after receipt, and repeated receipt never charges twice',async()=>{
    const job=id(11),before=Number(await sql(`select used_tokens from public.embedding_entitlements where account_id='${a}'`));
    const r=await action(a,job,'reserve',3);assert.equal(r.should_execute,true);
    assert.equal((await action(a,job,'reserve',3)).should_execute,false);
    assert.equal(Number(await sql(`select used_tokens from public.embedding_entitlements where account_id='${a}'`)),before);
    assert.equal((await action(a,job,'dispatch')).dispatched,true);
    assert.equal((await action(a,job,'dispatch')).dispatched,true);
    for(let n=0;n<2;n++)assert.equal((await action(a,job,'capture',3)).chargedTokens,150);
    assert.equal(Number(await sql(`select used_tokens from public.embedding_entitlements where account_id='${a}'`)),before+150);
    assert.equal(await sql(`select count(*) from public.credit_ledger where operation_key='ocr-usage:${a}:${job}'`),'1');
    await assert.rejects(action(a,job,'capture',4),/ocr_request_conflict/);
  });
  await check('OCR and embedding serialize reservations against the same remaining balance',async()=>{
    // Remove any fixture auth-trigger grant so this account has exactly 100.
    await sql(`update public.embedding_entitlements set allowance_tokens=100,used_tokens=0,reserved_tokens=0 where account_id='${b}'`);
    const results=await Promise.all([action(b,id(12),'reserve',2),
      worker(`select public.reserve_embedding_request('${b}','${id(13)}',100,1,'${'b'.repeat(64)}')`).then(JSON.parse)]);
    assert.equal(results.filter(x=>x.should_execute).length,1);
    assert.equal(results.filter(x=>x.error==='allowance_exhausted').length,1);
    assert.equal(await sql(`select reserved_tokens from public.embedding_entitlements where account_id='${b}'`),'100');
    if(results[0].should_execute)await action(b,id(12),'release');
    else await worker(`select public.release_embedding_request('${b}','${id(13)}','${results[1].attempt_id}')`);
  });
  await check('Failed OCR returns the hold without charging; unknown in-flight OCR retains it',async()=>{
    const job=id(14);await action(c,job,'reserve',2);await action(c,job,'dispatch');
    assert.equal(await sql(`select reserved_tokens from public.embedding_entitlements where account_id='${c}'`),'100');
    await action(c,job,'release');await action(c,job,'release');
    assert.equal(await sql(`select reserved_tokens from public.embedding_entitlements where account_id='${c}'`),'0');
    assert.equal(await sql(`select customer_charged_tokens from public.embedding_requests where account_id='${c}' and request_id='${job}'`),'0');
  });
  await check('OCR cannot settle another account or an embedding operation',async()=>{
    await assert.rejects(action(c,id(11),'capture',3),/ocr_request_not_found/);
    await worker(`select public.reserve_embedding_request('${c}','${id(15)}',50,1,'${'c'.repeat(64)}')`);
    await assert.rejects(action(c,id(15),'dispatch'),/ocr_request_conflict/);
    await assert.rejects(action(c,id(16),'reserve',17),/invalid_ocr_request/);
  });
}
module.exports={testOcrTokenBilling};
