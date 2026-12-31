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
const events = join(root,stage+'.events');
const note = (event, fields={}) => fs.appendFileSync(events,JSON.stringify({event,at:Date.now(),...fields})+'\n');
const invalid = reason => {note('error',{reason}); app.exit(2);};
const file = join(home,'Downloads','EditorLM Updates',settings.offer.file);
const marker = name => fs.writeFileSync(join(root,stage+'-'+name),'1',{flag:'wx'});
// Intercept the application boundary, not any OS prompt. Neither this adapter
// nor the simulated confirmation calls a shell, installer or Windows launcher.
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
let offers = 0;
handoff.openWindowsUpdate = async (candidate, sha256) => {
  if (offers !== 2 || candidate !== file || sha256 !== settings.offer.sha256) throw Error('Unexpected lab handoff');
  note('inert-handoff');
  return false;
};
dialog.showMessageBox = async (parent, options) => {
  const fromProgress = /\/update\.html(?:[?#]|$)/.test(parent?.webContents?.getURL() || '');
  if (!fromProgress || options?.buttons?.[0] !== 'שמירה, יציאה והתקנה' ||
      options?.buttons?.[1] !== 'מאוחר יותר' || options.cancelId !== 1 || ++offers > 2 ||
      handoff.openWindowsUpdate !== inert || !/^ZoneId=3\s*$/mi.test(fs.readFileSync(file+':Zone.Identifier','utf8'))) {
    invalid('unexpected-dialog');return {response:1};
  }
  note(offers === 1 ? 'fixture-later' : 'fixture-save');
  if (offers === 1) marker('later');
  return {response: offers === 1 ? 1 : 0};
};
const inert = handoff.openWindowsUpdate;
const actualFetch = globalThis.fetch;
const prefix = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' +
  settings.offer.version + '/windows/' + settings.offer.file;
globalThis.fetch = (input, init) => {
  const url = new URL(input.url || input);
  if (url.origin === origin) return actualFetch(input,init);
  if (url.origin + url.pathname !== prefix || init?.redirect !== 'error' ||
      new Headers(init.headers).has('authorization') || !/^[\w-]{43}$/.test(url.searchParams.get('sig')))
    return Promise.reject(Error('External network forbidden in lab'));
  return actualFetch(origin + '/fixture/' + url.searchParams.get('sig'), init);
};
shell.openExternal = async value => {
  const url = new URL(value);
  if (stage !== 'before' || url.origin !== origin || url.pathname !== '/auth/connect' ||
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
  const watched = /^\/(?:ready|workspace-(?:ready|failed|trust|consent|preparing|chat|agent-recovery)|update|download-update)$/;
  let core = false, workspace = false, ready = false;
  const markReady = () => {
    if (core && workspace && !ready) { ready = true; marker('ready'); }
  };
  let progress = 0, inspection;
  dc.channel('http.server.request.start').subscribe(({request})=>{
    if(request?.method==='POST' && request.url==='/workspace-ready') note('present-request');
  });
  dc.channel('http.server.response.finish').subscribe(({request,response}) => {
    if (request?.method !== 'POST' || !watched.test(request.url)) return;
    note(request.url,{status:response.statusCode});
    if (response.statusCode === 200) {
      if (request.url === '/ready') core = true;
      if (request.url === '/workspace-ready') workspace = true;
      markReady();
    }
  });
  app.on('browser-window-created', (_,win) => {
    win.on('show',() => {
      if (/\/workbench\.html(?:[?#]|$)/.test(win.webContents.getURL()) && win.isVisible()) {
        note('editor-visible');
        if (!inspection) inspection=inspectWorkspace(win).catch(()=>invalid('unusable-editor'));
      }
    });
    win.webContents.on('did-finish-load', () => {
      if (/\/update\.html(?:[?#]|$)/.test(win.webContents.getURL()))
        watchProgress(win,++progress).catch(() => invalid('progress-observer'));
    });
  });
  app.once('ready', () => {
    if (path.relative(profile, app.getPath('userData'))) return invalid('profile');
    app.setPath('home',home);
    app.setPath('documents',join(home,'Documents'));
    app.setPath('downloads',join(home,'Downloads'));
    const timer = setInterval(() => {
      if (fs.existsSync(join(root,stage+'-quit'))) {clearInterval(timer);app.quit();}
    },180);
    timer.unref();
  });
}

async function inspectWorkspace(win) {
  const state = function() {
    const visible = el => {
      const r=el.getBoundingClientRect();
      return r.width>0 && r.height>0 && r.right>0 && r.bottom>0 && r.top<innerHeight && r.left<innerWidth &&
        getComputedStyle(el).visibility!=='hidden' && !el.closest('[hidden],[inert],[aria-hidden="true"]');
    };
    const active = [...document.querySelectorAll('button,[role=button]')].filter(visible)
      .filter(e=>!e.disabled && e.getAttribute('aria-disabled')!=='true');
    const has = pattern => active.some(e=>pattern.test((e.innerText||e.getAttribute('aria-label')||'').trim()));
    return {
      login:has(/^Sign in with ChatGPT$/i),
      recovery:has(/^(Try again|Reload window|Go to home)$/i),
      editable:[...document.querySelectorAll('[contenteditable=true],textarea')].some(el=>visible(el)&&!el.disabled&&!el.readOnly),
    };
  };
  for(let n=0;n<60 && !win.isDestroyed();n++) {
    const main=win.webContents.mainFrame;
    const frames=main.framesInSubtree.filter(f=>f!==main);
    const flags=await Promise.all(frames.map(f=>Promise.race([
      f.executeJavaScript('('+state.toString()+')()').catch(()=>null),wait(420,null)])));
    if(flags.some(s=>s?.recovery)) {note('recovery');return;}
    if(win.isVisible() && flags.some(s=>s?.login || s?.editable)) {
      marker('usable');note('editor-usable',{login:flags.some(s=>s?.login),editable:flags.some(s=>s?.editable)});
      return;
    }
    await wait(220);
  }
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
