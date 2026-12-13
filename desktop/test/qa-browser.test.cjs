'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {browserExecutable, withTestBrowser} = require('../../scripts/qa-browser.cjs');

test('Windows browser tests prefer an installed Chrome over Edge tab integration', () => {
  const env = {LOCALAPPDATA:'D:\\Test user\\Local'};
  const chrome = env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe';
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const installed = file => [edge, chrome].includes(file);
  assert.equal(browserExecutable(env, 'win32', installed), chrome);
  assert.equal(browserExecutable({...env, EDITORLM_TEST_BROWSER:edge}, 'win32', installed), edge);
  const chromium = 'C:\\Program Files\\Chromium\\Application\\chrome.exe';
  assert.equal(browserExecutable(env, 'win32', file => [edge, chromium].includes(file)), chromium);
  assert.throws(() => browserExecutable(env, 'win32', file => file === edge), /EDITORLM_TEST_BROWSER/);
  assert.throws(() => browserExecutable(env, 'win32', () => false), /EDITORLM_TEST_BROWSER/);
  assert.equal(browserExecutable({EDITORLM_TEST_BROWSER:'/usr/bin/chromium'}, 'linux'), '/usr/bin/chromium');
});

test('browser tests release the temporary browser and server even on failure', async t => {
  const key = 'EDITORLM_TEST_BROWSER', previous = process.env[key];
  process.env[key] = 'fixture';
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  for (const failure of ['launch', 'test', 'close', null]) {
    const events = [];
    const step = name => { events.push(name); if (failure === name) throw Error(name); };
    const runner = {launch:async opts => {
      assert.equal(opts.headless, true);
      assert.equal(opts.executablePath, 'fixture');
      assert.equal(opts.userDataDir, undefined);
      step('launch');
      return {close:async () => step('close')};
    }};
    const server = {listening:true, close:done => { step('server'); done(); }};
    const result = withTestBrowser(runner, async () => { step('test'); return 42; }, server);
    if (failure) await assert.rejects(result, {message:failure});
    else assert.equal(await result, 42);
    assert.deepEqual(events, failure === 'launch' ? ['launch','server'] : ['launch','test','close','server']);
  }
});
