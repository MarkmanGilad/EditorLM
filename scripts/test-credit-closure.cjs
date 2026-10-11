const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');

// Local DB-owner inventory/provider fixtures only. No cloud resource is read,
// cancelled or deleted, and no browser assertion counts as resource evidence.
async function testCreditClosure({query,manage,role,check,id,q,json,checkout,event,settle,renewal}) {
  const op=n=>`bdb00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let sequence=1000;
  const as=(n,statement)=>role('authenticated',id(n),statement);
  const preview=n=>as(n,'select public.get_current_editorlm_credit_closure()').then(JSON.parse);
  const empty={controller_id:op(1),workspace_id:null,resources:[]};
  const inventory=(n,key=sequence++,manifest=empty)=>json(`select editorlm_private.record_credit_closure_inventory('${op(key)}','${id(n)}',${q(JSON.stringify(manifest))}::jsonb,repeat('a',64))`);
  const closureSql=(offer,key,change={})=>{
    const value={action_id:op(key),inventory_id:offer.inventory_id,manifest_sha256:offer.manifest_sha256,
      scope:'retain_documents',reason:'Owner closure fixture',units:offer.remaining_credit_units,
      notice:offer.notice_version,confirm:true,delete_documents:false,...change};
    return `select public.request_editorlm_credit_account_closure(${q(value.action_id)},${q(value.inventory_id)},${q(value.manifest_sha256)},
      ${q(value.scope)},${q(value.reason)},${q(value.units)},${q(value.notice)},${value.confirm},${value.delete_documents})`;
  };
  const close=(n,offer,key,change)=>as(n,closureSql(offer,key,change)).then(JSON.parse);
  const state=n=>query(`select status from public.editorlm_accounts where id='${id(n)}'`);
  const money=n=>json(`select jsonb_build_object('allowance',allowance_tokens::text,'used',used_tokens::text,'reserved',reserved_tokens::text)
    from public.embedding_entitlements where account_id='${id(n)}'`);
  const count=(table,n)=>query(`select count(*) from ${table} where account_id='${id(n)}'`);
  const prepared=async n=>{
    const offer=JSON.parse(await as(n,`select public.get_editorlm_purchase_offer('${id(104)}',1)`));
    return JSON.parse(await as(n,`select public.prepare_editorlm_purchase_intent('sandbox','${id(104)}',1,'${op(sequence++)}',
      'purchase-terms-v1','purchase-privacy-v1','${offer.offer_sha256}',${offer.policy_revision})`));
  };
  const worker=op(2),sub=n=>'settlement_subscription_'+n;
  const begin=async n=>{
    const name='closure_event_'+sequence++;
    await query(`select editorlm_private.receive_payment_event('sandbox','${name}',repeat('a',64),'subscription.updated','subscription','${sub(n)}',clock_timestamp())`);
    const leases=await json(`select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox','${worker}',100,300) e`);
    const lease=leases.find(e=>e.event_id===name);
    return json(`select editorlm_private.begin_subscription_read('sandbox','${sub(n)}','${name}','${worker}','${lease.lease_token}')`);
  };
  const end=async(ticket,n,when=null)=>{
    when=when||await query(`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
    const facts={customer_id:'settlement_customer_'+n,subscription_id:sub(n),state:'ended',cancel_at:null,ended_at:when};
    return json(`select editorlm_private.apply_subscription_read('${ticket.id}','${worker}',${q(JSON.stringify(facts))}::jsonb,repeat('a',64))`);
  };
  await query(`insert into auth.users values ${[19,20,21,22,23,24].map(n=>`('${id(n)}','closure-${n}@example.invalid',clock_timestamp())`).join(',')};
    update public.editorlm_accounts set status='active' where id in (${[19,20,21,22,23,24].map(n=>q(id(n))).join(',')})`);
  let offer19,request19,preRead,held19,offer21,offer22,offer24,resource19,resource21,resource24;
  const finalize=(n,key)=>json(`select editorlm_private.finalize_credit_account_closure('${id(n)}','${op(key)}')`);
  const resource=async(n,offer,key,results)=>({account:id(n),action:op(key),inventory:offer.inventory_id,
    controller:op(1),manifest:offer.manifest_sha256,results,
    observed:await query(`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`),evidence:'b'.repeat(64)});
  const record=r=>json(`select editorlm_private.record_credit_closure_resources(${q(r.account)},${q(r.action)},${q(r.inventory)},
    ${q(r.controller)},${q(r.manifest)},${q(JSON.stringify(r.results))}::jsonb,${q(r.observed)},${q(r.evidence)})`);

  await check('credit closure is fresh-only and neither callers nor website roles can forge its inventory or cancellation tasks',async()=>{
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-account-closure.sql'),'utf8')),/credit_closure_requires_fresh_installation/);
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const sql of ['select * from editorlm_private.credit_closure_inventories','select * from editorlm_private.closure_subscription_tasks',
        `select editorlm_private.record_credit_closure_inventory('${op(10)}','${id(19)}','{}',repeat('a',64))`,
        `select editorlm_private.closure_allows_subscription_end('${id(19)}','sandbox','sub',now(),now())`]) {
        await assert.rejects(role(caller,id(19),sql),/permission denied/);
      }
      if(caller!=='authenticated') await assert.rejects(role(caller,id(19),'select public.get_current_editorlm_credit_closure()'),/permission denied/);
    }
    await assert.rejects(preview(19),/closure_inventory_required/);
    const first=await inventory(19,10);assert.deepEqual(await inventory(19,10),first);
    await assert.rejects(inventory(20,10),/closure_inventory_conflict/);
    await assert.rejects(preview(20),/closure_inventory_required/);
    const disk='/subscriptions/'+op(3)+'/resourceGroups/test/providers/Microsoft.Compute/disks/documents';
    for(const manifest of [{...empty,extra:true},{...empty,resources:null},
      {...empty,resources:[{kind:'documents_disk',id:disk}]},
      {...empty,workspace_id:op(4),resources:[{kind:'vm',id:disk}]},
      {...empty,workspace_id:op(4),resources:[{kind:'documents_disk',id:disk},{kind:'documents_disk',id:disk.toUpperCase()}]}]) {
      await assert.rejects(inventory(19,sequence++,manifest),/closure_inventory_invalid/);
    }
    const valid={...empty,workspace_id:op(4),resources:[{kind:'workspace',id:op(4)},{kind:'documents_disk',id:disk}]};
    await inventory(19,11,valid);
    assert.deepEqual((await preview(19)).manifest,valid);
    await assert.rejects(query('delete from editorlm_private.credit_closure_inventories'),/purchase_evidence_immutable/);
    await assert.rejects(query('truncate editorlm_private.credit_closure_inventories cascade'),/purchase_evidence_immutable/);
  });
  await check('closure consent binds the owner exact balance inventory scope and document-deletion choice',async()=>{
    const initial=await checkout(19,106);await settle(initial,await event(initial));
    held19=op(20);
    const held=await json(`select editorlm_private.reserve_machine_credit_hour('${held19}','${id(19)}','${op(21)}','${op(22)}','${op(23)}',0,'paid-funding-machine')`);
    assert.ok(!held.error,JSON.stringify(held));
    request19=await prepared(19);preRead=await begin(19);
    offer19=await preview(19);assert.equal(offer19.remaining_credit_units,'1200000000');assert.equal(offer19.reserved_credit_units,'1000000');
    for(const change of [{confirm:false},{scope:'delete_documents'}, {delete_documents:true},{notice:'old'},
      {units:'1e2'},{units:'9223372036854775808'},{reason:''}]) {
      await assert.rejects(close(19,offer19,30,change),/closure_consent_invalid/);
    }
    await assert.rejects(close(19,offer19,30,{units:'1199999999'}),/closure_balance_changed/);
    await assert.rejects(close(20,offer19,30),/closure_inventory_changed/);
    const before=await money(19),result=await close(19,offer19,30);
    assert.equal(result.state,'closing');assert.equal(await state(19),'closing');
    for(const blocker of ['unsettled_work','subscription_cancellation_pending','resource_confirmation_pending']) assert.ok(result.blockers.includes(blocker));
    assert.deepEqual(await money(19),before);
    assert.equal(await query(`select state from editorlm_private.purchase_intents where id='${request19.id}'`),'cancelled');
    assert.equal(await count('editorlm_private.closure_subscription_tasks',19),'1');
    assert.deepEqual(await close(19,offer19,30),result);
    for(const change of [{reason:'Changed reason'},{scope:'delete_documents',delete_documents:true},{units:'0'}]) {
      await assert.rejects(close(19,offer19,30,change),/action_conflict/);
    }
    await assert.rejects(close(19,offer19,31),/action_conflict/);
    await assert.rejects(as(19,`select public.get_editorlm_purchase_offer('${id(104)}',1)`),/account_inactive|account_unavailable/);
    await assert.rejects(query(`select editorlm_private.reserve_machine_credit_hour('${op(24)}','${id(19)}','${op(21)}','${op(22)}','${op(23)}',1,'paid-funding-machine')`),/account_inactive/);
    assert.equal(await query(`select closed_at is null from public.editorlm_account_closures where account_id='${id(19)}'`),'t');
  });
  await check('early subscription end requires closure consent and a subsequent read while already funded work remains settleable',async()=>{
    await assert.rejects(end(preRead,19),/subscription_paid_coverage_conflict/);
    const ticket=await begin(19);
    const beforeConsent=await query(`select to_char((confirmed_at-interval '1 microsecond') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      from public.editorlm_account_closures where account_id='${id(19)}'`);
    await assert.rejects(end(ticket,19,beforeConsent),/subscription_paid_coverage_conflict/);
    const before=await money(19),result=await end(ticket,19);
    assert.equal(result.state,'ended');assert.deepEqual(await money(19),before);
    assert.equal(await count('editorlm_private.closure_subscription_tasks',19),'1');
    await query(`select editorlm_private.finish_machine_credit_hour('${id(19)}','${held19}',1800000000,false)`);
    const final=await money(19);assert.equal(final.used,'500000');assert.equal(final.reserved,'0');
    const status=await close(19,offer19,30);
    assert.equal(status.confirmed_credit_units,'1200000000');
    assert.ok(!status.blockers.includes('unsettled_work'));assert.ok(!status.blockers.includes('subscription_cancellation_pending'));
    assert.ok(status.blockers.includes('resource_confirmation_pending'));
    assert.equal(await state(19),'closing');
    assert.equal(await query(`select cancelled_tokens is null from public.editorlm_account_closures where account_id='${id(19)}'`),'t');
    await query(`select editorlm_private.assert_credit_funding('${id(19)}')`);
  });
  await check('a checkout payment arriving after closure records review evidence and queues cancellation without granting or reactivating',async()=>{
    const pending=await checkout(20);await inventory(20);
    const offer=await preview(20),closed=await close(20,offer,40);
    assert.ok(closed.blockers.includes('payment_reconciliation_pending'));
    assert.equal(await query(`select state from editorlm_private.purchase_intents where id='${pending.intent.id}'`),'checkout_ready');
    const result=await settle(pending,await event(pending));assert.equal(result.disposition,'account_review');
    assert.equal(await state(20),'closing');assert.equal((await money(20)).allowance,'0');
    assert.equal(await count('editorlm_private.closure_subscription_tasks',20),'1');
    assert.equal(await count('editorlm_private.paid_credit_allocations',20),'0');
    const status=await preview(20);assert.ok(status.blockers.includes('subscription_cancellation_pending'));
    assert.ok(status.blockers.includes('payment_reconciliation_pending'));
  });
  await check('closure atomically rolls back account intent outbox and consent on failure and concurrent actions choose one request',async()=>{
    for(const n of [21,22]) {const initial=await checkout(n);await settle(initial,await event(initial));await inventory(n);}
    await manage(`select public.admin_grant_editorlm_credits('${id(21)}','2',now()+interval '1 day','${op(70)}','Unrelated closure gift')`);
    await query(`begin;
      select editorlm_private.post_credit('${id(21)}','monthly_subscription_grant',3000000,'closure-future-fixture','Synthetic future source');
      insert into editorlm_private.paid_credit_allocations(id,account_id,grant_entry_id,environment,transaction_id,line_id,subscription_id,kind,
        credit_units,period_start,period_end,purchased_at,expires_at)
        select '${op(71)}','${id(21)}',id,'sandbox','closure_future_21','closure_line_21','${sub(21)}','subscription',3000000,
          now()+interval '1 month',now()+interval '2 months',now(),now()+interval '2 months'
          from public.credit_ledger where operation_key='closure-future-fixture';
      select editorlm_private.reserve_machine_credit_hour('${op(72)}','${id(21)}','${op(73)}','${op(74)}','${op(75)}',0,'paid-funding-machine'); commit;`);
    const intent=await prepared(21),offer=await preview(21),before=await money(21);offer21=offer;
    await query(`create function public.fail_closure_fixture() returns trigger language plpgsql as $$ begin
      if new.operation_key like 'credit-closure:%' then raise exception 'synthetic_closure_failure'; end if; return new; end $$;
      create trigger fail_closure_fixture before insert on public.editorlm_incidents for each row execute function public.fail_closure_fixture()`);
    try {await assert.rejects(close(21,offer,50),/synthetic_closure_failure/);} finally {
      await query('drop trigger fail_closure_fixture on public.editorlm_incidents;drop function public.fail_closure_fixture()');
    }
    assert.equal(await state(21),'active');assert.deepEqual(await money(21),before);
    for(const table of ['public.editorlm_account_closures','editorlm_private.credit_closure_details','editorlm_private.closure_subscription_tasks']) {
      assert.equal(await count(table,21),'0');
    }
    assert.equal(await query(`select state from editorlm_private.purchase_intents where id='${intent.id}'`),'prepared');
    assert.equal((await close(21,offer,50)).state,'closing');
    const second=await preview(22);offer22=second;
    const outcomes=await Promise.allSettled([close(22,second,51),close(22,second,52)]);
    assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
    assert.match(outcomes.find(x=>x.status==='rejected').reason.message,/action_conflict/);
    assert.equal(await count('editorlm_private.credit_closure_details',22),'1');
    offer22.action_key=outcomes[0].status==='fulfilled'?51:52;
    for(const table of ['credit_closure_details','closure_subscription_tasks']) {
      await assert.rejects(query(`delete from editorlm_private.${table}`),/purchase_evidence_immutable/);
      await assert.rejects(query(`truncate editorlm_private.${table} cascade`),/purchase_evidence_immutable/);
    }
  });
  await check('legal holds forbid document deletion and expired inventories or administrator identities cannot authorize closure',async()=>{
    await inventory(23);await inventory(24);
    const offer=await preview(23);
    await query(`insert into public.editorlm_legal_holds(account_id,reason,actor_id,review_at) values('${id(23)}','Synthetic legal hold','${id(24)}',now()+interval '1 day')`);
    await assert.rejects(close(23,offer,60,{scope:'delete_documents',delete_documents:true}),/closure_legal_hold/);
    assert.equal((await close(23,offer,60)).state,'closing');
    const admin=await preview(24);offer24=admin;
    await query(`insert into public.editorlm_admins(account_id) values('${id(24)}')`);
    try {await assert.rejects(close(24,admin,61),/administrator_closure_coordination_required/);} finally {
      await query(`delete from public.editorlm_admins where account_id='${id(24)}'`);
    }
    await query(`insert into editorlm_private.credit_closure_inventories
      select '${op(62)}','${id(24)}','null'::jsonb,manifest,manifest_sha256,evidence_sha256,now()-interval '20 minutes',now()-interval '10 minutes'
      from editorlm_private.credit_closure_inventories where id='${admin.inventory_id}'`);
    await assert.rejects(close(24,admin,61,{inventory_id:op(62)}),/closure_inventory_changed/);
    await query(`update auth.users set email_confirmed_at=null where id='${id(24)}'`);
    await assert.rejects(close(24,admin,61),/account_unverified/);
    await query(`update auth.users set email_confirmed_at=clock_timestamp() where id='${id(24)}'`);
    const closed=await close(24,admin,61,{scope:'delete_documents',delete_documents:true});
    assert.equal(closed.scope,'delete_documents');assert.deepEqual(closed.blockers,['resource_confirmation_pending']);
    assert.equal(await state(24),'closing');
  });
  await check('resource completion is private exact scoped and refuses unknown deleted documents stale bindings or unsettled work',async()=>{
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const sql of [`select editorlm_private.finalize_credit_account_closure('${id(19)}','${op(30)}')`,
        `select editorlm_private.record_credit_closure_resources('${id(19)}','${op(30)}','${op(11)}','${op(1)}',repeat('a',64),'[]',now(),repeat('a',64))`,
        'select * from editorlm_private.credit_closure_resources','select * from editorlm_private.credit_closure_results']) {
        await assert.rejects(role(caller,id(19),sql),/permission denied/);
      }
    }
    const outcomes=offer19.manifest.resources.map(r=>({...r,state:r.kind==='documents_disk'?'preserved':'deleted'}));
    resource19=await resource(19,offer19,30,outcomes);
    for(const changed of [{controller:op(999)},{inventory:op(999)},{manifest:'c'.repeat(64)}]) {
      await assert.rejects(record({...resource19,...changed}),/closure_inventory_changed/);
    }
    for(const results of [[],[outcomes[0],outcomes[0]],outcomes.map(r=>({...r,state:'deleted'})),
      outcomes.map(r=>({...r,extra:true})),[...outcomes,{kind:'vm',id:'foreign',state:'deleted'}]]) {
      await assert.rejects(record({...resource19,results}),/closure_resource_receipt_invalid/);
    }
    await assert.rejects(record({...resource19,observed:'2099-01-01T00:00:00Z'}),/closure_resource_receipt_invalid/);
    const bind=()=>query(`insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target)
      values('${op(4)}','${id(19)}','${op(1)}','${op(79)}','paid-funding-machine',64,'dedicated-test')`);
    await bind();await assert.rejects(record(resource19),/closure_inventory_changed/);
    await query(`delete from editorlm_private.machine_billing_bindings where account_id='${id(19)}'`);
    const accepted=await record(resource19);assert.deepEqual(await record(resource19),accepted);
    await assert.rejects(record({...resource19,evidence:'c'.repeat(64)}),/closure_resource_receipt_conflict/);
    await bind();assert.ok((await finalize(19,30)).blockers.includes('resource_confirmation_pending'));
    await query(`delete from editorlm_private.machine_billing_bindings where account_id='${id(19)}'`);
    resource21=await resource(21,offer21,50,[]);
    await assert.rejects(record(resource21),/closure_unsettled_work/);
    assert.ok((await finalize(21,50)).blockers.includes('unsettled_work'));
    await query(`select editorlm_private.finish_machine_credit_hour('${id(21)}','${op(72)}',1800000000,false)`);
    await record(resource21);
    assert.ok((await finalize(21,50)).blockers.includes('subscription_cancellation_pending'));
  });
  await check('final closure rechecks financial events holds and role changes before cancelling credit once in the original ledger',async()=>{
    assert.ok((await finalize(19,30)).blockers.includes('payment_reconciliation_pending'));
    await query(`select editorlm_private.complete_payment_event('sandbox','${preRead.event_id}','${preRead.worker_id}','${preRead.lease_token}','processed',null,null)`);
    await query(`select editorlm_private.receive_payment_event('sandbox','closure_adjustment_fixture',repeat('a',64),'adjustment.updated','adjustment','closure_adjustment',clock_timestamp())`);
    assert.ok((await finalize(19,30)).blockers.includes('adjustment_reconciliation_pending'));
    const adjustmentEvents=await json(`select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox','${worker}',100,300) e`);
    const adjustment=adjustmentEvents.find(e=>e.event_id==='closure_adjustment_fixture');
    await query(`select editorlm_private.complete_payment_event('sandbox','${adjustment.event_id}','${worker}','${adjustment.lease_token}','processed',null,null)`);
    await query(`insert into public.editorlm_incidents(operation_key,account_id,code) values('closure-review-fixture','${id(19)}','financial_review_fixture')`);
    assert.ok((await finalize(19,30)).blockers.includes('financial_review_pending'));
    await query(`update public.editorlm_incidents set resolved_at=clock_timestamp() where operation_key='closure-review-fixture'`);
    await query(`insert into public.editorlm_admins(account_id) values('${id(19)}')`);
    assert.ok((await finalize(19,30)).blockers.includes('administrator_coordination_required'));
    await query(`delete from public.editorlm_admins where account_id='${id(19)}'`);
    const before=await money(19),result=await finalize(19,30);
    assert.equal(result.state,'closed_auth_cleanup_pending');assert.equal(result.cancelled_credit_units,'1199500000');
    assert.equal(await state(19),'deleted');assert.equal((await money(19)).used,before.used);
    assert.equal((await money(19)).allowance,before.used);assert.equal((await money(19)).reserved,'0');
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='account-closure:${id(19)}'`),'1');
    assert.equal(await query(`select retention_until>=deleted_at+interval '7 years' from public.editorlm_accounts where id='${id(19)}'`),'t');
    assert.deepEqual(await finalize(19,30),result);assert.deepEqual(await close(19,offer19,30),result);
    await assert.rejects(finalize(19,999),/closure_action_invalid/);
    assert.equal(await query(`select count(*) from auth.users where id='${id(19)}'`),'1');
    assert.equal((await record(resource19)).recorded,true);
    await query(`select editorlm_private.assert_credit_funding('${id(19)}')`);
  });
  await check('final receipt failure rolls back closure and all mixed current future and free credit cancellations together',async()=>{
    await end(await begin(21),21);
    const before=await money(21);
    await query(`create function public.fail_closure_result_fixture() returns trigger language plpgsql as $$ begin raise exception 'synthetic_final_closure_failure'; end $$;
      create trigger fail_closure_result_fixture before insert on editorlm_private.credit_closure_results for each row execute function public.fail_closure_result_fixture()`);
    try {await assert.rejects(finalize(21,50),/synthetic_final_closure_failure/);} finally {
      await query('drop trigger fail_closure_result_fixture on editorlm_private.credit_closure_results;drop function public.fail_closure_result_fixture()');
    }
    assert.equal(await state(21),'closing');assert.deepEqual(await money(21),before);
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='account-closure:${id(21)}'`),'0');
    assert.equal(await query(`select cancelled_units from editorlm_private.paid_credit_allocations where id='${op(71)}'`),'0');
    const results=await Promise.all([finalize(21,50),finalize(21,50)]);assert.deepEqual(results[0],results[1]);
    assert.equal(results[0].cancelled_credit_units,'1204500000');
    assert.equal(await query(`select sum(tokens-used_tokens-reserved_tokens-cancelled_tokens) from public.editorlm_free_allocations where account_id='${id(21)}'`),'0');
    assert.equal(await query(`select sum(credit_units-used_units-reserved_units-cancelled_units) from editorlm_private.paid_credit_allocations where account_id='${id(21)}'`),'0');
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='account-closure:${id(21)}'`),'1');
    for(const table of ['credit_closure_resources','credit_closure_results']) {
      await assert.rejects(query(`delete from editorlm_private.${table}`),/purchase_evidence_immutable/);
      await assert.rejects(query(`truncate editorlm_private.${table} cascade`),/purchase_evidence_immutable/);
    }
  });
  await check('empty closure retains its receipt and legal hold barriers while Auth cleanup and retention remain separate',async()=>{
    resource24=await resource(24,offer24,61,[]);await record(resource24);
    await query(`insert into public.editorlm_legal_holds(account_id,reason,actor_id,review_at) values('${id(24)}','Late legal hold','${id(23)}',now()+interval '1 day')`);
    assert.ok((await finalize(24,61)).blockers.includes('legal_hold'));
    await query(`update public.editorlm_legal_holds set released_at=clock_timestamp() where account_id='${id(24)}'`);
    const result=await finalize(24,61);assert.equal(result.cancelled_credit_units,'0');
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='account-closure:${id(24)}'`),'0');
    assert.equal(await query(`select retention_until=deleted_at+interval '1 year' from public.editorlm_accounts where id='${id(24)}'`),'t');
    const cleanup=()=>manage(`select public.admin_record_editorlm_auth_cleanup('${id(24)}','${op(90)}','${id(24)}','Synthetic Auth cleanup')`);
    await assert.rejects(cleanup(),/auth_cleanup_pending/);
    await query(`delete from auth.users where id='${id(24)}'`);assert.equal(await cleanup(),'recorded');
    assert.equal((await finalize(24,61)).state,'closed');assert.equal((await record(resource24)).recorded,true);
    await assert.rejects(preview(24),/account_not_found/);
    const retention=await json(`select editorlm_private.account_retention_preview('${id(24)}')`);
    assert.equal(retention.eligible,false);assert.ok(retention.blockers.includes('credit_retention_executor_required'));
    // Exercise the same row trigger used by a late financial writer on an
    // originally free, closed identity; no provider payment is claimed here.
    await query(`update public.editorlm_accounts set ever_paid=true where id='${id(24)}'`);
    assert.equal(await query(`select retention_until>=deleted_at+interval '7 years' from public.editorlm_accounts where id='${id(24)}'`),'t');
    assert.equal(await state(24),'deleted');
  });
  await check('a paid renewal after final closure preserves zero credit Auth independence and seven-year financial retention',async()=>{
    await end(await begin(22),22);const proof=await resource(22,offer22,offer22.action_key,[]);await record(proof);
    const closed=await finalize(22,offer22.action_key);assert.equal(closed.state,'closed_auth_cleanup_pending');
    const before=await money(22),item=await renewal(22,1);
    await query(`delete from auth.users where id='${id(22)}'`);
    const paid=await settle(item,await event(item));assert.equal(paid.disposition,'account_review');
    assert.deepEqual(await settle(item,await event(item)),paid);
    assert.equal(await state(22),'deleted');assert.deepEqual(await money(22),before);
    assert.equal(await query(`select count(*) from public.editorlm_incidents where account_id='${id(22)}' and code='paid_account_closed' and resolved_at is null`),'1');
    const again=await finalize(22,offer22.action_key);
    assert.equal(again.closed_at,closed.closed_at);assert.equal(again.cancelled_credit_units,closed.cancelled_credit_units);
    assert.ok(Date.parse(again.retention_until)>=Date.parse(closed.retention_until));
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='account-closure:${id(22)}'`),'1');
  });
}
module.exports={testCreditClosure};
