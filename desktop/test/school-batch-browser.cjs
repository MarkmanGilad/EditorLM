'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {browserExecutable}=require('../../scripts/qa-browser.cjs');
const puppeteer=require('../../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
const {temp,school,largeSchool,session,root}=require('./school-batch-fixture.cjs');
const {fixture,html}=require('./school-assessment-fixture.cjs');
const {present,closed}=require(path.join(root,'local.cjs'));
const {assessmentPage}=require(path.join(root,'gradebook.cjs'));

test('real clicks through local Classroom and isolated Hebrew gradebook including reload, reverse sorting and changed marks',
  {timeout:95000},async t=>{
  const tmp=temp(t),s=school(),site=await fixture(t,tmp);
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),
    args:['--disable-background-networking','--no-first-run']});
  const controller=new AbortController();
  let result;
  t.after(async()=>{controller.abort();await result;await browser.close();});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors=[],outside=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request',request=>{
    const u=new URL(request.url());
    if (u.hostname==='127.0.0.1' || u.href==='about:blank' ||
        (u.protocol==='data:' && u.href.startsWith('data:image/') && request.resourceType()==='image'))return request.continue();
    outside.push(u.protocol+'//'+u.hostname);return request.abort();
  });
  async function click(selector) {
    await page.waitForSelector(selector+':enabled',{visible:true});
    await page.click(selector);
  }
  async function start({create=false}={}) {
    let ready;
    const url=new Promise(resolve=>{ready=resolve;});
    result=present('classroom',controller.signal,{authorize:async()=>true,mode:'grades',launch:ready,localOnly:true,autoGoogle:true,
      receiptDir:path.join(tmp,'receipts'),openWebtop:site.openWebtop,fetcher:s.fetcher,
      loadClient:async()=>({client_id:'dummy.apps.googleusercontent.com',client_secret:'sample'})});
    const login=new URL(await url);
    const callback=new URL(login.searchParams.get('redirect_uri'));
    callback.searchParams.set('state',login.searchParams.get('state'));
    callback.searchParams.set('code','example');
    await page.goto(callback.href);
    await click('#body button');
    await click('#batch-start');
    await click('#body input[type=checkbox]');
    const gridReady=site.nextLoad();
    await click('#batch-open');
    await gridReady;
    await click('#batch-scan');
    if(create){
      await page.waitForSelector('#batch-type');
      await page.select('#batch-type','0');
      await click('#batch-plan');
    }
    await page.waitForSelector('#batch-summary');
    assert.equal(await page.$('#batch-type'),null);
  }
  async function finish(){
    await page.click('#close');
    assert.equal(await result,closed);
    await page.goto('about:blank');
  }
  const text=()=>page.$eval('#body',e=>e.innerText);
  try {
    await start({create:true});
    assert.deepEqual(site.calls,[]);
    assert.match(await text(),/3 אירועים חדשים/);
    assert.match(await text(),/11 ציונים לשמירה/);
    assert.equal(await page.$$eval('#batch-confirm',buttons=>buttons.length),1);
    await click('#batch-confirm');
    await page.waitForSelector('#batch-rescan',{timeout:23000});
    assert.match(await text(),/ההעברה הושלמה/);
    await finish();
    assert.deepEqual(site.events.map(e=>e.title),['פונקציות','לולאות','תנאים']);
    assert.deepEqual(site.events.map(e=>e.date),['17/11/2026','10/11/2026','03/11/2026']);
    assert.ok(site.events.every(e=>e.public===false && e.weight==='1' && e.group==='grp2' && e.type==='3' && e.period==='term1'));
    assert.deepEqual(site.events.map(e=>e.marks),[[50,80,null,90],[80,90,0,100],[90,100,50,70]]);
    assert.deepEqual(site.calls.map(c=>c.path),['/create','/grades','/create','/grades','/create','/grades']);
    await start();
    assert.match(await text(),/אין שינויים להעברה/);
    assert.equal(await page.$('#batch-confirm'),null);
    assert.equal(site.calls.length,6);
    await finish();
    s.grades[1][0]=92;
    await start();
    assert.match(await text(),/0 אירועים חדשים/);
    assert.equal(await page.$$eval('details table tbody tr',rows=>rows.length),1);
    assert.match(await text(),/80\s+92/);
    await click('#batch-confirm');
    await page.waitForSelector('#batch-rescan',{timeout:18000});
    assert.match(await text(),/ההעברה הושלמה/);
    assert.equal(site.events.length,3);
    assert.deepEqual(site.calls.slice(6),[{path:'/grades',body:[{id:2,row:0,grade:92}]}]);
    await click('#batch-rescan');
    await page.waitForSelector('#batch-summary');
    assert.match(await text(),/אין שינויים להעברה/);
    assert.equal(site.calls.length,7);
    await finish();
    // The browser shows 63, but the server rejects the save and still has 70.
    // A new plan must be based on a fresh page, never on that unsaved input.
    s.grades[0][3]=6.3;
    site.rejectNextSave();
    await start();
    await click('#batch-confirm');
    await page.waitForSelector('#batch-rescan');
    assert.match(await text(),/ההעברה נעצרה/);
    assert.equal(site.events[2].marks[3],70);
    await click('#batch-rescan');
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('רעננו'));
    assert.equal(await page.$('#batch-confirm'),null);
    assert.equal(site.calls.length,8);
    await finish();
    await start();
    assert.match(await text(),/70\s+63/);
    await click('#batch-confirm');
    await page.waitForSelector('#batch-rescan');
    assert.match(await text(),/ההעברה הושלמה/);
    assert.equal(site.events.length,3);
    assert.equal(site.events[2].marks[3],63);
    assert.deepEqual(site.calls.slice(7),Array.from({length:2},()=>({path:'/grades',body:[{id:1,row:3,grade:63}]})));
    await finish();
    assert.deepEqual([...outside,...site.outside,...errors],[]);
  } catch(e) {
    const state=await page.evaluate(()=>document.body?.innerText?.slice(0,850)).catch(()=>'');
    console.error('Synthetic teacher UI:',state,'Fixture operations:',site.calls.map(c=>c.path),errors);
    throw e;
  }
});

test('teacher form guards — unexpected origin, changed class or sheet, publication checkbox and ambiguous gradebooks',
  {timeout:30000},async t=>{
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),args:['--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  let writes=0;
  await page.setRequestInterception(true);
  page.on('request',req=>{
    if(req.method()==='POST')writes++;
    if(req.url().endsWith('/data') || req.url().endsWith('/ready'))return req.respond({contentType:'application/json',body:'[]'});
    return req.respond({contentType:'text/html;charset=utf-8',body:html});
  });
  const origin='http://127.0.0.1:32123';
  await page.goto(origin);
  await page.waitForSelector('#grid tbody');
  assert.equal((await page.evaluate(assessmentPage,'https://example.invalid',{mode:'batch-scan'})).error,'batch_stale');
  await page.click('#filter');
  assert.equal((await page.evaluate(assessmentPage,origin,{mode:'batch-scan'})).error,'batch_filtered');
  await page.click('#filter');
  const sheet=(await page.evaluate(assessmentPage,origin,{mode:'batch-scan'})).data;
  assert.equal(sheet.book.students.length,4);
  const r={mode:'batch-create',event:{title:'בדיקה',date:'2026-12-01'},
    settings:{type:sheet.context.types[0],weight:1},sheet};
  await page.$eval('#group option',e=>{e.textContent='קבוצה אחרת';});
  assert.equal((await page.evaluate(assessmentPage,origin,r)).error,'batch_before_save');
  await page.click('#cancel');
  await page.$eval('#group option',e=>{e.textContent='קבוצת תכנות';});
  await page.$eval('#disclose',e=>{e.checked=true;});
  assert.equal((await page.evaluate(assessmentPage,origin,r)).error,'batch_before_save');
  await page.click('#cancel');
  await page.$eval('#grid table',table=>{table.after(table.cloneNode(true));});
  assert.equal((await page.evaluate(assessmentPage,origin,{mode:'batch-scan'})).error,'batch_book');
  assert.equal(writes,0);
});

test('a full class in Chrome persists 1,000 marks, then 0, then only the three edited cells', {timeout:150000},async t=>{
  const tmp=temp(t),s=largeSchool(),site=await fixture(t,tmp,s.book.students.map(r=>r.name));
  const open=async()=>{
    const api=await session(s,path.join(tmp,'receipts'),{openBrowser:site.openWebtop});
    t.after(()=>api.close());
    const ready=site.nextLoad();
    await api.open();await ready;
    return api;
  };
  const first=await open(),plan=await first.plan();
  assert.deepEqual([plan.creates,plan.count],[25,1000]);
  assert.deepEqual(await first.apply(plan),{created:25,updated:1000,finished:25,remaining:0,stopped:false});
  await first.close();
  assert.equal(site.events.length,25);
  assert.equal(site.calls.length,50);
  for (const e of site.events)assert.deepEqual(e.marks,s.grades[e.id-1]);
  site.events.reverse();
  const second=await open();
  assert.equal((await second.plan()).ticket,undefined);
  assert.equal(site.calls.length,50);
  s.grades[0][0]=90.75;s.grades[12][19]=0;s.grades[24][39]=92;
  const update=await second.plan();
  assert.deepEqual([update.creates,update.count],[0,3]);
  assert.equal((await second.apply(update)).updated,3);
  await second.close();
  assert.deepEqual(site.calls.slice(50).map(c=>c.body),[
    [{id:1,row:0,grade:90.75}],[{id:13,row:19,grade:0}],[{id:25,row:39,grade:92}]
  ]);
  const last=await open();
  assert.equal((await last.plan()).ticket,undefined);
  assert.equal(site.events.length,25);
  for (const e of site.events)assert.deepEqual(e.marks,s.grades[e.id-1]);
  assert.deepEqual(site.outside,[]);
});
