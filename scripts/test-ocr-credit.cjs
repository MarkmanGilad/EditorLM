const assert = require('node:assert/strict');

async function testOcrCredit({query,manage,worker,role,check,plan}) {
  const id=n=>`bf000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let action=1000;
  const revision=await query(`select revision from public.editorlm_plans where id='${plan}'`);
  async function account(n,credits='10') {
    const user=id(n);
    await query(`insert into auth.users values('${user}','ocr-${n}@example.invalid',now());
      update public.editorlm_accounts set status='active' where id='${user}'`);
    await manage(`select public.admin_assign_editorlm_plan('${user}','${plan}',${revision},'${id(action++)}','Synthetic OCR access')`);
    await manage(`select public.admin_grant_editorlm_credits('${user}','${credits}',now()+interval '1 day','${id(action++)}','Synthetic OCR funding')`);
    return user;
  }
  const rate=(resource,credits,version=0,enabled=true)=>manage(`select public.admin_put_editorlm_credit_rate(
    'ocr','${resource}','${credits}',${enabled},${version},'${id(action++)}','Synthetic OCR rate')`).then(JSON.parse);
  const reserveSql=(user,n,pages=2,resource='azure-read',hash='a',consent='consent-v1',region='northeurope',locale='auto')=>
    `select editorlm_private.reserve_ocr_credit('${id(n)}','${user}',repeat('${hash}',64),${pages},'${resource}','${consent}','${region}','${locale}')`;
  const reserve=(...args)=>query(reserveSql(...args)).then(JSON.parse);
  const dispatch=(user,n,uncertain=false)=>query(`select editorlm_private.dispatch_ocr_credit('${user}','${id(n)}',${uncertain})`).then(JSON.parse);
  const finish=(user,n,pages=2,outcome='delivered',hash='b')=>query(`select editorlm_private.finish_ocr_credit(
    '${user}','${id(n)}',${pages},'${outcome}',${hash===null?'null':`repeat('${hash}',64)`})`).then(JSON.parse);
  const balance=user=>query(`select allowance_tokens||':'||used_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${user}'`);
  const reconciled=async()=>assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
  const price=await rate('azure-read','300');
  assert.equal(price.per,'thousand_pages');
  const owner=await account(1);

  await check('OCR holds and settlement are private and expose no service or browser spending authority',async()=>{
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const command of [reserveSql(owner,10),`select editorlm_private.dispatch_ocr_credit('${owner}','${id(10)}')`,
        `select editorlm_private.finish_ocr_credit('${owner}','${id(10)}',2,'delivered',repeat('b',64))`,
        `select editorlm_private.ocr_credit_receipt('${id(10)}')`,'select * from editorlm_private.ocr_credit_jobs']) {
        await assert.rejects(role(caller,owner,command),/permission denied/);
      }
    }
  });
  await check('one OCR reservation pins the exact payload pages consent region and immutable rate without charging',async()=>{
    const [first,replay]=await Promise.all([reserve(owner,10),reserve(owner,10)]);
    assert.deepEqual(first,replay);assert.equal(first.reserved_credit_units,'600000');assert.equal(first.rate_revision,1);
    assert.equal(first.state,'reserved');assert.equal(await balance(owner),'10000000:0:600000');
    for(const args of [[owner,10,3],[owner,10,2,'azure-read','c'],[owner,10,2,'azure-read','a','consent-v2'],
      [owner,10,2,'azure-read','a','consent-v1','westeurope'],
      [owner,10,2,'azure-read','a','consent-v1','northeurope','he']])await assert.rejects(reserve(...args),/ocr_reservation_conflict/);
    await assert.rejects(finish(owner,10),/ocr_settlement_conflict/);
    await reconciled();
  });
  await check('OCR dispatch grants one send only and a result receipt settles once at the reserved price',async()=>{
    const sent=await dispatch(owner,10);assert.equal(sent.dispatch_permitted,true);
    assert.equal((await dispatch(owner,10)).dispatch_permitted,false);
    await rate('azure-read','900',1);
    const [first,replay]=await Promise.all([finish(owner,10),finish(owner,10)]);
    assert.deepEqual(first,replay);assert.equal(first.charged_credit_units,'600000');
    assert.equal(await balance(owner),'10000000:600000:0');
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='ocr-usage:${id(10)}'`),'1');
    await assert.rejects(finish(owner,10,2,'delivered','c'),/ocr_settlement_conflict/);
    assert.equal((await reserve(owner,10)).state,'settled');
    assert.equal((await dispatch(owner,10)).dispatch_permitted,false);await reconciled();
  });
  await check('concurrent OCR reservations cannot overspend and definite pre-submit cancellation returns the hold once',async()=>{
    const user=await account(2,'1');
    const results=await Promise.all([reserve(user,20,1),reserve(user,21,1)]);
    assert.equal(results.filter(x=>x.error==='allowance_exhausted').length,1);
    const accepted=results.find(x=>x.state==='reserved');assert.equal(accepted.reserved_credit_units,'900000');
    const n=accepted.reservation_id===id(20)?20:21;
    const released=await finish(user,n,0,'not_submitted',null);
    assert.deepEqual(await finish(user,n,0,'not_submitted',null),released);
    assert.equal(await balance(user),'1000000:0:0');assert.equal((await dispatch(user,n)).dispatch_permitted,false);
    await reconciled();
  });
  await check('uncertain OCR keeps its original funding and requires an explicit reconciliation receipt before release',async()=>{
    const user=await account(3);await reserve(user,30);await dispatch(user,30);await dispatch(user,30,true);
    await assert.rejects(finish(user,30,0,'not_submitted',null),/ocr_settlement_conflict/);
    await assert.rejects(finish(user,30,0,'provider_failed','c'),/ocr_settlement_conflict/);
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${user}';
      select editorlm_private.expire_free_allocations('${user}')`);
    assert.equal(await balance(user),'1800000:0:1800000');
    assert.equal((await dispatch(user,30)).dispatch_permitted,false);
    await finish(user,30,0,'reconciled_failure','c');assert.equal(await balance(user),'0:0:0');await reconciled();
  });
  await check('saved OCR remains settleable after expiry and suspension without borrowing or charging twice',async()=>{
    const user=await account(4);await reserve(user,40);await dispatch(user,40);
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${user}';
      select editorlm_private.expire_free_allocations('${user}');update public.editorlm_accounts set status='suspended' where id='${user}'`);
    const result=await finish(user,40,1);assert.equal(result.charged_credit_units,'900000');
    assert.equal(await balance(user),'900000:900000:0');
    assert.equal(await query(`select used_tokens||':'||cancelled_tokens||':'||reserved_tokens from public.editorlm_free_allocations where account_id='${user}'`),'900000:9100000:0');
    assert.deepEqual(await finish(user,40,1),result);await reconciled();
  });
  await check('expired unsubmitted OCR funding cannot authorize a new provider dispatch',async()=>{
    const user=await account(5);await reserve(user,50);
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${user}'`);
    await assert.rejects(dispatch(user,50),/ocr_funding_expired/);
    await finish(user,50,0,'not_submitted',null);assert.equal(await balance(user),'0:0:0');await reconciled();
  });
  await check('OCR and machine reservations compete atomically for the same credit balance',async()=>{
    const user=await account(6,'1');
    await manage(`select public.admin_put_editorlm_credit_rate('machine','ocr-compete','1',true,0,'${id(action++)}','Synthetic competing rate')`);
    const machine=query(`select editorlm_private.reserve_machine_credit_hour('${id(61)}','${user}',
      '${id(62)}','${id(63)}','${id(64)}',0,'ocr-compete')`).then(JSON.parse);
    const results=await Promise.all([reserve(user,60,1),machine]);
    assert.equal(results.filter(x=>x.error==='allowance_exhausted').length,1);
    assert.equal(results.filter(x=>x.state==='reserved').length,1);await reconciled();
  });
  await check('OCR settlement rolls back usage totals allocations and the hold if ledger posting fails',async()=>{
    const user=await account(7);await reserve(user,70);await dispatch(user,70);
    await query(`create function editorlm_private.reject_ocr_test() returns trigger language plpgsql as $$
      begin if new.kind='ocr_usage' then raise exception 'synthetic_ocr_failure'; end if; return new; end $$;
      create trigger reject_ocr_test before insert on public.credit_ledger for each row execute function editorlm_private.reject_ocr_test()`);
    try {await assert.rejects(finish(user,70),/synthetic_ocr_failure/);}finally {
      await query('drop trigger reject_ocr_test on public.credit_ledger;drop function editorlm_private.reject_ocr_test()');
    }
    assert.equal(await balance(user),'10000000:0:1800000');
    assert.equal(await query(`select count(*) from editorlm_private.credit_usage_totals where account_id='${user}' and kind='ocr'`),'0');
    assert.equal((await reserve(user,70)).state,'dispatched');await finish(user,70);await reconciled();
  });
  await check('OCR rates have no fallback and disabling them stops new holds while retaining earlier receipts',async()=>{
    const user=await account(8);await reserve(user,80);await dispatch(user,80);
    await rate('azure-read','900',2,false);
    await assert.rejects(reserve(user,81),/credit_rate_unavailable/);
    await assert.rejects(reserve(user,82,2,'unknown-model'),/credit_rate_unavailable/);
    await assert.rejects(finish(owner,80),/ocr_reservation_missing/);
    for(const pages of [0,17,'null'])await assert.rejects(reserve(user,83,pages),/invalid_ocr_reservation/);
    assert.equal((await finish(user,80)).charged_credit_units,'1800000');await reconciled();
  });
  await check('fractional OCR rates aggregate across jobs rather than adding per-job rounding charges',async()=>{
    await rate('tiny-read','0.000001');const user=await account(9);
    for(const n of [90,91]){await reserve(user,n,1,'tiny-read');await dispatch(user,n);}
    assert.equal((await finish(user,90,1)).charged_credit_units,'1');
    assert.equal((await finish(user,91,1)).charged_credit_units,'0');
    assert.equal(await query(`select measured_quantity from editorlm_private.credit_usage_totals where account_id='${user}' and kind='ocr'`),'2');
    assert.equal(await balance(user),'10000000:1:0');await reconciled();
  });
}
module.exports={testOcrCredit};
