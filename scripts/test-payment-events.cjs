// Normalized internal inbox only. Real disposable localhost SQL, no provider.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');

async function testPaymentEvents({query,role,check}) {
  const worker = 'bca00000-0000-4000-8000-000000000001';
  const other = 'bca00000-0000-4000-8000-000000000002';
  const quote = value => value === null ? 'null' : "'" + String(value).replaceAll("'", "''") + "'";
  const receiveSql = (event, changes={}) => {
    const data={environment:'sandbox',event,hash:'a'.repeat(64),type:'transaction.completed',
      kind:'transaction',resource:'transaction_synthetic',occurred:'2026-10-10T00:00:00Z',...changes};
    return `select editorlm_private.receive_payment_event(${Object.values(data).map(quote).join(',')})`;
  };
  const receive = (event,changes) => query(receiveSql(event,changes)).then(JSON.parse);
  const claimSql = (owner=worker,environment='sandbox',limit=100) => `select coalesce(jsonb_agg(to_jsonb(e)),'[]'::jsonb)
    from editorlm_private.claim_payment_events('${environment}','${owner}',${limit},60) e`;
  const claim = (...args) => query(claimSql(...args)).then(JSON.parse);
  const completeSql = (item,outcome='processed',error=null,retry=null,owner=item.lease_owner) =>
    `select editorlm_private.complete_payment_event(${[item.environment,item.event_id,owner,item.lease_token,outcome,error,retry].map(quote).join(',')})`;
  const complete = (...args) => query(completeSql(...args)).then(JSON.parse);
  const state = event => query(`select to_jsonb(e) from editorlm_private.payment_events e where environment='sandbox' and event_id='${event}'`).then(JSON.parse);
  const financialState = () => query(`select jsonb_build_object(
    'ledger',(select coalesce(jsonb_agg(to_jsonb(e) order by id),'[]') from public.credit_ledger e),
    'accounts',(select coalesce(jsonb_agg(to_jsonb(e) order by id),'[]') from public.editorlm_accounts e),
    'entitlements',(select coalesce(jsonb_agg(to_jsonb(e) order by account_id),'[]') from public.embedding_entitlements e))`);
  const initialFinancialState = await financialState();

  await check('payment inbox installs only fresh and grants no caller permission to forge events or results', async () => {
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-payments.sql'),'utf8')),
      /payment_events_require_fresh_installation/);
    for (const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for (const statement of [receiveSql('forged'),claimSql(),
        completeSql({environment:'sandbox',event_id:'forged',lease_owner:worker,lease_token:other}),
        'select * from editorlm_private.payment_events',
        'select * from editorlm_private.payment_event_conflicts',
        'select * from editorlm_private.payment_event_results']) {
        await assert.rejects(role(caller,worker,statement), /permission denied/);
      }
    }
    for (const changes of [{environment:'production'},{hash:'bad'},{type:'raw body'},
      {kind:'unreviewed'},{resource:'user@example.invalid'},{occurred:'infinity'},{event:null}]) {
      await assert.rejects(receive('invalid',changes), /payment_event_invalid/);
    }
    assert.equal(await query('select count(*) from editorlm_private.payment_events'),'0');
  });

  await check('concurrent payment deliveries persist one immutable event and isolate Sandbox from Live', async () => {
    const receipts=await Promise.all(Array.from({length:4},()=>receive('duplicate')));
    assert.equal(receipts.filter(r=>!r.duplicate).length,1);
    assert.ok(receipts.every(r=>!r.conflict));
    assert.equal((await state('duplicate')).deliveries,4);
    await receive('duplicate',{environment:'live',resource:'live_transaction'});
    const [item]=await claim();
    assert.equal(item.environment,'sandbox');
    const before=await state('duplicate');
    await receive('duplicate');
    const after=await state('duplicate');
    assert.equal(after.lease_token,before.lease_token);
    assert.equal(after.lease_until,before.lease_until);
    assert.equal(after.attempts,1);
    const receipt=await complete(item);
    assert.equal((await receive('duplicate')).state,'processed');
    assert.deepEqual(await complete(item),receipt);
    await assert.rejects(complete(item,'attention','different'), /payment_completion_conflict/);
    await assert.rejects(complete(item,'processed',null,null,other), /payment_completion_conflict/);
    const [live]=await claim(other,'live');
    assert.equal(live.resource_id,'live_transaction');
    await complete(live);
  });

  await check('contradictory deliveries retain evidence revoke the worker and never overwrite original event scope', async () => {
    await receive('conflict');
    const [item]=await claim();
    const different={hash:'b'.repeat(64),resource:'different_transaction'};
    const receipt=await receive('conflict',different);
    assert.equal(receipt.conflict,true);
    await assert.rejects(complete(item), /payment_lease_lost/);
    await receive('conflict',different);
    assert.equal((await receive('conflict')).state,'attention');
    const stored=await state('conflict');
    assert.equal(stored.event_sha256,'a'.repeat(64));
    assert.equal(stored.resource_id,'transaction_synthetic');
    assert.equal(stored.lease_token,null);
    assert.equal(await query("select count(*) from editorlm_private.payment_event_conflicts where event_id='conflict'"),'1');
    assert.deepEqual(await claim(),[]);
    const raced=await Promise.all([receive('conflict_race'),receive('conflict_race',{hash:'c'.repeat(64)})]);
    assert.equal(raced.filter(r=>r.conflict).length,1);
    assert.equal((await state('conflict_race')).state,'attention');
    // A completed receipt stays truthful even if later deliveries are disputed.
    const old=JSON.parse(await query("select to_jsonb(r) from editorlm_private.payment_event_results r where environment='sandbox' and event_id='duplicate'"));
    await receive('duplicate',{resource:'changed_after_completion'});
    assert.deepEqual(await complete({environment:old.environment,event_id:old.event_id,lease_owner:old.worker_id,lease_token:old.lease_token}),old);
    assert.equal((await state('duplicate')).state,'attention');
  });

  await check('parallel payment workers own disjoint jobs and stale leases cannot complete reclaimed work', async () => {
    await Promise.all(Array.from({length:6},(_,i)=>receive(`batch_${i}`)));
    const claimed=await Promise.all([claim(worker,'sandbox',3),claim(other,'sandbox',3)]);
    assert.equal(claimed.flat().length,6);
    assert.equal(new Set(claimed.flat().map(r=>r.event_id)).size,6);
    assert.equal(new Set(claimed.flat().map(r=>r.lease_token)).size,6);
    assert.deepEqual(await claim(),[]);
    for (const item of claimed.flat()) await complete(item);
    await receive('expired');
    const [old]=await claim();
    await assert.rejects(complete(old,'processed',null,null,other), /payment_lease_lost/);
    await query("update editorlm_private.payment_events set lease_until=clock_timestamp()-interval '1 second' where event_id='expired'");
    await assert.rejects(complete(old), /payment_lease_lost/);
    const [current]=await claim(other);
    assert.notEqual(current.lease_token,old.lease_token);
    assert.equal(current.attempts,2);
    await assert.rejects(complete(old), /payment_lease_lost/);
    await complete(current);
  });

  await check('payment retry preserves its exact completion receipt without early or duplicate processing', async () => {
    await receive('retry');
    const [item]=await claim();
    await assert.rejects(complete(item,'retry','unavailable','2000-01-01T00:00:00Z'), /payment_retry_invalid/);
    await assert.rejects(complete(item,'retry',null,'2099-01-01T00:00:00Z'), /payment_completion_invalid/);
    const first=await complete(item,'retry','provider_unavailable','2099-01-01T00:00:00Z');
    assert.deepEqual(await complete(item,'retry','provider_unavailable','2099-01-01T00:00:00Z'),first);
    await assert.rejects(complete(item,'retry','provider_unavailable','2099-01-02T00:00:00Z'), /payment_completion_conflict/);
    await receive('retry');
    assert.deepEqual(await claim(),[]);
    await query("update editorlm_private.payment_events set available_at=clock_timestamp()-interval '1 second' where event_id='retry'");
    const [again]=await claim();
    assert.equal(again.attempts,2);
    await complete(again,'attention','operator_review_required');
    assert.deepEqual(await claim(),[]);
    // The old receipt describes that attempt; replay does not reset current state.
    assert.deepEqual(await complete(item,'retry','provider_unavailable','2099-01-01T00:00:00Z'),first);
    assert.equal((await state('retry')).state,'attention');
  });

  await check('a failed payment transaction rolls back acceptance or completion and replay remains recoverable', async () => {
    await assert.rejects(query(`begin; ${receiveSql('rolled_back')}; do $$ begin raise exception 'synthetic_failure'; end $$; commit;`), /synthetic_failure/);
    assert.equal(await query("select count(*) from editorlm_private.payment_events where event_id='rolled_back'"),'0');
    await receive('rollback_complete');
    const [item]=await claim();
    await assert.rejects(query(`begin; ${completeSql(item)}; do $$ begin raise exception 'synthetic_failure'; end $$; commit;`), /synthetic_failure/);
    assert.equal((await state('rollback_complete')).lease_token,item.lease_token);
    assert.equal(await query("select count(*) from editorlm_private.payment_event_results where event_id='rollback_complete'"),'0');
    const results=await Promise.all([complete(item),complete(item)]);
    assert.deepEqual(results[0],results[1]);
    assert.equal(await query("select count(*) from editorlm_private.payment_event_results where event_id='rollback_complete'"),'1');
  });

  await check('payment evidence is immutable and inbox processing cannot grant credit or paid status', async () => {
    for (const statement of [
      "update editorlm_private.payment_events set event_sha256=repeat('f',64)",
      'delete from editorlm_private.payment_events',
      "update editorlm_private.payment_event_results set outcome='attention',error_code='changed'",
      'delete from editorlm_private.payment_event_results',
      "update editorlm_private.payment_event_conflicts set resource_id='changed'",
      'delete from editorlm_private.payment_event_conflicts']) {
      await assert.rejects(query(statement), /payment_evidence_immutable/);
    }
    assert.equal(await financialState(),initialFinancialState);
  });
}
module.exports={testPaymentEvents};
