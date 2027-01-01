'use strict';
const { app, BrowserWindow, dialog, ipcMain, powerMonitor, safeStorage, shell } = require('electron');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { leaseExpiry, renewalDelay } = require('./lease.cjs');
const config = require('./deployment.json');
const updates = require('./updates.cjs');
const {showUpdateProgress, downloadProgress, revealDownload} = require('./update-progress.cjs');
const {checkForUpdate, waitForUpdateStep} = require('./manual-update.cjs');
const {updateStatus} = require('./update-status.cjs');
const {prepareAgents, settleLaunchChecks, bundledCopilotVersion, preparationMessage, planAgents, backgroundAgents} = require('./prepare-agents.cjs');
const {selectedAgents, wantsPackage, agentAdditions, agentAction, startupAction, startupPreferences} = require('./agent-selection.cjs');
const {openWindowsUpdate} = require('./windows-update.cjs');
const macUpdate = require('./macos-update.cjs');
const {clearIncompleteGitConfig} = require('./inherited-git-config.cjs');
const {refreshBuiltinCache, incompleteBuiltinCache} = require('./builtin-cache.cjs');

const editorOpeningTask = 'פתיחת העורך וחלון השיחה';
const openingEditorMessage = 'מכינים את הפרויקט. העורך ייפתח כשחלון השיחה יהיה מוכן.';
/** Percent from network response bytes or completed archive entries only. */
function preparationStep(product, step, bytes, total) {
  const mb = size => Math.max(1, Math.round(size / 1048576));
  // Isolate the Latin product name and mark the percent so the Hebrew line keeps its order.
  const name = '\u2068' + product + '\u2069';
  if (step === 'downloading') {
    if (total) return `מוריד את ${name} · ${Math.min(99, Math.floor((bytes || 0) * 100 / total))}%\u200f (${mb(bytes || 0)} מתוך ${mb(total)} MB)`;
    return `מוריד את ${name}` + (bytes ? ` · ${mb(bytes)} MB` : '');
  }
  if (step === 'retrying') return `הורדת ${name} נקטעה. מנסים שוב אוטומטית.`;
  if (step === 'verifying') return `בודקים את קובצי ההתקנה של ${name}`;
  if (step === 'extracting') return `חילוץ ${name} · ${bytes.toLocaleString('he-IL')} קבצים`;
  if (step === 'installing') return `מתקין את ${name}`;
  if (step === 'connecting') return `מתחבר לחנות ההרחבות כדי להוריד את ${name}`;
  return `הסוכן ${name} מוכן`;
}

// This groups only the progress shown for a foreground dependency. The
// launcher still decides which packages to install and which can run later.
function preparationProgress(selected, setTask, status) {
  const groupCodex = selected?.includes('openai.chatgpt');
  let codexReady = false, audioPending;
  function report(name, step, bytes, total) {
    if (groupCodex && name === 'Codex Audio') {
      // On macOS a required dependency can be discovered only after Codex installs.
      if (step === 'required') audioPending = true;
      if (step === 'ready' && audioPending) {
        audioPending = false;
        if (codexReady) report('Codex', 'ready');
      }
      return;
    }
    if (groupCodex && name === 'Codex' && step === 'ready') {
      codexReady = true;
      // planAgents may report an existing provider before checking its dependencies.
      if (audioPending === undefined) return;
      if (audioPending) {
        setTask(name, 'run', 'רכיב הקול');
        status('מכינים את רכיב הקול של \u2068Codex\u2069.', 'preparing');
        return;
      }
    }
    const mb = size => Math.max(1, Math.round(size / 1048576));
    if (step === 'ready') setTask(name, 'done', 'מותקן');
    else if (step === 'extracting') setTask(name, 'run', total + '%', total);
    else if (step === 'verifying') setTask(name, 'run', 'בודק');
    else if (step === 'downloading') setTask(name, 'run', total ? `${mb(bytes || 0)} / ${mb(total)} MB` : bytes ? `${mb(bytes)} MB` : 'מוריד', total ? Math.floor((bytes || 0) * 100 / total) : undefined);
    else if (step === 'retrying') setTask(name, 'run', 'מנסה שוב');
    else setTask(name, 'run', step === 'installing' ? 'מתקין' : 'מתחבר');
    status(preparationStep(name, step, bytes, total), 'preparing');
  }
  return {report, planned(foreground) {
    audioPending = foreground.includes('openai.codex-audio');
    if (codexReady) report('Codex', 'ready');
  }};
}
// Keep the existing preparation screen useful while a signed component
// downloads and installs, before the list of selected assistants is known.
function componentStep({phase,bytes,total,done}) {
  if (phase === 'downloading' && total)
    return 'מורידים עדכון ליישום · ' + Math.min(99,Math.floor(100*bytes/total)) + '%\u200f';
  if (phase === 'retrying') return 'ההורדה נקטעה. מנסים שוב אוטומטית.';
  if (phase === 'verifying') return 'בודקים את קובצי העדכון.';
  if (phase === 'verified') return 'מכינים את קובצי העדכון.';
  if (phase === 'applying' && total)
    return 'מתקינים את העדכון · ' + done.toLocaleString('he-IL') + ' מתוך ' + total.toLocaleString('he-IL') + ' קבצים';
  return 'מכינים את עדכון היישום.';
}

const diagnostics = require('./diagnostics.cjs');
const { startBroker } = require('./session-broker.cjs');
const { saveBeforeLock, restartForComponents } = require('./save-before-lock.cjs');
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
  clearIncompleteGitConfig();
  // Only an interactive first installation asks us to open the sign-in page.
  // This hint grants no account, OCR, browser or workspace authorization.
  const startFromSetup = process.platform === 'win32' && process.env.EDITORLM_SETUP_SIGN_IN === '1';
  delete process.env.EDITORLM_SETUP_SIGN_IN;
  const choices = ['openai.chatgpt','anthropic.claude-code','github.copilot-chat'];
  let firstAgent = startFromSetup && choices.includes(process.env.EDITORLM_SETUP_FIRST_AGENT)
    ? process.env.EDITORLM_SETUP_FIRST_AGENT : undefined;
  const setupSelection = startFromSetup && selectedAgents(process.env.EDITORLM_SETUP_AGENTS);
  delete process.env.EDITORLM_SETUP_AGENTS;
  delete process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  delete process.env.EDITORLM_DESKTOP_AGENT_PREFERENCES;
  delete process.env.EDITORLM_DESKTOP_COPILOT_VERSION;
  delete process.env.EDITORLM_SETUP_FIRST_AGENT;
  delete process.env.EDITORLM_DESKTOP_FIRST_AGENT;
  delete process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS;
  delete process.env.EDITORLM_DESKTOP_RESUME_AGENT;
  delete process.env.EDITORLM_DESKTOP_WAIT_CHAT;
  const agentsStop = new AbortController();
  let background, additions, preferences;
  // A cancelled save can veto will-quit. Only cancel the writer on real exit.
  app.once('quit', () => agentsStop.abort());
  // Inno sets this only for a confirmed in-app update. It affects window
  // presentation once, never the account, trust or starter-project checks.
  const returnedFromUpdate = process.platform === 'win32' && process.env.EDITORLM_SETUP_UPDATED === '1';
  delete process.env.EDITORLM_SETUP_UPDATED;
  const setupLaunch = process.env.EDITORLM_SETUP_LAUNCH_MS;
  delete process.env.EDITORLM_SETUP_LAUNCH_MS;
  if (process.platform === 'win32') {
    // The bundled VS Code extension runs its own unpackaged Codex executable.
    // Launching the editor from the Codex desktop app can pass that app's MSIX
    // identity hints to all descendants. Leave sandbox policy to the provider.
    delete process.env.CODEX_WINDOWS_REGISTERED_CORE;
    delete process.env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY;
  }
  const file = path.join(app.getPath('userData'), 'desktop-account.bin');
  let session, challenge, screen, pending, timer, admitted = false, closing = false;
  const platform = process.platform === 'win32' ? 'windows' : 'macos';
  const baseFile = path.join(__dirname, 'product-version.json');
  const base = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, 'utf8')).version : undefined;
  // The signed Desktop builds share the account form. A profile without
  // agentSelection predates the checkboxes, so its firstAgent is only a preference.
  const selective = Boolean(base);
  // Development probes have no product version or starter workspace.
  const windowsStartup = platform === 'windows' && selective;
  const macStartup = process.platform === 'darwin' && process.arch === 'arm64' && selective;
  const startup = windowsStartup ? require('./startup-timing.cjs').startupTiming(
    ms => updates.atomicJson(path.join(app.getPath('userData'), 'startup-timing.json'), ms), undefined, setupLaunch) : undefined;
  let chosen = selective ? (setupSelection || [choices[0]]) : undefined;
  let leaseTimer, saving = false, quitting = false, admittedUser;
  const hidden = new Set();
  let preparingWorkspace = false, reviewingTrust = false, workspacePresented = false, preparationTimer;
  // Electron can paint the native frame before the first "show"
  // callback. Only the editor constructor consults this main-process hook.
  // Sign-in, progress and trust windows keep their normal visibility.
  if (windowsStartup || macStartup) app.editorlmHoldStartupEditor = win => {
    if (!preparingWorkspace || reviewingTrust || closing) return false;
    if (macStartup && (process.env.EDITORLM_DESKTOP_WAIT_CHAT !== '1' ||
        process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE || workspacePresented)) return false;
    if (win) hidden.add(win);
    return true;
  };
  let lastPreparingEditorClosed = false;
  let startupExtension, slowTimer;
  function startPreparationTimer() {
    clearTimeout(slowTimer);
    clearTimeout(preparationTimer);
    preparationTimer = setTimeout(() => {
      if (preparingWorkspace && !reviewingTrust && !closing && phase === 'preparing') {
        startup?.mark('delayed');
        status('ההכנה עדיין לא הסתיימה. אפשר להמשיך להמתין. אם אין התקדמות, הכפתור יפתח מחדש את EditorLM וינסה שוב.', 'workspaceFailed');
      }
    }, 120000);
    if (!startup || !startupExtension) return;
    const attempt = preparationTimer;
    const waiting = () => attempt === preparationTimer && preparingWorkspace &&
      !reviewingTrust && !closing && phase === 'preparing';
    slowTimer = setTimeout(async () => {
      if (!waiting()) return;
      startup.mark('delayed');
      if (workbenchReady) return;
      const broken = await incompleteBuiltinCache(app.getPath('userData'), startupExtension);
      if (broken && waiting() && !workbenchReady) {
        startup.mark('incompleteCatalog');
        status('העורך לא זיהה את כל הרכיבים הדרושים. אפשר לפתוח אותו מחדש כדי לנסות שוב.', 'workspaceFailed');
      }
    }, 15000);
  }
  let componentState, proposing = false, checkingUpdate = false, accountOnline = false, workbenchReady = false;
  const events = [];
  function record(code) {
    if (events.at(-1)?.code === code) return;
    events.push({code, time: Math.floor(Date.now() / 1000)});
    if (events.length > 12) events.shift();
  }
  const recordAgentFailure = reason => record(diagnostics.agentFailureCode(reason));
  record('startup');
  const showDiagnostics = diagnostics.diagnosticAction({
    dialog,
    collectReport: () => diagnostics.collect({base, componentVersion:componentState?.version, appRoot:app.getAppPath(),
      extensionsRoot:path.join(app.getPath('home'), '.editorlm-desktop', 'extensions'), accessState:admitted && !closing ? 'open':'locked', events}),
    send: report => post('/api/desktop/diagnostics', report)
  });
  let stagedComponentHash;
  let notifiedVersion;
  function componentOffer() {
    const envelope = session?.lease?.components?.[platform];
    if (!envelope) return;
    const keys = JSON.parse(fs.readFileSync(path.join(__dirname,'component-trust.json'),'utf8')).keys;
    const manifest = updates.validateEnvelope(envelope, keys, platform);
    if (manifest.sha256 !== componentState?.rejected && updates.compare(base, manifest.minBase) >= 0 &&
        updates.compare(manifest.version, componentState?.version || base) > 0) return manifest;
  }
  function currentUpdateStatus(busy = false) {
    const release = session?.lease?.releases?.[platform];
    const status = updateStatus({base, release, platform, busy});
    if (componentState?.version && updates.compare(componentState.version, base) > 0) {
      status.baseVersion = base;
      status.currentVersion = componentState.version;
    }
    const component = componentOffer();
    if (component && (!status.availableVersion || updates.compare(component.version, status.availableVersion) > 0))
      return {...status, availableVersion:component.version, componentUpdate:true, componentReady:stagedComponentHash === component.sha256,
        ...(stagedComponentHash === component.sha256 && {componentRestart:true})};
    if (!status.availableVersion) return status;
    const file = platform === 'macos' ? path.join(macUpdate.updateDirectory(app.getPath('userData')), release.file)
      : path.join(app.getPath('downloads'), 'EditorLM Updates', release.file);
    try {
      const saved = fs.lstatSync(file);
      if (saved.isFile() && saved.size === release.bytes)
        return {...status, installerReady:true};
    } catch { /* No saved installer. */ }
    return status;
  }
  async function restartComponent(manifest, progress) {
    if (checkingUpdate || proposing) return 'offerChanged';
    checkingUpdate = true;
    try {
      const current = () => {
        if (closing || preparingWorkspace || !workbenchReady || admittedUser !== session?.userId ||
            !(expiry() > Date.now()) || stagedComponentHash !== manifest.sha256) return false;
        const status = currentUpdateStatus();
        return status.componentReady && status.availableVersion === manifest.version;
      };
      return await restartForComponents({
        ipcMain, signal:progress.signal, current, folder:componentState?.folder,
        editors:() => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed() &&
          !win.webContents.isDestroyed() && /\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL())),
        verify:async () => {
          const file = path.join(updates.componentRoot(app.getPath('userData'),base),manifest.sha256+'.gz');
          const valid = await updates.verifiedDownload(file, {...manifest, signal:progress.signal}).catch(() => false);
          if (!valid && !progress.signal.aborted) stagedComponentHash = undefined;
          return valid;
        }
      });
    } finally { checkingUpdate = false; }
  }
  async function offerBase({download = false, progress:openedProgress} = {}) {
    if (!download || preparingWorkspace || !workbenchReady || proposing || closing || !base) { openedProgress?.close(); return; }
    const release = session?.lease?.releases?.[platform];
    if (!updateStatus({base, release, platform}).availableVersion) { openedProgress?.close(); return; }
    const filename = 'EditorLM-Setup-' + release.version + (platform === 'windows' ? '.exe' : '.pkg');
    if (release.file !== filename || release.path !== '/download?platform=' + platform || !/^[a-f0-9]{64}$/.test(release.sha256)
      || !Number.isSafeInteger(release.bytes) || release.bytes <= 0 || release.bytes > 4 * 1024 ** 3) {
      openedProgress?.close(); return;
    }
    const file = platform === 'macos' ? path.join(macUpdate.updateDirectory(app.getPath('userData')), filename)
      : path.join(app.getPath('downloads'), 'EditorLM Updates', filename);
    proposing = true;
    let verified = false, openingWindows = false, progress=openedProgress;
    // A result must not keep the lock while an OS prompt is in front of it.
    // Only the main process knows the name of the verified file.
    function finish(phase) {
      progress.finish(phase, verified ? () => shell.showItemInFolder(file) : undefined);
      progress = undefined;
    }
    try {
      if (!progress) progress = showUpdateProgress({version:release.version, bytes:release.bytes, unsigned:platform === 'windows' && release.signatureStatus === 'unsigned'});
      const wait = operation => waitForUpdateStep(progress.signal, operation);
      await wait(progress.ready);
      progress.signal.throwIfAborted();
      progress.update({phase:'connecting',version:release.version,total:release.bytes,unsigned:platform === 'windows' && release.signatureStatus === 'unsigned'});
      await wait(updates.prepareInstaller(file, {origin:config.origin, access:session.accessToken, route:release.path,
        blobPath:release.version + '/' + platform + '/' + filename, bytes:release.bytes, sha256:release.sha256,
        signal:progress.signal, report:progress.update}));
      verified = true;
      progress.signal.throwIfAborted();
      const windows = platform === 'windows';
      if (!progress.window?.isMinimized?.()) {
        progress.window?.show?.();
        progress.window?.focus?.();
      }
      progress.window?.flashFrame?.(true);
      const confirmed = await wait(dialog.showMessageBox(progress.window, { type:'question',
        buttons:['שמירה, יציאה והתקנה','מאוחר יותר','הצגה בתיקייה'], cancelId:1,
        message:'מתקין העדכון מוכן. להתקין עכשיו?', detail:windows
          ? 'העבודה תישמר. ייתכן שתופיע בקשת אישור של Windows. העורך ייסגר רק לאחר פתיחת המתקין. בסיום ההתקנה הוא ייפתח מחדש.'
          : 'העבודה תישמר בכל החלונות. העורך ייסגר, העדכון יותקן בחשבון המשתמש שלך והעורך ייפתח מחדש אוטומטית. אם השמירה לא תושלם, העורך יישאר פתוח.' }));
      if (!progress.window?.isDestroyed?.()) progress.window?.flashFrame?.(false);
      if (confirmed.response === 2) shell.showItemInFolder(file);
      if (confirmed.response === 0) {
        progress.signal.throwIfAborted();
        let macJob;
        try {
          if (!windows) {
            verified = false;
            progress.update({phase:'verifying', windows:false});
            macJob = await macUpdate.prepareMacUpdate(file, release, progress.signal);
            progress.signal.throwIfAborted();
            verified = true;
          }
          progress.update({phase:'saving', windows});
          const workbenches = () => BrowserWindow.getAllWindows().filter(win =>
            /\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL()));
          const editors = workbenches();
          const saved = await wait(saveBeforeLock(ipcMain, editors, progress.signal));
          progress.signal.throwIfAborted();
          if (!saved || (!windows && (!editors.length || closing || workbenches().some(win=>!editors.includes(win))))) {
            record('update_save_incomplete');
            finish('saveIncomplete');
            return;
          }
          if (macJob) {
            const current = () => {
              const offer = session?.lease?.releases?.macos;
              return !closing && expiry() > Date.now() && offer?.version === release.version &&
                offer.sha256 === release.sha256 && offer.bytes === release.bytes;
            };
            if (!current()) { finish('offerChanged'); return; }
            if (!macJob.running()) { finish('installerFailed'); return; }
            // The workbench owns final shutdown, including its asynchronous veto.
            // Once the progress view closes it must not cancel a committed job.
            progress.close();
            progress = undefined;
            await macUpdate.quitForUpdate(app, macJob, current);
            macJob = undefined;
            return;
          }
          // A file can change while the user is answering the confirmation.
          // Do not offer the folder shortcut on a failed final digest.
          verified = false;
          progress.update({phase:'verifying', windows:true});
          // Once the user has confirmed and saved, make use of the time
          // Windows spends verifying the EXE and presenting its own prompt.
          let nextBase;
          const followUp = session?.lease?.components?.windows;
          if (followUp && !closing && admittedUser === session.userId) {
            try {
              nextBase = updates.prefetchForInstaller({base, target:release.version, platform,
                userData:app.getPath('userData'), origin:config.origin, access:session.accessToken,
                envelope:followUp, signal:progress.signal, remaining:expiry()-Date.now(),
                keys:JSON.parse(fs.readFileSync(path.join(__dirname,'component-trust.json'),'utf8')).keys});
            } catch { /* An optional component must never block the base. */ }
          }
          let started;
          try {
            started = await openWindowsUpdate(file, release.sha256, {
              signal:progress.signal, owner:progress.window?.getNativeWindowHandle?.(),
              onOpening:waitUntil => { openingWindows = verified = true; progress.update({phase:'opening',waitUntil}); },
              onWaiting:waitUntil => progress.update({phase:'waitingWindows', waitUntil})
            });
          } finally { if (nextBase) await nextBase.cancel(); }
          // A close during the hand-off must never exit a working editor.
          progress.signal.throwIfAborted();
          if (!started) {
            record('update_windows_stopped');
            finish('windowsStopped');
            return;
          }
          progress.close();
          progress = undefined;
          app.quit(); // Normal workbench shutdown can still be vetoed.
        } finally { macJob?.cancel(); }
      }
    } catch (error) {
      if (progress?.signal.aborted && progress.signal.reason?.name === 'AbortError') {
        if (openingWindows) record('update_wait_cancelled');
      } else {
        record('update_failed');
        const timedOut = openingWindows && error?.name === 'TimeoutError';
        if (timedOut) record('update_windows_timeout');
        if (progress && !progress.window?.isDestroyed?.()) {
          finish(timedOut ? 'windowsTimeout' : verified ? 'installerFailed' : 'failed');
        } else {
          void dialog.showMessageBox({type:'warning', message:'העדכון לא הושלם. אפשר לנסות שוב דרך העורך.'});
        }
      }
    } finally {
      proposing=false;
      progress?.close();
    }
  }
  let phase = 'initial', message = 'הכניסה לחשבון מתבצעת בדפדפן. לאחר אימות המנוי, העורך ייפתח במחשב הזה.';
  // Short task list for the preparation screen: bundled tools, each agent, then the project.
  let tasks;
  function setTask(name, state, detail, percent) {
    const task = tasks?.find(item => item.name === name);
    if (task) Object.assign(task, {state, detail, percent});
  }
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

  const returningUser = session?.userId;

  // Pin setup only while this process is completing an interactive install.
  // Browser sign-in, native dialogs, trust and the editor own their own order.
  const fromInstaller = startFromSetup || returnedFromUpdate || startup?.fromSetup === true;
  let showingDiagnostics = false;
  function setupOrder() {
    if (!fromInstaller || !screen || screen.isDestroyed()) return;
    const pin = !closing && !workspacePresented && !reviewingTrust && !showingDiagnostics &&
      !screen.isMinimized() && ['checking','preparing','prepareFailed','workspaceFailed','starterConsent'].includes(phase);
    if (screen.isAlwaysOnTop() !== pin) screen.setAlwaysOnTop(pin);
  }
  async function accountDiagnostics() {
    if (showingDiagnostics) return;
    showingDiagnostics = true;
    setupOrder();
    try { await showDiagnostics(); }
    finally { showingDiagnostics = false; setupOrder(); }
  }
  function status(value, nextPhase = phase) {
    phase = nextPhase;
    message = value;
    setupOrder();
    if (screen && !screen.isDestroyed()) screen.webContents.send('editorlm:account-status', value, phase, tasks, selective);
  }
  function show() {
    if (screen && !screen.isDestroyed()) {
      if (!fromInstaller || !screen.isMinimized()) screen.show();
      setupOrder();
      return;
    }
    screen = new BrowserWindow({ title: 'EditorLM', width: 626, height: 440, useContentSize: true, minWidth: 440, minHeight: 365, show: false, autoHideMenuBar: true,
      icon: path.join(__dirname, 'account-mark.png'),
      webPreferences: { partition: 'editorlm-account', preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    screen.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    screen.webContents.on('will-navigate', event => event.preventDefault());
    screen.webContents.once('did-finish-load', () => {
      startup?.mark('screen');
      status(message);
      if (closing) screen.webContents.send('editorlm:account-saving');
    });
    screen.on('close', event => {
      if (closing && !quitting) { event.preventDefault(); void saveAndRestart(); }
    });
    if (fromInstaller) {
      screen.on('minimize', setupOrder);
      screen.on('restore', setupOrder);
    }
    screen.on('closed', () => {
      screen = undefined;
      // Disposing setup with the last editor also emits window-all-closed.
      // Let the workbench own that single shutdown and flush its storage.
      if (platform === 'windows' && admitted && (reviewingTrust || lastPreparingEditorClosed)) return;
      if ((!admitted || preparingWorkspace) && !closing) app.quit();
    });
    screen.show();
    setupOrder();
    screen.loadFile(path.join(__dirname, 'account.html')).catch(() => {
      if (closing) return; // The underlying editors can still be saving.
      if (!admitted) app.quit();
    });
  }
  function conceal() {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win !== screen && !win.isDestroyed()) { if (win.isVisible()) hidden.add(win); win.hide(); }
    }
  }
  function suspend() {
    if (!admitted || closing) return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win !== screen && win.isVisible()) hidden.add(win);
    }
    conceal();
  }
  function restoreWindows() {
    if (preparingWorkspace && !closing) return;
    if (screen && admitted && !screen.isDestroyed()) {
      setupOrder();
      screen.destroy();
    }
    for (const win of hidden) if (!win.isDestroyed()) win.show();
    hidden.clear();
  }
  app.on('browser-window-created', (_event, win) => {
    win.on('show', () => {
      if ((closing || preparingWorkspace && !reviewingTrust) && win !== screen) {
        hidden.add(win); win.hide();
      }
    });
    // A visible progress screen (or a hidden one during a folder prompt)
    // must not keep a second copy running when its last editor exits.
    // Renderer-driven shutdown can emit only "closed". Remember the window
    // while the URL is readable, and act only after any save veto has cleared.
    let isEditor = false;
    if (platform === 'windows') {
      const rememberEditor = () => {
        if (!win.webContents.isDestroyed())
          isEditor = win !== screen && /\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL());
      };
      win.webContents.on('did-finish-load', rememberEditor);
      win.on('close', rememberEditor);
    }
    win.once('closed', () => {
      hidden.delete(win);
      if (!isEditor || !admitted || closing || !preparingWorkspace || !screen || screen.isDestroyed()) return;
      if (BrowserWindow.getAllWindows().some(other => other !== win && other !== screen && !other.isDestroyed())) return;
      // /ready confirms the component before /workspace-ready presents its
      // project. Closing here can leave setup waiting for a dead renderer.
      lastPreparingEditorClosed = true;
      clearTimeout(preparationTimer);
      screen.destroy();
    });
  });
  app.once('will-quit', () => { if (closing) app.relaunch(); });
  async function saveAndRestart() {
    if (!closing || saving || quitting) return;
    saving = true;
    try {
      status('אם תופיע בקשת שמירה, יש לבחור היכן לשמור את המסמך.', 'saving');
      const editors = BrowserWindow.getAllWindows().filter(win => win !== screen &&
        /\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL()));
      if (!await saveBeforeLock(ipcMain, editors)) {
        status('השמירה לא הושלמה. העריכות נשארו פתוחות. אפשר לנסות לשמור שוב או לחדש את המנוי ולחזור למסמך.', 'saveFailed');
        return;
      }
      if (!closing) return;
      quitting = true;
      app.quit(); // Let Code - OSS flush backups, stop agents and handle its normal shutdown veto.
      setTimeout(() => {
        if (BrowserWindow.getAllWindows().some(win => win !== screen)) quitting = false;
        if (closing && !quitting) { show(); status('סגירת העורך ממתינה. אפשר לנסות שוב או לחדש את המנוי.', 'saveFailed'); }
      }, 5000).unref();
    } finally { saving = false; }
  }
  function relock() {
    if (closing) return;
    additions?.pause();
    background?.pause();
    preparingWorkspace = false; reviewingTrust = false; clearTimeout(preparationTimer);
    suspend();
    closing = true;
    clearTimeout(timer); clearTimeout(leaseTimer);
    show();
    void saveAndRestart();
  }
  const onUrl = (event, url) => { if (url.startsWith(callback + '?')) { event.preventDefault(); receive(url); } };
  const evidenceUrl = value => typeof value === 'string' && /^editorlm:\/\/editorlm\.editorlm\/open-(?:pdf|media|slide)\?/.test(value);
  const waitingEvidence = [];
  const onInstance = (_event, argv) => {
    const url = argv.find(arg => arg.startsWith(callback + '?'));
    if (url) receive(url);
    else {
      const link = argv.find(evidenceUrl);
      if (link && link.length < 4096 && waitingEvidence.length < 32) waitingEvidence.push(link);
      screen?.show();
    }
  };
  async function check(forceRefresh = false) {
    if (session && !admitted) startup?.mark('checking');
    clearTimeout(timer);
    accountOnline = false;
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
        session.lease = lease; persist(); accountOnline = true;
      }
    } catch (err) {
      if ([401, 403].includes(err.status)) {
        record(err.status === 401 ? 'sign_in_required' : 'subscription_required');
        if (session) delete session.lease;
        if (err.status === 401) session = undefined;
        persist();
        status(err.status === 403 ? 'אין מנוי פעיל. אפשר לחדש באתר החשבון ולבדוק שוב.' : 'כדי לפתוח את סביבת העבודה, יש לאמת שוב את החשבון בדפדפן.', err.status === 403 ? 'subscription' : 'signIn');
      } else {
        record('account_unavailable');
        status('שירות החשבון אינו זמין כרגע. בדוק את החיבור ונסה שוב.', 'unavailable');
      }
    }
    const until = expiry();
    if (!until) {
      if (admitted) relock(); else show();
      return;
    }
    if (closing) {
      if (quitting || admittedUser !== session.userId) return;
      closing = false;
      if (workspacePresented) void background?.start();
    }
    if (!admitted) {
      if (base && ![1, 2].includes(session.starterConsentVersion)) {
        status('כדי להכין את סביבת העבודה במחשב הזה, נדרש אישור חד־פעמי.', 'starterConsent');
        show(); return;
      }
      startup?.mark('authorized');
      const privateRoot = app.getPath('userData');
      const selected = selective && session.agentSelection !== undefined ? selectedAgents(session.agentSelection) : undefined;
      if (selective && session.agentSelection !== undefined && !selected) throw Error('invalid_agent_selection');
      if (selected) process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = selected.join(',');
      const codexHome = path.join(privateRoot, 'agents', 'codex');
      const claudeHome = path.join(privateRoot, 'agents', 'claude');
      function prepareHome(id) {
        if (id === 'anthropic.claude-code') fs.mkdirSync(claudeHome, {recursive:true, mode:0o700});
        if (id !== 'openai.chatgpt') return;
        fs.mkdirSync(codexHome, {recursive:true, mode:0o700});
        if (process.platform !== 'win32') return;
        // Codex chooses native process isolation when supported and respects managed policy.
        // Only seed a new product profile. Existing sandbox and model preferences belong to the user.
        try {
          fs.writeFileSync(path.join(codexHome, 'config.toml'), '[features]\nprefer_mxc = true\n', {flag:'wx', mode:0o600});
        } catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      for (const id of selected ?? choices) prepareHome(id);
      admittedUser = session.userId;
      const bundled = path.join(app.getAppPath(), 'extensions', 'editorlm');
      let extensionPath = bundled;
      let peer = false;
      if (base) {
        const root = app.getPath('userData'), ownerFile = path.join(root, 'components-owner.json');
        // Keep later file-open processes from changing the active snapshot while its owner is running.
        let owner = false;
        try {
          const {pid} = JSON.parse(fs.readFileSync(ownerFile, 'utf8'));
          if (pid === process.pid && componentState) owner = true;
          if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) {
            try { process.kill(pid, 0); peer = true; } catch (error) { if (error.code === 'ESRCH') fs.unlinkSync(ownerFile); }
          }
        } catch {}
        try { fs.writeFileSync(ownerFile, JSON.stringify({pid:process.pid}), {flag:'wx',mode:0o600}); owner = true; } catch {}
        if (owner && !componentState) {
          startup?.own();
          process.on('exit', () => { try { if (JSON.parse(fs.readFileSync(ownerFile,'utf8')).pid === process.pid) fs.unlinkSync(ownerFile); } catch {} });
          componentState = await updates.components({base, userData:root, builtin:path.join(app.getAppPath(),'extensions'),
            origin:config.origin, access:session.accessToken, envelope:session.lease.components?.[platform],
            report: event => {
              if (event.phase === 'downloading') startup?.mark('componentDownload');
              if (event.phase === 'applying') startup?.mark('componentFiles');
              if (selective && !closing && !admitted) status(componentStep(event), 'preparing');
            },
            keys:JSON.parse(fs.readFileSync(path.join(__dirname,'component-trust.json'),'utf8')).keys, platform});
        } else if (peer) {
          componentState = await updates.components({base, userData:root, readOnly:true});
        }
        if ((owner || peer) && componentState?.folder) {
          const updated = path.join(componentState.folder, 'editorlm.editorlm');
          if (fs.existsSync(path.join(updated, 'package.json'))) extensionPath = updated;
          const separator = process.argv.indexOf('--');
          process.argv.splice(separator < 0 ? process.argv.length : separator, 0, '--builtin-extensions-dir', componentState.folder);
        }
        if (owner) {
          await refreshBuiltinCache(root, extensionPath);
          startupExtension = extensionPath;
        }
        startup?.mark('components');
      }
      if (base || (config.origin.startsWith('http://127.0.0.1:') && process.argv.some(arg => arg.startsWith('--extensionDevelopmentPath=')))) {
        const catalog = componentState?.folder && fs.existsSync(path.join(componentState.folder, '.agent-versions.json'))
          ? path.join(componentState.folder, '.agent-versions.json') : path.join(__dirname, 'agents.json');
        process.env.EDITORLM_AGENT_CATALOG = catalog;
        const wantCopilot = wantsPackage(selected,'github.copilot-chat');
        const checkCopilot = required => bundledCopilotVersion(app.getAppPath(), __dirname, componentState?.folder, required);
        delete process.env.EDITORLM_DESKTOP_COPILOT_VERSION;
        let agentNames = ['Codex', 'Claude Code'];
        try { const listed = JSON.parse(fs.readFileSync(catalog, 'utf8')); if (Array.isArray(listed) && listed.every(item => typeof item?.name === 'string')) agentNames = listed.filter(item => wantsPackage(selected, item.id)).map(item => item.name); } catch {}
        tasks = [{name:'קריאת מסמכים וזיהוי טקסט', state:'done'}, ...agentNames.map(name => ({name, state:'wait'})), ...(wantCopilot ? [{name:'Copilot', state:'wait'}] : []), {name:editorOpeningTask, state:'wait', detail:'בסיום ההכנה'}];
        status('בודקים את הרכיבים המותקנים.', 'preparing');
        show();
        try {
          // A damaged optional built-in must not block other explicit choices.
          // Only a checked copy can be offered later from Settings.
          const progress = preparationProgress(selected, setTask, status);
          const options = {appRoot:app.getAppPath(), executable:process.execPath, signal:agentsStop.signal,
            extensions:path.join(app.getPath('home'), '.editorlm-desktop', 'extensions'), userData:privateRoot, catalog, platform, selected,
            report:progress.report};
          const [copilotVersion, plan] = await settleLaunchChecks([
            checkCopilot(wantCopilot),
            planAgents(options, session.firstAgent || firstAgent || 'openai.chatgpt', selected)
          ]);
          if (copilotVersion) {
            process.env.EDITORLM_DESKTOP_COPILOT_VERSION = copilotVersion;
            if (wantCopilot) {
              setTask('Copilot', 'done', 'מותקן');
              status('בודקים את הרכיבים המותקנים.', 'preparing');
            }
          }
          startup?.mark('agentPlan');
          progress.planned(plan.foreground);
          const profile = session;
          const allowed = () => admitted && !quitting && !closing && !agentsStop.signal.aborted &&
            workspacePresented && !preparingWorkspace && profile === session && admittedUser === session?.userId && expiry() > Date.now();
          if (selective && platform === 'macos' && !peer) {
            process.env.EDITORLM_DESKTOP_AGENT_PREFERENCES = '1';
            preferences = startupPreferences(profile, allowed,
              () => additions?.busy() || background?.status().some(item => !['ready','failed'].includes(item.phase)),
              async ids => {
                // Verify only local packages. Additional downloads belong to
                // the existing approved project setup, never this preference.
                const missing = new Set();
                if (ids.includes('github.copilot-chat') && (!copilotVersion || await checkCopilot(false) !== copilotVersion))
                  missing.add('github.copilot-chat');
                const check = await planAgents({...options, report() {}}, ids[0], ids);
                for (const id of [...check.foreground, ...check.deferred])
                  missing.add(id === 'openai.codex-audio' ? 'openai.chatgpt' : id);
                return ids.filter(id => missing.has(id));
              }, persist);
          }
          if (selected && !peer) {
            additions = agentAdditions(allowed, (ids, signal, report) => {
              for (const id of ids) prepareHome(id);
              return prepareAgents({...options, ids, report, signal:AbortSignal.any([signal,agentsStop.signal])});
            }, id => {
              const prior = session.agentSelection;
              const enabled = selectedAgents(prior);
              if (!enabled || !allowed()) throw Error('agent_session_changed');
              if (enabled.includes(id)) return;
              session.agentSelection = [...enabled,id].join(',');
              try { persist(); } catch (error) { session.agentSelection = prior; throw error; }
              // New windows and extension hosts must inherit the confirmed
              // choice even if the main process stays alive.
              process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = session.agentSelection;
            }, recordAgentFailure, async () => {
              if (!copilotVersion || await checkCopilot() !== copilotVersion) throw Error('bundled_copilot_missing');
            });
          }
          for (const id of plan.deferred) {
            if (id === 'openai.chatgpt') setTask('Codex', 'wait', 'יותקן ברקע');
            if (id === 'anthropic.claude-code') setTask('Claude Code', 'wait', 'יותקן ברקע');
          }
          if (!peer) {
            if (plan.foreground.length) await prepareAgents({...options, ids:plan.foreground,
              report(name, step, bytes, total) {
                if (step === 'downloading') startup?.mark('agentDownload');
                if (step === 'extracting') startup?.mark('agentFiles');
                progress.report(name, step, bytes, total);
              }});
            if (plan.deferred.length) background = backgroundAgents(options, plan.deferred, recordAgentFailure);
            else await fs.promises.rm(path.join(privateRoot, 'agent-preparation-failure.json'), {force:true}).catch(()=>{});
          }
          startup?.mark('agents');
          if ((windowsStartup || macStartup) && !peer && !process.argv.some(evidenceUrl) && !waitingEvidence.length)
            process.env.EDITORLM_DESKTOP_WAIT_CHAT = '1';
          process.env.EDITORLM_DESKTOP_FIRST_AGENT = plan.first;
          process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS = plan.deferred.join(',');
          if (platform === 'windows' && base && !peer && returningUser === admittedUser &&
              !plan.foreground.length && !plan.deferred.length && !process.argv.some(evidenceUrl) && !waitingEvidence.length)
            process.env.EDITORLM_DESKTOP_RESUME_AGENT = plan.first;
        } catch (error) {
          recordAgentFailure(error?.preparation?.reason);
          for (const task of tasks || []) if ((agentNames.includes(task.name) || task.name === 'Copilot') && task.state !== 'done')
            Object.assign(task, {state:'failed', detail:undefined, percent:undefined});
          startup?.mark('failed');
          status(preparationMessage(error), 'prepareFailed');
          return;
        }
        if (!expiry() || expiry() <= Date.now()) { status('נדרש אימות מנוי מחודש לפני הכניסה לעורך.', 'unavailable'); return; }
      }
      await startBroker(path.dirname(file), async action => {
        const startupRequest = startupAction(action);
        if (startupRequest) return preferences?.request(startupRequest);
        if (agentAction(action)) return preferences?.busy() ? undefined : additions?.request(action);
        if (action === '/agent-status' || action === '/agent-retry') {
          if (!admitted || closing || !expiry() || expiry() <= Date.now()) return undefined;
          if (action === '/agent-retry' && workspacePresented) void background?.start();
          return {items:background?.status() || []};
        }
        if (action.startsWith('/workspace-')) {
          if (!preparingWorkspace || closing || !expiry()) return {acknowledged:false};
          if (action === '/workspace-chat') {
            startup?.mark('chat');
            if (!reviewingTrust && phase === 'preparing') {
              setTask(editorOpeningTask, 'run', 'פותחים שיחה');
              status('פותחים את חלון השיחה. אין צורך ללחוץ על דבר.', 'preparing');
            }
          } else if (action === '/workspace-ready') {
            record('workspace_ready');
            // The editor can become visible before /ready finishes confirming a component.
            workspacePresented = true;
            // Later macOS windows and Dock reopens use normal workbench presentation.
            if (macStartup) delete process.env.EDITORLM_DESKTOP_WAIT_CHAT;
            preparingWorkspace = false; reviewingTrust = false;
            clearTimeout(preparationTimer); clearTimeout(slowTimer); restoreWindows();
            startup?.mark('ready');
            if (expiry() > Date.now()) void background?.start();
          } else if (action === '/workspace-trust' || action === '/workspace-consent' || action === '/workspace-agent-recovery') {
            clearTimeout(preparationTimer);
            reviewingTrust = true;
            startup?.mark('interaction');
            setupOrder();
            screen?.hide();
            for (const win of hidden) if (!win.isDestroyed()) win.show();
          } else {
            reviewingTrust = false; conceal(); show();
            if (action === '/workspace-failed') {
              record('project_setup_failed');
              startup?.mark('failed');
              clearTimeout(preparationTimer);
              status('הכנת סביבת העבודה נעצרה. אפשר לפתוח מחדש את EditorLM כדי לנסות שוב.', 'workspaceFailed');
            } else {
              startPreparationTimer();
              setTask(editorOpeningTask, 'run');
              status(openingEditorMessage, 'preparing');
            }
          }
          return {acknowledged:true};
        }
        if (action === '/diagnostics') {
          if (downloadProgress()?.phase === 'waitingWindows') record('update_windows_waiting');
          void showDiagnostics(app.getLocale());
          return {opened:true};
        }
        const issue = diagnostics.issueCode(action);
        if (issue) { record(issue); return {recorded:true}; }
        if (action === '/agent-failed') { record('agent_install_failed'); return {recorded:true}; }
        if (action === '/ready') { delete process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE; record('workbench_ready'); startup?.mark('core'); if (componentState) await componentState.confirm(); workbenchReady=true; return {ready:true}; }
        if (action === '/update-status' || action === '/update-offer') {
          if (closing || !expiry() || expiry() <= Date.now()) return undefined;
          const status = currentUpdateStatus(checkingUpdate || proposing);
          const release = session?.lease?.releases?.[platform];
          if (action === '/update-offer') {
            if (!status.availableVersion || status.busy || status.componentReady || notifiedVersion === status.availableVersion)
              return undefined;
            notifiedVersion = status.availableVersion;
          }
          return {...status, ...(status.busy && downloadProgress()),
            ...(status.availableVersion && !status.componentUpdate && {
              inlineOffer: true, unsigned:platform === 'windows' && release.signatureStatus === 'unsigned', sizeMB: Math.ceil(release.bytes / 1048576)
            })};
        }
        if (action === '/show-update') {
          if (revealDownload()) return {opened:true};
          if (checkingUpdate || proposing || closing || !workbenchReady || preparingWorkspace ||
              !(expiry() > Date.now()) || !currentUpdateStatus().componentReady) return {opened:false};
          // A dismissed result can be reopened without fetching the update again.
          // The broker may only show the choice. A native button owns the restart.
          const manifest = componentOffer();
          const progress = showUpdateProgress({version:manifest.version, bytes:manifest.bytes, unsigned:false});
          void progress.ready.then(() => {
            progress.finish('componentReady', undefined, () => restartComponent(manifest, progress));
          }).catch(() => progress.close());
          return {opened:true};
        }
        if (action === '/update' || action === '/download-update') {
          if (checkingUpdate || proposing) {
            if (action === '/download-update') revealDownload();
            return {state:'busy',currentVersion:base,busy:true};
          }
          if (preparingWorkspace || !workbenchReady || closing) {
            return {state:'preparing',currentVersion:base,busy:false};
          }
          const inspect=()=>checkForUpdate({base,check:async()=>{await run(check);return accountOnline;},
            status:()=>currentUpdateStatus()});
          if (action === '/update') {
            checkingUpdate=true;
            try { return await inspect(); } finally { checkingUpdate=false; }
          }
          // Only the separate, explicit download action may open the progress view.
          const cached=session?.lease?.releases?.[platform];
          const initial=currentUpdateStatus();
          const installerReady=expiry() > Date.now() && initial.installerReady;
          let progress;
          try {
            progress=showUpdateProgress({version:initial.availableVersion||base,bytes:initial.componentUpdate?0:cached?.bytes||0,
              unsigned:platform==='windows'&&!initial.componentUpdate&&cached?.signatureStatus==='unsigned',phase:installerReady?'verifying':'checking'});
          } catch (error) {
            record('update_failed');
            record('update_window_failed');
            throw error;
          }
          // If window construction failed there is nothing to reveal or
          // cancel. Only take the lock after we have a progress window.
          checkingUpdate=true;
          void (async()=>{
            await waitForUpdateStep(progress.signal, progress.ready);
            if(progress.signal.aborted)return;
            if(installerReady) await offerBase({download:true,progress});
            else {
              const result=await waitForUpdateStep(progress.signal, inspect());
              if(progress.signal.aborted)return;
              if (result.state === 'available' && initial.availableVersion &&
                  (initial.availableVersion !== result.availableVersion || !!initial.componentUpdate !== !!result.componentUpdate)) {
                progress.finish('offerChanged');
              } else if(result.state==='available' && result.componentUpdate) {
                const manifest=componentOffer();
                if (!manifest || manifest.version !== result.availableVersion) throw Error('Component offer changed');
                progress.update({phase:'connecting',version:manifest.version,total:manifest.bytes,unsigned:false});
                await waitForUpdateStep(progress.signal, updates.prepareComponent({base, userData:app.getPath('userData'), platform, origin:config.origin,
                  access:session.accessToken, manifest, signal:progress.signal, report:progress.update}));
                progress.signal.throwIfAborted();
                stagedComponentHash=manifest.sha256;
                progress.finish('componentReady', undefined, () => restartComponent(manifest, progress));
              } else if(result.state==='available') await offerBase({download:true,progress});
              else progress.finish(result.state==='current'?'current':'unavailable');
            }
          })().catch(()=>{
            const cancelled=progress.signal.aborted&&progress.signal.reason?.name==='AbortError';
            progress.close();
            if(!cancelled){
              record('update_failed');
              if(progress.signal.reason?.message==='update_window_unavailable') record('update_window_failed');
              void dialog.showMessageBox({type:'warning',message:'לא ניתן לפתוח את ההורדה. נסה שוב.'});
            }
          }).finally(()=>{checkingUpdate=false;});
          return {state:'downloading',currentVersion:base,busy:true};
        }
        if (closing) return undefined;
        if (action === '/sign-out') {
          session = undefined; persist(); relock();
          return { signedOut: true };
        }
        if (action === '/refresh' || !expiry() || session.tokenEnd <= Date.now() + 30000) {
          await run(() => check(action === '/refresh'));
        }
        if (!expiry() || closing || session.tokenEnd <= Date.now()) return undefined;
        return { accessToken: session.accessToken, userId: session.userId, expiresAt: session.tokenEnd };
      });
      admitted = true;
      process.env.EDITORLM_DESKTOP_AGENT_RECOVERY = '1';
      process.env.EDITORLM_DESKTOP_DOCUMENTS = app.getPath('documents');
      process.env.EDITORLM_DESKTOP_OWNER = session.userId;
      if (session.starterConsentVersion === 2) process.env.EDITORLM_DESKTOP_STARTER_OWNER = session.userId;
      else delete process.env.EDITORLM_DESKTOP_STARTER_OWNER;
      const runtime = path.join(app.getAppPath(), 'editorlm-runtime');
      process.env.EDITORLM_DESKTOP_RUNTIME = runtime;
      const bin = process.platform === 'win32' ? 'python' : 'python/bin';
      process.env.EDITORLM_DESKTOP_PYTHON = path.join(runtime, bin, process.platform === 'win32' ? 'python.exe' : 'python3');
      const officeBin = process.platform === 'win32' ? 'office/program' : 'office/LibreOffice.app/Contents/MacOS';
      process.env.PATH = [bin, 'node', 'pandoc', officeBin].map(part => path.join(runtime, part)).concat(process.env.PATH || '').join(path.delimiter);
      process.env.CODEX_HOME = codexHome;
      process.env.CLAUDE_CONFIG_DIR = claudeHome;
      if (base && wantsPackage(selected,'openai.chatgpt') && fs.existsSync(path.join(codexHome, 'config.toml.editorlm-receipt.json'))) {
        // Codex may start before the extension host finishes activating. Use
        // only the bundled helper to refresh an existing, owned connection.
        try {
          const {prepareDesktopMcp} = require(path.join(bundled,'out','src','integrations','desktopMcpStartup.js'));
          await prepareDesktopMcp({extensionPath, userData:privateRoot, runtime});
        } catch { /* Normal trusted project activation can still reconcile it. */ }
      }
      if (screen) {
        if (platform === 'windows') {
          // The workbench calls quit synchronously on the last window and
          // vetoes will-quit once while it flushes storage. A second quit
          // here would bypass that veto and tear down SQLite mid-callback.
          let fallback;
          const shouldExit = () => lastPreparingEditorClosed || reviewingTrust ||
            (!preparingWorkspace && (workspacePresented || workbenchReady));
          app.prependListener('window-all-closed', () => {
            if (fallback || !shouldExit()) return;
            fallback = setImmediate(() => {
              fallback = undefined;
              if (shouldExit() && !BrowserWindow.getAllWindows().length) app.quit();
            });
          });
          app.on('before-quit', () => {
            // Respect even a cancelled quit. Only act if nobody handled it.
            clearImmediate(fallback);
            fallback = undefined;
          });
        } else app.once('window-all-closed', () => {});
      }
      app.removeListener('open-url', onUrl);
      app.removeListener('second-instance', onInstance);
      if (process.argv.some(evidenceUrl) || waitingEvidence.length)
        process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE = '1';
      const earlyUrls = global.getOpenUrls;
      if (earlyUrls || waitingEvidence.length) global.getOpenUrls = () => {
        const urls = [...(earlyUrls?.() || []), ...waitingEvidence.splice(0)];
        if (urls.some(evidenceUrl)) {
          process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE = '1';
          if (macStartup) delete process.env.EDITORLM_DESKTOP_WAIT_CHAT;
        }
        return urls;
      };
      app.releaseSingleInstanceLock();
      if (base) {
        preparingWorkspace = true;
        setTask(editorOpeningTask, 'run');
        status(openingEditorMessage, 'preparing');
        show();
        startPreparationTimer();
      } else {
        if (screen) screen.destroy();
        // The isolated native extension probe has no starter project.
        void background?.start();
      }
      startup?.mark('editor');
      admit();
    }
    restoreWindows();
    clearTimeout(leaseTimer);
    const remaining = until - Date.now();
    leaseTimer = setTimeout(() => { suspend(); void run(check); }, Math.max(1, remaining));
    const renewIn = renewalDelay(remaining);
    if (renewIn !== undefined) timer = setTimeout(() => run(check), renewIn);
  }
  function run(action) {
    if (pending) return pending;
    pending = Promise.resolve().then(action).catch(() => status('הפעולה נכשלה. אפשר לנסות שוב.', 'failed')).finally(() => { pending = undefined; });
    return pending;
  }
  const expired = 'קישור הכניסה פג. אפשר לפתוח דף כניסה חדש ולהמשיך.';
  let signInTimer;
  async function start() {
    if (!safeStorage.isEncryptionAvailable()) { status('האחסון המאובטח של המחשב אינו זמין. נסה שוב או שלח דוח תקלה.', 'loginFailed'); return; }
    status('דף הכניסה לחשבון EditorLM ייפתח בדפדפן שלך.', 'openingBrowser');
    const previous = challenge;
    try {
      // Consent consumes the browser link even if the OS never delivers the return.
      // Reuse only a link the browser failed to open.
      if (!previous || previous.opened || Date.now() >= previous.deadline) {
        const state = randomBytes(32).toString('hex'), verifier = randomBytes(48).toString('base64url');
        const result = await post('/api/desktop/start', { state, challenge: createHash('sha256').update(verifier).digest('base64url'),
          callback_uri: callback, locale: 'he' });
        if (challenge !== previous) return; // A valid return arrived while retrying.
        const url = new URL(result.url);
        if (url.origin !== config.origin || url.pathname !== '/auth/connect' || url.searchParams.get('state') !== state) throw Error('Wrong login return');
        challenge = { state, verifier, url: url.href, deadline: Date.now() + 900000 };
      }
    } catch {
      if (challenge === previous) status('לא הצלחנו להגיע לדף הכניסה. בדוק את החיבור לאינטרנט ונסה שוב.', 'loginFailed');
      return;
    }
    const attempt = challenge;
    // Match the short public window label shown by DesktopSignIn.view.
    const windowLabel = attempt.state.slice(0, 8).toUpperCase();
    status(`בזמן הכניסה בדפדפן, ודא שמזהה החלון הוא \u2066${windowLabel}\u2069. אם תתבקש, אשר את פתיחת EditorLM.`, 'browser');
    attempt.opened = true;
    clearTimeout(signInTimer);
    signInTimer = setTimeout(() => {
      if (challenge !== attempt || phase !== 'browser') return;
      challenge = undefined;
      status(expired, 'loginFailed');
    }, Math.max(0, attempt.deadline - Date.now()));
    signInTimer.unref?.();
    const failed = () => {
      if (challenge !== attempt) return;
      clearTimeout(signInTimer);
      attempt.opened = false;
      status('הדפדפן לא נפתח. ודא שמוגדר דפדפן ברירת מחדל במחשב ונסה שוב.', 'loginFailed');
    };
    // A protocol callback must be able to complete even while the OS is launching the browser.
    try { void Promise.resolve(shell.openExternal(attempt.url)).catch(failed); }
    catch { failed(); }
  }
  function receive(value) {
    const proof = callbackPattern.exec(value);
    if (!proof || !challenge || challenge.state !== proof[1]) return;
    const { state, verifier, deadline } = challenge;
    clearTimeout(signInTimer);
    if (Date.now() >= deadline) {
      if (!pending) { challenge = undefined; status(expired, 'loginFailed'); }
      return;
    }
    challenge = undefined;
    const finish = async () => {
      status('לאחר האימות, סביבת העבודה תיפתח במחשב הזה.', 'checking');
      let user;
      try {
        user = await post('/api/desktop/redeem', { state, verifier, code: proof[2] });
        if (!user.userId || !user.accessToken || !user.refreshToken || !(user.expiresIn > 0)) throw Error('Invalid session');
      } catch (err) {
        status(err.status === 410 ? expired : 'החיבור לחשבון נקטע. בדוק את החיבור לאינטרנט ונסה להיכנס שוב.', 'loginFailed');
        return;
      }
      session = { starterConsentVersion: 2, firstAgent:chosen?.[0] || firstAgent,
        ...(chosen && {agentSelection:chosen.join(',')}), userId: user.userId, accessToken: user.accessToken, refreshToken: user.refreshToken, tokenEnd: Date.now() + user.expiresIn * 1000 };
      persist(); await check();
    };
    Promise.resolve(pending).then(() => run(finish));
  }
  // On Windows the OS starts another copy to deliver a callback.
  if (!app.requestSingleInstanceLock()) { app.quit(); return new Promise(() => {}); }
  if (process.platform === 'darwin') {
    if (base && macUpdate.installing(app.getPath('userData'))) { app.quit(); return new Promise(() => {}); }
    app.setAsDefaultProtocolClient('editorlm');
  }
  app.on('open-url', onUrl);
  app.on('second-instance', onInstance);
  if (process.argv.some(arg => arg.startsWith(callback + '?'))) { app.quit(); return new Promise(() => {}); }
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', () => { suspend(); run(check); });
  ipcMain.on('editorlm:account-action', (event, action) => {
    if (!screen || event.senderFrame !== screen.webContents.mainFrame) return;
    if (selective && !session && ['initial','signIn'].includes(phase) && typeof action === 'string' && action.startsWith('agents:')) {
      const selection = selectedAgents(action.slice(7));
      if (selection) chosen = selection;
      return;
    }
    if (!selective && phase === 'initial' && !session && typeof action === 'string' && action.startsWith('first:') &&
        choices.includes(action.slice(6))) { firstAgent = action.slice(6); return; }
    if (action === 'diagnostics') void accountDiagnostics();
    if (action === 'save' && closing) void saveAndRestart();
    if (action === 'login' && phase === 'starterConsent' && session && expiry() && !admitted) {
      session.starterConsentVersion = 2; persist(); run(check); return;
    }
    if (action === 'login') { if (closing) void saveAndRestart(); else run(start); }
    if (action === 'retry' && phase === 'workspaceFailed' && preparingWorkspace && !closing) { app.relaunch(); app.quit(); return; }
    if (action === 'retry') run(session || closing ? check : start);
    if (action === 'account') run(() => shell.openExternal(config.origin + '/account'));
  });
  const openSignIn = startFromSetup && !session && !fs.existsSync(file) && !process.argv.some(evidenceUrl);
  if (openSignIn) status('דף הכניסה לחשבון EditorLM ייפתח בדפדפן שלך.', 'openingBrowser');
  else status(session ? 'בודקים את החשבון ומכינים את סביבת העבודה…' : message, session ? 'checking' : 'initial');
  show(); // Paint before account/network checks or first-run preparation.
  if (base && platform === 'macos' && macUpdate.takeFailure(app.getPath('userData'))) {
    record('update_failed');
    void dialog.showMessageBox(screen,{type:'warning',message:'העדכון לא הושלם. אפשר לנסות שוב מתוך העורך.'});
  }
  if (returnedFromUpdate) {
    screen.focus();
    if (!screen.isFocused()) {
      screen.moveTop();
      screen.flashFrame(true);
    }
  }
  await run(openSignIn ? start : check);
  return ready;
}
module.exports = { unlock };
