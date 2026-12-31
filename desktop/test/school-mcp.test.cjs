'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const root = process.env.EDITORLM_TEST_SCHOOL_DIR ?? path.resolve(__dirname, '../../gateway/account-service/school-mcp');
const { start } = require(path.join(root, 'school.cjs'));
const { present, closed } = require(path.join(root, 'local.cjs'));
const { vault, schoolVault } = require(path.join(root, 'vault.cjs'));
const { login, connectWebtop } = require(path.join(root, 'portal.cjs'));
const account = { username: 'synthetic-parent', password: 'not-real-secret', semel: '123456' };
const json = (data, headers = {}) => new Response(JSON.stringify(data), { headers });

test('Windows DPAPI uses the current user, binds to the portal and detects tampering',
  {skip:process.platform !== 'win32'}, async t => {
  assert.ok(process.env.EDITORLM_TEST_REPORT);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'school-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const v = vault(folder);
  const unicode = {...account, password: 'בדיקה "🔐" $x & |'};
  await v.store('mashov', unicode);
  assert.equal(v.exists('mashov'), true);
  const file = path.join(folder, 'mashov.dpapi');
  const bytes = fs.readFileSync(file);
  for (const value of [unicode.username, unicode.password]) assert.ok(!bytes.includes(value));
  assert.deepEqual(await vault(folder).read('mashov'), unicode);
  await assert.rejects(v.store('mashov', account));
  fs.copyFileSync(file, path.join(folder, 'webtop.dpapi'));
  await assert.rejects(v.read('webtop'));
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(file, bytes);
  await assert.rejects(v.read('mashov'));
  v.remove('mashov');
  assert.equal(v.exists('mashov'), false);
  assert.throws(() => v.remove('../escape'));
});

test('Desktop account switch isolates saved logins even in the same Windows profile',
  {skip:process.platform !== 'win32'}, async t => {
  assert.ok(process.env.EDITORLM_TEST_REPORT);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'school-accounts-'));
  t.after(() => fs.rmSync(folder, {recursive:true, force:true}));
  const desktop = id => schoolVault({folder, env:{EDITORLM_DESKTOP_OWNER:id}});
  const a = desktop('teacher-a'), b = desktop('teacher-b'), local = vault(folder);
  const other = {...account, username:'synthetic-teacher-b', password:'different'};
  await local.store('mashov', account);
  assert.equal(a.exists('mashov'), false);
  assert.equal(b.exists('mashov'), false);
  await a.store('mashov',account);
  const first = fs.readdirSync(folder).find(f => f !== 'mashov.dpapi');
  assert.match(first,/^mashov\.[0-9a-f]{64}\.dpapi$/);
  assert.deepEqual(await desktop('teacher-a').read('mashov'), account);
  assert.equal(b.exists('mashov'), false);
  await assert.rejects(b.read('mashov'));
  assert.throws(() => b.remove('mashov'));
  await b.store('mashov', other);
  assert.deepEqual(await b.read('mashov'), other);
  const second = fs.readdirSync(folder).find(f => f !== first && f !== 'mashov.dpapi');
  fs.copyFileSync(path.join(folder,first),path.join(folder,second));
  await assert.rejects(b.read('mashov'));
  b.remove('mashov');
  assert.deepEqual(await a.read('mashov'), account);
  assert.deepEqual(await local.read('mashov'), account);
});

test('Desktop account switch separates macOS Keychain services without exposing account IDs', async () => {
  const items = new Map();
  const execute = async (_, args, input) => {
    if (args[0] === '-i') {
      const [, service, data] = /^add-generic-password -s (com\.editorlm\.school-mcp\.[a-f0-9]{64}) -a mashov -w ([a-zA-Z0-9+/=]+)\n$/.exec(input);
      items.set(service, data);
      return '';
    }
    const service = args[2];
    if (!items.has(service)) throw Object.assign(Error('missing'),{code:44});
    if (args[0] === 'delete-generic-password') return items.delete(service);
    return args[5] === '-w' ? items.get(service) : '';
  };
  const login = id => schoolVault({env:{EDITORLM_DESKTOP_OWNER:id}, platform:'darwin', execute});
  const a = login('teacher-a'), b = login('teacher-b');
  await a.store('mashov',account);
  assert.equal(await b.exists('mashov'),false);
  await assert.rejects(b.read('mashov'));
  await b.store('mashov',{...account,username:'second'});
  assert.equal(items.size,2);
  await b.remove('mashov');
  assert.deepEqual(await login('teacher-a').read('mashov'),account);
});

test('The vault never reads standalone credentials. A test grant without a vault cannot reuse saved logins', async t => {
  for (const args of [
    {env:{},directory:'/profile/agents/codex/school-mcp/0.8.2'},
    {env:{},directory:'C:\\profile\\agents\\codex\\school-mcp\\0.8.2'},
    {env:{}},
    {env:{EDITORLM_DESKTOP_SESSION_FILE:'never-read'}},
    {env:{EDITORLM_DESKTOP_OWNER:'../invalid'}}
  ]) {
    const store = schoolVault({...args, execute:()=>assert.fail('unexpected vault access')});
    for (const name of ['exists','read','store','remove'])
      await assert.rejects(store[name]('mashov',account),/account unavailable/);
  }
  const store = schoolVault({env:{EDITORLM_DESKTOP_OWNER:''}});
  let logins = 0;
  const {send,result} = await openReview(t,{store, login:async (_,credentials)=>{
    assert.deepEqual(credentials,account);
    logins++;
    return {students:['synthetic']};
  }});
  const state = await (await send('state')).json();
  assert.equal(state.saved,false);
  assert.equal(state.unavailable,true);
  assert.equal((await send('login',{saved:true})).status,503);
  assert.equal((await send('remove')).status,503);
  assert.equal(logins,0);
  assert.equal((await send('login',{saved:false,...account})).status,200);
  assert.equal(logins,1);
  await send('cancel');
  assert.equal(await result,closed);
});

test('Keychain adapter scopes entries and keeps credentials out of arguments', async () => {
  const items = new Map();
  const execute = async (exe, args, data) => {
    assert.equal(exe, '/usr/bin/security');
    if (args[0] === '-i') {
      assert.deepEqual(args, ['-i']);
      const [,site,value] = /^add-generic-password -s com\.editorlm\.school-mcp -a (webtop|mashov) -w ([a-zA-Z0-9+/=]+)\n$/.exec(data);
      items.set(site, value);
      return '';
    }
    const site = args[4];
    assert.deepEqual(args.slice(1,5),['-s','com.editorlm.school-mcp','-a',site]);
    if (!items.has(site)) throw Object.assign(Error('missing'),{code:44});
    if (args[0] === 'delete-generic-password') return items.delete(site);
    assert.equal(args[0], 'find-generic-password');
    return args[5] === '-w' ? items.get(site) : '';
  };
  const v = vault(undefined, {platform:'darwin',execute});
  assert.equal(await v.exists('webtop'), false);
  await v.store('webtop',account);
  assert.deepEqual(await v.read('webtop'),account);
  assert.equal(await v.exists('mashov'), false);
  await assert.rejects(v.read('unexpected'));
  await v.remove('webtop');
  assert.equal(items.size, 0);
});

test('native macOS Keychain round trip uses a disposable service',
  {skip:process.platform !== 'darwin'}, async t => {
  const v = vault(undefined, {service:'com.editorlm.test.' + require('node:crypto').randomUUID()});
  assert.equal(await v.exists('webtop'), false);
  t.after(async () => { if (await v.exists('webtop')) await v.remove('webtop'); });
  await v.store('webtop', account);
  assert.deepEqual(await v.read('webtop'),account);
  await v.remove('webtop');
  assert.equal(await v.exists('webtop'), false);
});

test('Mashov limits requests to selected child and section', async () => {
  const calls = [];
  const client = await login('mashov', account, async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect, 'error');
    assert.equal(new URL(url).origin, 'https://web.mashov.info');
    if (calls.length === 1) return json({ accessToken: { children: [
      { privateName: 'one', childGuid: 'guid-a' }, { privateName: 'two', childGuid: 'guid-b' }
    ] } }, { 'Set-Cookie': 'session=fake; Secure', 'x-csrf-token': 'csrf' });
    assert.equal(opts.headers.Cookie, 'session=fake');
    assert.equal(opts.headers['X-Csrf-Token'], 'csrf');
    assert.equal(opts.body, undefined);
    return json([{ subject: 'math', homework: 'page 2', extra: 'private' }]);
  });
  assert.deepEqual(await client.read('homework', 1), ['math · page 2']);
  assert.match(calls[1], /students\/guid-b\/homework/);
  await assert.rejects(client.read('unknown', 0));
  await assert.rejects(client.read('schedule', 5));
  assert.equal(calls.length, 2);
});

test('teacher access requires a home check, fresh local scan and approval of the chosen columns',async t=>{
  const site='webtop';
  const ops=[];
  const {send,result}=await openReview(t,{
    openWebtop:async ({grades})=>{
      assert.equal(grades,true);
      return {close:async()=>{}, read:async (op,args)=>{
        ops.push(op);
        if(op==='grades_connection') return 'grades_home';
        assert.equal(args.mode,'tables');
        return [[['name','score'],['private','84']]];
      }};
    }
  },'teacher_grades');
  const {expiresAt}=await (await send('state',{site})).json();
  assert.ok(expiresAt > Date.now()+590000 && expiresAt <= Date.now()+600000);
  const scan=()=>send('scan',{site,mode:'tables'});
  const show=opts=>send('preview',{site,table:0,columns:[1],...opts});
  await send('open',{site});
  assert.equal((await scan()).status,400);
  assert.equal((await send('connect',{site})).status,200);
  assert.equal((await show()).status,400);
  assert.equal((await send('scan',{site,mode:'anything'})).status,400);
  const meta=await (await scan()).json();
  assert.deepEqual(meta,{choices:[{count:2,columns:['name','score']}]});
  assert.equal((await show({columns:[2]})).status,502);
  const data=await (await show()).json();
  assert.equal(data.text,'score\n84');
  await scan();
  assert.equal((await send('approve',{ticket:data.ticket})).status,400);
  const receipt=await (await show({statusOnly:true})).json();
  assert.equal((await send('approve',{ticket:receipt.ticket,text:'replace'})).status,200);
  assert.equal(await result,'נקראו נתונים ממערכת הציונים בסמארטסקול. התוכן נשאר במחשב.');
  assert.deepEqual(ops,['grades_connection','teacher_grades','teacher_grades']);
});

test('Webtop connection only previews a fixed status, and never queries pupils or the vault', async t => {
  const calls = [];
  let code = 'dashboard';
  const {send,result} = await openReview(t, {
    store:{exists:()=>assert.fail()},
    openWebtop:async () => ({read:async op => {calls.push(op); return code;},close:async()=>{}})
  }, 'connection');
  const params = {site:'webtop'};
  assert.equal((await send('login',{...account,saved:false})).status,400);
  assert.equal((await send('state',params)).status,200);
  await send('open',params);
  assert.deepEqual(calls,[]);
  const first = await (await send('connect',params)).json();
  assert.equal(first.text,'החיבור לסמארטסקול הצליח. התקבלה תשובה מהלוח הראשי.');
  code = 'private';
  assert.deepEqual(await (await send('connect',params)).json(),{error:'format'});
  assert.equal((await send('approve',{ticket:first.ticket})).status,400);
  assert.equal((await send('read',{index:0})).status,400);
  assert.deepEqual(calls,['connection','connection']);
  await send('cancel');
  assert.equal(await result,closed);
});

test('Webtop reads via the browser only, including encrypted student identifiers', async () => {
  await assert.rejects(login('webtop',account,async () => {throw Error('network');}),/input/);
  const calls = [];
  const client = await connectWebtop({read: async (operation, params) => {
    calls.push(operation);
    if (operation === 'students') return [{id:'abc+/=',firstName:'example'}];
    if (operation === 'messages') return [{subject:'note', messageContent:'private'}];
    assert.equal(params.studentID ?? params.id,'abc+/=');
    if (operation === 'schedule') return [{day:1,hour:2,subject:'math'}];
    if (operation === 'behavior') return [{eventType:'attendance'}];
    return [{homeworkData:'read',lesson:'english'}];
  }});
  assert.deepEqual(client.students,['example']);
  assert.match((await client.read('schedule',0))[0],/math/);
  assert.deepEqual(await client.read('behavior',0),['attendance']);
  assert.deepEqual(await client.read('messages',0),['note']);
  assert.deepEqual(await client.read('homework',0),['english · read']);
  await assert.rejects(client.read('exams',0));
  assert.deepEqual(calls,['students','schedule','behavior','messages','homework']);
});

test('Webtop rejects direct password requests and waits for explicit completion', async t => {
  let opened=0, reads=0, closes=0;
  const {send,result} = await openReview(t,{
    store:{exists:()=>false, read:()=>assert.fail(),store:()=>assert.fail()},
    openWebtop:async () => {
      opened++;
      return {read:async () => {
        if (!reads++) throw Error('sign_in');
        return [{id:'123',firstName:'Demo'}];
      },close:async()=>{closes++;}};
    }
  });
  const site='webtop';
  assert.equal((await send('login',{site,saved:false,...account})).status,400);
  assert.equal((await send('connect',{site})).status,409);
  await send('open',{site});
  assert.equal(opened,1);
  assert.equal(reads,0);
  assert.deepEqual(await (await send('connect',{site})).json(),{error:'sign_in'});
  assert.deepEqual(await (await send('connect',{site})).json(),{students:['Demo']});
  await send('cancel');
  assert.equal(await result,closed);
  assert.equal(closes,1);
});

async function openReview(t, options = {}, section = 'homework') {
  let open;
  const url = new Promise(resolve => { open = resolve; });
  const control = new AbortController();
  const result = present(section, control.signal, {
    authorize:async()=>true,
    store: { exists: () => false },
    login: async () => ({ students: ['first','second'], read: async (_,i) => ['private-' + i] }),
    launch: open, ...options
  });
  t.after(() => { control.abort(); return result; });
  const { origin, hash } = new URL(await url);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const send = (action, args = {}, headers = {}) => fetch(origin + '/local', {
    method: 'POST', headers: { origin, 'content-type': 'application/json',
      'x-school-request': hash.replace(/^#(webtop-)?/,''), ...headers },
    body: JSON.stringify({ action, site:'mashov', ...args })
  });
  return { send, result, control, origin };
}

test('one local approval releases exactly the current preview and shuts down', async t => {
  const { send, result, origin } = await openReview(t);
  const page = await fetch(origin);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.ok(!(await page.text()).includes('private-0'));
  assert.equal((await send('state', {}, {origin:'https://invalid.example'})).status, 403);
  assert.equal((await send('state', {}, {'x-school-request':'bad'})).status, 403);
  assert.equal((await send('approve')).status, 400);
  assert.equal((await send('login', {...account, saved:false})).status, 200);
  const first = await (await send('read', {index:0})).json();
  const next = await (await send('read', {index:1})).json();
  assert.equal((await send('approve', {ticket:first.ticket})).status, 400);
  assert.equal((await send('approve', {ticket:next.ticket,text:'replaced'})).status, 200);
  assert.equal(await result, 'private-1');
  await assert.rejects(send('approve', {ticket:next.ticket}));
});
test('local view cannot share, even with a current ticket', async t => {
  const { send, result } = await openReview(t, {localOnly:true});
  await send('login', {...account, saved:false});
  const preview = await (await send('read', {index:0})).json();
  assert.equal((await send('approve',preview)).status,400);
  await send('cancel');
  assert.equal(await result, closed);
});
test('timeout and host cancellation never release school data', async t => {
  const first = await openReview(t, {ttl:60});
  assert.equal(await first.result, closed);
  const second = await openReview(t);
  second.control.abort();
  assert.equal(await second.result, closed);
});
test('MCP discovery, cancellation, input validation and error redaction', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const lines = [];
  output.on('data', buf => lines.push(JSON.parse(buf)));
  let count = 0;
  start(input, output, async (section, signal) => {
    count++;
    if (section === 'schedule') throw Error(account.password);
    await new Promise(resolve => signal.addEventListener('abort', resolve));
    return 'private';
  },async()=>true);
  const request = (id,method,params) => input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  const call = (id, args) => request(id, 'tools/call', {name:'school_view',arguments:args});
  request(1,'initialize',{protocolVersion:'2025-06-18'});
  request(2,'tools/list');
  await new Promise(resolve=>setImmediate(resolve));
  call(3,{section:'schedule',approve:true});
  call(4,{section:'schedule'});
  await new Promise(resolve=>setImmediate(resolve));
  call(5,{section:'students'});
  await new Promise(resolve=>setImmediate(resolve));
  request(undefined,'notifications/cancelled',{requestId:5});
  input.end();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(count,2);
  assert.equal(lines[0].result.protocolVersion,'2025-06-18');
  assert.equal(lines[1].result.tools[0].name,'school_view');
  assert.ok(lines[1].result.tools[0].inputSchema.properties.section.enum.includes('connection'));
  assert.equal(lines[2].error.code,-32602);
  assert.equal(lines[3].error.code,-32603);
  assert.equal(lines.length,4);
  assert.ok(!JSON.stringify(lines).includes(account.password));
});

const {describe,rankTables,validQuestion}=require(path.join(root,'search.cjs'));
const question = 'מי קיבל פחות מ־60 במבחן האחרון במתמטיקה בכיתה י״א 2?';
const reports = [
  {title:'נוכחות יא2',rows:[['תלמיד','חיסורים','איחורים'],['א','4','5']]},
  {title:'ציונים יא1 במתמטיקה',rows:[['שם','מבחן'],['ב','77']]},
  {title:'ציונים מתמטיקה יא2',rows:[['שם התלמיד','מבחן 20/09/2026','מבחן 01/12/2026','ת.ז','טלפון','הערה'],['ג','73','51','private','private','private']]}
];
test('Hebrew gradebook ranking respects class, newest dated exam, name intent and sensitive headers',()=>{
  assert.equal(describe(question).names,true);
  assert.equal(describe('חישוב ממוצע ללא שמות').names,false);
  assert.equal(describe('הצג את שמות התלמידים').names,true);
  assert.ok(validQuestion(question));
  for (const v of ['',{},'https://invalid.example/','my password','\nX','x'.repeat(401)]) assert.equal(validQuestion(v),false);
  const ranked=rankTables(reports,question,true);
  assert.equal(ranked.length,1);
  assert.equal(ranked[0].title,reports[2].title);
  assert.deepEqual(ranked[0].columns,[0,2]);
  assert.deepEqual(rankTables(reports,question,false)[0].columns,[2]);
  assert.deepEqual(rankTables(reports,'מספר איחורים כולל שמות',true)[0].columns,[0,2]);
  assert.deepEqual(rankTables(reports,'הצג מטלות',false),[]);
  assert.deepEqual(rankTables(reports,'מי נעדר בכיתה יא3',true),[]);
});

test('search question stays local, rescans invalidate approvals and unshared output stays private',async t=>{
  const calls=[];
  const {send,result}=await openReview(t,{question,openWebtop:async()=>({
    close:async()=>{},read:async (action,args)=>{
      if(action==='grades_connection') return 'grades_home';
      calls.push(args);
      return {entries:reports,checked:0,unavailable:0};
    }
  })},'teacher_grades');
  const site='webtop';
  const search=()=>send('search',{site,question:'other',names:true,links:false});
  const state=await (await send('state',{site})).json();
  assert.equal(state.question,question);
  assert.equal(state.names,true);
  assert.equal((await search()).status,400);
  await send('open',{site});
  assert.equal((await search()).status,400);
  await send('connect',{site});
  const {choices}=await (await search()).json();
  assert.deepEqual(calls,[{mode:'search',question,links:false}]);
  const ticket=await (await send('preview',{site,table:0,columns:choices[0].suggested})).json();
  assert.equal(ticket.text,'שם התלמיד\tמבחן 01/12/2026\nג\t51');
  await search();
  assert.equal((await send('approve',ticket)).status,400);
  await send('cancel');
  assert.equal(await result,closed);
});

test('MCP search takes one question and rejects approval, credentials, URLs and browser inputs',async ()=>{
  const input=new PassThrough(), output=new PassThrough(), replies=[], calls=[];
  output.on('data',buf=>replies.push(JSON.parse(buf)));
  start(input,output,async(section,signal,opts)=>{calls.push({section,opts});return closed;},async()=>true);
  const request=(id,method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  request(0,'tools/list');
  await new Promise(r=>setImmediate(r));
  for(const [i,args] of [{question,approve:true},{question,url:'fake'},{question:'סיסמה'},{question}].entries())
    request(i+1,'tools/call',{name:'smartschool_search',arguments:args});
  await new Promise(r=>setImmediate(r));
  input.end();
  assert.ok(replies[0].result.tools.some(t=>t.name==='smartschool_search'));
  assert.ok(replies.slice(1,4).every(r=>r.error.code===-32602));
  assert.deepEqual(calls,[{section:'teacher_grades',opts:{question}}]);
  assert.equal(replies[4].result.content[0].text,closed);
  assert.ok(!JSON.stringify(replies).includes(question));
});

test('mixed classes, missing dates and named subjects do not imply arbitrary ordering',()=>{
  const data=[{title:'תוצאות',rows:[
    ['שם משפחה','שם פרטי','כיתה','מבחן 1','מבחן 2','תעודת זהות'],
    ['א','ב','יא2','64','77','private'],['ג','ד','יא3','54','66','private']
  ]}];
  const [a]=rankTables(data,'שמות התלמידים וציוני מבחן 2 בכיתה יא2',true);
  assert.deepEqual(a.columns,[0,1,2,4]);
  assert.equal(a.groupFiltered,true);
  assert.equal(a.rows.length,2);
  const [b]=rankTables(data,'הצג את ציוני המבחן האחרון ללא שמות',false);
  assert.deepEqual(b.columns,[3,4]);
  assert.equal(b.verifyDate,true);
  assert.equal(rankTables(data,'ציוני מבחן בכיתה יא4',false).length,0);
  const [c]=rankTables([{title:'ציונים',rows:[['תלמיד','אנגלית','מתמטיקה'],['א','67','94']]}],
    'ממוצע במתמטיקה',false);
  assert.deepEqual(c.columns,[2]);
  assert.equal(describe('מי קיבל פחות מ־60 בלי שמות').names,false);
});

test('discovery and calls both deny an unlisted account. No local view or result after revocation',async()=>{
  for (const failure of ['deny','offline','revoke']) {
    const input=new PassThrough(),output=new PassThrough(),lines=[];
    output.on('data',b=>lines.push(JSON.parse(b)));
    let opened=0;
    start(input,output,async()=>{opened++;return 'private';},async()=>{
      if (failure==='offline') throw Error('hidden');
      return failure==='revoke' && !opened;
    });
    input.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');
    await new Promise(r=>setImmediate(r));
    input.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'school_view',arguments:{section:'students'}}})+'\n');
    await new Promise(r=>setImmediate(r));
    input.end();
    assert.equal(lines[0].result.tools.length,failure==='revoke'?5:0);
    assert.equal(lines[1].error.code,-32603);
    assert.equal(opened,failure==='revoke'?1:0);
    assert.doesNotMatch(JSON.stringify(lines[1]),/private|hidden/);
  }
});

test('a previously opened local preview cannot be approved after revocation',async t=>{
  let allowed=true;
  const {send,result}=await openReview(t,{authorize:async()=>allowed});
  assert.equal((await send('login',{...account,saved:false})).status,200);
  const {ticket}=await (await send('read',{index:0})).json();
  allowed=false;
  assert.equal((await send('approve',{ticket})).status,403);
  assert.equal(await result,closed);
  await assert.rejects(present('homework',new AbortController().signal,{authorize:async()=>false,launch:()=>assert.fail()}));
});
