'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {collect,diagnosticAction} = require('../access/diagnostics.cjs');

const fixture = (extra={})=>({
  schema:1,platform:'windows',arch:'x64',osVersion:'10.0.26000',base:'2.8.0',components:'2.8.0',
  agents:{codex:'1.2.3',claude:'missing'},tools:{python:true,node:true,pandoc:true,office:false},
  access:'locked',time:1780000000,events:[{time:1780000000,code:'startup'}],...extra
});
const marker='DO-NOT-SEND-SYNTHETIC';
function contaminated() {
  const clean=fixture();
  return {...clean,account:{email:marker+'@example.invalid'},userId:marker,username:marker,
    token:marker,reportId:marker,description:marker,document:marker+'.docx',chat:marker,log:[marker],
    agents:{...clean.agents,codex:marker,location:marker,claude:{version:marker}},
    tools:{...clean.tools,path:marker},components:marker,osVersion:marker,base:marker,
    events:[null,{code:marker,time:1},{code:['startup'],time:2},{code:'__proto__',time:2},
      {code:'startup',time:marker},{code:'startup',time:true},{code:'startup',time:1.2},
      {code:'startup',time:-1},{code:'startup',time:4102444801},
      {code:'source_locked',time:1700000000,error:marker,path:marker},
      {code:'agent_engine_timeout',time:1700000001,stack:marker},
      {code:'update_windows_timeout',time:1700000002,fullLog:marker}],
    toJSON:()=>({raw:marker})};
}
const minimized=()=>fixture({base:'unknown',components:'unknown',osVersion:'unknown',
  agents:{codex:'unknown',claude:'unknown'},events:[
    {code:'source_locked',time:1700000000},{code:'agent_install_failed',time:1700000001},
    {code:'update_windows_timeout',time:1700000002}]});

test('even a valid event with extra account, chat, file or diagnostic fields is projected before transport',async()=>{
  const {sendReport}=require('../access/diagnostics.cjs');
  const input=fixture();
  input.account={name:marker,id:marker};
  input.events[0].document=marker+'.md';
  input.events[0].message=marker;
  input.description=marker;
  input.tools.log=marker;
  input.agents.token=marker;
  let captured;
  await sendReport(input,async body=>{captured=JSON.parse(JSON.stringify(body));});
  assert.deepEqual(captured,fixture());
});

test('only fixed fields can reach either request, even with injected metadata or serialization hooks',async()=>{
  const {sendReport}=require('../access/diagnostics.cjs');
  const sent=[];
  await sendReport(contaminated(),async body=>{
    sent.push(JSON.parse(JSON.stringify(body)));
    if(sent.length===1) throw Object.assign(Error(marker),{status:400});
  });
  const expected=minimized();
  assert.deepEqual(sent,[expected,{...expected,events:expected.events.slice(0,-1)}]);
  const events=Array.from({length:20},(_,time)=>({time,code:'startup',id:marker}));
  await sendReport(fixture({events,platform:'macos',arch:'arm64',access:'open'}),async body=>{
    assert.deepEqual(body.events,events.slice(-12).map(({time,code})=>({time,code})));
    assert.deepEqual([body.platform,body.arch,body.access],['macos','arm64','open']);
  });
});

test('a rejected delivery cannot modify the approved subset for the retry',async()=>{
  const {sendReport}=require('../access/diagnostics.cjs');
  const approved=minimized(), attempts=[];
  await sendReport(approved,async body=>{
    attempts.push(structuredClone(body));
    if(attempts.length===1){
      body.account=marker;
      body.agents.codex=marker;
      body.events[0].code='subscription_required';
      throw Object.assign(Error(marker),{status:400});
    }
  });
  assert.deepEqual(approved,minimized());
  assert.deepEqual(attempts,[approved,{...approved,events:approved.events.slice(0,-1)}]);
});

test('gate posts only the previewed JSON without account headers or redirects after one explicit decision',async()=>{
  const gate=await fs.readFile(path.join(__dirname,'../access/gate.cjs'),'utf8');
  const transport=gate.slice(gate.indexOf('class HttpError '),gate.indexOf('async function unlock('));
  const action=gate.slice(gate.indexOf('const events = [];'),gate.indexOf('let stagedComponentHash;'));
  const route=gate.slice(gate.indexOf("if (action === '/diagnostics')"),gate.indexOf('const issue = diagnostics.issueCode('));
  assert.ok(transport && action && route);
  const attempts=[],dialogs=[],answers=[3,0,0];
  const diagnostics=require('../access/diagnostics.cjs');
  const config={origin:'https://qa.invalid'};
  let done;
  const scope={
    config,path,AbortSignal,requestLocale:'en',session:{accessToken:marker,userId:marker},admitted:true,closing:false,
    base:'2.8.0',componentState:{version:'2.8.1'},app:{getAppPath:()=>marker,getPath:()=>marker},
    downloadProgress:()=>({phase:'waitingWindows'}),
    diagnostics:{...diagnostics,collect:async opts=>({...fixture(),events:opts.events,credentials:marker}),
      diagnosticAction:args=>{const show=diagnostics.diagnosticAction(args);return locale=>{done=show(locale);};}},
    dialog:{showMessageBox:async box=>{dialogs.push(box);return {response:answers.shift()};}},
    fetch:async(url,options)=>{
      attempts.push({url,options:JSON.parse(JSON.stringify(options))});
      return {ok:true,json:async()=>({supportNumber:'ELM-AAAA-BBBB'})};
    }
  };
  const trigger=require('node:vm').runInNewContext(transport+'\n'+action+'\n(action=>{'+route+'})',scope);
  assert.equal(trigger('/diagnostics').opened,true);
  await done;
  assert.equal(attempts.length,1);
  const [{url,options}]=attempts;
  assert.equal(url,config.origin+'/api/desktop/diagnostics');
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.deepEqual(options.headers,{'Content-Type':'application/json'});
  assert.match(dialogs[0].detail,/technical data only/);
  assert.deepEqual(JSON.parse(options.body),JSON.parse(dialogs[1].detail));
  assert.deepEqual(JSON.parse(options.body).events.map(e=>e.code),['startup','update_windows_waiting']);
  assert.ok(!JSON.stringify({dialogs,attempts}).includes(marker));
});

test('invalid fixed fields stop before the receiver without rendering raw errors',async()=>{
  const {sendReport}=require('../access/diagnostics.cjs');
  let requests=0;
  for(const extra of [{time:marker},{time:4102444801},{time:true},{access:marker},{arch:marker},
    {schema:marker},{platform:marker},{platform:'macos'},{arch:'arm64'},{events:marker},
    {tools:{...fixture().tools,office:marker}}]){
    const report=fixture(extra);
    await assert.rejects(sendReport(report,async()=>{requests++;}));
    const boxes=[];
    await diagnosticAction({collectReport:async()=>report,dialog:{showMessageBox:async b=>{boxes.push(b);return {response:0};}},
      send:async()=>{requests++;}})('en');
    assert.deepEqual(boxes.map(b=>b.type),['warning']);
    assert.ok(!JSON.stringify(boxes).includes(marker));
  }
  assert.equal(requests,0);
});

test('the short privacy rule precedes optional details, exact save and explicit send in both languages',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-minimal-report-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  for(const locale of ['he','en']){
    const he=locale==='he', preview=[], file=path.join(dir,locale+'.json');
    const input=contaminated(),sent=[],answers=[];
    let saveFailed=false;
    const show=diagnosticAction({collectReport:async()=>input,send:async body=>{
      sent.push(structuredClone(body));
      if(sent.length===1)return {supportNumber:'ELM-AAAA-BBBB'};
      if(sent.length===2)return {supportNumber:['ELM-AAAA-BBBB'],private:marker};
      throw Error(marker);
    },dialog:{
      showMessageBox:async box=>{preview.push(box);return {response:answers.shift()};},
      showSaveDialog:async()=>{if(saveFailed)throw Error(marker);return {filePath:file};}
    }});
    answers.push(2);await show(locale);
    assert.equal(preview.length,1);
    const box=preview[0];
    assert.equal(box.type,'question');
    assert.equal(box.defaultId,2);
    assert.equal(box.cancelId,2);
    assert.equal(box.buttons.length,4);
    assert.match(box.detail,he?/טכני בלבד/:/technical data/i);
    assert.match(box.detail,he?/פרטים אישיים/:/personal details/i);
    assert.match(box.detail,he?/מסמכים/:/documents/i);
    assert.match(box.detail,he?/שיחות/:/chats/i);
    assert.ok(box.detail.length<125);
    assert.doesNotMatch(box.detail,/EditorLM|2\.8\.0|agent_|Codex/);
    assert.equal(sent.length,0);
    answers.push(3,2);await show(locale);
    assert.deepEqual(JSON.parse(preview[2].detail),minimized());
    assert.match(preview[2].message,he?/בדיקת הפעלת Codex/:/Codex/);
    assert.equal(sent.length,0);
    answers.push(1);await show(locale);
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),minimized());
    assert.equal(sent.length,0);
    answers.push(0,0);await show(locale);
    assert.equal(preview.at(-1).detail,'ELM-AAAA-BBBB');
    assert.deepEqual(sent,[minimized()]);
    answers.push(3,0,1);await show(locale);
    assert.equal(preview.at(-1).type,'warning');
    saveFailed=true;
    answers.push(3,0,0,0);await show(locale);
    assert.equal(preview.at(-1).type,'warning');
    assert.deepEqual(sent,[minimized(),minimized(),minimized()]);
    assert.ok(!JSON.stringify(preview).includes(marker));
    assert.equal(answers.length,0);
  }
});

test('support distinguishes a Windows wait from an install failure and falls back only on explicit rejection', async () => {
  const {sendReport, summary, issueCode} = require('../access/diagnostics.cjs');
  const report = fixture({components:'2.7.32',events:[
    {time:1,code:'startup'},{time:2,code:'update_wait_cancelled'}
  ]});
  assert.match(summary(report,'he'),/ההמתנה לפתיחת המתקין בוטלה/);
  assert.doesNotMatch(summary(report,'he'),/עדכון נכשל/);
  assert.equal(issueCode('/issue-update_wait_cancelled'),undefined);
  const sent = [];
  const result = await sendReport(report, async body => {
    sent.push(body);
    if(sent.length===1) throw Object.assign(Error(),{status:400});
    return 'ok';
  });
  assert.equal(result,'ok');
  assert.deepEqual(sent, [report,{...report,events:[{time:1,code:'startup'}]}]);
  assert.equal(report.events.length,2);
  for (const status of [undefined,401,429,503]) {
    let count=0;
    await assert.rejects(sendReport(report,async()=>{count++;throw Object.assign(Error(),{status});}));
    assert.equal(count,1);
  }
  let invalid=0;
  await assert.rejects(sendReport(sent[1],async()=>{invalid++;throw Object.assign(Error(),{status:400});}));
  assert.equal(invalid,1);
});

test('Codex timeout and registration stay distinct locally, with only the existing generic code sent on the first request', async () => {
  const {agentFailureCode,sendReport,summary,issueCode}=require('../access/diagnostics.cjs');
  const codes=['agent_engine_timeout','agent_registration'];
  const report=fixture({components:'2.7.65',events:codes.map((code,i)=>({time:i,code:agentFailureCode(code)}))});
  assert.match(summary(report,'he'),/בדיקת הפעלת Codex/);
  assert.match(summary(report,'he'),/רישום הסוכן/);
  for(const code of codes)assert.equal(issueCode('/issue-'+code),undefined);
  for(const invalid of [undefined,{},'__proto__','private.docx','agent_engine_timeout/private'])
    assert.equal(agentFailureCode(invalid),'agent_install_failed');
  let requests=0;
  await sendReport(report,async body=>{
    requests++;
    assert.deepEqual(body.events,[{code:'agent_install_failed',time:0},{code:'agent_install_failed',time:1}]);
  });
  assert.equal(requests,1);
  assert.deepEqual(report.events.map(e=>e.code),codes);
});

test('issue routes accept only fixed classifications without filenames, messages or parameters', () => {
  const {issueCode,summary} = require('../access/diagnostics.cjs');
  assert.equal(issueCode('/issue-source_pdf_failed'),'source_pdf_failed');
  for(const value of ['/issue-private.docx','/issue-source_locked#name','/issue-__proto__','/issue-toString','/issue-source_locked?x=1'])
    assert.equal(issueCode(value),undefined);
  const text=summary({components:'2.7.26',platform:'windows',events:[{code:'source_ocr_failed',path:'sensitive'}]},'he');
  assert.match(text,/זיהוי טקסט/);
  assert.doesNotMatch(text,/sensitive/);
});

test('the local extension inventory accepts three version segments only, including zero', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-versions-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const read=async(entries,base,componentVersion)=>{
    await fs.writeFile(path.join(dir,'extensions.json'),JSON.stringify(entries));
    return collect({base,componentVersion,extensionsRoot:dir,appRoot:dir,accessState:'locked',events:[]});
  };
  const codex=version=>({identifier:{id:'openai.chatgpt'},version});
  const claude=version=>({identifier:{id:'anthropic.claude-code'},version});
  const address='192.0.2.14';
  const report=await read([codex(address),claude('0.0.0')],'0.0.0',address);
  assert.deepEqual(report.agents,{codex:'unknown',claude:'0.0.0'});
  assert.equal(report.base,'0.0.0');
  assert.equal(report.components,'unknown');
  assert.ok(!JSON.stringify(report).includes(address));
  const absent=await read([codex()]);
  assert.deepEqual(absent.agents,{codex:'unknown',claude:'missing'});
  assert.equal(absent.base,'unknown');
  assert.equal(absent.components,'unknown');
});

test('delivery rejects address-shaped app and agent versions and preserves OS release formats',async()=>{
  const {sendReport}=require('../access/diagnostics.cjs');
  for(const [value,osVersion] of [['192.0.2.14','10.0.26100.1234'],['1.2','24.3'],['01.2.3','24.3.0']]){
    let sent;
    await sendReport(fixture({base:value,components:value,osVersion,agents:{codex:'0.0.0',claude:value}}),
      async body=>{sent=body;});
    assert.deepEqual(sent,fixture({base:'unknown',components:'unknown',osVersion,agents:{codex:'0.0.0',claude:'unknown'}}));
  }
});

test('preview, confirmed send and local fallback use identical minimized data', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'editorlm-diagnostics-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const privateText = 'sensitive-synthetic-value';
  await fs.writeFile(path.join(dir,'extensions.json'),JSON.stringify([{identifier:{id:'openai.chatgpt'},version:'1.2.3',location:privateText},
    {identifier:{id:'anthropic.claude-code'},version:privateText}]));
  const report = await collect({base:'2.6.78',appRoot:dir,extensionsRoot:dir,accessState:'locked',
    events:[{time:1780000000,code:'startup',extra:privateText}]});
  assert.deepEqual(report.agents,{codex:'1.2.3',claude:'unknown'});
  assert.ok(!JSON.stringify(report).includes(privateText));
  assert.ok(!JSON.stringify(report).includes(dir));
  let sent=0, fail=false;
  const file=path.join(dir,'saved.json'), previews=[], answers=[];
  const dialog={showMessageBox:async box=>{
    if(box.type==='question' && box.buttons.length===4) {
      assert.match(box.detail,/לא נשלחים מסמכים/);
      assert.ok(!box.detail.includes(privateText));
      return {response:3};
    }
    if(box.type==='question') previews.push(JSON.parse(box.detail));
    return {response:answers.shift()};
  },showSaveDialog:async()=>({filePath:file})};
  const show=diagnosticAction({collectReport:async()=>report,dialog,send:async body=>{
    sent++;assert.deepEqual(body,report);
    if(fail) throw Error();
    return {supportNumber:'ELM-AAAA-BBBB'};
  }});
  answers.push(2);await show('he');assert.equal(sent,0);
  answers.push(0,0);await show('he');assert.equal(sent,1);
  fail=true;answers.push(0,0);await show('he');
  assert.equal(sent,2);assert.deepEqual(JSON.parse(await fs.readFile(file)),report);
  assert.deepEqual(previews,[report,report,report]);
});

test('reports without an explicit supported code use the English confirmation', async () => {
  const {messages,approval} = require('../access/diagnostic-text.cjs');
  const ask = diagnosticAction({collectReport:async()=>fixture(),dialog:{showMessageBox:async box=>{
    assert.equal(box.message,approval('en').message);
    assert.equal(box.buttons[2],messages.cancel.en);
    return {response:2};
  }},send:async()=>assert.fail('No send requested')});
  for (const input of [undefined,'he-IL','ar-SY','es_ES','FR','']) await ask(input);
});

test('all five UI choices retain the reviewed privacy notice and cancel default without reporting a locale', async () => {
  const {locales} = require('../access/languages.js');
  const {messages} = require('../access/diagnostic-text.cjs');
  for (const locale of locales) {
    const boxes=[], sent=[], answers=[2,3,2,3,0];
    const show = diagnosticAction({collectReport:async()=>contaminated(),dialog:{
      showMessageBox:async box=>{boxes.push(box); return {response:answers.shift()};}
    },send:async body=>{sent.push(body);return {supportNumber:'ELM-AAAA-BBBB'};}});
    await show(locale);
    assert.equal(sent.length,0);
    assert.equal(boxes[0].defaultId,2);
    assert.equal(boxes[0].cancelId,2);
    assert.equal(boxes[0].buttons[2],messages.cancel[locale]);
    assert.match(boxes[0].detail,locale==='he' ? /טכני בלבד/ : /technical data only/);
    if (locale!=='he' && locale!=='en') assert.ok(boxes[0].message.includes(messages.englishReview[locale]));
    await show(locale);
    assert.equal(sent.length,0);
    assert.ok(boxes[2].message.includes(messages.source_locked[locale]));
    assert.deepEqual(JSON.parse(boxes[2].detail),minimized());
    await show(locale);
    assert.deepEqual(sent,[minimized()]);
    assert.equal(boxes.at(-1).detail,'ELM-AAAA-BBBB');
    assert.equal(boxes.at(-1).message,messages.received[locale]);
    assert.ok(!JSON.stringify(boxes).includes(marker));
  }
});
