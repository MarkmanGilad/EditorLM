// Pure calendar tests against the actual PostgreSQL functions. No provider,
// clock replacement, credit grant, subscription mutation or live environment.
const assert = require('node:assert/strict');
async function testCreditPeriods({query,role,check}) {
  const q=value=>value===null?'null':"'"+String(value).replaceAll("'","''")+"'";
  const utc=expression=>`to_char(${expression} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const january='2024-01-31T17:42:01.123456Z';
  const nextYear='2025-01-31T17:42:01.123456Z';
  const periodSql=(anchor,start,end,cycle,at)=>`select coalesce(jsonb_agg(jsonb_build_object(
    'start',${utc('period_start')},'end',${utc('period_end')},'anchor_month',anchor_month,'paid_month',paid_month)),'[]'::jsonb)
    from editorlm_private.current_subscription_credit_period(${[anchor,start,end,cycle,at].map(q).join(',')})`;
  const period=(...args)=>query(periodSql(...args)).then(JSON.parse);
  const boundary=(anchor,offset)=>query(`select ${utc(`editorlm_private.credit_month_boundary(${q(anchor)},${offset})`)}`);
  const ledger=await query('select count(*) from public.credit_ledger');
  const paid=await query('select count(*) from editorlm_private.paid_credit_allocations');

  await check('credit month boundaries retain the original day time and microseconds across clipped months',async()=>{
    const actual=JSON.parse(await query(`select jsonb_agg(${utc(`editorlm_private.credit_month_boundary('${january}',n)`)} order by n)
      from generate_series(0,13) n`));
    assert.deepEqual(actual,[
      '2024-01-31','2024-02-29','2024-03-31','2024-04-30','2024-05-31','2024-06-30','2024-07-31',
      '2024-08-31','2024-09-30','2024-10-31','2024-11-30','2024-12-31','2025-01-31','2025-02-28'
    ].map(date=>date+'T17:42:01.123456Z'));
    assert.equal(await boundary('1900-01-31T00:00:00Z',1),'1900-02-28T00:00:00.000000Z');
    assert.equal(await boundary('2000-01-31T00:00:00Z',1),'2000-02-29T00:00:00.000000Z');
    assert.equal(await boundary('2100-01-31T00:00:00Z',1),'2100-02-28T00:00:00.000000Z');
    assert.equal(await boundary('2024-02-29T08:09:10.000001Z',12),'2025-02-28T08:09:10.000001Z');
    assert.equal(await boundary('2024-02-29T08:09:10.000001Z',48),'2028-02-29T08:09:10.000001Z');
    assert.equal(await boundary('2000-02-29T08:09:10.000001Z',4800),'2400-02-29T08:09:10.000001Z');
  });

  await check('annual payment selects one current monthly period after downtime and no expired or future period',async()=>{
    const result=await period(january,january,nextYear,'year','2024-06-01T00:00:00Z');
    assert.deepEqual(result,[{start:'2024-05-31T17:42:01.123456Z',end:'2024-06-30T17:42:01.123456Z',anchor_month:4,paid_month:5}]);
    assert.deepEqual(await period(january,january,nextYear,'year','2024-01-31T17:42:01.123455Z'),[]);
    assert.deepEqual(await period(january,january,nextYear,'year',nextYear),[]);
    assert.deepEqual(await period(january,january,nextYear,'year','2026-10-10T00:00:00Z'),[]);
    const renewed=await period(january,nextYear,'2026-01-31T17:42:01.123456Z','year','2025-02-15T00:00:00Z');
    assert.deepEqual(renewed,[{start:nextYear,end:'2025-02-28T17:42:01.123456Z',anchor_month:12,paid_month:1}]);
  });

  await check('monthly and annual selection share exact half-open boundaries without drifting the renewal anchor',async()=>{
    const february='2024-02-29T17:42:01.123456Z',march='2024-03-31T17:42:01.123456Z';
    assert.deepEqual(await period(january,january,february,'month',january),
      [{start:january,end:february,anchor_month:0,paid_month:1}]);
    assert.deepEqual(await period(january,january,february,'month',february),[]);
    const renewed=await period(january,february,march,'month',february);
    assert.deepEqual(renewed,[{start:february,end:march,anchor_month:1,paid_month:1}]);
    assert.deepEqual(await period(january,january,nextYear,'year',february),
      [{start:february,end:march,anchor_month:1,paid_month:2}]);
    const before=await period(january,january,nextYear,'year','2024-02-29T17:42:01.123455Z');
    assert.equal(before[0].anchor_month,0);
    // Every instant just before/at all twelve boundaries belongs to exactly one
    // period; the end of the paid year has no allocation.
    const matrix=JSON.parse(await query(`with boundaries as (
      select n,editorlm_private.credit_month_boundary('${january}',n) t from generate_series(1,12) n
    ) select jsonb_agg(jsonb_build_array(n,
      (select anchor_month from editorlm_private.current_subscription_credit_period('${january}','${january}','${nextYear}','year',t-interval '1 microsecond')),
      (select anchor_month from editorlm_private.current_subscription_credit_period('${january}','${january}','${nextYear}','year',t))) order by n) from boundaries`));
    assert.deepEqual(matrix,Array.from({length:12},(_,i)=>[i+1,i,i===11?null:i+1]));
  });

  await check('credit calendar is independent of database timezone DST and the input timezone representation',async()=>{
    const expected=[{start:'2024-03-31T17:42:01.123456Z',end:'2024-04-30T17:42:01.123456Z',anchor_month:2,paid_month:3}];
    for(const zone of ['UTC','Asia/Jerusalem','America/New_York','Pacific/Auckland']) {
      const result=JSON.parse(await query(`begin; set local timezone=${q(zone)};
        ${periodSql(january,january,nextYear,'year','2024-04-01T00:00:00Z')}; commit;`));
      assert.deepEqual(result,expected);
    }
    assert.equal(await boundary('2024-02-01T00:30:00+03:00',1),'2024-02-29T21:30:00.000000Z');
    assert.deepEqual(await period('2024-01-31T19:42:01.123456+02:00',january,nextYear,'year','2024-04-01T00:00:00Z'),expected);
  });

  await check('invalid or unaligned paid windows cannot manufacture an allocation and the calendar grants no authority',async()=>{
    for(const args of [
      [null,january,nextYear,'year',january],
      [january,january,null,'year',january],
      [january,january,nextYear,null,january],
      [january,january,nextYear,'year',null],
      [january,january,nextYear,'year','infinity'],
      [january,january,nextYear,'week',january],
      [january,january,nextYear,'month',january],
      [january,'2024-02-28T17:42:01.123456Z','2024-03-31T17:42:01.123456Z','month',january],
      [january,'2024-02-29T17:42:01.123456Z','2024-03-29T17:42:01.123456Z','month',january],
      [january,'2023-01-31T17:42:01.123456Z',january,'year',january],
      [january,january,january,'year',january]
    ]) await assert.rejects(period(...args),/subscription_paid_window_invalid/);
    for(const [anchor,offset] of [[null,0],['infinity',0],[january,-1],[january,'null']]) {
      await assert.rejects(boundary(anchor,offset),/credit_calendar_invalid/);
    }
    for(const caller of ['anon','authenticated','service_role','editorlm_account_web']) {
      await assert.rejects(role(caller,'bcb00000-0000-4000-8000-000000000001',
        periodSql(january,january,nextYear,'year',january)),/permission denied/);
    }
    assert.equal(await query('select count(*) from public.credit_ledger'),ledger);
    assert.equal(await query('select count(*) from editorlm_private.paid_credit_allocations'),paid);
  });
}
module.exports={testCreditPeriods};
