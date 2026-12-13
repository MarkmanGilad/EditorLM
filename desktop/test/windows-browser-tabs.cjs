// Run on a Windows test desktop with the viewer dependencies already present.
// Look up only our random titles. Never close tabs or change shell settings.
'use strict';
if (require.main === module) require('../../scripts/test-report.cjs').superviseEntry('windows-browser-tabs');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {withTestBrowser} = require('../../scripts/qa-browser.cjs');

function remainingTabs(titles) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -Namespace EditorLMTest -Name Tabs -MemberDefinition @'",
    '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]',
    'public static extern System.IntPtr FindWindowW(string className, string caption);',
    "'@",
    '$count = 0',
    "foreach ($name in $env:EDITORLM_TEST_TITLES.Split('|')) {",
    "  if ([EditorLMTest.Tabs]::FindWindowW('Windows.Internal.Shell.TabProxyWindow', $name) -ne [IntPtr]::Zero) { $count++ }",
    '}',
    '[Console]::WriteLine($count)',
  ].join('\n');
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const output = execFileSync(exe, ['-NoProfile','-NonInteractive','-Command',script], {
    encoding:'utf8', timeout:20000, windowsHide:true,
    env:{...process.env, EDITORLM_TEST_TITLES:titles.join('|')},
  });
  assert.match(output.trim(), /^\d+$/);
  return Number(output);
}

async function main() {
  assert.equal(process.platform, 'win32');
  const puppeteer = require('../../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
  const id = randomUUID();
  const titles = Array.from({length:6}, (_, i) => (i % 2 ? 'OOXML Viewer' : 'חשבון EditorLM Desktop') + ' ' + id + '-' + i);
  assert.equal(remainingTabs(titles), 0);
  await withTestBrowser(puppeteer, async browser => {
    console.log('Browser', await browser.version());
    for (const title of titles) {
      const page = await browser.newPage();
      await page.setContent('<title>' + title + '</title><main>Local fixture</main>');
      await page.bringToFront();
      assert.equal(await page.title(), title);
      await delay(500);
    }
  });
  await delay(2000);
  const count = remainingTabs(titles);
  console.log('Test pages', titles.length, 'Remaining shell tabs', count);
  assert.equal(count, 0, 'Windows retained a headless QA tab');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
