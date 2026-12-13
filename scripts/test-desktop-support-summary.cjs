'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {readSummary, formatSummary, readTicket, formatTicket} = require('./desktop-support-summary.cjs');
const summary = {days:30,received:2,versions:{'windows/2.7.26':1,'macos/2.7.20':1},
  reports_by_issue:{project_setup_failed:1,source_pdf_failed:2},unreadable:0};
const result = data => ({status:0,stdout:'Enable succeeded:\n[stdout]\n'+JSON.stringify(data)+'\n\n[stderr]\n'});

test('requests aggregate counts only and does not echo VM messages or additional fields', () => {
  const report = readSummary([], (exe, args, options) => {
    assert.equal(options.shell, undefined);
    assert.match(args[args.indexOf('--scripts')+1], /python -B desktop_diagnostics\.py --days 30$/);
    const sample = result({...summary,unexpected:'private'});
    return {...sample,stdout:sample.stdout+'private',stderr:'private'};
  });
  const lines = formatSummary(report);
  assert(lines.includes('Windows 2.7.26') && lines.includes('macOS 2.7.20'));
  assert(lines.includes('מסמך PDF') && lines.includes('הכנת פרויקט'));
  assert(!lines.includes('private') && !JSON.stringify(report).includes('private'));
});

test('only accepts valid day counts before invoking any command', () => {
  for (const input of ['0','-1','0.5','91','1\n','30 extra','30;other']) {
    assert.throws(() => readSummary(['--days',input], assert.fail), /bad_days/);
  }
  for (const n of [1,90]) assert.equal(readSummary(['--days',String(n)], () => result({...summary,days:n})).days,n);
});

test('distinguishes empty, incomplete and unavailable reports', () => {
  const empty = readSummary([], () => result({...summary,received:0,versions:{},reports_by_issue:{},unreadable:1}));
  assert(formatSummary(empty).includes('0 דוחות') && formatSummary(empty).includes('שלא ניתן לקרוא'));
  for (const invalid of [{days:5},{received:4},{versions:{'private':2}},{reports_by_issue:{whatever:2}},
      {reports_by_issue:{project_setup_failed:3}},{unreadable:-1}])
    assert.throws(() => readSummary([], () => result({...summary,...invalid})), /invalid_summary/);
  assert.throws(() => readSummary([], () => ({status:1,stderr:'private'})), /support_service_unavailable/);
  assert.throws(() => readSummary([], () => ({status:0,stdout:'private'})), /missing_summary/);
});

test('a report that could not identify its component version does not hide other counts', () => {
  const versions = {'windows/unknown':1, 'macos/2.7.20':1};
  const text = formatSummary(readSummary([],()=>result({...summary,versions})));
  assert(text.includes('גרסה לא ידועה') && text.includes('macOS 2.7.20'));
});

test('only the digest reaches the VM, and only the issue types, receipt time and version return', () => {
  const id='ELM-ABCD-2345';
  const hash=require('node:crypto').createHash('sha256').update(id).digest('hex');
  const run = (exe,args,options)=>{
    assert.equal(options.shell,undefined);
    const cmd=args[args.indexOf('--scripts')+1];
    assert(cmd.includes('python -B - '+hash+' '));
    assert(!cmd.includes(id) && !cmd.includes('\r'));
    return result({state:'received',received:1798675200,version:'windows/2.7.28',
      issues:['source_locked','source_locked','project_setup_failed'],ignored:'untrusted'});
  };
  const ticket=readTicket('\u200f elm–abcd-2345  \u200e',run);
  assert.deepEqual(ticket,readTicket(id,run));
  assert.deepEqual(ticket.issues,['source_locked','project_setup_failed']);
  const text=formatTicket(ticket);
  assert(text.includes('התקבלה') && text.includes('קובץ נעול') && text.includes('הכנת פרויקט'));
  assert(!text.includes(id) && !text.includes('untrusted') && !JSON.stringify(ticket).includes('untrusted'));
});

test('bad numbers never run a command and untrusted results cannot display arbitrary strings', () => {
  for (const input of ['','elm','ABCD-2345','ELM-ABCD-0189','ELM-ABCD-2345/','ELM-ABCD-2345\nother','ELM-ABCD-2345;echo','ELM-ABCD-23456']) {
    assert.throws(()=>readTicket(input,assert.fail),/bad_ticket/);
  }
  const one=data=>readTicket('ELM-ABCD-2345',()=>result(data));
  for (const state of ['missing','unreadable']){
    const ticket=one({state,ignored:'secret'});
    assert.deepEqual(ticket,{state});
    assert(!formatTicket(ticket).includes('secret'));
  }
  for(const bad of [{state:'unexpected'},{issues:['secret']},{issues:[false]},{version:'macos/bad'},{received:-1}])
    assert.throws(()=>one({state:'received',received:0,issues:[],version:'macos/unknown',...bad}),/invalid_ticket/);
  assert.throws(()=>readTicket('ELM-ABCD-2345',()=>({status:1,stderr:'private'})),/support_service_unavailable/);
});

test('pressing Enter cancels the interactive lookup, and malformed input shows a local hint', () => {
  for (const [input, status] of [['\n',0],['not-a-number\n',1]]) {
    const child = require('node:child_process').spawnSync(process.execPath,
      [require.resolve('./desktop-support-summary.cjs'),'--ticket'],
      {input, encoding:'utf8', timeout:5000, windowsHide:true});
    assert.equal(child.status, status);
    assert(child.stdout.includes('Enter'));
    assert(!child.stderr.includes('not-a-number') && !child.stderr.includes('Azure'));
    if (status) assert(child.stderr.includes('ELM-ABCD-2345'));
    else assert.equal(child.stderr,'');
  }
});
