const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');

async function testCreditAdminDashboard({query, manage, role, check}) {
  const id = n => `bcd00000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  const list = args => manage(`select public.admin_list_editorlm_credit_accounts(${args || ''})`).then(JSON.parse);
  const summary = () => manage('select public.admin_get_editorlm_credit_user_summary()').then(JSON.parse);
  await check('credit dashboard is fresh-only and requires MFA; historical token dashboard cannot be called', async () => {
    await assert.rejects(query(readFileSync(resolve(__dirname,'../gateway/supabase/credit-admin-dashboard.sql'),'utf8')), /credit_dashboard_requires_fresh_installation/);
    const admin = 'bd000000-0000-4000-8000-000000000001';
    for (const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      for (const statement of ['select * from editorlm_private.credit_admin_accounts()',
        'select public.admin_list_editorlm_accounts()', 'select public.admin_get_editorlm_user_summary()']) {
        await assert.rejects(role(caller,admin,statement,'aal2'),/permission denied/);
      }
      if (caller !== 'authenticated') {
        await assert.rejects(role(caller,admin,'select public.admin_list_editorlm_credit_accounts()'),/permission denied/);
        await assert.rejects(role(caller,admin,'select public.admin_get_editorlm_credit_user_summary()'),/permission denied/);
      }
    }
    await assert.rejects(role('authenticated',admin,'select public.admin_list_editorlm_credit_accounts()'),/admin_mfa_required/);
    await assert.rejects(role('authenticated',id(999),'select public.admin_get_editorlm_credit_user_summary()','aal2'),/admin_required|account_unavailable|account_not_found/);
  });
  await check('credit dashboard preserves exact expiry-aware balances and numeric pagination without writes', async () => {
    await query(`insert into auth.users values ('${id(1)}','dashboard-one@example.invalid',now()),('${id(2)}','dashboard-two@example.invalid',now());
      update public.editorlm_accounts set status='active' where id in ('${id(1)}','${id(2)}')`);
    await manage(`select public.admin_grant_editorlm_credits('${id(1)}','9.000001',now()+interval '1 day','${id(101)}','Dashboard fixture')`);
    await manage(`select public.admin_grant_editorlm_credits('${id(2)}','100',now()+interval '1 day','${id(102)}','Dashboard fixture')`);
    const ordered = await list(`p_search=>'dashboard-',p_sort=>'available',p_limit=>1`);
    assert.equal(ordered.balance_unit,'microcredits'); assert.equal(ordered.units_per_credit,'1000000');
    assert.equal(ordered.total,2); assert.equal(ordered.rows[0].id,id(1));
    assert.equal(ordered.rows[0].available_credit_units,'9000001');
    assert.equal((await list(`p_search=>'dashboard-',p_sort=>'available',p_limit=>1,p_offset=>1`)).rows[0].id,id(2));
    assert.equal((await list(`p_search=>'dashboard-',p_filter=>'low_balance',p_threshold=>9000001`)).total,0);
    assert.equal((await list(`p_search=>'dashboard-',p_filter=>'low_balance',p_threshold=>9000002`)).rows[0].id,id(1));
    // Pending expiry must affect the displayed balance before any cleanup job.
    await query(`update public.editorlm_free_allocations set expires_at=now()-interval '1 second' where account_id='${id(1)}'`);
    assert.equal((await list(`p_search=>'dashboard-one@'`)).rows[0].available_credit_units,'0');
    assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${id(1)}'`),'9000001');
    await query(`update public.editorlm_free_allocations set expires_at=now()+interval '1 day' where account_id='${id(1)}'`);
    const before = await query('select count(*) from public.credit_ledger');
    let rows=[],offset=0;
    for (;;) {
      const page=await list(`p_limit=>100,p_offset=>${offset},p_include_deleted=>true`);
      rows.push(...page.rows); offset+=page.rows.length;
      if(offset>=page.total) break;
    }
    assert.equal(rows.length,new Set(rows.map(r=>r.id)).size);
    for(const row of rows) {
      const expected=await query(`select (editorlm_private.free_credit_snapshot('${row.id}')->>'available_tokens')::bigint`);
      assert.equal(row.available_credit_units,expected);
      assert.equal(typeof row.used_credit_units,'string'); assert.equal(typeof row.embedding_cost_microusd,'string');
      assert.equal('available_tokens' in row,false);
    }
    assert.equal(await query('select count(*) from public.credit_ledger'),before);
    for(const args of [`p_filter=>'low_balance'`,`p_threshold=>1`,`p_filter=>'retrying',p_days=>7`,`p_filter=>'unknown'`,`p_limit=>101`]) {
      await assert.rejects(list(args),/invalid_account_list/);
    }
  });
  await check('credit dashboard counts all three service charges but not grants and exposes embedding costs separately', async () => {
    const result=await summary();
    const expected=JSON.parse(await query(`select jsonb_object_agg(kind,total::text) from (
      select l.kind,sum(-l.delta_tokens::numeric) total from public.credit_ledger l
      join public.editorlm_accounts a on a.id=l.account_id
      where a.status<>'deleted' and not exists(select 1 from public.editorlm_admins ad where ad.account_id=a.id and ad.enabled)
        and l.created_at>=date_trunc('month',now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem'
        and l.kind in ('embedding_usage','machine_usage','ocr_usage') group by l.kind) sums`));
    assert.deepEqual(Object.keys(expected).sort(),['embedding_usage','machine_usage','ocr_usage']);
    assert.ok(Object.values(expected).every(v=>BigInt(v)>0n));
    assert.equal(BigInt(result.month_credit_units),Object.values(expected).reduce((sum,v)=>sum+BigInt(v),0n));
    assert.equal('month_tokens' in result,false); assert.equal('month_cost_microusd' in result,false);
    const registered=await query(`select count(*) from public.editorlm_accounts a where status<>'deleted'
      and not exists(select 1 from public.editorlm_admins ad where ad.account_id=a.id and ad.enabled)`);
    assert.equal(result.registered,Number(registered));
    assert.equal(result.month_start,await query(`select to_jsonb(date_trunc('month',now() at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem') #>> '{}'`));
    const zeroWork=await query(`select count(*) from editorlm_private.machine_credit_hours where state='settled' and measured_microseconds>0 and charged_units=0`);
    assert.ok(Number(zeroWork)>0,'suite must retain actual zero-price machine work');
    assert.equal(await query(`select count(*) from editorlm_private.credit_admin_accounts() c where c.last_used_at is null
      and exists(select 1 from editorlm_private.machine_credit_hours h where h.account_id=c.id and state='settled' and measured_microseconds>0)`),'0');
  });
  await check('credit dashboard keeps a retrying paid plan separate from expired plans without renewing allocations', async () => {
    // Existing settled paid fixture retains its original receipt and assignment.
    const owner='bcf00000-0000-4000-8000-000000000002';
    await query(`update editorlm_private.payment_subscriptions set state='retrying' where account_id='${owner}'`);
    const before=await query(`select allowance_tokens from public.embedding_entitlements where account_id='${owner}'`);
    const current=await list(`p_search=>'${owner}',p_filter=>'retrying'`);
    assert.equal(current.total,1); assert.equal(current.rows[0].plan_status,'retrying');
    assert.equal((await list(`p_search=>'${owner}',p_filter=>'expired'`)).total,0);
    assert.ok((await summary()).retrying>=1);
    assert.equal(await query(`select allowance_tokens from public.embedding_entitlements where account_id='${owner}'`),before);
    await query(`update editorlm_private.payment_subscriptions set state='active' where account_id='${owner}'`);
  });
}
module.exports={testCreditAdminDashboard};
