const assert = require('node:assert/strict');

// Uses the real settled monthly/annual purchases from test-payment-settlement.
// OCR dispatch/completion is a local synthetic provider result; no provider runs.
async function testCreditUsageWarnings({query,manage,role,check,id}) {
  const read = n => role('authenticated',id(n),'select public.get_current_editorlm_credit_usage_warnings()').then(JSON.parse);
  await check('monthly warning evidence excludes gifts topups zero grants expired and future periods and remains owner-only',async()=>{
    const first=await read(1),annual=await read(4);
    assert.equal(first.monthly_periods.length,1);
    assert.equal(first.monthly_periods[0].granted_units,'1200000000');
    assert.equal(first.monthly_periods[0].used_units,'0');
    assert.equal(first.monthly_periods[0].threshold_reached,false);
    assert.equal(annual.monthly_periods.length,1);
    const period=annual.monthly_periods[0];
    assert.ok(Date.parse(period.period_start)<=Date.parse(annual.observed_at));
    assert.ok(Date.parse(period.period_end)>Date.parse(annual.observed_at));
    assert.ok(Date.parse(period.period_end)-Date.parse(period.period_start)<=31*86400000);
    assert.notEqual(period.source_id,first.monthly_periods[0].source_id);
    for (const n of [3,5,6,7]) assert.deepEqual((await read(n)).monthly_periods,[]);
    assert.deepEqual(Object.keys(first.policy).sort(),['definition','effective_at','revision']);
    for(const caller of ['anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor']) {
      await assert.rejects(role(caller,id(1),'select public.get_current_editorlm_credit_usage_warnings()'),/permission denied/);
    }
  });
  await check('monthly warning uses settled consumption at the exact threshold and ignores a fully held reservation',async()=>{
    await manage(`select public.admin_put_editorlm_credit_rate('ocr','monthly-warning-fixture','96000',true,0,'${id(71001)}','Synthetic warning usage')`);
    const reservation=JSON.parse(await query(`select editorlm_private.reserve_ocr_credit('${id(71002)}','${id(4)}',repeat('a',64),10,
      'monthly-warning-fixture','consent-v1','northeurope','auto')`));
    assert.equal(reservation.error,undefined,JSON.stringify(reservation));
    const held=(await read(4)).monthly_periods[0];
    assert.equal(held.used_units,'0');assert.equal(held.threshold_reached,false);
    assert.equal(await query(`select reserved_units from editorlm_private.paid_credit_allocations where id='${held.source_id}'`),'960000000');
    await query(`select editorlm_private.dispatch_ocr_credit('${id(4)}','${id(71002)}')`);
    await query(`select editorlm_private.finish_ocr_credit('${id(4)}','${id(71002)}',10,'delivered',repeat('b',64))`);
    const used=(await read(4)).monthly_periods[0];
    assert.equal(used.used_units,'960000000');assert.equal(used.threshold_reached,true);
    assert.equal(await query(`select reserved_units from editorlm_private.paid_credit_allocations where id='${held.source_id}'`),'0');
    // Revocation suppresses old-period notices without rewriting financial history.
    const revoked=JSON.parse(await query(`begin;
      update public.editorlm_plan_assignments set revoked_at=clock_timestamp() where account_id='${id(4)}';
      set local role authenticated;
      set local "request.jwt.claims"='${JSON.stringify({role:'authenticated',sub:id(4),aal:'aal1'})}';
      select public.get_current_editorlm_credit_usage_warnings();rollback;`));
    assert.deepEqual(revoked.monthly_periods,[]);
    assert.equal((await read(4)).monthly_periods[0].used_units,'960000000');
  });
}
module.exports={testCreditUsageWarnings};
