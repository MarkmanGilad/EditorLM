// Run only on disposable native runners. The OS routes the registered EditorLM URL.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, renameSync, cpSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import testReport from '../../scripts/test-report.cjs';
import assertUpdateWindow from './assert-update-window.cjs';
import nativeUpdateProbe from './native-update-probe.cjs';
import agentEvidence from './native-agent-evidence.cjs';
testReport.superviseEntry('native');

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use an isolated GitHub runner');
const agentMode = process.argv.includes('--agents');
const mac = process.platform === 'darwin';
// Shell.openExternal starts the default browser in the runner's test TEMP.
// Edge can keep a file there locked even after closing the editor. Restrict
// teardown to processes created during this sign-in on a hosted disposable VM.
const hostedWindows = process.platform === 'win32' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const browserProcesses = () => {
  if (!hostedWindows) return [];
  const script = `
    $items = @(Get-Process -Name msedge,chrome,firefox -ErrorAction SilentlyContinue | ForEach-Object {
      try { [pscustomobject]@{ pid=$_.Id; start=$_.StartTime.ToUniversalTime().Ticks.ToString(); name=$_.ProcessName } } catch {}
    })
    ConvertTo-Json -InputObject $items -Compress
  `;
  return JSON.parse(execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',script],
    {encoding:'utf8',windowsHide:true,timeout:15000}));
};
let priorBrowsers, signInBrowsers;
function newBrowsers() {
  return browserProcesses().filter(current => !priorBrowsers.some(p => p.pid === current.pid && p.start === current.start));
}
function finishBrowser() {
  if (!hostedWindows || !priorBrowsers || !start) return;
  const created = signInBrowsers ?? newBrowsers();
  if (!created.length) return;
  const script = `
    $ErrorActionPreference='Stop'
    foreach ($item in (ConvertFrom-Json -InputObject $env:ELM_TEST_BROWSER_PIDS)) {
      $p=Get-Process -Id $item.pid -ErrorAction SilentlyContinue
      if (!$p) { continue }
      try {
        if ($p.ProcessName -ne $item.name -or $p.StartTime.ToUniversalTime().Ticks.ToString() -ne $item.start) { continue }
        $p.Kill()
        if (!$p.WaitForExit(5000)) { throw 'The disposable sign-in browser did not stop.' }
      } catch { if (!$p.HasExited) { throw } }
      finally { $p.Dispose() }
    }
    # A browser child may have already exited. Do not inherit the status of
    # the last unsuccessful Get-Process query as the script's exit code.
    exit 0
  `;
  execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',script],{
    env:{...process.env,ELM_TEST_BROWSER_PIDS:JSON.stringify(created)},windowsHide:true,timeout:30000});
  console.log('Released the disposable browser used for sign-in.');
}
const temp = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'elm-'));
const appDir = path.join(temp, 'build');
const bundle = path.join(os.homedir(), 'Applications', 'EditorLM.app');
let exe = path.join(appDir, 'EditorLM.exe');
const project = path.join(temp, 'test-project');
mkdirSync(project);
writeFileSync(path.join(project, 'notes.txt'), 'EditorLM native acceptance');
const pair = generateKeyPairSync('ed25519');
const userId = '3bc2ef53-639a-4fad-a495-e132b86aeba2';
const code = randomBytes(32).toString('base64url');
let start, redeemed = false, requested = false, allowed = false, returned = false;
const issuedDeadlines = [];
const service = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  let status = 200, result = {};
  if (req.url === '/api/desktop/start') {
    assert.equal(body.callback_uri, 'editorlm://account/sign-in');
    start = body;
    result = { url: origin + '/auth/connect?state=' + start.state };
  } else if (req.url === '/api/desktop/redeem') {
    assert.equal(body.code, code); assert.equal(body.state, start.state); assert(!redeemed);
    assert.equal(createHash('sha256').update(body.verifier).digest('base64url'), start.challenge);
    redeemed = true;
    result = { userId, accessToken: 'native-test-access', refreshToken: 'native-test-refresh', expiresIn: 3600 };
  } else if (req.url === '/api/desktop/entitlement') {
    assert.equal(req.headers.authorization, 'Bearer native-test-access'); requested = true;
    if (!allowed) status = 403;
    else {
      const iat = Math.floor(Date.now() / 1000);
      const exp = iat + (agentMode ? 1800 : 60);
      if (!agentMode) await delay(1000);
      issuedDeadlines.push(exp * 1000);
      const payload = Buffer.from(JSON.stringify({ aud: 'editorlm-desktop', sub: userId, iat, exp })).toString('base64url');
      result = { payload, signature: sign(null, Buffer.from(payload), pair.privateKey).toString('base64url') };
    }
  } else if (start && req.url === '/auth/connect?state=' + start.state) returned = true;
  else status = 404;
  res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(result));
});
await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + service.address().port;
const config = path.join(temp, 'config.json');
writeFileSync(config, JSON.stringify({ origin, publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }) }));
const reg = 'HKCU\\Software\\Classes\\editorlm';
let editor, workbenchClosed = false;
const sample = file => JSON.parse(readFileSync(path.join(temp,file),'utf8'));
const processAlive = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};
async function finishWindow() {
  const pid=sample('workbench-pid');
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  writeFileSync(path.join(temp,'finish-native-'+pid),'done');
  await wait(()=>!processAlive(pid),'disposable workbench exit',60);
  return pid;
}
async function verifyUpdateWindow() {
  const proof=await wait(()=>sample('editorlm-native-update-window.json'),'update window receipt',40);
  writeFileSync(path.join(process.env.EDITORLM_TEST_REPORT,'native-update-window.json'),JSON.stringify(proof));
  assertUpdateWindow(proof);
  if (mac && !agentMode) {
    nativeUpdateProbe.assertHiddenAssistant(proof.hiddenAssistant);
    console.log('Hidden Mac window with synthetic sign-in controls',JSON.stringify(proof.hiddenAssistant));
  }
}
const pages = async () => (await (await fetch('http://127.0.0.1:19243/json/list', {signal:AbortSignal.timeout(3000)})).json()).filter(page => page.type === 'page');
async function wait(fn, label, attempts = 160) {
  console.log('Checking ' + label);
  let last;
  for (let i = 0; i < attempts; i++) {
    try { const value = await fn(); if (value) return value; } catch (error) { last = error.message; }
    await delay(500);
  }
  throw Error('Timed out: ' + label + (last ? ' (' + last + ')' : ''));
}
async function debuggerCommand(page, method, params = {}, frameId) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    const timeout = AbortSignal.timeout(15000);
    timeout.addEventListener('abort', () => socket.close(), {once:true});
    await new Promise((resolve, reject) => { socket.onclose = () => reject(Error('Debugger closed')); socket.onopen = resolve; socket.onerror = reject; });
    return await new Promise((resolve, reject) => {
      socket.onclose = () => reject(Error('Debugger closed during evaluation'));
      socket.onmessage = ({ data }) => { const msg = JSON.parse(data);
        if (msg.id === 2 && frameId) {
          const contextId = msg.result?.executionContextId;
          if (!Number.isSafeInteger(contextId)) return reject(Error('Frame changed'));
          socket.send(JSON.stringify({id:1, method, params:{...params, contextId}}));
          return;
        }
        if (msg.id !== 1) return;
        if (msg.error || msg.result?.exceptionDetails) reject(Error('Renderer evaluation failed'));
        else if (method === 'Page.getFrameTree') resolve(msg.result.frameTree);
        else resolve(msg.result?.result?.value ?? true);
      };
      // Chromium can host a webview inside the page process. Use a normal
      // isolated world for that frame only, with default origin restrictions.
      if (frameId) socket.send(JSON.stringify({id:2,method:'Page.createIsolatedWorld',
        params:{frameId,worldName:'editorlm-native-presence'}}));
      else socket.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally { socket.close(); }
}
async function codexControl(page) {
  const targets = await (await fetch('http://127.0.0.1:19243/json/list', {signal:AbortSignal.timeout(3000)})).json();
  return agentEvidence.observedControl(page, targets, debuggerCommand);
}
const evaluate = (page, expression) => debuggerCommand(page, 'Runtime.evaluate', {expression, returnByValue:true});
// Restoration can paint notes.txt before the keybinding service has attached.
// Stay on the disposable workbench and require the real palette to take focus.
async function openAuxiliaryPalette(page) {
  const modifiers = mac ? 12 : 10;
  let focused = false, sent = 0, nextAttempt = 0;
  await debuggerCommand(page, 'Page.bringToFront');
  await wait(async () => {
    const state = await evaluate(page, `(() => {
      const palette = document.querySelector(".quick-input-widget input");
      if (palette?.getBoundingClientRect().height) {
        palette.focus(); palette.select();
        return document.activeElement === palette ? "palette" : "visible";
      }
      const editor = document.querySelector(".monaco-editor .native-edit-context, .monaco-editor textarea.inputarea");
      if (!editor) return "loading";
      editor.focus();
      return document.activeElement === editor ? "editor" : "loading";
    })()`);
    if (state === 'palette') return true;
    if (state !== 'editor') { focused = false; return false; }
    // Require two consecutive observations, and never toggle an open palette.
    if (!focused) { focused = true; return false; }
    if (sent === 2 || Date.now() < nextAttempt) return false;
    if (sent) console.log('Retrying the command palette shortcut after editor restoration');
    sent++;
    nextAttempt = Date.now() + 3000;
    for (const type of ['keyDown', 'keyUp'])
      await debuggerCommand(page, 'Input.dispatchKeyEvent', {type, key:'P', code:'KeyP', windowsVirtualKeyCode:80, modifiers});
    return false;
  }, 'command palette focus for auxiliary editor');
}
async function retryAccount(page) {
  // A successful click can destroy this renderer before DevTools sends its reply.
  // The independent workbench check below proves that the retry was handled.
  try { await evaluate(page, 'document.getElementById("retry").click()'); }
  catch (error) { if (!String(error.message).includes('Debugger closed during evaluation')) throw error; }
}
try {
  execFileSync('python', ['desktop/build_gate.py', appDir, path.join(temp, 'editor.zip'), config, '--native-test'], { stdio: 'inherit' });
  if (mac) {
    mkdirSync(path.dirname(bundle), { recursive: true });
    renameSync(path.join(appDir, 'EditorLM.app'), bundle);
    if (!agentMode) {
      const installed=path.join(bundle,'Contents/Resources/app/out/editorlm-access/native-update-probe.cjs');
      assert.ok(readFileSync(installed).equals(readFileSync('desktop/test/native-update-probe.cjs')));
      writeFileSync(path.join(temp,'mac-hidden-test.request'),'',{flag:'wx'});
    }
    const executable = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleExecutable', path.join(bundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    exe = path.join(bundle, 'Contents/MacOS', executable);
    execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', bundle]);
  } else {
    execFileSync('reg', ['add', reg, '/ve', '/d', 'URL:EditorLM', '/f']);
    execFileSync('reg', ['add', reg, '/v', 'URL Protocol', '/d', '', '/f']);
    execFileSync('reg', ['add', reg + '\\shell\\open\\command', '/ve', '/d', '"' + exe + '" "%1"', '/f']);
  }
  const probe = path.join(temp, 'agent-probe');
  if (agentMode) {
    cpSync('desktop/test/agent-probe', probe, {recursive:true});
    for (const module of ['ui/desktopAgents.js', 'gateway/desktopSession.js', 'core/agentHosts.js',
      'ui/interfaceLocale.js', 'core/languages.js', 'core/languageRuntime.js']) {
      mkdirSync(path.dirname(path.join(probe, module)), {recursive:true});
      cpSync(path.join('out/src', module), path.join(probe, module));
    }
  }
  const args = ['--remote-debugging-port=19243', ...(agentMode ? ['--extensionDevelopmentPath=' + probe] :
    ['--disable-extensions', project, path.join(project, 'notes.txt')])];
  const firstWindowsSetup = agentMode && !mac;
  const launch = (fromSetup = false) => {
    if (mac) execFileSync('open', ['-a', bundle, '--args', ...args], {timeout:30000});
    else editor = spawn(exe, args, {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {...process.env, EDITORLM_SETUP_SIGN_IN:fromSetup?'1':'0',
        CODEX_WINDOWS_REGISTERED_CORE:'1', CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY:'OpenAI.Codex_2p2nqsd0c76g0'}
    });
  };
  priorBrowsers=browserProcesses();
  launch(firstWindowsSetup);
  const account = await wait(async () => (await pages()).find(p => p.url.endsWith('/account.html')), 'initial account screen');
  assert(!(await pages()).some(p => p.url.includes('workbench.html')));
  await wait(() => evaluate(account, 'document.readyState === "complete" && !document.body.hidden && typeof document.getElementById("login")?.onclick === "function"'), 'account sign-in action ready');
  // Exercise the actual renderer before login on this disposable profile.
  // A five-row failure previously pushed Retry and Report below the fold.
  const actionsVisible = await evaluate(account, `(() => {
    const phase = document.body.dataset.phase || 'initial';
    const message = document.getElementById('message').textContent;
    try {
      const label = key => window.EditorLmAccountText.format(document.documentElement.lang, key);
      render(label('network'), 'prepareFailed', [
        {name:label('documentsTask'), state:'done'}, {name:'Codex', state:'done'},
        {name:'Claude Code', state:'failed'}, {name:'Copilot', state:'done'},
        {name:label('editorTask'), state:'wait', detail:label('afterSetup')}
      ]);
      return ['retry','diagnostics'].every(id => {
        const r = document.getElementById(id).getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
      });
    } finally { render(message, phase); }
  })()`);
  assert.equal(actionsVisible, true, 'retry and support must be visible without scrolling');
  if (agentMode && mac) {
    await wait(() => evaluate(account, 'document.body.dataset.phase === "initial"'), 'manual account screen');
    assert.equal(await evaluate(account, `(() => {
      const choice = document.getElementById('first-agent');
      const button = document.getElementById('login');
      if (choice.options.length !== 3 || choice.value !== 'openai.chatgpt' ||
          ![choice, button].every(el => {
            const r = el.getBoundingClientRect();
            return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
          })) return false;
      choice.value = 'anthropic.claude-code';
      choice.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
    })()`), true, 'existing manual login includes the initial assistant');
  }
  if (!firstWindowsSetup) await evaluate(account, 'document.getElementById("login").click()');
  try { await wait(() => start, 'PKCE login request'); }
  catch (error) {
    const phase = await evaluate(account, 'document.body.dataset.phase');
    throw Error('Sign-in did not start from account screen: ' + phase, {cause:error});
  }
  // An actual user cannot approve the link until the default browser has
  // reached it. The start request alone can precede the client challenge.
  await wait(() => returned, 'default browser reached the isolated sign-in page');
  if (firstWindowsSetup) console.log('First Windows setup opened browser authentication without a second click. Waiting for user approval.');
  // Exercise the OS URL association independently of any approval prompt in the default browser.
  const uri = 'editorlm://account/sign-in?state=' + start.state + '&code=' + code;
  if (mac) execFileSync('open', [uri], {timeout:30000});
  else execFileSync('rundll32.exe', ['url.dll,FileProtocolHandler', uri]);
  await wait(() => redeemed, 'OS callback and proof redemption');
  await wait(() => requested, 'entitlement check after credential storage');
  assert(!(await pages()).some(p => p.url.includes('workbench.html')));
  const denialVisible = `(() => {
    const denial = window.EditorLmAccountText?.format(document.documentElement.lang, 'noPlan');
    return !document.body.hidden && document.body.dataset.phase === 'subscription' && !!denial &&
      document.getElementById('message').textContent === denial;
  })()`;
  await wait(() => evaluate(account, denialVisible), 'denial displayed before renewal');
  signInBrowsers=newBrowsers();
  allowed = true;
  await retryAccount(account);
  let observedPreparation = false, lastPreparation = '';
  const work = await wait(async () => {
    const windows = await pages();
    const editor = windows.find(p => p.url.includes('workbench.html'));
    if (editor) return editor;
    if (agentMode && windows.some(p => p.id === account.id)) {
      // Report only progress states and coarse download percentages. Never log
      // account text, local paths, provider output or credentials.
      const status = await evaluate(account, `(() => {
        const phase = document.body.dataset.phase;
        if (!['preparing', 'prepareFailed'].includes(phase)) return false;
        const tasks = Array.from(document.querySelectorAll('#tasks li'), item => {
          const state = item.dataset.state;
          const percent = parseInt(item.querySelector('.bar i')?.style.width, 10);
          return ['done', 'run', 'wait', 'failed'].includes(state)
            ? state + (Number.isFinite(percent) ? ':' + Math.floor(percent / 10) * 10 : '') : '?';
        });
        return {phase, tasks};
      })()`);
      if (status && JSON.stringify(status) !== lastPreparation) {
        lastPreparation = JSON.stringify(status);
        console.log('Before workbench: ' + lastPreparation);
      }
      // wait() retries transient evaluation errors. A failure presented by the
      // application is terminal and must reach the assertion immediately.
      if (status?.phase === 'prepareFailed') return {preparationFailed:true};
      if (status?.phase === 'preparing') observedPreparation = true;
    }
  }, 'entitled editor after renewal and extension preparation', agentMode ? 2000 : 160);
  assert(!work.preparationFailed, 'Native provider preparation failed: ' + lastPreparation);
  await wait(() => debuggerCommand(work, 'Runtime.evaluate', {awaitPromise:true, returnByValue:true, expression:`(async () => {
    const label = document.querySelector('.part.titlebar .editorlm-wordmark');
    if (label?.textContent !== 'EditorLM' || !label.getBoundingClientRect().width) return false;
    const icon = label.parentElement.querySelector('.window-appicon') || label;
    const url = getComputedStyle(icon).backgroundImage.match(/^url\\("(.*editorlm\\.png)"\\)$/)?.[1];
    if (!url) return false;
    const image = new Image(); image.src = url; await image.decode();
    return image.naturalWidth === 150;
  })()`}), 'visible EditorLM title bar name and logo');
  await wait(() => evaluate(work, `(() => {
    const watermark = document.querySelector('.editor-group-watermark .letterpress');
    const label = document.querySelector('.part.titlebar .editorlm-wordmark');
    const icon = label.parentElement.querySelector('.window-appicon') || label;
    if (!watermark || getComputedStyle(watermark).backgroundImage !== getComputedStyle(icon).backgroundImage) return false;
    const wordmark = getComputedStyle(watermark, '::after');
    if (wordmark.content !== '"EditorLM"' || parseFloat(wordmark.fontSize) < 18) return false;
    // The document and lease fixture starts with notes.txt open, which hides the watermark.
    const height = watermark.getBoundingClientRect().height;
    return !height || height > parseFloat(getComputedStyle(watermark, '::before').height);
  })()`), 'empty editor uses the EditorLM logo and responsive wordmark');
  if (agentMode) assert(observedPreparation, 'Expected standalone preparation screen before editor');
  if (agentMode) {
    let lastProgress = '', lastChange = Date.now();
    const result = await wait(async () => {
      let progress = '';
      try { progress = readFileSync(path.join(probe, 'progress.txt'), 'utf8'); } catch { /* Host starting. */ }
      const messages = [];
      for (const page of (await pages()).filter(p => p.url.includes('workbench.html'))) {
        messages.push(await evaluate(page, 'Array.from(document.querySelectorAll(".notification-list-item-message, .monaco-dialog-box, .notifications-toasts")).map(el => el.innerText.slice(0,400)).join(" | ")'));
      }
      let bytes = 0;
      for (const dirname of readdirSync(os.tmpdir()).filter(name => name.startsWith('editorlm-extension-'))) {
        try {
          for (const file of readdirSync(path.join(os.tmpdir(),dirname))) bytes += statSync(path.join(os.tmpdir(),dirname,file)).size;
        } catch { /* Temporary files are removed after installation. */ }
      }
      let found = [];
      try {
        const registry = JSON.parse(readFileSync(path.join(os.homedir(), '.editorlm-desktop', 'extensions', 'extensions.json'), 'utf8'));
        found = registry.filter(entry => ['openai.chatgpt','anthropic.claude-code'].includes(entry.identifier?.id)).map(entry => entry.identifier.id + '=' + entry.version);
      } catch { /* Registry has not been created yet. */ }
      const update = found.join(' ') + ' ' + progress + ' ' + Math.floor(bytes / 1048576) + ' MB ' + messages.join(' ');
      if (update !== lastProgress) { console.log('Agent setup: ' + update); lastProgress = update; lastChange = Date.now(); }
      if (messages.some(message => message.includes('אפשר להמשיך עם סוכן')) || Date.now() - lastChange > 90000) return {stalled:true, progress:update};
      return JSON.parse(readFileSync(path.join(probe, 'result.json'), 'utf8'));
    }, 'automatic preparation of all three providers', 1200);
    const catalog = JSON.parse(readFileSync('desktop/access/agents.json', 'utf8'));
    const copilot = readFileSync('desktop/bundled_copilot.py','utf8').match(/^VERSION = "([\d.]+)"/m)?.[1];
    assert.ok(copilot);
    assert.deepEqual(result, {...Object.fromEntries(catalog.map(row => [row.id, row.version])), 'github.copilot-chat':copilot});
    console.log('Provider activation after probe startup in ms:', readFileSync(path.join(probe, 'activation.json'), 'utf8'));
    await wait(() => evaluate(work, `Array.from(document.querySelectorAll('.composite-bar [role="tab"]')).some(tab => /^Copilot(?:$|\\s|\\()/i.test((tab.getAttribute('aria-label') || tab.textContent).trim()))`), 'native Copilot tab');
    const initialControl = await wait(() => codexControl(work), 'usable Codex sign-in button on the fresh installation');
    assert.equal(initialControl.kind,'login','First launch must show a usable Codex sign-in button');
    const setupDialog = 'document.querySelector(".chat-setup-dialog")';
    assert.equal(await evaluate(work, `Boolean(${setupDialog})`), false, 'preparing tabs must not ask for a Copilot account');
    const tab = await evaluate(work, `(() => {
      const target = Array.from(document.querySelectorAll('.composite-bar [role="tab"]')).find(el =>
        /^Copilot\\b/i.test((el.getAttribute('aria-label') || el.textContent).trim()));
      const r = target.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    for (const type of ['mousePressed', 'mouseReleased'])
      await debuggerCommand(work, 'Input.dispatchMouseEvent', {type, button:'left', clickCount:1, ...tab});
    await wait(() => evaluate(work, `(() => {
      const el = Array.from(document.querySelectorAll('.interactive-input-part .native-edit-context, .interactive-input-part textarea.inputarea'))
        .find(node => node.getBoundingClientRect().height > 0);
      if (!el) return false;
      el.focus(); return el === document.activeElement;
    })()`), 'Copilot composer');
    const draft = 'EditorLM sign-in test';
    await debuggerCommand(work, 'Input.insertText', {text:draft});
    const draftVisible = `Array.from(document.querySelectorAll('.interactive-input-part')).some(el =>
      el.innerText.replaceAll(String.fromCharCode(160),' ').includes(${JSON.stringify(draft)}))`;
    await wait(() => evaluate(work, draftVisible), 'Copilot draft visible before sending');
    for (const type of ['keyDown','keyUp'])
      await debuggerCommand(work, 'Input.dispatchKeyEvent', {type, key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
    await wait(() => evaluate(work, `/Continue with GitHub/i.test(${setupDialog}?.textContent || '')`), 'Copilot sign-in on first send');
    for (const type of ['keyDown','keyUp'])
      await debuggerCommand(work, 'Input.dispatchKeyEvent', {type, key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
    await wait(() => evaluate(work, `!${setupDialog} && ${draftVisible}`), 'cancel preserves unsent Copilot draft');
    console.log(JSON.stringify({platform:process.platform, installedAndActivated:result, codexSignInRendered:true, copilotSignInOnSend:true}));
    await verifyUpdateWindow();
    const pid=await finishWindow();
    const first=sample('agent-probe/activation.json');
    assert.equal(first.selected, mac ? 'anthropic.claude-code' : 'openai.chatgpt');
    assert.deepEqual(first.pendingAtLaunch, [mac ? 'openai.chatgpt' : 'anthropic.claude-code', 'openai.codex-audio']);
    for(const file of ['result.json','activation.json']) renameSync(path.join(probe,file),path.join(probe,'first-'+file));
    const leases=issuedDeadlines.length;
    const openedAt=Date.now();
    launch();
    const repeated=await wait(()=>sample('agent-probe/result.json'),'second launch with the same installed providers',240);
    assert.notEqual(sample('workbench-pid'),pid);
    assert.ok(issuedDeadlines.length>leases,'reopened with a renewed desktop lease');
    assert.deepEqual(repeated,result);
    const reopened = await wait(async () => {
      const visible = (await pages()).filter(p => p.url.includes('workbench.html') && p.id && p.id !== work.id);
      return visible.length === 1 && visible[0];
    }, 'new workbench on the second launch');
    const observation = await wait(() => codexControl(reopened), 'usable Codex control on the second launch');
    const observedAt = Date.now();
    const second = sample('agent-probe/activation.json');
    const {registrationMs,activationCallMs,selected,pendingAtLaunch} = second;
    assert.equal(selected, first.selected);
    assert.deepEqual(pendingAtLaunch, [], 'second launch must reuse every installed package');
    const measurements = agentEvidence.launchMeasurements(openedAt,second,observedAt,observation);
    const timing={
      platform:process.platform,
      revision:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
      installedAndActivated:result, reopened:repeated,
      selected, firstRegistrationMs:first.registrationMs, firstActivationMs:first.activationMs, firstActivationCallMs:first.activationCallMs,
      background:first.pendingAtLaunch, activeBeforeRequest:first.activeBeforeRequest, secondBackground:pendingAtLaunch,
      ...measurements,
      secondRegistrationMs:registrationMs, secondActivationCallMs:activationCallMs
    };
    assert.equal(agentEvidence.readTimings(timing).codexControl, observation.kind);
    console.log('Native provider timings',JSON.stringify(timing));
    writeFileSync(path.join(process.env.EDITORLM_TEST_REPORT,'native-agents.json'),JSON.stringify(timing));
  } else {
    const file = path.join(project, 'notes.txt');
    await wait(() => evaluate(work, '!!document.querySelector(".monaco-editor .view-lines") && document.body.innerText.includes("notes.txt")'), 'named test document opened');
    await debuggerCommand(work, 'Page.bringToFront');
    await evaluate(work, 'window.leaseHides = 0; document.addEventListener("visibilitychange", () => { if (document.hidden) window.leaseHides++; });');
    const previousDeadline = issuedDeadlines.at(-1);
    await wait(() => issuedDeadlines.at(-1) > previousDeadline, 'background entitlement renewal');
    assert(Date.now() < previousDeadline, 'renewal completed before the existing lease expired');
    await wait(() => Date.now() > previousDeadline + 1500, 'workbench across the original deadline');
    assert.equal(await evaluate(work, 'window.leaseHides'), 0, 'workbench remained visible through renewal');
    await wait(() => evaluate(work, '(() => { const input = document.querySelector(".monaco-editor .native-edit-context, .monaco-editor textarea.inputarea"); if (!input) return false; input.focus(); return input === document.activeElement; })()'), 'editor input focus');
    const insertion = 'EditorLM retained edit ';
    await debuggerCommand(work, 'Input.insertText', {text:insertion});
    await wait(() => evaluate(work, '!!document.querySelector(".tab.dirty")'), 'dirty editor before entitlement loss');
    assert(!readFileSync(file, 'utf8').includes(insertion));
    allowed = false;
    const locked = await wait(async () => {
      const tabs = await pages();
      if (tabs.some(p => p.url.includes('workbench.html'))) return;
      const page = tabs.find(p => p.url.endsWith('/account.html'));
      if (page && await evaluate(page, denialVisible)) return page;
    }, 'account-only restart after live expiry');
    assert(readFileSync(file, 'utf8').includes(insertion), 'dirty edit persisted to the original file');
    allowed = true;
    await retryAccount(locked);
    const reopened = await wait(async () => (await pages()).find(p => p.url.includes('workbench.html')), 'same installation reopens after renewal');
    await wait(() => evaluate(reopened, 'document.body.innerText.includes("notes.txt")'), 'test editor restored after renewal');
    const existingPages = new Set((await pages()).map(page => page.id));
    await openAuxiliaryPalette(reopened);
    await debuggerCommand(reopened, 'Input.insertText', {text:'>Copy Editor into New Window'});
    await wait(() => evaluate(reopened, 'document.querySelector(".quick-input-widget input")?.value.includes("Copy Editor into New Window")'), 'native copy-editor query');
    await wait(() => evaluate(reopened, '[...document.querySelectorAll(".quick-input-widget .monaco-list-row")].some(row => row.textContent?.includes("Copy Editor into New Window"))'), 'native copy-editor command');
    for (const type of ['keyDown', 'keyUp'])
      await debuggerCommand(reopened, 'Input.dispatchKeyEvent', {type, key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
    const auxiliary = await wait(async () => (await pages()).find(page => !existingPages.has(page.id)), 'auxiliary editor window');
    await wait(() => evaluate(auxiliary, 'document.querySelector(".editorlm-wordmark")?.textContent === "EditorLM" && document.body.innerText.includes("notes.txt")'), 'branded auxiliary editor content');
    console.log(JSON.stringify({ platform: process.platform, entitlement: 'denied then active', nativeCallback: true, savedOnExpiry: true, workbench: true, browserVisited: returned }));
    await verifyUpdateWindow();
  }
  await finishWindow();
  workbenchClosed = true;
} finally {
  // On a failed assertion the original launcher may already have exited at
  // lease renewal. Tell the replacement workbench to release its log pipes.
  if (!workbenchClosed) {
    try { await finishWindow(); }
    catch (error) { if (error.code !== 'ENOENT') console.warn('Workbench cleanup:', error.message); }
  }
  if (editor) editor.kill();
  service.closeAllConnections(); service.close();
  finishBrowser();
}
