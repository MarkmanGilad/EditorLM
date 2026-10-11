// Private provider observations below are synthetic DB-owner fixtures. They
// do not attest Paddle API behavior or authorize publication in a live service.
const assert = require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
async function testSalesCatalog({query,manage,role,check}) {
  const id=n=>`bcd00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const q=value=>value===null?'null':"'"+String(value).replaceAll("'","''")+"'";
  let action=1000;
  const admin='bd000000-0000-4000-8000-000000000001';
  const ordinary='bd000000-0000-4000-8000-000000000002';
  const proposal=(change={})=>({environment:'sandbox',kind:'topup',name:'Synthetic credits',billing_cycle:'once',
    amount_minor:'1000',credits:'1000',is_public:true,terms_version:'credit-sale-terms-v1',privacy_version:'credit-privacy-v1',
    plan_id:null,plan_revision:null,capability_id:null,machine_resource:null,storage_gib:null,...change});
  const putSql=(n,revision,definition,operation)=>`select public.admin_put_editorlm_sales_price('${id(n)}',${revision},
    ${q(JSON.stringify(definition))}::jsonb,'${id(operation)}','Synthetic sales price')`;
  const put=(n,revision,definition,operation=action++)=>manage(putSql(n,revision,definition,operation)).then(JSON.parse);
  const publishSql=(n,revision,previous,enabled,operation)=>`select public.admin_publish_editorlm_sales_price('${id(n)}',${revision},
    ${previous===null?'null':previous},${enabled},'${id(operation)}','Synthetic price publication')`;
  const publish=(n,revision,previous,enabled=true,operation=action++)=>manage(publishSql(n,revision,previous,enabled,operation)).then(JSON.parse);
  const get=(n,revision=null)=>manage(`select public.admin_get_editorlm_sales_price('${id(n)}',${revision===null?'null':revision})`).then(JSON.parse);
  const observation=(change={})=>({environment:'sandbox',product_id:'synthetic_product',price_id:'synthetic_price',
    product_active:true,price_active:true,currency:'USD',amount_minor:'1000',tax_mode:'included',billing_cycle:'once',
    quantity_min:1,quantity_max:1,trial:false,...change});
  const confirmSql=(n,revision,observed,hash='a')=>`select editorlm_private.confirm_sales_price('${id(n)}',${revision},
    ${q(observed.product_id)},${q(observed.price_id)},${q(JSON.stringify(observed))}::jsonb,repeat('${hash}',64))`;
  const confirm=(n,revision,observed,hash)=>query(confirmSql(n,revision,observed,hash)).then(JSON.parse);
  const financial=()=>query(`select jsonb_build_object('config',(select to_jsonb(c) from public.embedding_service_config c),
    'ledger',(select count(*) from public.credit_ledger),'paid',(select count(*) from editorlm_private.paid_credit_allocations),
    'entitlements',(select jsonb_agg(to_jsonb(e) order by account_id) from public.embedding_entitlements e))`);
  const before=await financial();

  await check('sales catalog is fresh-only empty and MFA protected while provider confirmation remains private',async()=>{
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-sales-catalog.sql'),'utf8')),
      /sales_catalog_requires_fresh_installation/);
    assert.deepEqual(JSON.parse(await manage("select public.admin_get_editorlm_sales_prices('sandbox')")),
      {rows:[],total:0,offset:0,limit:50});
    const commands=[putSql(1,0,proposal(),1),publishSql(1,1,null,true,2),
      "select public.admin_get_editorlm_sales_prices('sandbox')",`select public.admin_get_editorlm_sales_price('${id(1)}')`];
    for(const command of commands) {
      for(const caller of ['anon','service_role','editorlm_account_web']) await assert.rejects(role(caller,admin,command),/permission denied/);
      await assert.rejects(role('authenticated',admin,command),/admin_mfa_required/);
      await assert.rejects(role('authenticated',ordinary,command,'aal2'),/admin_required/);
    }
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for(const command of ['select * from editorlm_private.sales_price_versions',confirmSql(1,1,observation())]) {
        await assert.rejects(role(caller,admin,command,'aal2'),/permission denied/);
      }
    }
  });

  await check('sales proposals retain exact credit money and consent versions and recover only the same approved operation',async()=>{
    const definition=proposal({credits:'1000.000001'}),command=putSql(1,0,definition,10);
    const first=JSON.parse(await manage(command));
    assert.equal(first.credit_units,'1000000001');assert.equal(first.amount_minor,'1000');
    assert.equal(first.enabled,false);assert.equal(first.provider_confirmed,false);assert.equal(first.published_revision,null);
    assert.equal(first.currency,'USD');assert.equal(first.tax_mode,'included');
    assert.deepEqual(JSON.parse(await manage(command)),first);
    const recovery=command.replace('admin_put_editorlm_sales_price','admin_get_editorlm_sales_price_operation');
    assert.deepEqual(JSON.parse(await manage(recovery)),{state:'committed',result:first});
    await assert.rejects(manage(putSql(1,0,proposal(),10)),/action_conflict/);
    await assert.rejects(manage(recovery.replace('Synthetic sales price','Other reason')),/action_conflict/);
    assert.equal(await query(`select count(*) from public.editorlm_admin_audit where operation_key='billing:${id(10)}'`),'1');
    await assert.rejects(publish(1,1,null),/sales_price_not_confirmed/);
    await assert.rejects(put(1,1,proposal({environment:'live'})),/sales_price_identity_conflict/);
    const pending=putSql(2,0,proposal(),11).replace('admin_put_editorlm_sales_price','admin_get_editorlm_sales_price_operation');
    assert.deepEqual(JSON.parse(await manage(pending)),{state:'not_confirmed'});
  });

  await check('unreviewed sales fields malformed values and incompatible benefits cannot enter the price catalog',async()=>{
    for(const change of [{extra:'ignored'},{credits:1000},{amount_minor:1000},{amount_minor:'10.01'},
      {amount_minor:'0'},{credits:'0'},{credits:'1000000.000001'},{is_public:'true'},{terms_version:''},
      {billing_cycle:'month'},{plan_id:id(50)},{capability_id:'medical.il-disability'},
      {machine_resource:'standard'},{storage_gib:16},{kind:'trial'},{environment:'production'}]) {
      await assert.rejects(put(2,0,proposal(change)),/sales_price_invalid/);
    }
    const missing=proposal();delete missing.privacy_version;
    await assert.rejects(put(2,0,missing),/sales_price_invalid/);
    assert.equal(await query(`select count(*) from editorlm_private.sales_prices where id='${id(2)}'`),'0');
  });

  await check('provider price evidence must match every approved commercial field and replay without publishing',async()=>{
    for(const change of [{environment:'live'},{currency:'EUR'},{amount_minor:'999'},{tax_mode:'excluded'},
      {billing_cycle:'month'},{quantity_min:0},{quantity_max:2},{trial:true},{product_active:false},{price_active:false},{extra:true}]) {
      await assert.rejects(confirm(1,1,observation(change)),/sales_price_observation_mismatch/);
    }
    assert.equal((await get(1)).provider_confirmed,false);
    const results=await Promise.all([confirm(1,1,observation()),confirm(1,1,observation())]);
    assert.deepEqual(results[0],results[1]);
    await assert.rejects(confirm(1,1,observation({price_id:'another_price'})),/sales_price_confirmation_conflict/);
    await assert.rejects(confirm(1,1,observation(),'b'),/sales_price_confirmation_conflict/);
    assert.equal((await get(1)).enabled,false);
    assert.equal((await get(1)).provider_confirmed,true);
  });

  await check('publishing a confirmed price and preparing its next version never rewrite the earlier purchase snapshot',async()=>{
    const first=await publish(1,1,null,true,20);
    const recovery=publishSql(1,1,null,true,20).replace('admin_publish_editorlm_sales_price','admin_get_editorlm_sales_publication_operation');
    assert.deepEqual(JSON.parse(await manage(recovery)),{state:'committed',result:first});
    await assert.rejects(manage(recovery.replace(',true,',',false,')),/action_conflict/);
    const next=await put(1,1,proposal({credits:'1500',amount_minor:'1500',terms_version:'credit-sale-terms-v2'}),21);
    assert.equal(next.revision,2);assert.equal(next.published_revision,1);assert.equal(next.is_published,false);
    assert.equal((await get(1,1)).credit_units,'1000000001');assert.equal((await get(1,1)).is_published,true);
    await assert.rejects(publish(1,2,1),/sales_price_not_confirmed/);
    await confirm(1,2,observation({price_id:'synthetic_price_v2',amount_minor:'1500'}));
    const switched=await publish(1,2,1);assert.equal(switched.is_published,true);
    assert.equal((await get(1,1)).provider_price_id,'synthetic_price');assert.equal((await get(1,1)).credit_units,'1000000001');
    await assert.rejects(publish(1,1,1),/sales_price_publication_conflict/);
    await publish(1,2,2,false);
    assert.equal((await get(1)).enabled,false);
    assert.equal((await get(1,1)).provider_confirmed,true);
    assert.deepEqual(await publish(1,1,null,true,20),first); // Old receipt does not republish old state.
    assert.equal((await get(1)).enabled,false);
  });

  await check('sales revision races preserve one winner and confirmation identity is unique within each environment',async()=>{
    await put(2,0,proposal());
    const updates=await Promise.allSettled([put(2,1,proposal({credits:'1100'})),put(2,1,proposal({credits:'1200'}))]);
    assert.equal(updates.filter(r=>r.status==='fulfilled').length,1);
    assert.match(updates.find(r=>r.status==='rejected').reason.message,/sales_price_revision_conflict/);
    await assert.rejects(confirm(2,1,observation()),/unique constraint/);
    await put(3,0,proposal({environment:'live'}));
    await confirm(3,1,observation({environment:'live'}));
    assert.equal((await get(3)).environment,'live');
  });

  await check('base prices pin a configured personal plan and addons identify their exact benefit',async()=>{
    await manage(`select public.admin_put_editorlm_track('${id(50)}','Sales test',true,true,0,'${id(action++)}','Synthetic sales track')`);
    await manage(`select public.admin_put_editorlm_credit_plan('${id(51)}','${id(50)}','Sales base','personal','1200',
      'month',1,array[]::text[],true,true,0,'${id(action++)}','Synthetic sales plan','customer','',0)`);
    const base=proposal({kind:'base',billing_cycle:'month',credits:'1200',plan_id:id(51),plan_revision:1});
    await assert.rejects(put(4,0,{...base,credits:'1000'}),/sales_price_plan_unavailable/);
    await put(4,0,base);
    await put(5,0,{...base,billing_cycle:'year',amount_minor:'12000'});
    assert.equal((await get(5)).credit_units,'1200000000'); // Annual payment still promises a monthly amount.
    await manage(`select public.admin_put_editorlm_credit_plan('${id(51)}','${id(50)}','Sales base revised','personal','1500',
      'month',1,array[]::text[],true,true,1,'${id(action++)}','Synthetic revised plan','customer','',0)`);
    assert.equal((await get(4)).plan_revision,1);assert.equal((await get(4)).credit_units,'1200000000');
    await put(6,0,proposal({kind:'capability',billing_cycle:'month',credits:'0',capability_id:'medical.il-disability'}));
    await put(7,0,proposal({kind:'storage',billing_cycle:'month',credits:'0',storage_gib:32}));
    await put(8,0,proposal({kind:'compute',billing_cycle:'month',credits:'0',machine_resource:'paid-funding-machine'}));
    await put(9,0,proposal({kind:'service',credits:'0',is_public:false,name:'Setup and support'}));
    await assert.rejects(put(10,0,proposal({kind:'capability',billing_cycle:'month',credits:'0',capability_id:'editorlm.core'})),/sales_price_capability_unavailable/);
    await assert.rejects(put(10,0,proposal({kind:'service',credits:'1'})),/sales_price_invalid/);
    for(const addon of [
      {kind:'capability',capability_id:'medical.il-disability'},
      {kind:'storage',storage_gib:32},
      {kind:'compute',machine_resource:'paid-funding-machine'}]) {
      await assert.rejects(put(10,0,proposal({...addon,billing_cycle:'month',credits:'1'})),/sales_price_invalid/);
      await assert.rejects(get(10),/sales_price_missing/);
    }
  });

  await check('catalog reads are bounded and immutable evidence plus audit rollback protect publication',async()=>{
    const page=JSON.parse(await manage("select public.admin_get_editorlm_sales_prices('sandbox',0,2)"));
    assert.equal(page.rows.length,2);assert.equal(page.total,8);
    assert.deepEqual(page.rows.map(p=>p.id),[id(1),id(2)]);
    assert.equal(JSON.parse(await manage("select public.admin_get_editorlm_sales_prices('live')")).total,1);
    for(const args of ["'sandbox',-1,1","'sandbox',0,101","null,0,1"]) {
      await assert.rejects(manage(`select public.admin_get_editorlm_sales_prices(${args})`),/sales_price_invalid/);
    }
    for(const statement of ["update editorlm_private.sales_price_versions set amount_minor=1",
      'delete from editorlm_private.sales_price_versions',"update editorlm_private.sales_price_confirmations set product_id='changed'",
      'delete from editorlm_private.sales_price_confirmations']) await assert.rejects(query(statement),/sales_price_evidence_immutable/);
    const beforePrice=await get(1);
    await query(`create function editorlm_private.synthetic_sales_audit_failure() returns trigger language plpgsql as $$
      begin raise exception 'synthetic_sales_audit_failure'; end $$;
      create trigger synthetic_sales_audit_failure before insert on public.editorlm_admin_audit
        for each row when (new.operation_key='billing:${id(99)}') execute function editorlm_private.synthetic_sales_audit_failure()`);
    try {
      await assert.rejects(publish(1,2,2,true,99),/synthetic_sales_audit_failure/);
      assert.deepEqual(await get(1),beforePrice);
      const command=publishSql(1,2,2,true,99).replace('admin_publish_editorlm_sales_price','admin_get_editorlm_sales_publication_operation');
      assert.deepEqual(JSON.parse(await manage(command)),{state:'not_confirmed'});
    } finally {
      await query('drop trigger synthetic_sales_audit_failure on public.editorlm_admin_audit; drop function editorlm_private.synthetic_sales_audit_failure()');
    }
    assert.equal(await financial(),before);
  });
}
module.exports={testSalesCatalog};
