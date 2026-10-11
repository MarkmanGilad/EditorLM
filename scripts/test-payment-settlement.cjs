// Synthetic normalized verification only. The disposable database owner models
// a future trusted adapter; no signature/API verification or provider call.
const assert = require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');

async function testPaymentSettlement({query,manage,role,check}) {
  const id=n=>`bcf00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const q=v=>v===null?'null':"'"+String(v).replaceAll("'","''")+"'";
  let operation=2000,eventNumber=0;
  const worker=id(999);
  const as=(n,statement)=>role('authenticated',id(n),statement);
  const json=statement=>query(statement).then(JSON.parse);
  const amount=n=>query(`select allowance_tokens from public.embedding_entitlements where account_id='${id(n)}'`);
  const flag=n=>query(`select ever_paid from public.editorlm_accounts where id='${id(n)}'`);
  const window=async(months=0,cycle='month')=>json(`select jsonb_build_object(
    'start',to_char((date_trunc('month',clock_timestamp() at time zone 'UTC')+make_interval(months=>${months})),'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'end',to_char((date_trunc('month',clock_timestamp() at time zone 'UTC')+make_interval(months=>${months+(cycle==='year'?12:1)})),'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))`);
  const setup=async()=>{
    await query(`insert into auth.users values ${Array.from({length:18},(_,i)=>`('${id(i+1)}','settlement-${i+1}@example.invalid',clock_timestamp())`).join(',')};
      update public.editorlm_accounts set status='active' where id in (${Array.from({length:18},(_,i)=>q(id(i+1))).join(',')})`);
    await manage(`select public.admin_put_editorlm_track('${id(201)}','Settlement fixture',true,true,0,'${id(operation++)}','Synthetic track')`);
    for (const [n,credits] of [[200,'1200'],[202,'0'],[204,'1200']]) {
      await manage(`select public.admin_put_editorlm_credit_plan('${id(n)}','${id(201)}','Synthetic personal','personal','${credits}','month',1,
        array['medical.il-disability']::text[],true,true,0,'${id(operation++)}','Synthetic plan',
        '${n===204?'cloud':'customer'}','${n===204?'paid-funding-machine':''}',${n===204?64:0})`);
    }
    for (const [n,kind,cycle,credits,plan] of [[101,'base','month','1200',200],[102,'base','year','1200',200],
      [103,'topup','once','250.000001',null],[104,'service','once','0',null],[105,'base','month','0',202],[106,'base','month','1200',204]]) {
      const definition={environment:'sandbox',kind,name:'Synthetic settlement '+n,billing_cycle:cycle,amount_minor:'1000',credits,is_public:true,
        terms_version:'purchase-terms-v1',privacy_version:'purchase-privacy-v1',plan_id:plan?id(plan):null,plan_revision:plan?1:null,
        capability_id:null,machine_resource:null,storage_gib:null};
      await manage(`select public.admin_put_editorlm_sales_price('${id(n)}',0,${q(JSON.stringify(definition))}::jsonb,'${id(operation++)}','Synthetic price')`);
      const evidence={environment:'sandbox',product_id:'settlement_product_'+n,price_id:'settlement_price_'+n,product_active:true,price_active:true,
        currency:'USD',amount_minor:'1000',tax_mode:'included',billing_cycle:cycle,quantity_min:1,quantity_max:1,trial:false};
      await query(`select editorlm_private.confirm_sales_price('${id(n)}',1,${q(evidence.product_id)},${q(evidence.price_id)},${q(JSON.stringify(evidence))}::jsonb,repeat('a',64))`);
      await manage(`select public.admin_publish_editorlm_sales_price('${id(n)}',1,null,true,'${id(operation++)}','Synthetic publication')`);
    }
  };
  const checkout=async(n,price=101,period=null)=>{
    const quoted=JSON.parse(await as(n,`select public.get_editorlm_purchase_offer('${id(price)}',1)`));
    const intent=JSON.parse(await as(n,`select public.prepare_editorlm_purchase_intent('sandbox','${id(price)}',1,'${id(operation++)}',
      'purchase-terms-v1','purchase-privacy-v1','${quoted.offer_sha256}',${quoted.policy_revision})`));
    await query(`select editorlm_private.bind_payment_customer('${id(n)}','sandbox','settlement_customer_${n}',repeat('a',64))`);
    const attempt=id(operation++),transaction='settlement_transaction_'+operation++;
    await query(`select editorlm_private.begin_purchase_checkout('${intent.id}','${attempt}')`);
    await query(`select editorlm_private.finish_purchase_checkout('${intent.id}','${attempt}','${id(operation++)}','created','${transaction}',repeat('a',64))`);
    const offer=await json(`select offer from editorlm_private.purchase_intents where id='${intent.id}'`);
    const paidAt=await query(`select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
    const isBase=offer.kind==='base';
    period=period||(isBase?await window(0,offer.billing_cycle):null);
    return {n,intent,observation:{transaction_id:transaction,line_id:'line_'+transaction,invoice_id:'invoice_'+transaction,
      customer_id:'settlement_customer_'+n,product_id:offer.product_id,provider_price_id:offer.provider_price_id,
      amount_minor:offer.amount_minor,currency:'USD',tax_mode:'included',quantity:1,line_count:1,status:'paid',paid_at:paidAt,
      subscription_id:isBase?'settlement_subscription_'+n:offer.subscription_id,subscription_state:isBase?'active':null,
      paid_start:period?.start||null,paid_end:period?.end||null,anchor:period?.start||null}};
  };
  const event=async(item,seconds=300)=>{
    const name='settlement_event_'+(++eventNumber);
    await query(`select editorlm_private.receive_payment_event('sandbox','${name}',repeat('a',64),'transaction.completed','transaction',
      '${item.observation.transaction_id}',clock_timestamp())`);
    const rows=await json(`select coalesce(jsonb_agg(to_jsonb(e)),'[]'::jsonb) from editorlm_private.claim_payment_events('sandbox','${worker}',100,${seconds}) e`);
    return rows.find(r=>r.event_id===name);
  };
  const settleSql=(item,e,change={},hash='a')=>`select editorlm_private.settle_purchase_payment('sandbox','${e.event_id}','${e.lease_owner}',
    '${e.lease_token}','${item.intent.id}',${q(JSON.stringify({...item.observation,...change}))}::jsonb,repeat('${hash}',64),${item.renewal===true})`;
  const settle=(...args)=>json(settleSql(...args));
  const state=intent=>query(`select state from editorlm_private.purchase_intents where id='${intent.id}'`);
  const count=(table,n)=>query(`select count(*) from ${table} where account_id='${id(n)}'`);
  const renewal=async(n,month)=>{
    const original=await json(`select to_jsonb(p) from editorlm_private.settled_purchases p where account_id='${id(n)}' and kind='base' and charge_kind='initial'`);
    const span=await query(`select case offer->>'billing_cycle' when 'year' then 12 else 1 end from editorlm_private.purchase_intents where id='${original.intent_id}'`);
    const dates=await json(`select jsonb_build_object(
      'paid_start',to_char(editorlm_private.credit_month_boundary('${original.anchor}',${month}) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'paid_end',to_char(editorlm_private.credit_month_boundary('${original.anchor}',${month+Number(span)}) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))`);
    const transaction='settlement_renewal_'+operation++;
    return {n,renewal:true,intent:{id:original.intent_id},observation:{...original.facts,...dates,
      transaction_id:transaction,line_id:'line_'+transaction,invoice_id:'invoice_'+transaction}};
  };

  await check('payment settlement is fresh-only private and exposes no financial writer to any runtime role',async()=>{
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-payment-settlement.sql'),'utf8')),/payment_settlement_requires_fresh_installation/);
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const statement of ['select * from editorlm_private.settled_purchases','select * from editorlm_private.paid_period_receipts',
        `select editorlm_private.allocate_paid_purchase_period('${id(1)}')`,'select editorlm_private.allocate_due_paid_periods(10)',
        `select editorlm_private.settle_purchase_payment('sandbox','event','${worker}','${id(998)}','${id(1)}','{}',repeat('a',64))`,
        `select editorlm_private.settle_purchase_payment('sandbox','event','${worker}','${id(998)}','${id(1)}','{}',repeat('a',64),true)`]) {
        await assert.rejects(role(caller,id(1),statement),/permission denied/);
      }
    }
  });
  await setup();
  await query('update public.embedding_service_config set checkout_enabled=true');
  try {
    await check('verified normalized base payment atomically grants one monthly source plan and paid flag while preserving gifts',async()=>{
      await manage(`select public.admin_grant_editorlm_credits('${id(1)}','0.5',clock_timestamp()+interval '1 day','${id(operation++)}','Synthetic gift')`);
      const item=await checkout(1),e=await event(item);
      await query('update public.embedding_service_config set checkout_enabled=false');
      const results=await Promise.all([settle(item,e),settle(item,e)]);
      assert.deepEqual(results[0],results[1]); assert.equal(results[0].disposition,'settled');
      assert.equal(results[0].period.credit_units,1200000000);
      assert.equal(await amount(1),'1200500000');assert.equal(await flag(1),'t');
      assert.equal(await state(item.intent),'paid');assert.equal(await count('editorlm_private.paid_credit_allocations',1),'1');
      assert.equal(await count('public.editorlm_free_allocations',1),'1');
      assert.equal(await query(`select source from public.editorlm_plan_assignments where account_id='${id(1)}'`),'payment');
      assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(1)}')`),'t');
      assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(1)}','medical.il-disability')`),'t');
      await assert.rejects(settle(item,e,{amount_minor:'999'}),/payment_settlement_conflict/);
      const duplicate=await event(item);
      assert.deepEqual(await settle(item,duplicate,{},'b'),results[0]);
      assert.equal(await amount(1),'1200500000');
      await query('update public.embedding_service_config set checkout_enabled=true');
    });
    await check('payment facts reject wrong owner product money currency quantity line count dates and transaction before posting',async()=>{
      const item=await checkout(2),e=await event(item);
      for(const change of [{customer_id:'foreign_customer'},{product_id:'foreign_product'},{provider_price_id:'foreign_price'},
        {amount_minor:'1'},{currency:'EUR'},{quantity:2},{line_count:2},{status:'pending'},{transaction_id:'foreign_transaction'},
        {paid_at:'2026-10-01'},{paid_end:item.observation.paid_start},{subscription_state:null},{extra:'not allowed'}]) {
        await assert.rejects(settle(item,e,change),/payment_(observation_invalid|purchase_mismatch)/);
      }
      assert.equal(await amount(2),'0');assert.equal(await flag(2),'f');assert.equal(await state(item.intent),'checkout_ready');
      await settle(item,e);
      const otherEvent=await event(item);
      await assert.rejects(settle(item,otherEvent,{line_id:'different_line'}),/payment_facts_conflict/);
      assert.equal(await amount(2),'1200000000');
    });
    await check('topup payment uses its pinned base subscription and service payment marks paid without minting credits',async()=>{
      const topup=await checkout(1,103),e=await event(topup);
      const receipt=await settle(topup,e);
      assert.ok(receipt.grant_entry_id);assert.equal(await amount(1),'1450500001');
      const lot=await json(`select to_jsonb(p) from editorlm_private.paid_credit_allocations p where id='${receipt.allocation_id}'`);
      assert.equal(lot.kind,'topup');assert.equal(lot.expires_at,null);assert.equal(lot.subscription_id,'settlement_subscription_1');
      assert.deepEqual(await settle(topup,await event(topup)),receipt);assert.equal(await amount(1),'1450500001');
      const service=await checkout(3,104),se=await event(service),result=await settle(service,se);
      assert.equal(result.grant_entry_id,null);assert.equal(result.period,null);assert.equal(await amount(3),'0');assert.equal(await flag(3),'t');
      assert.equal(await count('public.editorlm_plan_assignments',3),'0');
    });
    await check('annual late payment allocates only its current month and expired monthly payment never starts a new month today',async()=>{
      const annual=await checkout(4,102,await window(-4,'year'));
      const result=await settle(annual,await event(annual));
      const current=await window();
      assert.equal(Date.parse(result.period.period_start),Date.parse(current.start));
      assert.equal(Date.parse(result.period.period_end),Date.parse(current.end));
      assert.equal(await amount(4),'1200000000');assert.equal(await count('editorlm_private.paid_period_receipts',4),'1');
      assert.deepEqual(await json(`select editorlm_private.allocate_paid_purchase_period('${result.purchase_id}')`),result.period);
      const expired=await checkout(5,101,await window(-2));
      const old=await settle(expired,await event(expired));
      assert.deepEqual(old.period,{allocated:false,reason:'outside_paid_window'});assert.equal(await amount(5),'0');assert.equal(await flag(5),'t');
      assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(5)}')`),'f');
      assert.deepEqual(await json('select editorlm_private.allocate_due_paid_periods(10)'),{allocated:0,failed_accounts:0});
    });
    await check('zero-credit paid period has one durable receipt and a future paid period is never allocated early',async()=>{
      const zero=await checkout(6,105),result=await settle(zero,await event(zero));
      assert.equal(result.period.credit_units,0);assert.equal(result.period.grant_entry_id,null);assert.equal(await amount(6),'0');
      assert.equal(await count('editorlm_private.paid_period_receipts',6),'1');assert.equal(await count('public.credit_ledger',6),'0');
      assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(6)}','medical.il-disability')`),'t');
      assert.deepEqual(await json(`select editorlm_private.allocate_paid_purchase_period('${result.purchase_id}')`),result.period);
      const future=await checkout(7,102,await window(1,'year'));
      assert.equal((await settle(future,await event(future))).period.reason,'outside_paid_window');
      assert.equal(await amount(7),'0');assert.equal(await count('editorlm_private.paid_period_receipts',7),'0');
    });
    await require('./test-credit-usage-warnings.cjs').testCreditUsageWarnings({query,manage,role,check,id});
    await check('ended subscription and closed account record payment for attention without granting or reviving access',async()=>{
      const ended=await checkout(8);
      const result=await settle(ended,await event(ended),{subscription_state:'ended'});
      assert.equal(result.disposition,'subscription_review');assert.equal(await amount(8),'0');assert.equal(await flag(8),'t');
      assert.equal(await count('public.editorlm_plan_assignments',8),'0');
      assert.equal(await query(`select state from editorlm_private.payment_subscriptions where account_id='${id(8)}'`),'ended');
      assert.deepEqual(await settle(ended,await event(ended)),result);assert.equal(await amount(8),'0');
      const closing=await checkout(9),e=await event(closing);
      await query(`update public.editorlm_accounts set status='closing' where id='${id(9)}'`);
      assert.equal((await settle(closing,e)).disposition,'account_review');assert.equal(await flag(9),'t');assert.equal(await amount(9),'0');
      assert.equal(await count('public.editorlm_plan_assignments',9),'0');
      assert.equal(await query(`select state from editorlm_private.payment_events where event_id='${e.event_id}'`),'attention');
    });
    await check('lost or conflicted event lease cannot grant and an expiry during ledger posting rolls back every effect',async()=>{
      const item=await checkout(10),e=await event(item);
      await query(`select editorlm_private.receive_payment_event('sandbox','${e.event_id}',repeat('b',64),'transaction.completed','transaction',
        '${item.observation.transaction_id}',clock_timestamp())`);
      await assert.rejects(settle(item,e),/payment_lease_lost/);assert.equal(await amount(10),'0');assert.equal(await flag(10),'f');
      const slow=await checkout(11),lease=await event(slow,1);
      await query(`create function public.slow_settlement_fixture() returns trigger language plpgsql as $$ begin
        if new.account_id='${id(11)}' then perform pg_sleep(2); end if; return new; end $$;
        create trigger slow_settlement_fixture before insert on public.credit_ledger for each row execute function public.slow_settlement_fixture()`);
      try {await assert.rejects(settle(slow,lease),/payment_lease_lost/);} finally {
        await query('drop trigger slow_settlement_fixture on public.credit_ledger;drop function public.slow_settlement_fixture()');
      }
      assert.equal(await amount(11),'0');assert.equal(await flag(11),'f');assert.equal(await state(slow.intent),'checkout_ready');
      assert.equal(await count('editorlm_private.settled_purchases',11),'0');assert.equal(await count('public.editorlm_plan_assignments',11),'0');
      await settle(slow,await event(slow));assert.equal(await amount(11),'1200000000');
    });
    await check('late receipt failure rolls back the payment plan ledger allocation paid flag and event completion together',async()=>{
      const item=await checkout(12),e=await event(item);
      await query(`create function public.fail_settlement_fixture() returns trigger language plpgsql as $$ begin raise exception 'synthetic_settlement_receipt_failure'; end $$;
        create trigger fail_settlement_fixture before insert on editorlm_private.payment_settlement_receipts for each row execute function public.fail_settlement_fixture()`);
      try {await assert.rejects(settle(item,e),/synthetic_settlement_receipt_failure/);} finally {
        await query('drop trigger fail_settlement_fixture on editorlm_private.payment_settlement_receipts;drop function public.fail_settlement_fixture()');
      }
      assert.equal(await amount(12),'0');assert.equal(await flag(12),'f');assert.equal(await state(item.intent),'checkout_ready');
      assert.equal(await query(`select state from editorlm_private.payment_events where event_id='${e.event_id}'`),'processing');
      assert.equal(await count('public.editorlm_plan_assignments',12),'0');
      await settle(item,e);assert.equal(await amount(12),'1200000000');
    });
    await check('paid start after transaction start synchronizes professional rights using the current clock',async()=>{
      const timed=await json(`select jsonb_build_object('start',to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'end',to_char(editorlm_private.credit_month_boundary(t,1) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
        from (select clock_timestamp()+interval '8 seconds' t) times`);
      const item=await checkout(13,101,timed),result=await settle(item,await event(item));
      assert.equal(result.period.reason,'outside_paid_window');assert.equal(await amount(13),'0');
      const scheduled=await json(`begin; do $$ begin if transaction_timestamp()>='${timed.start}'::timestamptz then raise exception 'synthetic_start_missed'; end if; end $$;
        select pg_sleep(greatest(0,extract(epoch from '${timed.start}'::timestamptz-clock_timestamp()))+0.2);
        select editorlm_private.allocate_due_paid_periods(10);commit`);
      assert.deepEqual(scheduled,{allocated:1,failed_accounts:0});
      assert.equal(await amount(13),'1200000000');
      assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(13)}','medical.il-disability')`),'t');
      assert.deepEqual(await json('select editorlm_private.allocate_due_paid_periods(10)'),{allocated:0,failed_accounts:0});
    });
    await check('payment received after suspension records owned credits without lifting the suspension',async()=>{
      const item=await checkout(14),e=await event(item);
      await query(`update public.editorlm_accounts set status='suspended' where id='${id(14)}'`);
      const result=await settle(item,e);
      assert.equal(result.disposition,'settled');assert.equal(await amount(14),'1200000000');assert.equal(await flag(14),'t');
      assert.equal(await query(`select status from public.editorlm_accounts where id='${id(14)}'`),'suspended');
      assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(14)}')`),'f');
    });
    await check('paid renewal reuses pinned terms and grants once with checkout closed despite concurrent duplicate events',async()=>{
      const item=await renewal(5,2),first=await event(item),second=await event(item);
      await query('update public.embedding_service_config set checkout_enabled=false');
      const results=await Promise.all([settle(item,first),settle(item,second)]);
      assert.deepEqual(results[0],results[1]);assert.equal(results[0].disposition,'settled');
      assert.equal(await amount(5),'1200000000');assert.equal(await count('editorlm_private.paid_period_receipts',5),'1');
      assert.equal(await count('editorlm_private.settled_purchases',5),'2');
      assert.equal(await query(`select editorlm_private.managed_access_allowed('${id(5)}')`),'t');
      assert.equal(await query(`select editorlm_private.plan_capability_allowed('${id(5)}','medical.il-disability')`),'t');
      assert.equal(await query(`select count(*) from editorlm_private.purchase_intents where account_id='${id(5)}'`),'1');
      await assert.rejects(settle({...item,renewal:false},first),/payment_settlement_conflict/);
      assert.deepEqual(await settle(item,first),results[0]);
      await query('update public.embedding_service_config set checkout_enabled=true');
    });
    await check('out of order old renewal does not backfill credits or reduce paid coverage and future overlap is rejected',async()=>{
      const until=await query(`select paid_until from editorlm_private.payment_subscriptions where account_id='${id(5)}'`);
      const late=await renewal(5,1),result=await settle(late,await event(late));
      assert.equal(result.period.reason,'outside_paid_window');assert.equal(await amount(5),'1200000000');
      assert.equal(await query(`select paid_until from editorlm_private.payment_subscriptions where account_id='${id(5)}'`),until);
      const future=await renewal(5,3),first=await settle(future,await event(future));
      assert.equal(first.period.reason,'outside_paid_window');assert.equal(await amount(5),'1200000000');
      const conflict=await renewal(5,3),e=await event(conflict);
      await assert.rejects(settle(conflict,e),/payment_period_conflict/);
      assert.equal(await query(`select state from editorlm_private.payment_events where event_id='${e.event_id}'`),'processing');
      assert.equal(await count('editorlm_private.settled_purchases',5),'4');
      assert.equal(await count('public.editorlm_plan_assignments',5),'4');
    });
    await check('renewal rejects replaced subscription anchor price owner and initial transaction without granting',async()=>{
      const item=await renewal(5,4),e=await event(item);
      for(const change of [{subscription_id:'foreign_subscription'},{anchor:item.observation.paid_start},
        {customer_id:'foreign_customer'},{provider_price_id:'foreign_price'},{amount_minor:'2000'},
        {paid_start:item.observation.anchor},{paid_end:item.observation.paid_start}]) {
        await assert.rejects(settle(item,e,change),/payment_(renewal_mismatch|purchase_mismatch|observation_invalid)/);
      }
      await assert.rejects(settle({...item,renewal:false},e),/payment_purchase_mismatch/);
      assert.equal(await count('editorlm_private.settled_purchases',5),'4');assert.equal(await amount(5),'1200000000');
      const unpaid=await json(`select to_jsonb(i) from editorlm_private.purchase_intents i where account_id='${id(10)}'`);
      await assert.rejects(settle({...item,intent:{id:unpaid.id}},e,{customer_id:'settlement_customer_10'}),/payment_renewal_mismatch/);
    });
    await check('annual renewal grants only its current month and a late receipt failure rolls back the entire renewal',async()=>{
      const initial=await checkout(15,102,await window(-16,'year'));
      await settle(initial,await event(initial));assert.equal(await amount(15),'0');
      const item=await renewal(15,12),e=await event(item);
      await query(`create function public.fail_renewal_fixture() returns trigger language plpgsql as $$ begin raise exception 'synthetic_renewal_failure'; end $$;
        create trigger fail_renewal_fixture before insert on editorlm_private.payment_settlement_receipts for each row execute function public.fail_renewal_fixture()`);
      try {await assert.rejects(settle(item,e),/synthetic_renewal_failure/);} finally {
        await query('drop trigger fail_renewal_fixture on editorlm_private.payment_settlement_receipts;drop function public.fail_renewal_fixture()');
      }
      assert.equal(await count('editorlm_private.settled_purchases',15),'1');assert.equal(await amount(15),'0');
      assert.equal(await count('public.editorlm_plan_assignments',15),'1');
      assert.equal(await count('editorlm_private.paid_period_receipts',15),'0');
      assert.equal(await query(`select state from editorlm_private.payment_events where event_id='${e.event_id}'`),'processing');
      const result=await settle(item,e),current=await window();
      assert.equal(result.period.credit_units,1200000000);assert.equal(await amount(15),'1200000000');
      assert.equal(Date.parse(result.period.period_start),Date.parse(current.start));
      assert.equal(Date.parse(result.period.period_end),Date.parse(current.end));
      const misaligned=await renewal(15,25);
      await assert.rejects(settle(misaligned,await event(misaligned)),/payment_observation_invalid/);
      assert.deepEqual(await json('select editorlm_private.allocate_due_paid_periods(100)'),{allocated:0,failed_accounts:0});
    });
    await check('renewal records ended and closing subscriptions for review without reviving or allocating',async()=>{
      for(const [n,disposition] of [[8,'subscription_review'],[9,'account_review']]) {
        const item=await renewal(n,1),result=await settle(item,await event(item),{subscription_state:'active'});
        assert.equal(result.disposition,disposition);assert.equal(await amount(n),'0');
        assert.equal(await count('public.editorlm_plan_assignments',n),'0');
        assert.deepEqual(await settle(item,await event(item),{subscription_state:'active'}),result);
      }
      assert.equal(await query(`select state from editorlm_private.payment_subscriptions where account_id='${id(8)}'`),'ended');
      assert.equal(await query(`select status from public.editorlm_accounts where id='${id(9)}'`),'closing');
    });
    await require('./test-subscription-lifecycle.cjs').testSubscriptionLifecycle({query,manage,role,check,id,q,json,checkout,
      event,settle,renewal,window,amount});
    await require('./test-credit-closure.cjs').testCreditClosure({query,manage,role,check,id,q,json,checkout,event,settle,renewal});
    await check('settlement evidence and zero-period receipts are immutable and private',async()=>{
      for(const table of ['settled_purchases','paid_period_receipts','payment_settlement_receipts']) {
        await assert.rejects(query(`delete from editorlm_private.${table}`),/purchase_evidence_immutable/);
        await assert.rejects(query(`truncate editorlm_private.${table} cascade`),/purchase_evidence_immutable/);
      }
      await assert.rejects(query(`update editorlm_private.settled_purchases set evidence_sha256=repeat('f',64)`),/purchase_evidence_immutable/);
      await assert.rejects(query(`update editorlm_private.paid_period_receipts set credit_units=0`),/purchase_evidence_immutable/);
      await assert.rejects(query('select editorlm_private.allocate_due_paid_periods(0)'),/paid_period_limit_invalid/);
    });
  } finally {await query('update public.embedding_service_config set checkout_enabled=false');}
}
module.exports={testPaymentSettlement};
