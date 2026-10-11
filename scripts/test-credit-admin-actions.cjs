const assert=require('node:assert/strict');

async function testCreditAdminActions({query,manage,role,check,plan}) {
  const id=n=>`bda00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let action=1000;
  const json=sql=>query(sql).then(JSON.parse);
  const gift=(n,credits)=>manage(`select public.admin_grant_editorlm_credits('${id(n)}','${credits}',now()+interval '1 day','${id(action++)}','Admin action fixture')`);
  const remove=(n,credits,key=action++,reason='Exact credit removal')=>manage(`select public.admin_remove_editorlm_credits('${id(n)}','${credits}','${id(key)}','${reason}')`).then(JSON.parse);
  const lookup=n=>manage(`select public.admin_lookup_editorlm_credit_account('${id(n)}')`).then(JSON.parse);
  const financial=n=>json(`select jsonb_build_object('balance',(select to_jsonb(e) from public.embedding_entitlements e where account_id='${id(n)}'),
    'ledger',(select jsonb_agg(to_jsonb(l) order by id) from public.credit_ledger l where account_id='${id(n)}'),
    'free',(select jsonb_agg(to_jsonb(f) order by id) from public.editorlm_free_allocations f where account_id='${id(n)}'),
    'paid',(select jsonb_agg(to_jsonb(p) order by id) from editorlm_private.paid_credit_allocations p where account_id='${id(n)}'))`);
  const paid=async(n,lot,kind,units,future=false)=>query(`begin;
    select editorlm_private.post_credit('${id(n)}','${kind==='subscription'?'monthly_subscription_grant':'paid_topup'}',${units},'admin-fixture:${id(lot)}','Synthetic funding');
    insert into editorlm_private.paid_credit_allocations(id,account_id,grant_entry_id,environment,transaction_id,line_id,subscription_id,kind,
      credit_units,period_start,period_end,purchased_at,expires_at)
      select '${id(lot)}','${id(n)}',id,'sandbox','admin_tx_${lot}','admin_line_${lot}','admin_sub_${n}','${kind}',${units},
        ${kind==='subscription'?`now()+interval '${future?'1 day':'-1 hour'}',now()+interval '2 days'`:'null,null'},now(),
        ${kind==='subscription'?"now()+interval '2 days'":'null'} from public.credit_ledger where operation_key='admin-fixture:${id(lot)}'; commit;`);
  const revision=await query(`select revision from public.editorlm_plans where id='${plan}'`);
  for(let n=1;n<=3;n++) {
    await query(`insert into auth.users values('${id(n)}','credit-action-${n}@example.invalid',now()); update public.editorlm_accounts set status='active' where id='${id(n)}'`);
    await manage(`select public.admin_assign_editorlm_plan('${id(n)}','${plan}',${revision},'${id(action++)}','Credit administration fixture')`);
  }
  await check('credit account lookup requires MFA and shows expiry-aware exact values without the old token RPC',async()=>{
    await gift(2,'2.000001');
    let shown=await lookup(2);
    assert.equal(shown.available_credit_units,'2000001');assert.equal(shown.balance_unit,'microcredits');
    assert.equal('allowance_tokens' in shown,false);
    assert.deepEqual(JSON.parse(await manage(`select public.admin_lookup_editorlm_credit_account(' CREDIT-ACTION-2@example.invalid ')`)),shown);
    assert.equal(await manage(`select public.admin_lookup_editorlm_credit_account('missing@example.invalid')`),'');
    const before=await financial(2); await lookup(2); assert.deepEqual(await financial(2),before);
    for(const sql of ['select public.get_editorlm_account_overview()',
      `select public.request_editorlm_account_closure('${id(9998)}','credit-cancellation-v1',true,2000001)`]) {
      await assert.rejects(role('authenticated',id(2),sql),/permission denied/);
    }
    assert.deepEqual(await financial(2),before);
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${id(2)}'`);
    shown=await lookup(2);assert.equal(shown.available_credit_units,'0');
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      await assert.rejects(role(caller,id(2),`select public.admin_lookup_editorlm_account('${id(2)}')`,'aal2'),/permission denied/);
      for(const sql of [`select public.admin_lookup_editorlm_credit_account('${id(2)}')`,
        `select public.admin_remove_editorlm_credits('${id(2)}','1','${id(9000)}','Rejected fixture')`]) {
        await assert.rejects(role(caller,id(2),sql),caller==='authenticated'?/admin_mfa_required/:/permission denied/);
      }
    }
  });
  await check('administrator removal preserves all held funds and future paid sources and replays exactly once',async()=>{
    await gift(1,'0.2'); await paid(1,101,'subscription',300000); await paid(1,102,'topup',1600000); await paid(1,103,'subscription',5000000,true);
    const held=await json(`select editorlm_private.reserve_machine_credit_hour('${id(301)}','${id(1)}','${id(302)}','${id(303)}','${id(304)}',0,'paid-funding-machine')`);
    assert.ok(!held.error,JSON.stringify(held));
    assert.equal((await lookup(1)).available_credit_units,'1100000');
    const before=await financial(1);
    await assert.rejects(remove(1,'1.100001'),/insufficient_available_credit/);assert.deepEqual(await financial(1),before);
    const receipt=await remove(1,'1.1',400);assert.equal(receipt.removed_credit_units,'1100000');
    assert.equal((await lookup(1)).available_credit_units,'0');
    assert.equal(await query(`select cancelled_units from editorlm_private.paid_credit_allocations where id='${id(103)}'`),'0');
    assert.equal(await query(`select cancelled_units||':'||reserved_units from editorlm_private.paid_credit_allocations where id='${id(102)}'`),'1100000:500000');
    assert.deepEqual(await remove(1,'1.100000',400),receipt);
    await assert.rejects(remove(1,'1',400),/action_conflict/);
    await assert.rejects(remove(2,'1.1',400),/action_conflict/);
    await assert.rejects(remove(1,'1.1',400,'Different reason'),/action_conflict/);
    await query(`select editorlm_private.finish_machine_credit_hour('${id(1)}','${id(301)}',3600000000,false)`);
    assert.equal((await lookup(1)).used_credit_units,'1000000');
    assert.deepEqual(await remove(1,'1.1',400),receipt);
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key='admin-credit-removal:${id(400)}'`),'1');
    await query(`select editorlm_private.assert_credit_funding('${id(1)}')`);
  });
  await check('competing credit removals cannot overspend and late audit failure rolls back funding and ledger together',async()=>{
    await gift(2,'1.000002');
    const attempts=await Promise.allSettled([remove(2,'0.700001',500),remove(2,'0.700001',501)]);
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    assert.match(attempts.find(r=>r.status==='rejected').reason.message,/insufficient_available_credit/);
    assert.equal((await lookup(2)).available_credit_units,'300001');
    await query(`create function public.fail_admin_credit_fixture() returns trigger language plpgsql as $$ begin
      if new.operation_key like 'admin-credit-removal:%' then raise exception 'synthetic_admin_audit_failure'; end if; return new; end $$;
      create trigger fail_admin_credit_fixture before insert on public.editorlm_admin_audit for each row execute function public.fail_admin_credit_fixture()`);
    const before=await financial(2);
    try {await assert.rejects(remove(2,'0.000001',502),/synthetic_admin_audit_failure/);} finally {
      await query('drop trigger fail_admin_credit_fixture on public.editorlm_admin_audit;drop function public.fail_admin_credit_fixture()');
    }
    assert.deepEqual(await financial(2),before);assert.equal((await remove(2,'0.000001',502)).removed_credit_units,'1');
    await query(`insert into public.editorlm_admins(account_id) values('${id(3)}')`);
    await assert.rejects(role('authenticated',id(3),`select public.admin_remove_editorlm_credits('${id(2)}','0.000001','${id(502)}','Exact credit removal')`,'aal2'),/action_conflict/);
    await query(`delete from public.editorlm_admins where account_id='${id(3)}'`);
    for(const value of ['0','-1','0.0000001','1e2','01','9223372036854.775808']) {
      await assert.rejects(remove(2,value),/invalid_credit|credit_amount_overflow/);
    }
  });
}
module.exports={testCreditAdminActions};
