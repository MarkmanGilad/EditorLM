'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {collect,diagnosticAction} = require('../access/diagnostics.cjs');

test('issue routes accept only fixed classifications without filenames, messages or parameters', () => {
  const {issueCode,summary} = require('../access/diagnostics.cjs');
  assert.equal(issueCode('/issue-source_pdf_failed'),'source_pdf_failed');
  for(const value of ['/issue-private.docx','/issue-source_locked#name','/issue-__proto__','/issue-toString','/issue-source_locked?x=1'])
    assert.equal(issueCode(value),undefined);
  const text=summary({components:'2.7.26',platform:'windows',events:[{code:'source_ocr_failed',path:'sensitive'}]});
  assert.match(text,/זיהוי טקסט/);
  assert.doesNotMatch(text,/sensitive/);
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
  answers.push(2);await show();assert.equal(sent,0);
  answers.push(0,0);await show();assert.equal(sent,1);
  fail=true;answers.push(0,0);await show();
  assert.equal(sent,2);assert.deepEqual(JSON.parse(await fs.readFile(file)),report);
  assert.deepEqual(previews,[report,report,report]);
});
