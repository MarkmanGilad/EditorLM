'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Never use a personal profile. Some Windows builds keep Edge's headless
// tabs in Alt+Tab even after the browser, pages and profile have gone away.
function browserExecutable(env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (env.EDITORLM_TEST_BROWSER) return env.EDITORLM_TEST_BROWSER;
  if (platform !== 'win32') return undefined;
  const roots = [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.LOCALAPPDATA].filter(Boolean);
  for (const app of ['Google\\Chrome\\Application\\chrome.exe', 'Chromium\\Application\\chrome.exe']) {
    for (const root of roots) {
      const file = path.win32.join(root, app);
      if (exists(file)) return file;
    }
  }
  throw Error('Set EDITORLM_TEST_BROWSER to the executable of a Chromium browser for this test. Use Edge only in an isolated Windows test session.');
}

function testTemp() {
  const report = process.env.EDITORLM_TEST_REPORT;
  const temp = os.tmpdir();
  const root = fs.realpathSync.native(temp);
  if (!report || !path.isAbsolute(report) || !fs.statSync(report).isDirectory() ||
      !path.isAbsolute(temp) || fs.lstatSync(temp).isSymbolicLink() ||
      !/^elm-[a-zA-Z0-9]{6}$/.test(path.basename(root)) || /dropbox/i.test(root)) {
    throw Error('Run browser tests through scripts/test-report.cjs with a local temporary directory.');
  }
  return root;
}

function makeProfile(root) {
  const dir = fs.mkdtempSync(path.join(root, 'qa-browser-'));
  const stat = fs.lstatSync(dir, {bigint:true});
  if (!stat.isDirectory() || fs.realpathSync.native(dir) !== dir || path.dirname(dir) !== root) {
    throw Error('Unsafe test browser profile path.');
  }
  return {dir, stat};
}

async function removeProfile({dir, stat}) {
  const current = fs.lstatSync(dir, {bigint:true, throwIfNoEntry:false});
  if (!current) return;
  if (!current.isDirectory() || current.dev !== stat.dev || current.ino !== stat.ino ||
      fs.realpathSync.native(dir) !== dir) {
    throw Error('Refusing to remove a replaced test browser profile.');
  }
  // Chromium can briefly retain first_party_sets.db after browser.close() on Windows.
  await fs.promises.rm(dir, {recursive:true, maxRetries:10, retryDelay:100});
}

async function withTestBrowser(launcher, run, server) {
  let browser, profile, result;
  const errors = [];
  try {
    const root = testTemp();
    const options = {executablePath:browserExecutable(), headless:true,
      args:['--disable-background-networking', '--no-first-run']};
    // Playwright's launch() owns an ephemeral profile and rejects userDataDir.
    // For Puppeteer, an explicit directory lets us retry cleanup after close.
    if (typeof launcher.launchPersistentContext !== 'function') {
      profile = makeProfile(root);
      options.userDataDir = profile.dir;
    }
    browser = await launcher.launch(options);
    result = await run(browser);
  } catch (error) {
    errors.push(error);
  } finally {
    try { await browser?.close(); } catch (error) { errors.push(error); }
    try { if (profile) await removeProfile(profile); } catch (error) { errors.push(error); }
    try {
      if (server?.listening) await new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve()));
    } catch (error) { errors.push(error); }
  }
  if (errors.length > 1) throw new AggregateError(errors, 'Browser test or cleanup failed');
  if (errors.length) throw errors[0];
  return result;
}

module.exports = {browserExecutable, withTestBrowser};
