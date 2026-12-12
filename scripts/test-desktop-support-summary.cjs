'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {readSummary, formatSummary} = require('./desktop-support-summary.cjs');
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
