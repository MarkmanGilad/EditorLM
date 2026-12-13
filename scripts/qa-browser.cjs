'use strict';
const fs = require('node:fs');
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

async function withTestBrowser(puppeteer, run, server) {
  let browser;
  try {
    // Puppeteer owns a fresh temporary profile under the test supervisor.
    browser = await puppeteer.launch({executablePath:browserExecutable(), headless:true,
      args:['--disable-background-networking', '--no-first-run']});
    return await run(browser);
  } finally {
    try { await browser?.close(); }
    finally { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
  }
}

module.exports = {browserExecutable, withTestBrowser};
