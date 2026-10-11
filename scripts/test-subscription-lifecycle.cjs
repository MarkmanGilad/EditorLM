const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');

// Authoritative reads are synthetic DB-owner fixtures, never a provider call.
async function testSubscriptionLifecycle({query,manage,role,check,id,q,json,checkout,event,settle,renewal,window,amount}) {
  let sequence=50000;
  const worker=id(49999);
  const sub=n=>'settlement_subscription_'+n;
  const row=n=>json(`select to_jsonb(s) from editorlm_private.payment_subscriptions s where environment='sandbox' and subscription_id='${sub(n)}'`);
  const begin=async n=>{
    const name='lifecycle_event_'+sequence++;
    await query(`select editorlm_private.receive_payment_event('sandbox','${name}',repeat('a',64),'subscription.updated','subscription','${sub(n)}',clock_timestamp())`);
    const leases=await json(`select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox','${worker}',100,300) e`);
    const lease=leases.find(e=>e.event_id===name);
    return json(`select editorlm_private.begin_subscription_read('sandbox','${sub(n)}','${name}','${worker}','${lease.lease_token}')`);
  };
  const observation=(n,state='active',cancel_at=null,ended_at=null)=>({subscription_id:sub(n),customer_id:'settlement_customer_'+n,state,cancel_at,ended_at});
  const apply=(ticket,facts,hash='a')=>json(`select editorlm_private.apply_subscription_read('${ticket.id}','${worker}',${q(JSON.stringify(facts))}::jsonb,repeat('${hash}',64))`);
  const iso=v=>new Date(v).toISOString();

  await check('subscription lifecycle is fresh-only private and its read tickets cannot be forged by runtime roles',async()=>{
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-subscription-lifecycle.sql'),'utf8')),/subscription_lifecycle_requires_fresh_installation/);
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const statement of ['select * from editorlm_private.subscription_reads','select * from editorlm_private.subscription_results',
        `select editorlm_private.begin_subscription_read('sandbox','${sub(1)}','event','${worker}','${id(49998)}')`,
        `select editorlm_private.apply_subscription_read('${id(49998)}','${worker}','{}',repeat('a',64))`]) {
        await assert.rejects(role(caller,id(1),statement),/permission denied/);
      }
    }
  });
  await check('scheduled cancellation preserves paid rights and money with exact receipt recovery and stale read protection',async()=>{
    const before=await row(2),balance=await amount(2),first=await begin(2),older=await begin(2);
    const facts=observation(2,'active',iso(before.paid_until));
    const result=await apply(first,facts);
    assert.deepEqual(await apply(first,facts),result);
    assert.equal(await amount(2),balance);
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(2)}')`),'t');
    assert.equal((await row(2)).state,'active');
    await assert.rejects(apply(first,facts,'b'),/subscription_result_conflict/);
    await assert.rejects(apply(older,observation(2,'retrying')),/subscription_read_stale/);
    const cancelAgain=await begin(2);
    await apply(cancelAgain,observation(2));
    assert.equal((await row(2)).cancel_at,null);assert.equal(await amount(2),balance);
  });
  await check('renewal invalidates an in-flight provider read so it cannot cancel freshly paid coverage',async()=>{
    const ticket=await begin(1),before=await row(1),item=await renewal(1,1);
    await settle(item,await event(item));
    await assert.rejects(apply(ticket,observation(1,'active',iso(before.paid_until))),/subscription_read_stale/);
    const after=await row(1);
    assert.ok(Date.parse(after.paid_until)>Date.parse(before.paid_until));assert.equal(after.cancel_at,null);
  });
  await check('lifecycle rejects foreign identities premature final cancellation malformed facts and revoked event leases',async()=>{
    const ticket=await begin(2),before=await row(2);
    for(const facts of [{...observation(2),customer_id:'foreign_customer'},{...observation(2),extra:1},
      observation(2,'ended',null,new Date().toISOString()),observation(2,'active','2099-01-01T00:00:00Z'),
      observation(2,'ended',null,'2099-01-01T00:00:00Z'),observation(2,'ended')]) {
      await assert.rejects(apply(ticket,facts),/subscription_(owner_mismatch|observation_invalid|paid_coverage_conflict)/);
    }
    assert.deepEqual(await row(2),before);
    await query(`select editorlm_private.receive_payment_event('sandbox','${ticket.event_id}',repeat('b',64),'subscription.updated','subscription','${sub(2)}',clock_timestamp())`);
    await assert.rejects(apply(ticket,observation(2)),/payment_lease_lost/);
  });
  await check('final cancellation atomically expires only its sources and preserves held work plus unrelated gifts and plans',async()=>{
    const initial=await checkout(16,101,await window(-2));
    await settle(initial,await event(initial),{subscription_state:'retrying'});
    const topup=await checkout(16,103);
    await settle(topup,await event(topup));
    await manage(`select public.admin_put_editorlm_credit_plan('${id(203)}','${id(201)}','Independent trial fixture','trial','1','month',1,
      array[]::text[],true,true,0,'${id(sequence++)}','Independent access fixture')`);
    await manage(`select public.admin_assign_editorlm_plan('${id(16)}','${id(203)}',1,'${id(sequence++)}','Independent access fixture')`);
    await manage(`select public.admin_grant_editorlm_credits('${id(16)}','0.2',clock_timestamp()+interval '1 day','${id(sequence++)}','Independent funding')`);
    const operation=id(sequence++);
    const hold=await json(`select editorlm_private.reserve_machine_credit_hour('${operation}','${id(16)}','${id(48000)}','${id(48001)}','${id(48002)}',0,'paid-funding-machine')`);
    assert.ok(!hold.error,JSON.stringify(hold));
    await manage(`select public.admin_grant_editorlm_credits('${id(16)}','0.3',clock_timestamp()+interval '1 day','${id(sequence++)}','Unrelated gift')`);
    const ticket=await begin(16),before=await row(16),balance=await amount(16);
    const facts=observation(16,'ended',null,iso(before.paid_until));
    await query(`create function public.fail_lifecycle_fixture() returns trigger language plpgsql as $$ begin raise exception 'synthetic_lifecycle_failure'; end $$;
      create trigger fail_lifecycle_fixture before insert on editorlm_private.subscription_results for each row execute function public.fail_lifecycle_fixture()`);
    try {await assert.rejects(apply(ticket,facts),/synthetic_lifecycle_failure/);} finally {
      await query('drop trigger fail_lifecycle_fixture on editorlm_private.subscription_results;drop function public.fail_lifecycle_fixture()');
    }
    assert.deepEqual(await row(16),before);assert.equal(await amount(16),balance);
    assert.equal(await query(`select count(*) from public.editorlm_plan_assignments where account_id='${id(16)}' and revoked_at is not null`),'0');
    const result=await apply(ticket,facts);assert.equal(result.state,'ended');
    assert.deepEqual(await apply(ticket,facts),result);
    const paid=()=>json(`select jsonb_build_array(used_units,reserved_units,cancelled_units) from editorlm_private.paid_credit_allocations where account_id='${id(16)}' and kind='topup'`);
    assert.deepEqual(await paid(),[0,800000,249200001]);
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(16)}')`),'t');
    assert.equal(await query(`select editorlm_private.paid_funding_allowed('${id(16)}','machine','${operation}','${operation}')`),'f');
    await json(`select editorlm_private.finish_machine_credit_hour('${id(16)}','${operation}',2520000000,false)`);
    assert.deepEqual(await paid(),[500000,0,249500001]);
    const snapshot=await json(`select editorlm_private.free_credit_snapshot('${id(16)}')`);
    assert.equal(snapshot.available_tokens,300000);
    assert.equal(await query(`select count(*) from public.editorlm_plan_assignments where account_id='${id(16)}' and source='admin' and revoked_at is null`),'1');
    const revive=await begin(16);
    await assert.rejects(apply(revive,observation(16)),/subscription_terminal_conflict/);
    for(const table of ['subscription_reads','subscription_results']) {
      await assert.rejects(query(`delete from editorlm_private.${table}`),/purchase_evidence_immutable/);
      await assert.rejects(query(`truncate editorlm_private.${table} cascade`),/purchase_evidence_immutable/);
    }
  });
  await check('dunning preserves skills cloud provisioning and account status after paid expiry without granting credits',async()=>{
    const initial=await checkout(17,106,await window(-1));
    await settle(initial,await event(initial));
    const before=await row(17);
    assert.equal(await amount(17),'0');
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(17)}')`),'f');
    await apply(await begin(17),observation(17,'retrying'));
    assert.equal(await amount(17),'0');assert.equal((await row(17)).paid_until,before.paid_until);
    assert.equal(await query(`select count(*) from public.credit_ledger where account_id='${id(17)}'`),'0');
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(17)}')`),'t');
    assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(17)}','medical.il-disability')`),'t');
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${id(17)}','paid-funding-machine',64)`),'t');
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${id(17)}','paid-funding-machine',65)`),'f');
    const offer=await json(`select editorlm_private.machine_provisioning_offer('${id(17)}')`);
    assert.equal(offer.resource,'paid-funding-machine');assert.equal(offer.disk_gib,64);
    const shown=JSON.parse(await role('authenticated',id(17),'select public.get_current_editorlm_credit_billing()'));
    assert.equal(shown.plan.assignment.status,'retrying');assert.equal(shown.plan.assignment.kind,'personal');
    assert.equal(shown.plan_active,true);assert.equal(shown.plan.service_allowed,true);
    assert.equal(Date.parse(shown.plan.assignment.ends_at),Date.parse(before.paid_until));
    const operation=id(sequence++);
    const reserve=()=>json(`select editorlm_private.reserve_machine_credit_hour('${operation}','${id(17)}','${id(48100)}','${id(48101)}','${id(48102)}',0,'paid-funding-machine')`);
    assert.equal((await reserve()).error,'allowance_exhausted');
    const topup=await checkout(17,103);await settle(topup,await event(topup));
    assert.equal(await amount(17),'250000001');assert.ok(!(await reserve()).error);
    await json(`select editorlm_private.finish_machine_credit_hour('${id(17)}','${operation}',0,true)`);
    assert.equal(await amount(17),'250000001');
    await query(`update public.skill_entitlements set enabled=false where account_id='${id(17)}'`);
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(17)}')`),'f');
    assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(17)}','medical.il-disability')`),'f');
    await query(`update public.skill_entitlements set enabled=true where account_id='${id(17)}';
      update public.editorlm_accounts set status='suspended' where id='${id(17)}'`);
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(17)}')`),'f');
    await assert.rejects(query(`select editorlm_private.machine_provisioning_offer('${id(17)}')`),/account_inactive/);
    await query(`update public.editorlm_accounts set status='active' where id='${id(17)}'`);
  });
  await check('dunning recovery requires recorded payment for new credits and restores ordinary paid access without rewriting history',async()=>{
    await apply(await begin(17),observation(17));
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(17)}')`),'f');
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${id(17)}','paid-funding-machine',64)`),'f');
    assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(17)}','medical.il-disability')`),'f');
    assert.equal(await amount(17),'250000001');
    await apply(await begin(17),observation(17,'retrying'));
    const renewed=await renewal(17,1),receipt=await settle(renewed,await event(renewed));
    assert.equal(receipt.period.credit_units,1200000000);
    await apply(await begin(17),observation(17));
    assert.equal(await amount(17),'1450000001');
    assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(17)}','medical.il-disability')`),'t');
    assert.equal(await query(`select count(*) from public.editorlm_plan_assignments where account_id='${id(17)}'`),'2');
    assert.equal(await query(`select count(*) from editorlm_private.paid_period_receipts where account_id='${id(17)}'`),'1');
    const shown=JSON.parse(await role('authenticated',id(17),'select public.get_current_editorlm_credit_billing()'));
    assert.equal(shown.plan.assignment.status,'active');assert.equal(shown.plan_active,true);
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      await assert.rejects(role(caller,id(17),`select editorlm_private.assignment_retrying('${shown.plan.assignment.assignment_id}')`),/permission denied/);
    }
  });
  await check('an ended hint on a payment preserves prior access and money until revision-bound lifecycle confirmation',async()=>{
    const initial=await checkout(18,106,await window(-2));
    await settle(initial,await event(initial),{subscription_state:'retrying'});
    assert.equal(await amount(18),'0');
    assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(18)}','medical.il-disability')`),'t');
    const topup=await checkout(18,103);await settle(topup,await event(topup));
    await manage(`select public.admin_grant_editorlm_credits('${id(18)}','0.3',clock_timestamp()+interval '1 day','${id(sequence++)}','Independent gift')`);
    const earlier=await begin(18),before=await row(18);
    const payment=await renewal(18,1),paymentEvent=await event(payment);
    const review=await settle(payment,paymentEvent,{subscription_state:'ended'});
    assert.equal(review.disposition,'subscription_review');assert.equal(await amount(18),'250300001');
    const pending=await row(18);
    assert.equal(pending.state,'retrying');assert.ok(Date.parse(pending.paid_until)>Date.parse(before.paid_until));
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(18)}')`),'t');
    assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(18)}','medical.il-disability')`),'t');
    assert.equal(await query(`select count(*) from editorlm_private.paid_period_receipts where account_id='${id(18)}'`),'0');
    const alert=()=>query(`select resolved_at is null from public.editorlm_incidents where operation_key='subscription-refresh:sandbox:${sub(18)}'`);
    assert.equal(await alert(),'t');
    await assert.rejects(apply(earlier,observation(18,'ended',null,iso(pending.paid_until))),/subscription_read_stale/);
    const confirmed=await apply(await begin(18),observation(18,'ended',null,iso(pending.paid_until)));
    assert.equal(confirmed.state,'ended');assert.equal(await amount(18),'300000');assert.equal(await alert(),'f');
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(18)}')`),'f');
    const shown=JSON.parse(await role('authenticated',id(18),'select public.get_current_editorlm_credit_billing()'));
    assert.equal(shown.plan.assignment.status,'revoked');assert.equal(shown.plan_active,false);
    assert.deepEqual(await settle(payment,await event(payment),{subscription_state:'ended'}),review);
    assert.equal(await amount(18),'300000');
    assert.equal(await query(`select state from editorlm_private.payment_events where event_id='${paymentEvent.event_id}'`),'attention');
  });
  await check('a renewal of scheduled cancellation requires a fresh provider read before replacing the recorded cancellation date',async()=>{
    const before=await row(2);
    await apply(await begin(2),observation(2,'active',iso(before.paid_until)));
    const older=await begin(2),paid=await renewal(2,1);
    await settle(paid,await event(paid));
    const renewed=await row(2);
    assert.equal(renewed.cancel_at,before.paid_until);
    const alert=()=>query(`select resolved_at is null from public.editorlm_incidents where operation_key='subscription-refresh:sandbox:${sub(2)}'`);
    assert.equal(await alert(),'t');
    await assert.rejects(apply(older,observation(2,'active',iso(renewed.paid_until))),/subscription_read_stale/);
    await apply(await begin(2),observation(2,'active',iso(renewed.paid_until)));
    const refreshed=await row(2);
    assert.equal(refreshed.cancel_at,refreshed.paid_until);assert.equal(refreshed.state,'active');assert.equal(await alert(),'f');
    assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(2)}')`),'t');
  });
}
module.exports={testSubscriptionLifecycle};
