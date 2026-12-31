'use strict';
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

test.beforeEach(t => {
  const previous = process.env.EDITORLM_TEST_BROWSER;
  process.env.EDITORLM_TEST_BROWSER = 'fixture';
  t.after(() => {
    if (previous === undefined) delete process.env.EDITORLM_TEST_BROWSER;
    else process.env.EDITORLM_TEST_BROWSER = previous;
  });
});

test('each Puppeteer run releases its own profile, browser and server, including failures', async () => {
  const profiles = new Set();
  for (const failure of ['launch', 'test', 'close', 'server', null]) {
    let dir;
    const events = [];
    const step = name => { events.push(name); if (failure === name) throw Error(name); };
    const runner = {launch:async opts => {
      assert.equal(opts.headless, true);
      assert.equal(opts.executablePath, 'fixture');
      dir = opts.userDataDir;
      assert.equal(path.dirname(dir), fs.realpathSync.native(os.tmpdir()));
      assert.deepEqual(fs.readdirSync(dir), []);
      assert(!profiles.has(dir));
      profiles.add(dir);
      const db = path.join(dir, 'first_party_sets.db');
      fs.writeFileSync(db, 'fixture');
      step('launch');
      return {close:async () => { assert(fs.existsSync(db)); step('close'); }};
    }};
    const server = {listening:true, close:done => { step('server'); done(); }};
    const result = withTestBrowser(runner, async () => { step('test'); return 42; }, server);
    if (failure) await assert.rejects(result, {message:failure});
    else assert.equal(await result, 42);
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(events, failure === 'launch' ? ['launch','server'] : ['launch','test','close','server']);
  }
});

test('Playwright keeps its own ephemeral context and launch settings', async () => {
  const launcher = {
    launchPersistentContext:() => assert.fail('Must not use a persistent context'),
    launch:async opts => {
      assert.equal(Object.hasOwn(opts, 'userDataDir'), false);
      return {close:async () => {}};
    }
  };
  assert.equal(await withTestBrowser(launcher, () => 42), 42);
});

test('browser setup rejects an unsupervised temporary directory and still closes the server', async t => {
  const root = fs.realpathSync.native(os.tmpdir());
  assert.match(path.basename(root), /^elm-[a-zA-Z0-9]{6}$/);
  const wrong = fs.mkdtempSync(path.join(root, 'not-supervised-'));
  t.after(() => fs.rmdirSync(wrong));
  t.mock.method(os, 'tmpdir', () => wrong);
  let closed = false;
  const server = {listening:true, close:done => { closed = true; done(); }};
  await assert.rejects(withTestBrowser({launch:assert.fail}, assert.fail, server), /test-report\.cjs/);
  assert.equal(closed, true);
});

test('profile cleanup retries locks and surfaces a final EBUSY together with any earlier error', async t => {
  const busy = Object.assign(Error('first_party_sets.db'), {code:'EBUSY'});
  let dir, closed;
  t.mock.method(fs.promises, 'rm', async (file, opts) => {
    assert.equal(file, dir);
    assert.equal(closed, true);
    assert.equal(opts.recursive, true);
    assert(opts.maxRetries > 0 && opts.retryDelay > 0);
    throw busy;
  });
  for (const fail of [false, true]) {
    closed = false;
    let serverClosed = false;
    const runner = {launch:async opts => {
      dir = opts.userDataDir;
      return {close:async () => { closed = true; }};
    }};
    const server = {listening:true, close:done => { serverClosed = true; done(); }};
    const earlier = Error('fixture failed');
    try {
      await assert.rejects(withTestBrowser(runner, () => { if (fail) throw earlier; }, server), error => {
        if (!fail) return error === busy;
        assert(error instanceof AggregateError);
        assert.deepEqual(error.errors, [earlier, busy]);
        return true;
      });
      assert.equal(serverClosed, true);
    } finally {
      if (dir) fs.rmdirSync(dir);
    }
  }
});

test('a replaced directory or junction is never removed, even when another test owns the target', async () => {
  const runner = {launch:async opts => ({dir:opts.userDataDir, close:async () => {}})};
  await withTestBrowser(runner, async outer => {
    const marker = path.join(outer.dir, 'keep');
    fs.writeFileSync(marker, 'other test');
    for (const link of [false, true]) {
      let dir, moved;
      try {
        await assert.rejects(withTestBrowser(runner, async inner => {
          dir = inner.dir;
          moved = dir + '-original';
          fs.renameSync(dir, moved);
          if (link) fs.symlinkSync(outer.dir, dir, process.platform === 'win32' ? 'junction' : 'dir');
          else fs.mkdirSync(dir);
        }), /replaced test browser profile/);
        assert.equal(fs.lstatSync(dir).isSymbolicLink(), link);
        assert.equal(fs.readFileSync(marker,'utf8'), 'other test');
      } finally {
        if (dir && fs.lstatSync(dir, {throwIfNoEntry:false})) {
          if (link) fs.unlinkSync(dir);
          else fs.rmdirSync(dir);
        }
        if (moved && fs.existsSync(moved)) fs.rmdirSync(moved);
      }
    }
  });
});
