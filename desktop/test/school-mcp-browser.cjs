// Run with scripts/test-report.cjs on Windows against the extracted, private ZIP.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { browserExecutable } = require('../../scripts/qa-browser.cjs');
const puppeteer = require('../../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
const { present } = require(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR, 'local.cjs'));
const { vault } = require(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR, 'vault.cjs'));
const fs = require('node:fs');
const os = require('node:os');

test('local consent, Hebrew rendering, no remote requests and no markup injection', {timeout:30000}, async t => {
  assert.ok(process.env.EDITORLM_TEST_REPORT);
  const controller = new AbortController();
  const browser = await puppeteer.launch({headless:true,
    executablePath: browserExecutable(),
    args: ['--disable-background-networking','--disable-sync','--no-first-run']});
  t.after(async () => { controller.abort(); await browser.close(); });
  const page = await browser.newPage();
  const external = [];
  await page.setRequestInterception(true);
  page.on('request', req => {
    if (new URL(req.url()).hostname === '127.0.0.1') return req.continue();
    external.push(req.url()); return req.abort();
  });
  const content = 'ספרות · <img src="https://invalid.example/"> עמוד 10';
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'school-ui-'));
  t.after(() => fs.rmSync(folder, {recursive:true, force:true}));
  const service = 'com.editorlm.test.' + require('node:crypto').randomUUID();
  const store = vault(folder, {service});
  if (process.platform === 'darwin') t.after(async () => {
    if (await store.exists('mashov')) await store.remove('mashov');
  });
  let logins = 0;
  const request = () => present('homework',controller.signal, {authorize:async()=>true,
    store,
    login: async (site, account) => {
      logins++;
      assert.equal(site, 'mashov');
      assert.equal(account.password, 'synthetic');
      return {students:['תלמיד'], read: async () => [content]};
    },
    launch: async url => { await page.goto(url); }
  });
  const result = request();
  page.setDefaultTimeout(7000);
  await page.waitForSelector('#credentials',{visible:true});
  await page.waitForSelector('#username:enabled',{visible:true});
  await page.type('#semel','123456');
  await page.type('#username','example');
  await page.type('#password','synthetic');
  await page.click('#remember');
  assert.equal(await page.$('#secret'),null);
  await page.click('button[type=submit]');
  await page.waitForSelector('#read',{visible:true});
  await page.click('#read');
  await page.waitForSelector('#share',{visible:true});
  assert.equal(await page.$eval('#preview', e=>e.textContent),content);
  assert.equal(await page.$('#preview img'),null);
  assert.deepEqual(external,[]);
  assert.ok(!page.url().includes('#'));
  assert.equal(await Promise.race([result, new Promise(r=>setTimeout(()=>r('waiting'),100))]),'waiting');
  await page.click('#share');
  assert.equal(await result, content);
  await page.waitForSelector('#share',{hidden:true});
  assert.ok(await store.exists('mashov'));
  await page.goto('about:blank');
  const again = request();
  await page.waitForSelector('#credentials',{visible:true});
  await page.waitForSelector('#saved',{visible:true});
  assert.equal(await page.$eval('#password', el => el.getClientRects().length),0);
  assert.equal(logins,1);
  await page.click('button[type=submit]');
  await page.waitForSelector('#read',{visible:true});
  assert.equal(logins,2);
  await page.click('#cancel');
  assert.equal(await again,'No school content shared.');
  await page.waitForSelector('#cancel',{hidden:true});
  await page.goto('about:blank');
  const forget = request();
  await page.waitForSelector('#credentials',{visible:true});
  await page.waitForSelector('#remove',{visible:true});
  page.once('dialog', dialog => dialog.accept());
  await page.click('#remove');
  await page.waitForSelector('#username:enabled',{visible:true});
  assert.equal(await store.exists('mashov'),false);
  await page.click('#cancel');
  await forget;
  assert.deepEqual(external,[]);
});

test('Webtop official sign-in flow in isolated Chrome against a disposable school fixture',
  {timeout:40000}, async t => {
  const http = require('node:http');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'school-fixture-'));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  let ready=false, reads=0, loaded=false, teacher=false;
  const reports=[];
  let gradesReady=false, gradeLogins=0, gradeHomes=0;
  const fixture = http.createServer((req,res) => {
    if (req.url.startsWith('/login.aspx?')) {
      gradeLogins++;
      if (gradesReady) { res.writeHead(302,{Location:'/default.aspx'}); return res.end(); }
      return res.end('<html><body>Login</body></html>');
    }
    if (req.url.startsWith('/reports/')) {
      reports.push([req.method,req.url]);
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end(`<html><body><h1>מתמטיקה יא2</h1><table>
        <tr><th>שם התלמיד</th><th>ציון מבחן</th><th>תעודת זהות</th></tr>
        <tr><td>בדיקה</td><td>51<span hidden>secret</span><input value="private"></td><td>private</td></tr>
        <tr style="display:none"><td>hidden</td><td>hidden</td><td>hidden</td></tr>
        </table><script>fetch('/reports/executed')</script><img src="/reports/tracker"></body></html>`);
    }
    if (req.url === '/default.aspx') {
      gradeHomes++;
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end(`<html><body><div id="mark">other score 83 unselected</div>
        <table hidden><tr><td>hidden</td><td>secret</td></tr><tr><td>x</td><td>y</td></tr></table>
        <a href="/reports/GradesReport.aspx?classId=12">ציונים מתמטיקה יא2</a>
        <a href="/reports/DeleteGrades.aspx">ציונים מתמטיקה יא2</a>
        <a href="/reports/Grades.aspx?action=delete">ציונים מתמטיקה יא2</a>
        <a href="/reports/Grades.aspx" onclick="return false">ציונים מתמטיקה יא2</a>
        <a href="/reports/GradesList.aspx" hidden>ציונים מתמטיקה יא2</a>
        <iframe src="/report.aspx"></iframe>
        <script>const r=document.createRange();const t=document.querySelector('#mark').firstChild;
        r.setStart(t,6);r.setEnd(t,14);window.getSelection().addRange(r);</script></body></html>`);
    }
    if (req.url === '/report.aspx') {
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.end(`<table><tr><th>שם</th><th>ציון</th><th>הערה</th></tr>
        <tr><td>private</td><td><span style="display:none">secret</span>83</td><td><input value="omitted">הערה</td></tr>
        <tr hidden><td>hidden</td><td>20</td><td>hidden</td></tr>
        <tr><td>second</td><td>91</td><td><textarea>secret</textarea>טוב</td></tr></table>`);
    }
    if (req.url === '/server/api/dashboard/InitDashboard' && req.method === 'POST') {
      reads++;
      if (!ready && !teacher) { res.writeHead(401); res.end(); return; }
      res.writeHead(200,{'content-type':'application/json'});
      if (teacher) return res.end(JSON.stringify({status:ready,data:{widgets:['private']}}));
      res.end(JSON.stringify({status:true,data:{childrens:[{id:'123',firstName:'דוגמה',private:'excluded'}]}}));
    } else {
      if (req.url === '/') loaded=true;
      res.writeHead(200,{'content-type':'text/html'});
      res.end('<html><meta charset="utf-8"><body><h1>ריכוז מידע</h1>Demo school</body></html>');
    }
  });
  await new Promise(r => fixture.listen(0,'127.0.0.1',r));
  t.after(() => fixture.close());
  const address = 'http://127.0.0.1:'+fixture.address().port;
  const entry = path.join(tmp,'fixture.cjs');
  // Test copy only. No production switches for alternate URLs or hidden login.
  const src = fs.readFileSync(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR,'webtop.cjs'),'utf8')
    .replaceAll('https://www.smartschool.co.il',address)
    .replaceAll('https://webtop.smartschool.co.il',address)
    .replaceAll('https://webtopserver.smartschool.co.il',address)
    .replace("'--no-first-run'", "'--no-first-run','--headless=new'");
  assert.ok(!src.includes('smartschool.co.il'));
  assert.ok(src.includes('--headless=new'));
  fs.copyFileSync(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR,'gradebook.cjs'),path.join(tmp,'gradebook.cjs'));
  fs.copyFileSync(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR,'search.cjs'),path.join(tmp,'search.cjs'));
  fs.copyFileSync(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR,'transfer.cjs'),path.join(tmp,'transfer.cjs'));
  fs.writeFileSync(entry,src);
  const browser = await puppeteer.launch({headless:true,executablePath:browserExecutable(),
    args:['--disable-background-networking','--no-first-run']});
  const control = new AbortController();
  t.after(async()=>{control.abort(); await browser.close();});
  const page=await browser.newPage();
  page.setDefaultTimeout(7000);
  const modes=[];
  const profiles=()=>fs.readdirSync(os.tmpdir()).filter(f=>f.startsWith('editorlm-webtop-')).sort();
  const baseline=profiles();
  const launchWebtop=options=>{
    modes.push(options.regular);
    return require(entry).openWebtop(options);
  };
  const result=present('students',control.signal,{authorize:async()=>true,
    localOnly:true,webtop:true,
    store:{exists:()=>false},
    openWebtop:launchWebtop,
    launch:async url=>{await page.goto(url);}
  });
  await page.waitForSelector('#openWebtop',{visible:true});
  assert.equal(await page.$eval('#password', el=>el.getClientRects().length),0);
  await page.click('#openWebtop');
  await page.waitForSelector('#connect:enabled',{visible:true});
  for (let n=0; !loaded && n<80; n++) await new Promise(r=>setTimeout(r,50));
  assert.ok(loaded);
  await new Promise(r=>setTimeout(r,300));
  assert.equal(reads,0);
  await page.click('#connect');
  await page.waitForSelector('#problem',{visible:true});
  assert.equal(reads,1,await page.$eval('#problem',e=>e.textContent));
  ready=true;
  await page.click('#connect');
  await page.waitForSelector('#preview',{visible:true});
  assert.equal(await page.$eval('#preview',e=>e.textContent),'דוגמה');
  assert.equal(await page.$eval('#share',e=>e.getClientRects().length),0);
  await page.click('#cancel');
  assert.equal(await result,'No school content shared.');
  assert.equal(reads,2);
  assert.deepEqual(modes,[false]);
  assert.deepEqual(profiles(),baseline);

  await page.goto('about:blank');
  teacher=true;
  ready=loaded=false;
  const status = present('connection',control.signal,{authorize:async()=>true,
    openWebtop:launchWebtop,
    launch:async url=>{await page.goto(url);}
  });
  await page.waitForSelector('#openWebtop:enabled',{visible:true});
  assert.equal(await page.$eval('#site',e=>e.hidden),true);
  assert.equal(await page.$eval('#regular',e=>e.checked),false);
  await page.click('#regular');
  await page.click('#openWebtop');
  await page.waitForSelector('#connect:enabled',{visible:true});
  for (let n=0; !loaded && n<80; n++) await new Promise(r=>setTimeout(r,50));
  assert.ok(loaded);
  await new Promise(r=>setTimeout(r,300));
  assert.equal(reads,2);
  await page.click('#connect');
  await page.waitForSelector('#problem',{visible:true});
  assert.equal(reads,3);
  assert.equal(await page.$eval('#result',e=>e.hidden),true);
  ready=true;
  await page.click('#connect');
  await page.waitForSelector('#share',{visible:true});
  const message='החיבור לסמארטסקול הצליח. זוהה מסך ״ריכוז מידע״ והתקבלה תשובה מהלוח הראשי.';
  assert.equal(await page.$eval('#preview',e=>e.textContent),message);
  assert.equal(await page.$eval('#choose',e=>e.hidden),true);
  assert.equal(await Promise.race([status,new Promise(r=>setTimeout(()=>r('waiting'),100))]),'waiting');
  await page.click('#share');
  assert.equal(await status,message);
  assert.equal(reads,4);
  assert.deepEqual(modes,[false,true]);
  assert.deepEqual(profiles(),baseline);

  await page.goto('about:blank');
  const grades = present('grades_connection',control.signal,{authorize:async()=>true,
    openWebtop:launchWebtop, launch:async url=>{await page.goto(url);}
  });
  await page.waitForSelector('#openWebtop:enabled',{visible:true});
  assert.equal(await page.$eval('#portalHost',e=>e.textContent),'www.smartschool.co.il');
  for (const signedIn of [false,true]) {
    gradesReady=signedIn;
    await page.click('#openWebtop');
    await page.waitForSelector('#connect:enabled',{visible:true});
    for (let n=0; !(signedIn ? gradeHomes : gradeLogins) && n<80; n++) await new Promise(r=>setTimeout(r,50));
    await new Promise(r=>setTimeout(r,300));
    await page.click('#connect');
    if (!signedIn) {
      await page.waitForSelector('#problem',{visible:true});
      assert.match(await page.$eval('#problem',e=>e.textContent),/default\.aspx/);
      assert.equal(await page.$eval('#result',e=>e.hidden),true);
    }
  }
  await page.waitForSelector('#share',{visible:true});
  const home='זוהה עמוד הבית של מערכת הציונים בסמארטסקול. לא נקראו ציונים.';
  assert.equal(await page.$eval('#preview',e=>e.textContent),home);
  await page.click('#share');
  assert.equal(await grades,home);
  assert.equal(reads,4);
  assert.equal(gradeHomes,1);
  assert.equal(gradeLogins,2);
  assert.deepEqual(profiles(),baseline);

  await page.goto('about:blank');
  const teacherData = present('teacher_grades',control.signal,{authorize:async()=>true,
    openWebtop:launchWebtop,launch:async url=>{await page.goto(url);}
  });
  await page.waitForSelector('#openWebtop:enabled',{visible:true});
  await page.click('#openWebtop');
  await page.waitForSelector('#connect:enabled',{visible:true});
  assert.match(await page.$eval('#clock',e=>e.textContent),/^(10:00|9:\d\d)$/);
  for (let n=0; gradeHomes<2 && n<80; n++) await new Promise(r=>setTimeout(r,50));
  await new Promise(r=>setTimeout(r,400));
  await page.click('#connect');
  await page.waitForSelector('#tables:enabled',{visible:true});
  await page.click('#tables');
  await page.waitForSelector('#gradeRead:enabled',{visible:true});
  assert.equal(await page.$$eval('#columns input:checked',els=>els.length),0);
  assert.equal(await page.$$eval('#columns input',els=>els.length),3);
  await page.click('#columns input[value="1"]');
  await page.click('#gradeRead');
  await page.waitForSelector('#receipt:enabled',{visible:true});
  assert.equal(await page.$eval('#preview',e=>e.textContent),'ציון\n83\n91');
  assert.equal(await page.$eval('#consent',e=>e.hidden),true);
  await page.click('#receipt');
  await page.waitForSelector('#share:enabled',{visible:true});
  assert.equal(await page.$eval('#preview',e=>e.textContent),'נקראו נתונים ממערכת הציונים בסמארטסקול. התוכן נשאר במחשב.');
  await page.click('#columns input[value="2"]');
  assert.equal(await page.$eval('#result',e=>e.hidden),true);
  await page.click('#gradeRead');
  await page.waitForSelector('#receipt:enabled',{visible:true});
  assert.equal(await page.$eval('#preview',e=>e.textContent),'ציון\tהערה\n83\tהערה\n91\tטוב');
  await page.click('#selection');
  await page.waitForFunction(()=>document.getElementById('preview').textContent==='score 83');
  await page.click('#prepare');
  await page.waitForSelector('#share:enabled',{visible:true});
  assert.equal(await Promise.race([teacherData,new Promise(r=>setTimeout(()=>r('waiting'),100))]),'waiting');
  await page.click('#share');
  assert.equal(await teacherData,'score 83');
  assert.deepEqual(reports,[]);
  await page.goto('about:blank');
  const question='מי קיבל פחות מ־60 במבחן במתמטיקה בכיתה יא2?';
  const found=present('teacher_grades',control.signal,{authorize:async()=>true,
    question,openWebtop:launchWebtop,launch:async url=>{await page.goto(url);}
  });
  await page.waitForSelector('#openWebtop:enabled',{visible:true});
  assert.equal(await page.$eval('#question',e=>e.value),question);
  assert.equal(await page.$eval('#names',e=>e.checked),true);
  await page.click('#openWebtop');
  await page.waitForSelector('#connect:enabled',{visible:true});
  for (let n=0; gradeHomes<3 && n<80; n++) await new Promise(r=>setTimeout(r,50));
  await new Promise(r=>setTimeout(r,400));
  assert.deepEqual(reports,[]);
  await page.click('#connect');
  await page.waitForSelector('#search:enabled',{visible:true});
  assert.deepEqual(reports,[['GET','/reports/GradesReport.aspx?classId=12']]);
  const expected='שם התלמיד\tציון מבחן\nבדיקה\t51';
  assert.equal(await page.$eval('#preview',e=>e.textContent),expected,await page.$eval('#summary',e=>e.textContent));
  assert.equal(await page.$eval('#consent',e=>e.hidden),true);
  await page.click('#links');
  assert.equal(await page.$eval('#result',e=>e.hidden),true);
  await page.click('#names');
  await page.click('#search');
  await page.waitForSelector('#prepare:enabled',{visible:true});
  assert.equal(await page.$eval('#preview',e=>e.textContent),'ציון\n83\n91');
  assert.equal(reports.length,1);
  await page.click('#links');
  await page.click('#names');
  await page.click('#search');
  await page.waitForSelector('#prepare:enabled',{visible:true});
  assert.equal(await page.$eval('#preview',e=>e.textContent),expected);
  await page.click('#prepare');
  await page.waitForSelector('#share:enabled',{visible:true});
  assert.equal(await Promise.race([found,new Promise(r=>setTimeout(()=>r('waiting'),100))]),'waiting');
  await page.click('#share');
  assert.equal(await found,expected);
  assert.equal(reports.length,2);
  assert.equal(reads,4);
  assert.deepEqual(profiles(),baseline);
});

test('Classroom fills only an unchanged teacher form and never submits it',async t=>{
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),args:['--no-first-run','--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const {gradeEditor,propose}=require(path.join(process.env.EDITORLM_TEST_SCHOOL_DIR,'transfer.cjs'));
  await page.setContent('<table><tr><th>Name</th><th>Score</th></tr><tr><td>Example</td><td><input type="number" min="0" max="100"></td></tr></table>');
  const origin=await page.evaluate(()=>location.origin);
  const {data:[grid]}=await page.evaluate(gradeEditor,origin,null);
  const plan={...propose([{name:'Example',grade:4}],grid,0,1,5,false),target:0,grid,nameColumn:0};
  await page.$eval('input',e=>{e.value='5';});
  assert.equal((await page.evaluate(gradeEditor,origin,plan)).error,'stale');
  await page.$eval('input',e=>{e.value='';});
  assert.equal((await page.evaluate(gradeEditor,origin,plan)).data.count,1);
  assert.equal(await page.$eval('input',e=>e.value),'80');
  assert.equal((await page.evaluate(gradeEditor,origin,plan)).error,'stale');
});

test('Classroom review presents the exact approved text locally without names by default',async t=>{
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),args:['--no-first-run','--disable-background-networking']});
  const controller=new AbortController();
  t.after(async()=>{controller.abort();await browser.close();});
  const page=await browser.newPage();
  page.setDefaultTimeout(4000);
  let ready;
  const url=new Promise(resolve=>{ready=resolve;});
  const result=present('classroom',controller.signal,{authorize:async()=>true,mode:'grades',launch:ready,
    loadClient:async()=>({client_id:'test-1.apps.googleusercontent.com',client_secret:'example'})});
  await page.goto(await url);
  await page.waitForSelector('input[accept=".csv"]');
  assert.equal(await page.$('input[accept=".json"]'),null);
  assert.ok((await page.$eval('body',e=>e.innerText)).includes('חיבור ל־Google Classroom'));
  const csv=path.join(os.tmpdir(),'classroom-local.csv');
  fs.writeFileSync(csv,'Name,Grade\nPrivate,0\n',{flag:'wx'});
  await (await page.$('input[accept=".csv"]')).uploadFile(csv);
  const click=async text=>{
    await page.waitForFunction(label=>[...document.querySelectorAll('button')].some(e=>e.textContent===label),{},text);
    await page.evaluate(label=>[...document.querySelectorAll('button')].find(e=>e.textContent===label).click(),text);
  };
  await click('בחירת עמודות');
  await page.waitForSelector('select');
  await page.evaluate(()=>{document.querySelectorAll('select')[2].value='1';});
  await click('טעינה');
  await click('תצוגה לפני שיתוף');
  await page.waitForFunction(()=>document.querySelector('pre')?.textContent.includes('#1'));
  const text=await page.$eval('pre',e=>e.textContent);
  assert.ok(!text.includes('Private') && text.includes('0'));
  await click('אישור שיתוף חד־פעמי');
  assert.equal(await result,text);
});

test('direct Classroom sign-in returns to a local course selector without sharing',async t=>{
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),args:['--no-first-run','--disable-background-networking']});
  const controller=new AbortController();
  t.after(async()=>{controller.abort();await browser.close();});
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  let ready;
  const url=new Promise(resolve=>{ready=resolve;});
  const result=present('classroom',controller.signal,{authorize:async()=>true,mode:'grades',launch:ready,localOnly:true,autoGoogle:true,
    loadClient:async()=>({client_id:'test-1.apps.googleusercontent.com',client_secret:'example'}),
    fetcher:async(url,opts)=>opts.method==='POST'?{access_token:'private'}:{courses:[{name:'Demo Course',id:'demo'}]}});
  const login=new URL(await url);
  const callback=new URL(login.searchParams.get('redirect_uri'));
  callback.searchParams.set('state',login.searchParams.get('state'));
  callback.searchParams.set('code','demo');
  await page.goto(callback.href);
  await page.waitForSelector('select');
  assert.match(await page.$eval('select',e=>e.textContent),/Demo Course/);
  assert.equal(new URL(page.url()).hash,'');
  assert.ok((await page.$eval('body',e=>e.innerText)).includes('החלפת חשבון Google'));
  await page.click('#close');
  await result;
});

test('without a configured Google app, Desktop imports Hebrew CSV locally and offers only usable return actions', {timeout:30000}, async t=>{
  assert.ok(process.env.EDITORLM_TEST_REPORT);
  const controller=new AbortController();
  const browser=await puppeteer.launch({headless:true,executablePath:browserExecutable(),args:['--no-first-run','--disable-background-networking']});
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'direct-grades-'));
  t.after(async()=>{controller.abort();await browser.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const outside=[];
  await page.setRequestInterception(true);
  page.on('request',request=>{
    const u=new URL(request.url());
    if (u.hostname==='127.0.0.1') return request.continue();
    outside.push(u.hostname);
    return request.abort();
  });
  let ready,calls=0;
  const url=new Promise(resolve=>{ready=resolve;});
  const result=present('classroom',controller.signal,{authorize:async()=>true,mode:'grades',launch:ready,localOnly:true,autoGoogle:true,
    loadClient:async()=>undefined,fetcher:async()=>{calls++;throw Error('Unexpected network request');}});
  const local=new URL(await url);
  assert.equal(local.hostname,'127.0.0.1');
  await page.goto(local.href);
  await page.waitForSelector('input[accept=".csv"]');
  assert.equal(await page.$('input[accept=".json"]'),null);
  const csv=path.join(tmp,'ציונים לדוגמה.csv');
  fs.writeFileSync(csv,'שם,ציון\r\nבדיקה,0\r\nשורה שנייה,95\r\n',{flag:'wx'});
  async function click(label) {
    await page.waitForFunction(label=>[...document.querySelectorAll('button')].some(b=>b.textContent===label),{},label);
    await page.evaluate(label=>[...document.querySelectorAll('button')].find(b=>b.textContent===label).click(),label);
  }
  for(let pass=0;pass<2;pass++){
    await page.waitForSelector('input[accept=".csv"]');
    await (await page.$('input[accept=".csv"]')).uploadFile(csv);
    await click('בחירת עמודות');
    await page.waitForSelector('select');
    await page.evaluate(()=>{document.querySelectorAll('select')[2].value='1';});
    await click('טעינה');
    await page.waitForFunction(()=>document.querySelector('pre')?.textContent.includes('שורה שנייה'));
    const content=await page.$eval('body',e=>e.innerText);
    assert.match(content,/בדיקה\s+0/);
    assert.match(content,/שורה שנייה\s+95/);
    assert.doesNotMatch(content,/אישור שיתוף|חזרה לקורסים|החלפת חשבון/);
    await click('התחלה מחדש');
  }
  assert.deepEqual(outside,[]);
  assert.equal(calls,0);
  await page.click('#close');
  const reply=await result;
  assert.doesNotMatch(String(reply),/שורה שנייה|בדיקה/);
});
