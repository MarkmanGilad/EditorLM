// Synthetic paid ledger entries exercise consumption, not payment verification.
// Only the disposable DB owner inserts fixtures; no runtime grant API exists.
const assert = require('node:assert/strict');
async function testPaidFunding({query,manage,worker,role,check,plan}) {
  const id=n=>`bcb00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let action=10000;
  const revision=await query(`select revision from public.editorlm_plans where id='${plan}'`);
  const account=async n=>{
    const owner=id(n);
    await query(`insert into auth.users values('${owner}','paid-${n}@example.invalid',now());
      update public.editorlm_accounts set status='active' where id='${owner}'`);
    await manage(`select public.admin_assign_editorlm_plan('${owner}','${plan}',${revision},'${id(action++)}','Synthetic paid source test access')`);
    return owner;
  };
  const gift=(owner,credits)=>manage(`select public.admin_grant_editorlm_credits('${owner}','${credits}',now()+interval '1 day',
    '${id(action++)}','Synthetic free funding')`);
  const paid=async(owner,n,kind,units,source=n)=>{
    // Fixture inserts the ledger entry and its metadata atomically. This is not
    // a simulated webhook or an assertion that a real payment was verified.
    await query(`begin;
      select editorlm_private.post_credit('${owner}','${kind==='subscription'?'monthly_subscription_grant':'paid_topup'}',${units},
        'paid-fixture:${id(n)}','Synthetic paid funding');
      insert into editorlm_private.paid_credit_allocations(id,account_id,grant_entry_id,environment,transaction_id,line_id,
        subscription_id,kind,credit_units,period_start,period_end,purchased_at,expires_at)
        select '${id(n)}','${owner}',id,'sandbox','transaction_${source}','line_${source}','subscription_${owner}','${kind}',${units},
          ${kind==='subscription'?"now()-interval '1 hour',now()+interval '1 day'":"null,null"},
          '2026-01-01T00:00:00Z',${kind==='subscription'?"now()+interval '1 day'":"null"}
        from public.credit_ledger where operation_key='paid-fixture:${id(n)}'; commit;`);
  };
  await manage(`select public.admin_put_editorlm_credit_rate('machine','paid-funding-machine','1',true,0,'${id(action++)}','Synthetic rate')`);
  await manage(`select public.admin_put_editorlm_credit_rate('ocr','paid-funding-ocr','100',true,0,'${id(action++)}','Synthetic rate')`);
  const embeddingRevision=await query("select revision from editorlm_private.credit_rates where kind='embedding' and resource='text-embedding-3-large'");
  await manage(`select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','10',true,${embeddingRevision},'${id(action++)}','Synthetic rate')`);
  const reserve=async(owner,n,kind)=>{
    const operation=id(n);
    if (kind==='embedding') {
      const receipt=JSON.parse(await worker(`select public.reserve_embedding_request('${owner}','${operation}',100000,1,repeat('a',64))`));
      return {owner,operation,kind,attempt:receipt.attempt_id,receipt};
    }
    const statement=kind==='machine'
      ?`select editorlm_private.reserve_machine_credit_hour('${operation}','${owner}','${id(n+1000)}','${id(n+2000)}','${id(n+3000)}',0,'paid-funding-machine')`
      :`select editorlm_private.reserve_ocr_credit('${operation}','${owner}',repeat('a',64),10,'paid-funding-ocr','consent-v1','northeurope','auto')`;
    return {owner,operation,kind,attempt:operation,receipt:JSON.parse(await query(statement))};
  };
  const dispatch=async item=>{
    if(item.kind==='embedding') return worker(`select public.begin_embedding_dispatch('${item.owner}','${item.operation}','${item.attempt}')`);
    if(item.kind==='ocr') return query(`select editorlm_private.dispatch_ocr_credit('${item.owner}','${item.operation}')`);
  };
  const finish=async(item,release=false)=>{
    const statement=item.kind==='embedding'
      ?(release?`select public.release_embedding_request('${item.owner}','${item.operation}','${item.attempt}')`
        :`select public.complete_embedding_request('${item.owner}','${item.operation}','${item.attempt}',70000,'measured')`)
      :item.kind==='machine'
        ?`select editorlm_private.finish_machine_credit_hour('${item.owner}','${item.operation}',${release?0:2520000000},${release})`
        :`select editorlm_private.finish_ocr_credit('${item.owner}','${item.operation}',${release?0:7},'${release?'not_submitted':'delivered'}',${release?'null':"repeat('b',64)"})`;
    const value=await (item.kind==='embedding'?worker(statement):query(statement));
    if (item.kind==='embedding' && release) {
      assert.ok(value==='t' || value==='f'); // psql prints SQL booleans, not JSON.
      return value==='t';
    }
    return JSON.parse(value);
  };
  const paidState=owner=>query(`select jsonb_agg(jsonb_build_array(kind,used_units,reserved_units,cancelled_units) order by kind)
    from editorlm_private.paid_credit_allocations where account_id='${owner}'`).then(JSON.parse);
  const snapshot=owner=>query(`select editorlm_private.free_credit_snapshot('${owner}')`).then(JSON.parse);
  const seed=async(n)=>{
    const owner=await account(n);
    await gift(owner,'0.2');
    await paid(owner,n+100,'topup',600000); // Earlier insertion must not win over the subscription.
    await paid(owner,n+200,'subscription',300000);
    return owner;
  };

  await check('paid funding metadata is private matches the original ledger and preserves business uniqueness',async()=>{
    const owner=await seed(1);
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      await assert.rejects(role(caller,owner,'select * from editorlm_private.paid_credit_allocations'),/permission denied/);
      await assert.rejects(role(caller,owner,`select editorlm_private.reserve_paid_funding('${owner}','machine','${id(9)}','${id(9)}',1)`),/permission denied/);
      await assert.rejects(role(caller,owner,`select editorlm_private.finish_paid_funding('${owner}','machine','${id(9)}','${id(9)}',1)`),/permission denied/);
    }
    await assert.rejects(query(`update editorlm_private.paid_credit_allocations set transaction_id='changed' where account_id='${owner}'`),/paid_source_immutable/);
    await assert.rejects(query(`delete from editorlm_private.paid_credit_allocations where account_id='${owner}'`),/paid_source_immutable/);
    await assert.rejects(query(`insert into editorlm_private.paid_credit_allocations
      select '${id(900)}',account_id,grant_entry_id,environment,transaction_id,line_id,subscription_id,kind,credit_units+1,
        used_units,reserved_units,cancelled_units,period_start,period_end,purchased_at,expires_at
      from editorlm_private.paid_credit_allocations where id='${id(201)}'`),/paid_source_ledger_mismatch/);
    assert.equal(await query(`select ever_paid from public.editorlm_accounts where id='${owner}'`),'f');
    const shown=await snapshot(owner);
    assert.deepEqual(shown.allocations.map(a=>a.kind),['manual','subscription','topup']);
    assert.equal(shown.available_tokens,1100000);
    assert.equal(shown.allocations[2].expires_at,null);
  });

  for(const [index,kind] of ['embedding','machine','ocr'].entries()) {
    await check(`${kind} consumes free then subscription then topup and keeps the original partial settlement`,async()=>{
      const owner=await seed(10+index),item=await reserve(owner,1000+index,kind);
      assert.equal(item.receipt.error,undefined,JSON.stringify(item.receipt));
      assert.deepEqual(await paidState(owner),[['subscription',0,300000,0],['topup',0,500000,0]]);
      assert.equal((await snapshot(owner)).available_tokens,100000);
      await dispatch(item);
      const results=await Promise.all([finish(item),finish(item)]);
      assert.deepEqual(results[0],results[1]);
      assert.deepEqual(await paidState(owner),[['subscription',300000,0,0],['topup',200000,0,0]]);
      assert.equal((await snapshot(owner)).available_tokens,400000);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });
  }

  await check('machine and OCR compete for the same paid lot without counting it as historical funding',async()=>{
    const owner=await account(20); await paid(owner,320,'topup',1000000);
    const results=await Promise.all([reserve(owner,1020,'machine'),reserve(owner,1021,'ocr')]);
    const accepted=results.filter(x=>!x.receipt.error),denied=results.filter(x=>x.receipt.error);
    assert.equal(accepted.length,1); assert.equal(denied.length,1);
    assert.equal(denied[0].receipt.error,'allowance_exhausted');
    assert.equal((await snapshot(owner)).available_tokens,0);
    await finish(accepted[0],true);
    assert.deepEqual(await paidState(owner),[['topup',0,0,0]]);
  });

  for(const [index,kind] of ['embedding','machine','ocr'].entries()) {
    await check(`${kind} finishes against held paid sources after expiry without cancelling an unrelated gift`,async()=>{
      const owner=await seed(30+index),item=await reserve(owner,1030+index,kind);
      await dispatch(item);
      await gift(owner,'0.5');
      await query(`update editorlm_private.paid_credit_allocations set expires_at=now()-interval '1 second' where account_id='${owner}'`);
      assert.equal((await snapshot(owner)).available_tokens,500000);
      await query(`select editorlm_private.expire_free_allocations('${owner}')`);
      assert.deepEqual(await paidState(owner),[['subscription',0,300000,0],['topup',0,500000,100000]]);
      await finish(item);
      assert.deepEqual(await paidState(owner),[['subscription',300000,0,0],['topup',200000,0,400000]]);
      assert.equal((await snapshot(owner)).available_tokens,500000);
      await query(`select editorlm_private.expire_free_allocations('${owner}')`);
      assert.equal((await snapshot(owner)).available_tokens,500000);
      assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
    });
  }

  await check('expired paid reservations cannot authorize new dispatch and release only their original sources',async()=>{
    for(const [index,kind] of ['embedding','machine','ocr'].entries()) {
      const owner=await seed(40+index),item=await reserve(owner,1040+index,kind);
      await query(`update editorlm_private.paid_credit_allocations set expires_at=now()-interval '1 second' where account_id='${owner}'`);
      assert.equal(await query(`select editorlm_private.paid_funding_allowed('${owner}','${kind}','${item.operation}','${item.attempt}')`),'f');
      if(kind==='embedding') assert.equal(await dispatch(item),'f');
      if(kind==='ocr') await assert.rejects(dispatch(item),/ocr_funding_expired/);
      await finish(item,true);
      assert.deepEqual(await paidState(owner),[['subscription',0,0,300000],['topup',0,0,600000]]);
      assert.equal((await snapshot(owner)).available_tokens,200000);
    }
  });

  await check('paid start admission uses current time even when expiry occurs inside an older transaction',async()=>{
    for(const [index,kind] of ['embedding','machine','ocr'].entries()) {
      const owner=await seed(80+index),item=await reserve(owner,1080+index,kind);
      const allowed=await query(`begin;
        update editorlm_private.paid_credit_allocations set expires_at=clock_timestamp()+interval '100 milliseconds' where account_id='${owner}';
        select pg_sleep(0.2);
        select editorlm_private.paid_funding_allowed('${owner}','${kind}','${item.operation}','${item.attempt}'); rollback;`);
      assert.equal(allowed,'f');
      await finish(item,true);
    }
  });

  await check('the same topup line cannot fund two accounts and the losing ledger grant rolls back',async()=>{
    const first=await account(60),second=await account(61);
    const results=await Promise.allSettled([paid(first,360,'topup',100000,999),paid(second,361,'topup',100000,999)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.match(results.find(r=>r.status==='rejected').reason.message,/paid_topup_line/);
    assert.equal(await query(`select count(*) from public.credit_ledger where operation_key in ('paid-fixture:${id(360)}','paid-fixture:${id(361)}')`),'1');
    assert.equal((await snapshot(first)).available_tokens+(await snapshot(second)).available_tokens,100000);
  });

  await check('a paid source write failure rolls back free sources usage counters and ledger settlement together',async()=>{
    for(const [index,kind] of ['embedding','machine','ocr'].entries()) {
      const owner=await seed(70+index),item=await reserve(owner,1070+index,kind);
      await dispatch(item);
      const before=await snapshot(owner),beforePaid=await paidState(owner);
      const beforeLedger=await query(`select count(*) from public.credit_ledger where account_id='${owner}'`);
      await query(`create function editorlm_private.synthetic_paid_failure() returns trigger language plpgsql as $$
        begin raise exception 'synthetic_paid_write_failure'; end $$;
        create trigger synthetic_paid_failure before update on editorlm_private.paid_credit_allocations
          for each row when (new.account_id='${owner}'::uuid and new.used_units>old.used_units)
          execute function editorlm_private.synthetic_paid_failure()`);
      try {
        await assert.rejects(finish(item),/synthetic_paid_write_failure/);
        assert.deepEqual(await snapshot(owner),before);
        assert.deepEqual(await paidState(owner),beforePaid);
        assert.equal(await query(`select count(*) from public.credit_ledger where account_id='${owner}'`),beforeLedger);
      } finally {
        await query('drop trigger synthetic_paid_failure on editorlm_private.paid_credit_allocations; drop function editorlm_private.synthetic_paid_failure()');
      }
      await finish(item);
      assert.equal((await snapshot(owner)).available_tokens,400000);
    }
  });

  await check('scheduled expiry includes accounts with only paid sources and preserves ledger reconciliation',async()=>{
    const owner=await account(50);await paid(owner,350,'topup',900000);
    await query(`update editorlm_private.paid_credit_allocations set expires_at=now()-interval '1 second' where account_id='${owner}'`);
    const result=JSON.parse(await worker('select public.expire_editorlm_free_allocations(1000)'));
    assert.equal(result.failed_accounts,0);
    assert.deepEqual(await paidState(owner),[['topup',0,0,900000]]);
    assert.equal((await snapshot(owner)).available_tokens,0);
    assert.equal(await worker('select count(*) from public.reconcile_editorlm_credit()'),'0');
  });
}
module.exports={testPaidFunding};
