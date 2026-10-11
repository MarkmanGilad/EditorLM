const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');

async function testMachineCredit({query,manage,worker,role,check,plan}) {
  const id = n => `be000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let action=500;
  let planRevision=await query(`select revision from public.editorlm_plans where id='${plan}'`);
  async function account(n,credits='100') {
    const user=id(n);
    await query(`insert into auth.users values('${user}','machine-${n}@example.invalid',now());
      update public.editorlm_accounts set status='active' where id='${user}'`);
    await manage(`select public.admin_assign_editorlm_plan('${user}','${plan}',${planRevision},'${id(action++)}','Synthetic machine access')`);
    await manage(`select public.admin_grant_editorlm_credits('${user}','${credits}',now()+interval '1 day','${id(action++)}','Synthetic machine credit')`);
    return user;
  }
  const rate = (resource,credits,revision=0,enabled=true) => manage(`select public.admin_put_editorlm_credit_rate(
    'machine','${resource}','${credits}',${enabled},${revision},'${id(action++)}','Synthetic machine rate')`);
  const reserveSql = (user,n,{workspace=90,instance=91,cycle=92,hour=n,resource='standard'}={}) =>
    `select editorlm_private.reserve_machine_credit_hour('${id(n)}','${user}','${id(workspace)}','${id(instance)}','${id(cycle)}',${hour},'${resource}')`;
  const reserve = (...args) => query(reserveSql(...args)).then(JSON.parse);
  const finish = (user,n,us,release=false) => query(`select editorlm_private.finish_machine_credit_hour('${user}','${id(n)}',${us},${release})`).then(JSON.parse);
  const balance = user => query(`select allowance_tokens||':'||used_tokens||':'||reserved_tokens from public.embedding_entitlements where account_id='${user}'`);
  const reconciled = async () => assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
  await rate('standard','40');

  await check('machine financial primitives are private until verified controller integration exists', async () => {
    for (const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      await assert.rejects(role(caller,id(1),reserveSql(id(1),1)),/permission denied/);
      await assert.rejects(role(caller,id(1),'select * from editorlm_private.machine_credit_hours'),/permission denied/);
    }
  });
  const owner=await account(1);
  await check('one machine hour is reserved once and binds workspace instance cycle and rate', async () => {
    const [first,second]=await Promise.all([reserve(owner,10),reserve(owner,10)]);
    assert.deepEqual(first,second); assert.equal(first.reserved_credit_units,'40000000');
    assert.equal(first.rate_revision,1); assert.equal(first.state,'reserved');
    assert.equal(await balance(owner),'100000000:0:40000000');
    await assert.rejects(reserve(owner,10,{instance:93}),/machine_reservation_conflict/);
    await assert.rejects(reserve(owner,11,{hour:10}),/machine_reservation_conflict/);
    await reconciled();
  });
  await check('partial machine settlement uses the pinned price and exact same retry receipt', async () => {
    await rate('standard','80',1);
    const [first,second]=await Promise.all([finish(owner,10,1875000000),finish(owner,10,1875000000)]);
    assert.deepEqual(first,second); assert.equal(first.charged_credit_units,'20833334');
    assert.equal(first.measured_microseconds,'1875000000'); assert.equal(first.state,'settled');
    assert.equal(await balance(owner),'100000000:20833334:0');
    assert.equal(await query(`select count(*)||':'||sum(delta_tokens) from public.credit_ledger where account_id='${owner}' and kind='machine_usage'`),'1:-20833334');
    await assert.rejects(finish(owner,10,1875000001),/machine_settlement_conflict/);
    await assert.rejects(finish(owner,10,0,true),/machine_settlement_conflict/);
    await reconciled();
  });
  await rate('standard','40',2);
  await check('machine and embedding reservations compete atomically for the same credit', async () => {
    const user=await account(2,'40');
    const model=await query('select model from public.embedding_service_config');
    const revision=await query(`select revision from editorlm_private.credit_rates where kind='embedding' and resource='${model}'`);
    await manage(`select public.admin_put_editorlm_credit_rate('embedding','${model}','20000000',true,${revision},'${id(action++)}','Synthetic competing usage')`);
    await query('update public.embedding_service_config set provider_paused=false');
    const [machine,embedding]=await Promise.all([reserve(user,20),worker(`select public.reserve_embedding_request('${user}','${id(21)}',1,1,repeat('a',64))`).then(JSON.parse)]);
    assert.equal([machine,embedding].filter(value=>value.state==='reserved').length,1);
    assert.equal([machine,embedding].filter(value=>value.error==='allowance_exhausted').length,1);
    if (machine.state==='reserved') await finish(user,20,0,true);
    else await worker(`select public.release_embedding_request('${user}','${id(21)}','${embedding.attempt_id}')`);
    assert.equal(await balance(user),'40000000:0:0');
    await reconciled();
  });
  await check('failed start releases its hold once and cannot revive the old reservation', async () => {
    const user=await account(3);
    await reserve(user,30);
    const result=await finish(user,30,0,true);
    assert.equal(result.state,'released'); assert.equal(result.charged_credit_units,'0');
    assert.deepEqual(await finish(user,30,0,true),result);
    assert.deepEqual(await reserve(user,30),result);
    assert.equal(await balance(user),'100000000:0:0');
    await assert.rejects(finish(user,30,1),/machine_settlement_conflict/);
    await reconciled();
  });
  await check('machine funding remains attributed to earliest expiry across several grants', async () => {
    const user=await account(4,'30');
    await manage(`select public.admin_grant_editorlm_credits('${user}','70',now()+interval '2 days','${id(action++)}','Later machine grant')`);
    await reserve(user,40);
    assert.equal(await query(`select string_agg(f.reserved_units::text,',' order by a.expires_at) from editorlm_private.machine_credit_allocations f
      join public.editorlm_free_allocations a on a.id=f.allocation_id where f.reservation_id='${id(40)}'`),'30000000,10000000');
    await finish(user,40,1800000000);
    assert.equal(await query(`select string_agg(f.charged_units::text,',' order by a.expires_at) from editorlm_private.machine_credit_allocations f
      join public.editorlm_free_allocations a on a.id=f.allocation_id where f.reservation_id='${id(40)}'`),'20000000,0');
    await reconciled();
  });
  await check('expiry preserves the held machine source then cancels only its unused remainder', async () => {
    const user=await account(5);
    await reserve(user,50);
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${user}';
      select editorlm_private.expire_free_allocations('${user}')`);
    assert.equal(await balance(user),'40000000:0:40000000');
    await finish(user,50,1800000000);
    assert.equal(await balance(user),'20000000:20000000:0');
    assert.equal(await query(`select used_tokens||':'||cancelled_tokens||':'||reserved_tokens from public.editorlm_free_allocations where account_id='${user}'`),'20000000:80000000:0');
    await reconciled();
  });
  await check('machine charges aggregate microseconds without per-fragment rounding drift', async () => {
    await rate('tiny','1');
    const user=await account(6);
    await reserve(user,60,{resource:'tiny'}); await reserve(user,61,{resource:'tiny'});
    assert.equal((await finish(user,60,1)).charged_credit_units,'1');
    assert.equal((await finish(user,61,1)).charged_credit_units,'0');
    assert.equal(await balance(user),'100000000:1:0');
    assert.equal(await query(`select measured_quantity from editorlm_private.credit_usage_totals where account_id='${user}' and kind='machine'`),'2');
    await reconciled();
  });
  await check('machine settlement rolls back its counter hold and funding if the ledger write fails', async () => {
    const user=await account(7); await reserve(user,70);
    await query(`create function editorlm_private.reject_machine_test() returns trigger language plpgsql as $$
      begin if new.kind='machine_usage' then raise exception 'synthetic_machine_failure'; end if; return new; end; $$;
      create trigger reject_machine_test before insert on public.credit_ledger for each row execute function editorlm_private.reject_machine_test()`);
    try { await assert.rejects(finish(user,70,3600000000),/synthetic_machine_failure/); }
    finally { await query('drop trigger reject_machine_test on public.credit_ledger; drop function editorlm_private.reject_machine_test()'); }
    assert.equal(await balance(user),'100000000:0:40000000');
    assert.equal(await query(`select count(*) from editorlm_private.credit_usage_totals where account_id='${user}' and kind='machine'`),'0');
    assert.equal(await query(`select state from editorlm_private.machine_credit_hours where id='${id(70)}'`),'reserved');
    assert.equal((await finish(user,70,3600000000)).charged_credit_units,'40000000');
    await reconciled();
  });
  await check('machine reservation refuses missing rates insufficient credit and inactive accounts without holds', async () => {
    const user=await account(8,'1');
    await assert.rejects(reserve(user,80,{resource:'missing'}),/credit_rate_unavailable/);
    assert.equal((await reserve(user,80)).error,'allowance_exhausted');
    await query(`update public.editorlm_accounts set status='suspended' where id='${user}'`);
    await assert.rejects(reserve(user,80),/account_inactive/);
    assert.equal(await balance(user),'1000000:0:0');
    await reconciled();
  });
  await check('machine settlement verifies owner and bounds duration while allowing already-funded suspended work', async () => {
    const user=await account(9); await reserve(user,100);
    await assert.rejects(finish(owner,100,1),/machine_reservation_missing/);
    for(const us of [-1,3600000001,'null']) await assert.rejects(finish(user,100,us),/invalid_machine_usage/);
    await query(`update public.editorlm_accounts set status='suspended' where id='${user}'`);
    assert.equal((await finish(user,100,3600000000)).charged_credit_units,'40000000');
    await reconciled();
  });
  // Build arguments outside the admin role: it must not read private tables.
  const currentPlan=JSON.parse(await query(`select to_jsonb(p)||to_jsonb(v) from public.editorlm_plans p
    join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(p.id,p.revision) where p.id='${plan}'`));
  const configureSql=(deployment,resource,disk,operation,revision=planRevision)=>`select public.admin_put_editorlm_credit_plan(
    '${plan}','${currentPlan.track_id}','Configured machine trial','trial','500','day',14,array[]::text[],true,true,
    ${revision},'${id(operation)}','Synthetic infrastructure','${deployment}','${resource}',${disk})`;
  const configure=(...args)=>manage(configureSql(...args)).then(JSON.parse);
  await check('cloud infrastructure is explicit validated and never inferred from a credit grant',async()=>{
    await assert.rejects(role('authenticated',owner,configureSql('cloud','standard',16,930),'aal2'),/admin_required/);
    for(const caller of ['anon','service_role','editorlm_account_web'])
      await assert.rejects(role(caller,owner,configureSql('cloud','standard',16,930)),/permission denied/);
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${owner}','standard',16)`),'f');
    for(const args of [['cloud','standard',0],['customer','standard',16],['unconfigured','',16]])
      await assert.rejects(configure(...args,930),/invalid_plan_infrastructure/);
    await assert.rejects(configure('cloud','unpriced',16,930),/credit_rate_unavailable/);
    const configured=await configure('cloud','standard',16,930);
    assert.equal(configured.after.disk_gib,16); assert.equal(configured.after.deployment,'cloud');
    assert.deepEqual(await configure('cloud','standard',16,930),configured);
    await assert.rejects(configure('cloud','standard',32,930),/action_conflict/);
    planRevision=String(configured.revision);
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${owner}','standard',16)`),'f');
  });
  const scoped=await account(11), controller=id(900), workspace=id(901), instance=id(902), cycle=id(903), reservation=id(904);
  const scopedReserve=(changes={})=>{
    const p={controller,account:scoped,workspace,instance,cycle,reservation,hour:0,resource:'standard',...changes};
    return `select editorlm_web.reserve_machine_credit_hour('${p.controller}','${p.reservation}','${p.account}','${p.workspace}',
      '${p.instance}','${p.cycle}',${p.hour},'${p.resource}')`;
  };
  const scopedFinish=(controllerId=controller,account=scoped)=>`select editorlm_web.finish_machine_credit_hour('${controllerId}','${account}','${reservation}',1800000000,false)`;
  const admit=(controllerId=controller)=>`select editorlm_web.admit_machine_start('${controllerId}','${scoped}','${reservation}')`;
  const web=statement=>role('editorlm_account_web',scoped,statement).then(JSON.parse);
  await check('new infrastructure versions preserve assigned rights and customer-hosted access cannot authorize cloud',async()=>{
    const updated=await configure('customer','',0,931);
    planRevision=String(updated.revision);
    const customer=await account(12);
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${customer}','standard',16)`),'f');
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${scoped}','standard',16)`),'t');
    const expanded=await configure('cloud','standard',32,932);
    planRevision=String(expanded.revision);
    assert.equal(await query(`select editorlm_private.machine_plan_access_allowed('${scoped}','standard',32)`),'f');
    await assert.rejects(query(`update public.editorlm_plan_versions set disk_gib=32 where plan_id='${plan}' and disk_gib=16`),/plan_version_immutable/);
    const edits=await Promise.allSettled([configure('cloud','standard',64,933),configure('cloud','standard',128,934)]);
    assert.equal(edits.filter(row=>row.status==='fulfilled').length,1);
    assert.match(edits.find(row=>row.status==='rejected').reason.message,/plan_revision_conflict/);
    planRevision=String(edits.find(row=>row.status==='fulfilled').value.revision);
  });
  await check('controller billing requires both the narrow website role and a protected owner target instance tier binding', async()=>{
    for(const caller of ['anon','authenticated','service_role']) {
      await assert.rejects(role(caller,scoped,scopedReserve()),/permission denied/);
      await assert.rejects(role(caller,scoped,scopedFinish()),/permission denied/);
      await assert.rejects(role(caller,scoped,admit()),/permission denied/);
    }
    await assert.rejects(web(scopedReserve()),/machine_binding_invalid/);
    await query(`insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled)
      values('${workspace}','${scoped}','${controller}','${instance}','standard',16,'dedicated-test',true)`);
    for(const change of [{controller:id(905)},{account:owner},{instance:id(906)},{resource:'tiny'},{workspace:id(907)}]) {
      await assert.rejects(web(scopedReserve(change)),/machine_binding_invalid/);
    }
    await assert.rejects(role('editorlm_account_web',scoped,'select * from editorlm_private.machine_billing_bindings'),/permission denied/);
    await query(`update editorlm_private.machine_billing_bindings set disk_gib=32 where workspace_id='${workspace}'`);
    assert.equal((await web(scopedReserve())).error,'entitlement_required');
    await query(`update editorlm_private.machine_billing_bindings set disk_gib=16,resource='large' where workspace_id='${workspace}'`);
    assert.equal((await web(scopedReserve({resource:'large'}))).error,'entitlement_required');
    await query(`update editorlm_private.machine_billing_bindings set resource='standard' where workspace_id='${workspace}'`);
    assert.equal(await balance(scoped),'100000000:0:0');
  });
  await check('controller identity stays attached to the hour and concurrent scoped retries do not mint another hold',async()=>{
    const [first,second]=await Promise.all([web(scopedReserve()),web(scopedReserve())]);
    assert.deepEqual(first,second);
    assert.equal(first.reserved_credit_units,'40000000');
    assert.equal(await query(`select controller_id from editorlm_private.machine_credit_hours where id='${reservation}'`),controller);
    await assert.rejects(web(scopedFinish(id(905))),/machine_binding_invalid/);
    await assert.rejects(web(scopedFinish(controller,owner)),/machine_binding_invalid/);
    await assert.rejects(web(scopedReserve({cycle:id(908)})),/machine_reservation_conflict/);
    assert.equal(await balance(scoped),'100000000:0:40000000');
    await reconciled();
  });
  await check('start admission rechecks account plan funding expiry and exact binding without reserving again',async()=>{
    const initial=await web(admit());
    assert.deepEqual(initial,{admitted:true,id:reservation,account_id:scoped,workspace_id:workspace,instance_id:instance,
      cycle_id:cycle,hour_number:0,resource:'standard'});
    await assert.rejects(web(admit(id(905))),/machine_binding_invalid/);
    await query(`update editorlm_private.machine_billing_bindings set disk_gib=32 where workspace_id='${workspace}'`);
    assert.equal((await web(admit())).error,'entitlement_required');
    await query(`update editorlm_private.machine_billing_bindings set disk_gib=16 where workspace_id='${workspace}'`);
    await query(`update public.editorlm_accounts set status='suspended' where id='${scoped}'`);
    await assert.rejects(web(admit()),/account_inactive/);
    assert.equal((await web(scopedReserve())).state,'reserved');
    await query(`update public.editorlm_accounts set status='active' where id='${scoped}';
      update public.editorlm_plan_assignments set revoked_at=now() where account_id='${scoped}'`);
    assert.equal((await web(admit())).error,'entitlement_required');
    await query(`update public.editorlm_plan_assignments set revoked_at=null where account_id='${scoped}';
      update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${scoped}'`);
    assert.equal((await web(admit())).error,'machine_access_disabled');
    await query(`update public.editorlm_free_allocations set expires_at=now()+interval '1 day' where account_id='${scoped}';
      update editorlm_private.machine_billing_bindings set instance_id='${id(910)}' where workspace_id='${workspace}'`);
    await assert.rejects(web(admit()),/machine_binding_invalid/);
    await query(`update editorlm_private.machine_billing_bindings set instance_id='${instance}' where workspace_id='${workspace}'`);
    assert.deepEqual(await web(admit()),initial);
    assert.equal(await balance(scoped),'100000000:0:40000000');
    await reconciled();
  });
  await check('disabling new machine reservations preserves existing receipt recovery and exact scoped settlement',async()=>{
    await query(`update editorlm_private.machine_billing_bindings set enabled=false where workspace_id='${workspace}'`);
    assert.equal((await web(scopedReserve({reservation:id(909),hour:1}))).error,'machine_access_disabled');
    assert.equal((await web(scopedReserve())).state,'reserved');
    assert.equal((await web(admit())).error,'machine_access_disabled');
    const [first,second]=await Promise.all([web(scopedFinish()),web(scopedFinish())]);
    assert.deepEqual(first,second); assert.equal(first.charged_credit_units,'20000000');
    assert.equal(await balance(scoped),'100000000:20000000:0');
    await query(`update editorlm_private.machine_billing_bindings set enabled=true where workspace_id='${workspace}'`);
    assert.equal((await web(admit())).error,'machine_access_disabled');
    await reconciled();
  });
  if (process.env.EDITORLM_TEST_PYTHON) {
    await check('controller restart lost responses and grace produce the exact actual machine ledger without retrocharges', async () => {
      const user=await account(10);
      const database=await query('select current_database()');
      const result=spawnSync(process.env.EDITORLM_TEST_PYTHON,
        [resolve(__dirname,'verify-machine-controller.py'),database,process.env.EDITORLM_TEST_PGPORT || '5432',user],
        {encoding:'utf8',windowsHide:true,timeout:30000});
      assert.equal(result.status,0,result.stderr || String(result.error || 'controller composition failed'));
      assert.match(result.stdout,/PASS local machine controller and ledger composition/);
      await reconciled();
    });
  }
}

module.exports={testMachineCredit};
