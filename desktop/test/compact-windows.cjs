// Run on Windows with the Markdown viewer test dependencies. Only the
// preload callbacks are simulated. No account or installer is opened.
'use strict';
if (require.main === module) require('../../scripts/test-report.cjs').superviseEntry('compact-windows');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {withTestBrowser} = require('../../scripts/qa-browser.cjs');

async function checkControls(page, context, ids) {
  const issues = await page.evaluate(names => {
    const bad = [];
    if (document.documentElement.scrollWidth > innerWidth) bad.push('horizontal overflow');
    if (document.documentElement.scrollHeight > innerHeight) bad.push('vertical overflow');
    for (const id of names) {
      const el = document.getElementById(id);
      const rect = el.getBoundingClientRect();
      const center = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!rect.width || !rect.height || rect.top < 0 || rect.left < 0 ||
          rect.bottom > innerHeight || rect.right > innerWidth || !el.contains(center) || el.disabled) bad.push(id);
    }
    return bad;
  }, ids);
  assert.deepEqual(issues, [], context);
}

async function checkAccount(page, size) {
  await page.evaluate(() => {
    window.accountStatus('הכניסה לחשבון מתבצעת בדפדפן. לאחר אימות המנוי, העורך ייפתח במחשב הזה.', 'initial', [], true);
  });
  await checkControls(page, size + ' sign in', ['agent-options', 'login', 'account', 'diagnostics']);
  const codex = '#agent-options input[value="openai.chatgpt"]';
  await page.click(codex);
  assert.equal(await page.$eval('#login', el => el.disabled), true);
  await page.click(codex);
  assert.equal(await page.evaluate(() => window.action), 'agents:openai.chatgpt');
  await page.click('#agent-options input[value="anthropic.claude-code"]');
  assert.equal(await page.evaluate(() => window.action), 'agents:openai.chatgpt,anthropic.claude-code');
  await page.click('#agent-options input[value="github.copilot-chat"]');
  assert.equal(await page.evaluate(() => window.action), 'agents:openai.chatgpt,anthropic.claude-code,github.copilot-chat');
  await page.evaluate(() => window.accountStatus(
    'מתקינים את העדכון · 12,150 מתוך 25,000 קבצים', 'preparing', undefined, true));
  await checkControls(page, size + ' component progress', ['message', 'diagnostics']);
  assert.equal(await page.$eval('#tasks', el => el.hidden), true);
  assert.equal(await page.$eval('#retry', el => el.hidden), true);
  await page.evaluate(() => window.accountStatus(
    'העורך לא זיהה את כל הרכיבים הדרושים. אפשר לפתוח אותו מחדש כדי לנסות שוב.', 'workspaceFailed', undefined, true));
  await checkControls(page, size + ' incomplete catalog', ['message', 'retry', 'diagnostics']);
  await page.click('#retry');
  assert.equal(await page.evaluate(() => window.action), 'retry');
  const tasks = ['קריאת מסמכים וזיהוי טקסט', 'Codex', 'Claude Code', 'Copilot', 'פתיחת העורך וחלון השיחה']
    .map((name, i) => ({name, state: i === 4 ? 'run' : 'done'}));
  await page.evaluate(rows => window.accountStatus(
    'מכינים את הפרויקט. העורך ייפתח כשחלון השיחה יהיה מוכן.', 'preparing', rows, true), tasks);
  await checkControls(page, size + ' opening', ['message', 'tasks', 'diagnostics']);
  tasks[2].state = 'failed';
  tasks[4].state = 'wait';
  await page.evaluate(rows => window.accountStatus(
    'ההורדה נקטעה. יש לבדוק את החיבור לאינטרנט וללחוץ על ״נסה שוב״.', 'prepareFailed', rows, true), tasks);
  await checkControls(page, size + ' retry', ['message', 'retry', 'diagnostics']);
  await page.click('#retry');
  assert.equal(await page.evaluate(() => window.action), 'retry');
}

async function checkUpdate(page, size) {
  await page.evaluate(() => window.updateStatus({
    phase: 'waitingWindows', version: '9.9.9', windows: true, unsigned: true, waitUntil: Date.now() + 180000
  }));
  await checkControls(page, size + ' waiting', ['warning', 'message', 'amount', 'progress', 'close']);
  assert.equal(await page.$eval('#progress', el => el.hasAttribute('value')), false);
  await page.focus('#close');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.action), 'close');
  await page.evaluate(() => window.updateStatus({
    phase: 'windowsTimeout', version: '9.9.9', finished: true, canReveal: true
  }));
  await checkControls(page, size + ' timeout', ['message', 'showFile', 'close']);
  await page.evaluate(() => window.updateStatus({
    phase: 'componentReady', version: '9.9.9', component: true, finished: true, canRestart: true
  }));
  await checkControls(page, size + ' ready', ['message', 'restart', 'close']);
  await page.click('#restart');
  assert.equal(await page.evaluate(() => window.action), 'restart');
}

async function main() {
  const puppeteer = require('../../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
  const access = path.resolve(__dirname, '../access');
  const base = pathToFileURL(access).href + '/';
  await withTestBrowser(puppeteer, async browser => {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = request.url();
      if (url === base + 'account-mark.png') {
        // The packager copies this file alongside account.html.
        return request.respond({contentType: 'image/png',
          body: require('node:fs').readFileSync(path.join(__dirname, '../../media/editorlm.png'))});
      }
      return url.startsWith(base) ? request.continue() : request.abort();
    });
    await page.evaluateOnNewDocument(() => {
      const act = value => { window.action = value; };
      window.editorlmAccount = {act, status: cb => { window.accountStatus = cb; }, locking() {}};
      window.editorlmUpdate = {status: cb => { window.updateStatus = cb; },
        close: () => act('close'), restart: () => act('restart'), showFile: () => act('showFile')};
    });
    // Include the smaller client area left when Windows draws the frame.
    for (const [name, sizes, check] of [
      ['account', [[626, 440], [606, 365], [440, 365], [424, 326]], checkAccount],
      ['update', [[490, 330], [456, 281], [400, 290], [384, 251]], checkUpdate]
    ]) {
      for (const [width, height] of sizes) {
        await page.setViewport({width, height});
        await page.goto(base + name + '.html');
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await check(page, width + 'x' + height);
      }
    }
    assert.deepEqual(errors, []);
    console.log('All 32 layouts and their actions fit without scrolling.');
  });
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
