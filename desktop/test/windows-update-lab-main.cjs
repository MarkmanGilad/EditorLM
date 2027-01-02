'use strict';
// Loaded before the unaltered main.js of a disposable *copy*. No production
// launcher may be invoked by this process. The sole child is a second instance
// of the same scratch editor for testing its normal URL delivery.
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const dc = require('node:diagnostics_channel');
const {app, BrowserWindow, dialog, shell} = require('electron');
const {setTimeout: wait} = require('node:timers/promises');
const join = path.join;
const root = fs.realpathSync.native(require('node:os').tmpdir());
const stage = process.env.EDITORLM_LAB_STAGE;
const copy = join(root,'copy-'+stage);
const profile = join(root,'profile');
const home = join(root,'home');
if (process.platform !== 'win32' || !['before','after'].includes(stage) ||
    !/^elm-[a-zA-Z0-9]{6}$/.test(path.basename(root)) ||
    path.relative(join(copy,'resources/app/out'),__dirname) ||
    path.relative(join(copy,'EditorLM.exe'),process.execPath) ||
    !process.argv.includes('--user-data-dir='+profile)) throw Error('Unexpected lab scope');
const settings = JSON.parse(fs.readFileSync(join(root,'lab.json'),'utf8'));
const {origin} = require('./editorlm-access/deployment.json');
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || origin !== settings.origin ||
    require.cache[require.resolve('./editorlm-access/gate.cjs')]) throw Error('Unexpected lab configuration');
const {repeatId,watchPreparation}=require('./lab-startup.cjs');
const ordinal=process.env.EDITORLM_LAB_REPEAT;
const name=repeatId(stage,ordinal);
if (ordinal && !settings.measureStartup) throw Error('Unexpected repeat');
const events = join(root,name+'.events');
const note = (event, fields={}) => fs.appendFileSync(events,JSON.stringify({event,at:Date.now(),...fields})+'\n');
const invalid = reason => {note('error',{reason}); app.exit(2);};
const file = join(home,'Downloads','EditorLM Updates',settings.offer.file);
const marker = markerName => fs.writeFileSync(join(root,name+'-'+markerName),'1',{flag:'wx'});
// Intercept the application boundary, not any OS prompt. Neither this adapter
// nor the simulated confirmation calls a shell, installer or Windows launcher.
const {requiresReview,observeCodex,isolateProtocol,observeWorkbench,observeLifetime} = require('./lab-observer.cjs');
isolateProtocol(app,process.execPath,copy,note);
const updates = require('./editorlm-access/updates.cjs');
const originalPrepare = updates.prepareInstaller;
updates.prepareInstaller = async (destination, options) => {
  let checked;
  try {
    return await originalPrepare(destination,{...options,report:event=>{
      if (event.phase === 'verifying') checked=event.bytes;
      return options.report(event);
    }});
  } catch (err) {
    if (err.message === 'Package integrity mismatch' && destination === file &&
        checked === settings.offer.bytes && options.sha256 === settings.offer.sha256 && !options.signal.aborted)
      note('checksum-rejected',{bytes:checked,expectedSha256:options.sha256});
    throw err;
  }
};
const handoff = require('./editorlm-access/windows-update.cjs');
let offers = 0, stopped = false, accepted = false;
const originalHandoff=handoff.openWindowsUpdate;
handoff.openWindowsUpdate = async (candidate, sha256, options) => {
  if (ordinal || stage!=='before' || candidate !== file || sha256 !== settings.offer.sha256) throw Error('Unexpected lab handoff');
  if (offers===2 && !stopped) {
    // The extension-host onDidSave notification can arrive after the IPC
    // response. Independently verify the persisted bytes before handoff.
    const source=join(home,'Documents/sample/work/sample.md');
    if (!fs.lstatSync(source).isFile() || path.relative(source,fs.realpathSync.native(source)) ||
        fs.readFileSync(source,'utf8')!=='# QA draft\n\nSaved text.\nPreserved after update.\n')
      throw Error('Expected edit not on disk');
    note('edit-on-disk');
    stopped=true;
    note('inert-handoff');
    return false;
  }
  if (offers!==3 || !stopped || accepted) throw Error('Unexpected handoff order');
  // Exercise the real post-save update state machine with its test executor.
  // No PowerShell, shell or installer is run by the editor or this adapter.
  return originalHandoff(candidate,sha256,options,async (exe,args,context,verified)=>{
    if (path.basename(exe).toLowerCase()!=='powershell.exe' || args[2]!=='-Command' ||
        context.env.EDITORLM_APPROVED_INSTALLER!==file || context.env.EDITORLM_APPROVED_DIGEST!==sha256 ||
        !args[3].includes('/EDITORLMUPDATE=1')) throw Error('Wrong launcher parameters');
    marker('handoff-request');
    const deadline=Date.now()+100000;
    while (!fs.existsSync(join(root,'before-handoff-accepted'))) {
      context.signal.throwIfAborted();
      if (Date.now()>deadline) throw Error('Lab supervisor timeout');
      await wait(100);
    }
    verified();
    accepted=true;
    note('lab-transfer-accepted');
  });
};
dialog.showMessageBox = async (parent, options) => {
  const fromProgress = /\/update\.html(?:[?#]|$)/.test(parent?.webContents?.getURL() || '');
  if (!fromProgress || options?.buttons?.[0] !== 'שמירה, יציאה והתקנה' ||
      options?.buttons?.[1] !== 'מאוחר יותר' || options.cancelId !== 1 || ++offers > 3 ||
      handoff.openWindowsUpdate !== inert || !/^ZoneId=3\s*$/mi.test(fs.readFileSync(file+':Zone.Identifier','utf8'))) {
    invalid('unexpected-dialog');return {response:1};
  }
  note(offers === 1 ? 'fixture-later' : offers === 2 ? 'fixture-save' : 'fixture-retry');
  if (offers === 1) marker('later');
  return {response: offers === 1 ? 1 : 0};
};
const inert = handoff.openWindowsUpdate;
// Count only request metadata. An unsolicited renewal must not be
// mistaken for a renewal requested for a particular broker session.
const expiring=stage==='after' && settings.labCore?.mode==='expiry';
const brokerSessions=new Set();
const actualFetch = globalThis.fetch;
const prefix = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' +
  settings.offer.version + '/windows/' + settings.offer.file;
globalThis.fetch = (input, init) => {
  const url = new URL(input.url || input);
  if (url.origin === origin) {
    if (expiring && url.pathname==='/api/desktop/refresh' && init?.method==='POST') {
      note('expiry-renewal',{pending:brokerSessions.size});
      const response=actualFetch(input,init);
      // Observe the actual reply, returning the original promise and body.
      void response.then(r=>note('expiry-renewed-response',{status:r.status}),()=>note('expiry-transport-error'));
      return response;
    }
    return actualFetch(input,init);
  }
  if (url.origin + url.pathname !== prefix || init?.redirect !== 'error' ||
      new Headers(init.headers).has('authorization') || !/^[\w-]{43}$/.test(url.searchParams.get('sig')))
    return Promise.reject(Error('External network forbidden in lab'));
  return actualFetch(origin + '/fixture/' + url.searchParams.get('sig'), init);
};
shell.openExternal = async value => {
  const url = new URL(value);
  if (ordinal || stage !== 'before' || url.origin !== origin || url.pathname !== '/auth/connect' ||
      !/^\?state=[a-f0-9]{64}$/.test(url.search)) throw Error('Only local test provider supported');
  const browser = new BrowserWindow({show:false, webPreferences:{sandbox:true,contextIsolation:true,
    nodeIntegration:false,partition:'editorlm-isolated-registration'}});
  browser.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  browser.webContents.on('will-navigate',e => e.preventDefault());
  try {
    await browser.loadURL(value);
    const uri = await browser.webContents.executeJavaScript("document.querySelector('#result').textContent");
    if (!/^editorlm:\/\/account\/sign-in\?state=[a-f0-9]{64}&code=[\w-]{43}$/.test(uri) ||
        new URL(uri).searchParams.get('state') !== url.searchParams.get('state')) throw Error('Callback mismatch');
    note('qa-browser-return');
    const child = spawn(process.execPath,['--user-data-dir='+profile,'--extensions-dir='+join(home,'.editorlm-desktop/extensions'),
      '--open-url','--',uri],{cwd:home,stdio:'ignore',windowsHide:true});
    child.once('error',() => invalid('callback-child'));
    child.once('exit',rc => note('callback-child-exit',{ok:rc===0}));
  } catch { invalid('qa-browser'); }
  finally { browser.destroy(); }
};
if (!process.argv.includes('--open-url')) observe();

function observe() {
  if (settings.measureStartup) app.once('before-quit',()=>{
    const peakKiB=process.resourceUsage?.().maxRSS;
    if (Number.isSafeInteger(peakKiB) && peakKiB>0) note('main-peak',{peakKiB});
  });
  app.once('will-quit',()=>{if (accepted) note('gate-quit');});
  const watched = /^\/(?:ready|workspace-(?:ready|failed|trust|consent|preparing|chat|agent-recovery)|update|download-update)$/;
  let core = false, workspace = false, ready = false;
  const markReady = () => {
    if (core && workspace && !ready) { ready = true; marker('ready'); }
  };
  let progress = 0, inspection;
  if (expiring) app.once('before-quit',()=>{
    if (!inspection) {
      const account=require('node:url').pathToFileURL(join(__dirname,'editorlm-access/account.html')).href;
      const accountVisible=BrowserWindow.getAllWindows().some(win=>!win.isDestroyed() &&
        win.isVisible() && !win.isMinimized() && win.webContents.getURL()===account);
      note('expiry-no-visible-editor',{accountVisible,core,workspace});
    }
  });
  dc.channel('http.server.request.start').subscribe(({request})=>{
    if (expiring && request?.method==='POST') {
      if (request.url==='/session') {
        brokerSessions.add(request);
        note('expiry-session-start');
      } else if (['/refresh','/update','/download-update','/sign-out'].includes(request.url)) note('expiry-other-action');
    }
    if(request?.method==='POST' && request.url==='/workspace-ready') note('present-request');
  });
  dc.channel('http.server.response.finish').subscribe(({request,response}) => {
    if (expiring && brokerSessions.delete(request)) note('expiry-session-end',{status:response.statusCode});
    if (request?.method !== 'POST' || !watched.test(request.url)) return;
    note(request.url,{status:response.statusCode});
    if (response.statusCode === 200) {
      if (request.url === '/ready') core = true;
      if (request.url === '/workspace-ready') workspace = true;
      markReady();
    }
  });
  app.on('browser-window-created', (_,win) => {
    watchPreparation(win,note);
    if (stage==='after' && !ordinal && !settings.measureStartup) {
      let observing=false;
      win.webContents.on('did-finish-load',()=>{
        if (observing || win.isDestroyed() || !/\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL())) return;
        observing=true;
        require('./lab-observer.cjs').observeStartupMarkers(win,note).catch(()=>{
          if (!win.isDestroyed()) note('lab-surfaces-unavailable');
        });
      });
    }
    win.on('show',() => {
      if (/\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL()) && win.isVisible()) {
        note('editor-visible',{focused:win.isFocused()});
        if (!inspection) {
          inspection=observeCodex(win,note,marker).catch(()=>invalid('unusable-editor'));
          const closing=observeLifetime(app,win,note,()=>!ordinal && stage==='before'?
            accepted && !fs.existsSync(join(root,'before-quit')):
            fs.existsSync(join(root,name+'-confirmed')) && fs.existsSync(join(root,name+'-quit')));
          const panesRequested=()=>fs.existsSync(join(root,name+'-request-panes'));
          const checkReview=!ordinal && stage==='after' && requiresReview(settings.offer.version);
          const expiryWatch=()=>expiring && fs.existsSync(join(root,name+'-expiry-watch'));
          if (expiring) for (const action of ['hide','minimize']) win.on(action,()=>{
            if (expiryWatch() && !fs.existsSync(join(root,name+'-panes'))) note('expiry-frame-missed');
          });
          observeWorkbench(win,note,marker,ordinal?'after':stage,closing,panesRequested,checkReview,!!settings.labCore,expiryWatch,
            expiring ? require('./lab-isolation.cjs').expiryRetry : undefined)
            .catch(()=>invalid('workbench-observer'));
          if (checkReview && settings.labCore?.mode==='retry' && settings.syntheticAccount===true &&
              !settings.measureStartup && settings.base==='2.7.65' && settings.offer?.version==='2.8.0') {
            const isolation=require('./lab-isolation.cjs');
            if(!require('node:util').isDeepStrictEqual(isolation.identity('retry'),settings.labCore)) return invalid('core-retry-identity');
            const readRows=()=>fs.readFileSync(events,'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
            const has=key=>fs.existsSync(join(root,name+'-'+key));
            isolation.retryExperiment(win,require('./lab-observer.cjs'),note,readRows,has,marker,closing)
              .catch(error=>invalid(error.labError||'core-retry-failed'));
          }
        }
      }
    });
    win.webContents.on('did-finish-load', () => {
      if (/\/update\.html(?:[?#]|$)/.test(win.webContents.getURL()))
        watchProgress(win,++progress).catch(() => invalid('progress-observer'));
    });
  });
  app.once('ready', () => {
    if (expiring) require('electron').powerMonitor.on('resume',()=>note('expiry-resume'));
    if (path.relative(profile, app.getPath('userData'))) return invalid('profile');
    app.setPath('home',home);
    app.setPath('documents',join(home,'Documents'));
    app.setPath('downloads',join(home,'Downloads'));
    const timer = setInterval(() => {
      if (fs.existsSync(join(root,name+'-quit'))) {clearInterval(timer);app.quit();}
    },180);
    timer.unref();
  });
}

async function watchProgress(win,number) {
  let previous;
  while (!win.isDestroyed()) {
    const phase = await win.webContents.executeJavaScript('document.body.dataset.phase').catch(() => undefined);
    if (phase && phase !== previous) {
      previous = phase;
      if (/^[A-Za-z]+$/.test(phase)) note('progress',{number,phase});
    }
    const cancel = number === 1 && phase === 'downloading';
    const rejected = number === 2 && phase === 'failed';
    const stopped = number === 4 && phase === 'windowsStopped';
    if (cancel || rejected || stopped) {
      if (cancel) await wait(350);
      await win.webContents.executeJavaScript("setTimeout(()=>document.getElementById('close').click(),0);true");
      marker(cancel ? 'cancel' : rejected ? 'bad' : 'stopped');
      return;
    }
    await wait(65);
  }
}
