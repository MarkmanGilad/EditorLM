// Local-only normalized provider/subscription evidence is inserted by the test
// DB owner. It neither asserts Paddle API behavior nor authorizes live checkout.
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
async function testPurchaseDeployment({query,role,check}) {
  const subject='bd000000-0000-4000-8000-000000000001';
  const bind=(environment='sandbox',project='abcdefghijklmnopqrst',origin='https://test-account.editorlm.com')=>
    `select editorlm_private.bind_payment_deployment('${environment}','${project}','${origin}')`;
  await check('payment deployment is explicit private and cannot be bound after checkout or provider evidence exists',async()=>{
    await assert.rejects(query("select editorlm_private.require_payment_environment('sandbox')"),/purchase_deployment_unconfigured/);
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      await assert.rejects(role(caller,subject,bind(),'aal2'),/permission denied/);
      await assert.rejects(role(caller,subject,'select * from editorlm_private.payment_deployment','aal2'),/permission denied/);
    }
    for(const args of [['other'],['sandbox','kggaqypblwbpttlovtns'],['sandbox','abcdefghijklmnopqrst','https://app.editorlm.com'],
      ['sandbox','abcdefghijklmnopqrst','https://test-cloud.editorlm.com'],['sandbox','abcdefghijklmnopqrst','https://one.test-workspaces.editorlm.com'],
      ['sandbox','abcdefghijklmnopqrst','https://test-account.editorlm.com/other'],['sandbox','abcdefghijklmnopqrst','https://outside.invalid']]) {
      await assert.rejects(query(bind(...args)),/purchase_deployment_invalid/);
    }
    await assert.rejects(query(`begin;update public.embedding_service_config set checkout_enabled=true;${bind()};commit`),/purchase_deployment_not_empty/);
    await assert.rejects(query(`begin;select editorlm_private.receive_payment_event('sandbox','binding_fixture',repeat('a',64),'transaction.completed',
      'transaction','synthetic_binding_transaction',clock_timestamp());${bind()};commit`),/purchase_deployment_not_empty/);
    assert.equal(await query('select count(*) from editorlm_private.payment_events'),'0');
  });
  await check('fresh Sandbox or Live binding is immutable and a matching installation retry keeps the original target',async()=>{
    // Both environments may be selected initially, never switched in place.
    await query(`begin;${bind('live')};select editorlm_private.require_payment_environment('live');rollback`);
    assert.equal(await query('select count(*) from editorlm_private.payment_deployment'),'0');
    const expected={environment:'sandbox',project_ref:'abcdefghijklmnopqrst',account_origin:'https://test-account.editorlm.com'};
    assert.deepEqual(JSON.parse(await query(bind())),expected);
    assert.deepEqual(JSON.parse(await query(bind())),expected);
    for(const args of [['live'],['sandbox','abcdefghijklmnopqrsu'],['sandbox','abcdefghijklmnopqrst','https://other-account.editorlm.com']]) {
      await assert.rejects(query(bind(...args)),/purchase_deployment_conflict/);
    }
    await assert.rejects(query("select editorlm_private.require_payment_environment('live')"),/purchase_environment_mismatch/);
    for(const command of ["update editorlm_private.payment_deployment set environment='live'",'delete from editorlm_private.payment_deployment',
      'truncate editorlm_private.payment_deployment']) await assert.rejects(query(command),/purchase_evidence_immutable/);
  });
}
async function testPurchaseIntents({query,manage,role,check}) {
  const id=n=>`bce00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const q=value=>value===null?'null':"'"+String(value).replaceAll("'","''")+"'";
  const admin='bd000000-0000-4000-8000-000000000001';
  let operation=1000,policyRevision=0;
  const as=(account,statement)=>role('authenticated',id(account),statement);
  const policy=(seconds=600,terms='purchase-terms-v1')=>manage(`select public.admin_put_editorlm_purchase_policy('sandbox',${policyRevision++},${seconds},
    ${q(terms)},'purchase-privacy-v1','${id(operation++)}','Synthetic purchase policy')`).then(JSON.parse);
  const prepareSql=(price,action,env='sandbox',terms='purchase-terms-v1',revision=1)=>`with quoted as materialized (
    select public.get_editorlm_purchase_offer('${id(price)}',${revision}) as value)
    select public.prepare_editorlm_purchase_intent(${q(env)},'${id(price)}',${revision},'${id(action)}',${q(terms)},'purchase-privacy-v1',
      value->>'offer_sha256',(value->>'policy_revision')::integer) from quoted`;
  const prepare=(account,price,action=operation++,env,terms,revision)=>as(account,prepareSql(price,action,env,terms,revision)).then(JSON.parse);
  const get=(account,intent)=>as(account,`select public.get_editorlm_purchase_intent('${intent}')`).then(JSON.parse);
  const cancel=(account,intent)=>as(account,`select public.cancel_editorlm_purchase_intent('${intent}')`).then(JSON.parse);
  const bind=(account,env='sandbox',customer='synthetic_customer_'+account,hash='a')=>query(`select editorlm_private.bind_payment_customer(
    '${id(account)}',${q(env)},${q(customer)},repeat('${hash}',64))`).then(JSON.parse);
  const beginSql=(intent,attempt)=>`select editorlm_private.begin_purchase_checkout('${intent}','${id(attempt)}')`;
  const begin=(intent,attempt)=>query(beginSql(intent,attempt)).then(JSON.parse);
  const finish=(intent,attempt,receipt,outcome,transaction=null,hash='a')=>query(`select editorlm_private.finish_purchase_checkout(
    '${intent}','${id(attempt)}','${id(receipt)}',${q(outcome)},${q(transaction)},repeat('${hash}',64))`).then(JSON.parse);
  const definition=(kind,change={})=>({environment:'sandbox',kind,name:'Synthetic '+kind,billing_cycle:kind==='base'?'month':kind==='capability'?'month':'once',
    amount_minor:'1000',credits:kind==='base'?'1200':kind==='topup'?'1000':'0',is_public:true,terms_version:'purchase-terms-v1',privacy_version:'purchase-privacy-v1',
    plan_id:kind==='base'?id(51):null,plan_revision:kind==='base'?1:null,capability_id:kind==='capability'?'medical.il-disability':null,machine_resource:null,storage_gib:null,...change});
  const sales=async(n,kind,change={},revision=1,previous=null)=>{
    const value=definition(kind,change);
    await manage(`select public.admin_put_editorlm_sales_price('${id(n)}',${revision-1},${q(JSON.stringify(value))}::jsonb,'${id(operation++)}','Synthetic purchase price')`);
    const observation={environment:value.environment,product_id:'purchase_product_'+n,price_id:'purchase_price_'+n+'_'+revision,
      product_active:true,price_active:true,currency:'USD',amount_minor:value.amount_minor,tax_mode:'included',billing_cycle:value.billing_cycle,quantity_min:1,quantity_max:1,trial:false};
    await query(`select editorlm_private.confirm_sales_price('${id(n)}',${revision},${q(observation.product_id)},${q(observation.price_id)},${q(JSON.stringify(observation))}::jsonb,repeat('a',64))`);
    await manage(`select public.admin_publish_editorlm_sales_price('${id(n)}',${revision},${previous===null?'null':previous},true,'${id(operation++)}','Synthetic purchase publication')`);
  };
  const permission=(account,expiry="clock_timestamp()+interval '1 hour'")=>manage(`select public.admin_set_editorlm_private_sales_offer(
    '${id(account)}','${id(104)}',1,${expiry},'${id(operation++)}','Synthetic private offer')`);
  let mainIntent,expiryIntent;

  await check('purchase schema starts closed with no policy and runtime roles cannot forge customer subscription or checkout evidence',async()=>{
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-purchases.sql'),'utf8')),/purchases_require_fresh_installation/);
    assert.equal(await query('select count(*) from editorlm_private.purchase_policies'),'0');
    assert.equal(await query('select checkout_enabled from public.embedding_service_config'),'f');
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const statement of ['select * from editorlm_private.payment_customers','select * from editorlm_private.payment_subscriptions',
        'select * from editorlm_private.purchase_intents',`select editorlm_private.begin_purchase_checkout('${id(1)}','${id(2)}')`]) {
        await assert.rejects(role(caller,admin,statement,'aal2'),/permission denied/);
      }
    }
  });
  await query(`insert into auth.users values ${Array.from({length:12},(_,i)=>`('${id(i+1)}','purchase-${i+1}@example.invalid',clock_timestamp())`).join(',')};
    update public.editorlm_accounts set status='active' where id in (${Array.from({length:12},(_,i)=>q(id(i+1))).join(',')})`);
  await manage(`select public.admin_put_editorlm_track('${id(50)}','Purchase test',true,true,0,'${id(operation++)}','Synthetic purchase track')`);
  await manage(`select public.admin_put_editorlm_credit_plan('${id(51)}','${id(50)}','Purchase base','personal','1200','month',1,array[]::text[],true,true,0,
    '${id(operation++)}','Synthetic purchase plan','customer','',0)`);
  for(const [n,kind,extra] of [[101,'base',{}],[102,'topup',{}],[103,'service',{}],[104,'service',{is_public:false}],[105,'capability',{}]]) await sales(n,kind,extra);
  const financial=()=>query(`select jsonb_build_object('ledger',(select count(*) from public.credit_ledger),
    'paid',(select count(*) from editorlm_private.paid_credit_allocations),'entitlements',(select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e),
    'ever_paid',(select jsonb_agg(jsonb_build_array(id,ever_paid) order by id) from public.editorlm_accounts))`);
  let before=await financial();
  // Top-up admission now needs actual settled paid rights. Exercise the real
  // normalized settlement path rather than treating subscription metadata as
  // a payment. Preserve the no-financial-write assertion between fixtures.
  const settleBase=async(account,subscription)=>{
    assert.equal(await financial(),before);
    const intent=await prepare(account,101),attempt=operation++,transaction='purchase_paid_fixture_'+operation++;
    await bind(account);await begin(intent.id,attempt);await finish(intent.id,attempt,operation++,'created',transaction);
    const offer=JSON.parse(await query(`select offer from editorlm_private.purchase_intents where id='${intent.id}'`));
    const dates=JSON.parse(await query(`select jsonb_build_object(
      'paid_at',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'start',to_char(date_trunc('month',clock_timestamp() at time zone 'UTC'),'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'end',to_char(date_trunc('month',clock_timestamp() at time zone 'UTC')+interval '1 month','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))`));
    const observation={transaction_id:transaction,line_id:'line_'+transaction,invoice_id:'invoice_'+transaction,
      customer_id:'synthetic_customer_'+account,product_id:offer.product_id,provider_price_id:offer.provider_price_id,
      amount_minor:offer.amount_minor,currency:'USD',tax_mode:'included',quantity:1,line_count:1,status:'paid',paid_at:dates.paid_at,
      subscription_id:subscription,subscription_state:'active',paid_start:dates.start,paid_end:dates.end,anchor:dates.start};
    const event='purchase_paid_event_'+operation++,worker=id(operation++);
    await query(`select editorlm_private.receive_payment_event('sandbox',${q(event)},repeat('a',64),'transaction.completed','transaction',${q(transaction)},clock_timestamp())`);
    const jobs=JSON.parse(await query(`select jsonb_agg(to_jsonb(e)) from editorlm_private.claim_payment_events('sandbox','${worker}',100,300) e`));
    const job=jobs.find(item=>item.event_id===event);assert.ok(job);
    const saved=JSON.parse(await query(`select editorlm_private.settle_purchase_payment('sandbox',${q(event)},'${worker}',
      '${job.lease_token}','${intent.id}',${q(JSON.stringify(observation))}::jsonb,repeat('a',64),false)`));
    assert.equal(saved.disposition,'settled');assert.equal(saved.period.credit_units,1200000000);
    const after=await financial();
    assert.equal(JSON.parse(after).ledger,JSON.parse(before).ledger+1);
    assert.equal(JSON.parse(after).paid,JSON.parse(before).paid+1);
    before=after;
  };
  const quote=(account,price)=>as(account,`select public.get_editorlm_purchase_offer('${id(price)}',1)`).then(JSON.parse);
  const acceptQuote=(account,offer,action=operation++)=>as(account,`select public.prepare_editorlm_purchase_intent(
    '${offer.environment}','${offer.price_id}',${offer.price_revision},'${id(action)}',${q(offer.offer.terms_version)},${q(offer.offer.privacy_version)},
    '${offer.offer_sha256}',${offer.policy_revision})`).then(JSON.parse);

  await check('purchase policy is explicitly configured by MFA admin and cannot silently enable checkout',async()=>{
    const statement=`select public.admin_put_editorlm_purchase_policy('sandbox',0,600,'purchase-terms-v1','purchase-privacy-v1','${id(900)}','Synthetic policy')`;
    await assert.rejects(role('authenticated',admin,statement),/admin_mfa_required/);
    await assert.rejects(role('authenticated',id(1),statement,'aal2'),/admin_required/);
    const first=await manage(statement);
    assert.equal(await manage(statement),first);
    policyRevision=1;
    await assert.rejects(manage(statement.replace(',600,',',601,')),/action_conflict/);
    await assert.rejects(manage(statement.replace(id(900),id(901))),/purchase_policy_conflict/);
    assert.equal(await query('select checkout_enabled from public.embedding_service_config'),'f');
    const context=JSON.parse(await as(1,'select public.get_editorlm_purchase_context()'));
    assert.deepEqual(context,{deployment:{environment:'sandbox',project_ref:'abcdefghijklmnopqrst',account_origin:'https://test-account.editorlm.com'},
      checkout_enabled:false,policy:{revision:1,quote_seconds:600,terms_version:'purchase-terms-v1',privacy_version:'purchase-privacy-v1'}});
    await assert.rejects(prepare(1,101),/purchase_checkout_closed/);
  });
  // Test-owner change inside this disposable database only. The real admin
  // configuration RPC still refuses paid_checkout_not_implemented.
  await query('update public.embedding_service_config set checkout_enabled=true where singleton');
  try {
    await check('owner catalog exposes only published permitted versions and quote contains no provider identity',async()=>{
      const rows=JSON.parse(await as(1,'select public.list_editorlm_purchase_offers()'));
      assert.deepEqual(rows.map(r=>r.price_id),[id(101),id(102),id(103)]);
      const page=JSON.parse(await as(1,`select public.list_editorlm_purchase_offers('${id(102)}')`));
      assert.deepEqual(page.map(r=>r.price_id),[id(103)]);
      const offered=await quote(1,103);
      assert.match(offered.offer_sha256,/^[a-f0-9]{64}$/);
      assert.equal(offered.offer.provider_price_id,undefined);assert.equal(offered.offer.subscription_id,undefined);
      await assert.rejects(role('anon',id(1),'select public.list_editorlm_purchase_offers()'),/permission denied/);
    });
    await check('acceptance pins displayed hash and policy and exact action recovery remains readable after checkout closes',async()=>{
      const offered=await quote(5,103),action=operation++;
      await assert.rejects(acceptQuote(5,{...offered,offer_sha256:'b'.repeat(64)},action),/purchase_terms_changed/);
      await policy(601);
      await assert.rejects(acceptQuote(5,offered,action),/purchase_terms_changed/);
      const current=await quote(5,103),accepted=await acceptQuote(5,current,action);
      await policy(600);
      await query('update public.embedding_service_config set checkout_enabled=false');
      assert.deepEqual(await acceptQuote(5,current,action),accepted);
      assert.deepEqual(JSON.parse(await as(5,`select public.get_editorlm_purchase_by_action('${id(action)}')`)),accepted);
      assert.equal(await as(6,`select public.get_editorlm_purchase_by_action('${id(action)}') is null`),'t');
      await assert.rejects(acceptQuote(5,{...current,offer_sha256:'c'.repeat(64)},action),/purchase_action_conflict/);
      await query('update public.embedding_service_config set checkout_enabled=true');
    });
    await check('purchase creation rechecks verified active identity environment publication and exact terms',async()=>{
      await assert.rejects(prepare(1,101,operation++,'live'),/purchase_environment_mismatch/);
      await assert.rejects(prepare(1,101,operation++,'sandbox','unapproved-terms'),/purchase_terms_changed/);
      await assert.rejects(prepare(1,104),/purchase_offer_unavailable/);
      await query(`update public.editorlm_accounts set status='suspended' where id='${id(1)}'`);
      await assert.rejects(prepare(1,101),/account_inactive/);
      await query(`update public.editorlm_accounts set status='active' where id='${id(1)}';update auth.users set email_confirmed_at=null where id='${id(1)}'`);
      await assert.rejects(prepare(1,101),/request_not_allowed/);
      await query(`update auth.users set email_confirmed_at=clock_timestamp() where id='${id(1)}'`);
      await assert.rejects(role('anon',id(1),prepareSql(101,operation++)),/permission denied/);
    });

    await check('zero-balance account with no active trial can prepare a base purchase exactly once and only its owner can read or cancel it',async()=>{
      assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${id(1)}'`),'0');
      const action=operation++;
      const results=await Promise.all([prepare(1,101,action),prepare(1,101,action)]);
      assert.deepEqual(results[0],results[1]);mainIntent=results[0];
      assert.equal(mainIntent.state,'prepared');assert.equal(mainIntent.offer.credit_units,'1200000000');
      assert.equal(mainIntent.offer.amount_minor,'1000');assert.equal(mainIntent.offer.quantity,1);
      assert.equal(Date.parse(mainIntent.expires_at)-Date.parse(mainIntent.created_at),600000);
      assert.equal(mainIntent.offer.provider_price_id,undefined);assert.equal(mainIntent.customer_id,undefined);
      assert.deepEqual(await get(1,mainIntent.id),mainIntent);
      await assert.rejects(get(2,mainIntent.id),/purchase_missing/);
      await assert.rejects(cancel(2,mainIntent.id),/purchase_missing/);
      await assert.rejects(prepare(1,103,action),/purchase_action_conflict/);
      await assert.rejects(prepare(1,101,action,'live'),/purchase_environment_mismatch/);
      await query('update public.embedding_service_config set checkout_enabled=false');
      assert.deepEqual(await prepare(1,101,action),mainIntent);
      await assert.rejects(prepare(1,103),/purchase_checkout_closed/);
      await query('update public.embedding_service_config set checkout_enabled=true');
    });

    await check('competing personal purchases have one winner and cancelling unsent intent permits one replacement',async()=>{
      const results=await Promise.allSettled([prepare(2,101),prepare(2,101)]);
      assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
      assert.match(results.find(x=>x.status==='rejected').reason.message,/purchase_in_progress/);
      const intent=results.find(x=>x.status==='fulfilled').value;
      const receipt=await cancel(2,intent.id);assert.equal(receipt.state,'cancelled');
      assert.deepEqual(await cancel(2,intent.id),receipt);
      assert.equal((await prepare(2,101)).state,'prepared');
    });

    await check('private sale permission is owner and version bound and revocation stops an unsent purchase',async()=>{
      await permission(3);
      const intent=await prepare(3,104);
      await assert.rejects(prepare(4,104),/purchase_offer_unavailable/);
      await bind(3);
      await permission(3,'null');
      await assert.rejects(begin(intent.id,301),/purchase_offer_unavailable/);
      assert.equal((await get(3,intent.id)).state,'prepared');
      await permission(3);
      assert.equal((await begin(intent.id,301)).send_authorized,true);
    });

    await check('topups require a live base subscription while another base and standalone addons are refused',async()=>{
      await assert.rejects(prepare(4,102),/purchase_subscription_required/);
      await bind(4);
      await assert.rejects(query(`begin;insert into editorlm_private.payment_subscriptions values('sandbox','synthetic_subscription_4','${id(4)}','synthetic_customer_4','${id(101)}',1,
        'active',clock_timestamp()+interval '1 month',repeat('a',64));
        select editorlm_private.purchase_eligibility('${id(4)}','sandbox','${id(102)}',1);commit`),/purchase_subscription_required/);
      await settleBase(4,'synthetic_subscription_4');
      const topup=await prepare(4,102);assert.equal(topup.kind,'topup');
      const displayedTopup=await quote(4,102);
      assert.equal(await query(`select subscription_id from editorlm_private.purchase_intents where id='${topup.id}'`),'synthetic_subscription_4');
      assert.equal(topup.offer.subscription_id,undefined);
      await assert.rejects(prepare(4,101),/purchase_subscription_exists/);
      await assert.rejects(prepare(4,105),/purchase_change_required/);
      await query(`update editorlm_private.payment_subscriptions set paid_until=clock_timestamp()-interval '1 second' where subscription_id='synthetic_subscription_4'`);
      await assert.rejects(prepare(4,102),/purchase_subscription_required/);
      // Retry state preserves access per the approved collection policy.
      await query(`update editorlm_private.payment_subscriptions set state='retrying' where subscription_id='synthetic_subscription_4'`);
      assert.equal((await prepare(4,102)).kind,'topup');
      await query(`update editorlm_private.payment_subscriptions set state='ended' where subscription_id='synthetic_subscription_4'`);
      await assert.rejects(prepare(4,102),/purchase_subscription_required/);
      await assert.rejects(query(`update editorlm_private.payment_subscriptions set state='active' where subscription_id='synthetic_subscription_4'`),/purchase_subscription_conflict/);
      // A newly verified base cannot silently take over an old topup intention.
      await settleBase(4,'synthetic_subscription_4_new');
      await assert.rejects(begin(topup.id,399),/purchase_terms_changed/);
      await assert.rejects(acceptQuote(4,displayedTopup),/purchase_terms_changed/);
      await query(`update editorlm_private.payment_subscriptions set state='ended' where subscription_id='synthetic_subscription_4_new'`);
      assert.equal((await prepare(4,101)).kind,'base');
    });

    await check('provider customer identity is server-owned unique per environment and immutable on retry',async()=>{
      const original=await bind(5);
      assert.deepEqual(await bind(5),original);
      await assert.rejects(bind(5,'sandbox','another_customer'),/purchase_customer_conflict/);
      await assert.rejects(bind(5,'sandbox','synthetic_customer_5','b'),/purchase_customer_conflict/);
      await assert.rejects(bind(6,'sandbox','synthetic_customer_5'),/unique constraint/);
      await assert.rejects(bind(6,'live','synthetic_customer_5'),/purchase_environment_mismatch/);
      await assert.rejects(query(`update editorlm_private.payment_customers set customer_id='changed' where account_id='${id(5)}'`),/purchase_evidence_immutable/);
    });

    await check('checkout dispatch grants one send only and retries never authorize another provider request',async()=>{
      await assert.rejects(begin(mainIntent.id,302),/purchase_customer_required/);
      await bind(1);
      const results=await Promise.all([begin(mainIntent.id,302),begin(mainIntent.id,302)]);
      assert.equal(results.filter(x=>x.send_authorized).length,1);
      assert.equal(results.find(x=>x.send_authorized).customer_id,'synthetic_customer_1');
      await assert.rejects(begin(mainIntent.id,303),/purchase_dispatch_conflict/);
      await assert.rejects(cancel(1,mainIntent.id),/purchase_already_sent/);
      await query('update public.embedding_service_config set checkout_enabled=false');
      assert.equal((await begin(mainIntent.id,302)).send_authorized,false);
      const unknown=await finish(mainIntent.id,302,401,'unknown');assert.equal(unknown.state,'uncertain');
      assert.deepEqual(await finish(mainIntent.id,302,401,'unknown'),unknown);
      await assert.rejects(finish(mainIntent.id,302,401,'rejected'),/purchase_receipt_conflict/);
      await query('update public.embedding_service_config set checkout_enabled=true');
      await assert.rejects(prepare(1,101),/purchase_in_progress/);
      const resolved=await finish(mainIntent.id,302,402,'created','synthetic_transaction_main');
      assert.equal(resolved.state,'checkout_ready');
      assert.deepEqual(await finish(mainIntent.id,302,401,'unknown'),unknown);
      assert.equal((await get(1,mainIntent.id)).state,'checkout_ready');
    });

    await check('quote expiration uses current time and never frees a dispatched uncertain personal purchase',async()=>{
      await policy(3);
      const unused=await prepare(6,101);
      await bind(6);
      await assert.rejects(query(`begin;select pg_sleep(3.05);${beginSql(unused.id,304)};commit;`),/purchase_quote_expired/);
      expiryIntent=await prepare(6,101);assert.notEqual(expiryIntent.id,unused.id);
      assert.equal((await get(6,unused.id)).state,'expired');
      await begin(expiryIntent.id,305);
      await query('select pg_sleep(3.05)');
      await finish(expiryIntent.id,305,403,'unknown');
      await assert.rejects(prepare(6,101),/purchase_in_progress/);
      await assert.rejects(cancel(6,expiryIntent.id),/purchase_already_sent/);
      assert.equal((await begin(expiryIntent.id,305)).send_authorized,false);
      await policy(600);
      assert.equal((await finish(expiryIntent.id,305,404,'created','synthetic_transaction_expired')).state,'checkout_ready');
    });

    await check('duplicate provider transaction and failed receipt writes roll back checkout state atomically',async()=>{
      for(const account of [7,8,9]) await bind(account);
      const first=await prepare(7,103),second=await prepare(8,103),third=await prepare(9,103);
      await begin(first.id,306);await begin(second.id,307);await begin(third.id,308);
      await finish(first.id,306,405,'created','synthetic_unique_transaction');
      await assert.rejects(finish(second.id,307,406,'created','synthetic_unique_transaction'),/unique constraint/);
      assert.equal((await get(8,second.id)).state,'dispatching');
      await query(`create function editorlm_private.synthetic_purchase_failure() returns trigger language plpgsql as $$begin raise exception 'synthetic_purchase_failure';end$$;
        create trigger synthetic_purchase_failure before insert on editorlm_private.purchase_checkout_receipts for each row
          when (new.receipt_id='${id(407)}') execute function editorlm_private.synthetic_purchase_failure()`);
      try {
        await assert.rejects(finish(third.id,308,407,'rejected'),/synthetic_purchase_failure/);
        assert.equal((await get(9,third.id)).state,'dispatching');
      } finally {
        await query('drop trigger synthetic_purchase_failure on editorlm_private.purchase_checkout_receipts;drop function editorlm_private.synthetic_purchase_failure()');
      }
      assert.equal((await finish(third.id,308,407,'rejected')).state,'failed');
      assert.equal((await finish(second.id,307,408,'created','synthetic_unique_transaction_2')).state,'checkout_ready');
    });

    await check('changed price policy or identity prevents a new send while preserving the originally accepted offer',async()=>{
      await bind(10);
      const intent=await prepare(10,103);
      await policy(500);
      await assert.rejects(begin(intent.id,309),/purchase_terms_changed/);
      const next=await prepare(10,103);
      await sales(103,'service',{amount_minor:'2000'},2,1);
      await assert.rejects(begin(next.id,310),/purchase_offer_unavailable/);
      assert.equal((await get(10,next.id)).offer.amount_minor,'1000');
      const current=await prepare(10,103,operation++,'sandbox','purchase-terms-v1',2);
      await query(`update public.editorlm_accounts set status='suspended' where id='${id(10)}'`);
      await assert.rejects(begin(current.id,311),/account_inactive/);
      assert.equal((await get(10,current.id)).state,'prepared');
      await query(`update public.editorlm_accounts set status='active' where id='${id(10)}'`);
    });

    await check('expiry checks sample time after price locks for both quotes and private permissions',async()=>{
      const blocked=async(price,intent,attempt,expected)=>{
        const application='purchase_lock_'+attempt;
        const holder=query(`begin;set local application_name='${application}';select id from editorlm_private.sales_prices where id='${id(price)}' for update;select pg_sleep(4);commit;`);
        try {
          let locked=false;
          for(let i=0;i<30;i++) {
            if(await query(`select count(*) from pg_stat_activity where application_name='${application}' and wait_event='PgSleep'`)==='1') {locked=true;break;}
            await new Promise(resolve=>setTimeout(resolve,30));
          }
          assert.equal(locked,true,'Synthetic price lock must be observed before dispatch');
          await assert.rejects(begin(intent,attempt),expected);
        } finally {await holder;}
      };
      await bind(11);await policy(3);
      const quote=await prepare(11,101);
      await blocked(101,quote.id,312,/purchase_quote_expired/);
      assert.equal((await get(11,quote.id)).state,'prepared');
      await policy(600);await bind(12);await permission(12,"clock_timestamp()+interval '3 seconds'");
      const restricted=await prepare(12,104);
      await blocked(104,restricted.id,313,/purchase_offer_unavailable/);
      assert.equal((await get(12,restricted.id)).state,'prepared');
    });

    await check('accepted purchase terms and completion receipts are immutable and no purchase step grants credit or paid status',async()=>{
      await assert.rejects(query(`update editorlm_private.purchase_intents set offer=offer||'{"credits":"999999"}'::jsonb where id='${mainIntent.id}'`),/purchase_evidence_immutable/);
      await assert.rejects(query(`delete from editorlm_private.purchase_intents where id='${mainIntent.id}'`),/purchase_evidence_immutable/);
      await assert.rejects(query('delete from editorlm_private.purchase_checkout_receipts'),/purchase_evidence_immutable/);
      await assert.rejects(query(`update editorlm_private.purchase_intents set state='prepared',dispatch_id=null,dispatched_at=null,customer_id=null,transaction_id=null where id='${mainIntent.id}'`),/purchase_state_conflict/);
      assert.equal(await financial(),before);
    });
  } finally {
    await query('update public.embedding_service_config set checkout_enabled=false where singleton');
  }
}
module.exports={testPurchaseIntents,testPurchaseDeployment};
