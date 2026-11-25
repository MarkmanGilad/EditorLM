'use strict';
const { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, shell } = require('electron');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { leaseExpiry } = require('./lease.cjs');
const config = require('./deployment.json');
const { startBroker } = require('./session-broker.cjs');
const callback = 'editorlm://account/sign-in';
const callbackPattern = /^editorlm:\/\/account\/sign-in\?state=([a-f0-9]{64})&code=([A-Za-z0-9_-]{43})$/;

class HttpError extends Error {
  constructor(status) { super('Account service request failed'); this.status = status; }
}

async function post(route, body, token) {
  const response = await fetch(config.origin + route, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

async function unlock() {
  const file = path.join(app.getPath('userData'), 'desktop-account.bin');
  let session, challenge, screen, pending, timer, admitted = false, closing = false;
  let message = 'כדי לפתוח את העורך יש להיכנס לחשבון EditorLM.';
  let admit;
  const ready = new Promise(resolve => { admit = resolve; });
  const expiry = () => leaseExpiry(session?.lease, config.publicKey, session?.userId);
  function persist() {
    if (!session) { fs.rmSync(file, { force: true }); return; }
    const tmp = file + '.' + process.pid + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, safeStorage.encryptString(JSON.stringify(session)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  try { session = JSON.parse(safeStorage.decryptString(fs.readFileSync(file))); } catch { /* Initial sign-in. */ }

  function status(value) {
    message = value;
    if (screen && !screen.isDestroyed()) screen.webContents.send('editorlm:account-status', value);
  }
  function show() {
    if (screen && !screen.isDestroyed()) { screen.show(); return; }
    screen = new BrowserWindow({ title: 'EditorLM', width: 590, height: 310, autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    screen.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    screen.webContents.on('will-navigate', event => event.preventDefault());
    screen.webContents.once('did-finish-load', () => status(message));
    screen.on('closed', () => { screen = undefined; if (!admitted && !closing) app.quit(); });
    screen.loadFile(path.join(__dirname, 'account.html')).catch(() => app.quit());
  }
  function conceal() {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win !== screen && !win.isDestroyed()) win.hide();
    }
  }
  let beforeSuspend = [];
  function suspend() {
    if (!admitted || closing) return;
    beforeSuspend = BrowserWindow.getAllWindows().filter(win => win.isVisible());
    conceal();
  }
  function relock() {
    if (closing) return;
    closing = true;
    clearTimeout(timer);
    // Code - OSS owns dirty working copies and its ordinary save/close veto.
    // Reopen through this same bootstrap after a successful graceful shutdown.
    dialog.showMessageBox({ type: 'info', buttons: ['שמירה ונעילה'], title: 'EditorLM',
      message: 'תוקף המנוי הסתיים. העורך ישמור את העבודה או יבקש לבחור היכן לשמור אותה.' }).then(() => {
      app.once('will-quit', () => app.relaunch({ args: [] }));
      app.quit();
    });
  }
  const onUrl = (event, url) => { if (url.startsWith(callback + '?')) { event.preventDefault(); receive(url); } };
  const onInstance = (_event, argv) => {
    const url = argv.find(arg => arg.startsWith(callback + '?'));
    if (url) receive(url); else screen?.show();
  };
  async function check(forceRefresh = false) {
    clearTimeout(timer);
    try {
      if (session && (forceRefresh || Date.now() >= session.tokenEnd - 30000)) {
        const next = await post('/api/desktop/refresh', { user_id: session.userId, refresh_token: session.refreshToken });
        if (!next.access_token || !next.refresh_token || !(next.expires_in > 0)) throw Error('Invalid session');
        Object.assign(session, { accessToken: next.access_token, refreshToken: next.refresh_token, tokenEnd: Date.now() + next.expires_in * 1000 });
        persist();
      }
      if (session) {
        const lease = await post('/api/desktop/entitlement', {}, session.accessToken);
        if (!leaseExpiry(lease, config.publicKey, session.userId)) throw new HttpError(403);
        session.lease = lease; persist();
      }
    } catch (err) {
      if ([401, 403].includes(err.status)) {
        if (session) delete session.lease;
        if (err.status === 401) session = undefined;
        persist();
        status(err.status === 403 ? 'אין מנוי פעיל. אפשר לחדש באתר החשבון ולבדוק שוב.' : 'יש להיכנס מחדש לחשבון.');
      } else {
        status('שירות החשבון אינו זמין כרגע. בדוק את החיבור ונסה שוב.');
      }
    }
    const until = expiry();
    if (!until) {
      if (admitted) { conceal(); relock(); } else show();
      return;
    }
    if (!admitted) {
      await startBroker(path.dirname(file), async action => {
        if (closing) return undefined;
        if (action === '/sign-out') {
          session = undefined; persist(); conceal(); relock();
          return { signedOut: true };
        }
        if (action === '/refresh' || !expiry() || session.tokenEnd <= Date.now() + 30000) {
          await run(() => check(action === '/refresh'));
        }
        if (!expiry() || closing || session.tokenEnd <= Date.now()) return undefined;
        return { accessToken: session.accessToken, userId: session.userId, expiresAt: session.tokenEnd };
      });
      admitted = true;
      const privateRoot = app.getPath('userData');
      const runtime = path.join(app.getAppPath(), 'editorlm-runtime');
      process.env.EDITORLM_DESKTOP_RUNTIME = runtime;
      const bin = process.platform === 'win32' ? 'python' : 'python/bin';
      process.env.EDITORLM_DESKTOP_PYTHON = path.join(runtime, bin, process.platform === 'win32' ? 'python.exe' : 'python3');
      const officeBin = process.platform === 'win32' ? 'office/program' : 'office/LibreOffice.app/Contents/MacOS';
      process.env.PATH = [bin, 'node', 'pandoc', officeBin].map(part => path.join(runtime, part)).concat(process.env.PATH || '').join(path.delimiter);
      process.env.CODEX_HOME = path.join(privateRoot, 'agents', 'codex');
      process.env.CLAUDE_CONFIG_DIR = path.join(privateRoot, 'agents', 'claude');
      if (screen) app.once('window-all-closed', () => {});
      app.removeListener('open-url', onUrl);
      app.removeListener('second-instance', onInstance);
      app.releaseSingleInstanceLock();
      if (screen) screen.destroy();
      admit();
    }
    for (const win of beforeSuspend) if (!win.isDestroyed()) win.show();
    beforeSuspend = [];
    timer = setTimeout(() => { if (!expiry()) conceal(); run(check); }, Math.min(5 * 60000, Math.max(1, until - Date.now())));
  }
  function run(action) {
    if (pending) return pending;
    pending = Promise.resolve().then(action).catch(() => status('הפעולה נכשלה. אפשר לנסות שוב.')).finally(() => { pending = undefined; });
    return pending;
  }
  async function start() {
    if (!safeStorage.isEncryptionAvailable()) { status('אחסון החשבון המאובטח של מערכת ההפעלה אינו זמין.'); return; }
    const state = randomBytes(32).toString('hex'), verifier = randomBytes(48).toString('base64url');
    const result = await post('/api/desktop/start', { state, challenge: createHash('sha256').update(verifier).digest('base64url'),
      callback_uri: callback, locale: 'he' });
    const url = new URL(result.url);
    if (url.origin !== config.origin || url.pathname !== '/auth/connect' || url.searchParams.get('state') !== state) throw Error('Wrong login return');
    challenge = { state, verifier, deadline: Date.now() + 900000 };
    status('ממתין להשלמת הכניסה בדפדפן…');
    await shell.openExternal(url.href);
  }
  function receive(value) {
    const proof = callbackPattern.exec(value);
    if (!proof || !challenge || challenge.state !== proof[1] || Date.now() >= challenge.deadline) return;
    const { state, verifier } = challenge;
    challenge = undefined;
    const finish = async () => {
      status('בודק מנוי…');
      const user = await post('/api/desktop/redeem', { state, verifier, code: proof[2] });
      if (!user.userId || !user.accessToken || !user.refreshToken || !(user.expiresIn > 0)) throw Error('Invalid session');
      session = { userId: user.userId, accessToken: user.accessToken, refreshToken: user.refreshToken, tokenEnd: Date.now() + user.expiresIn * 1000 };
      persist(); await check();
    };
    Promise.resolve(pending).then(() => run(finish));
  }
  // On Windows the OS starts another copy to deliver a callback.
  if (!app.requestSingleInstanceLock()) { app.quit(); return new Promise(() => {}); }
  if (process.platform === 'darwin') app.setAsDefaultProtocolClient('editorlm');
  app.on('open-url', onUrl);
  app.on('second-instance', onInstance);
  if (process.argv.some(arg => arg.startsWith(callback + '?'))) { app.quit(); return new Promise(() => {}); }
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', () => { suspend(); run(check); });
  ipcMain.on('editorlm:account-action', (event, action) => {
    if (!screen || event.senderFrame !== screen.webContents.mainFrame) return;
    if (action === 'login') run(start);
    if (action === 'retry') run(check);
    if (action === 'account') run(() => shell.openExternal(config.origin + '/account'));
  });
  await run(check);
  return ready;
}
module.exports = { unlock };
