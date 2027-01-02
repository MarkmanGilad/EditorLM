'use strict';
// Windows lab only. These observations never confer release eligibility.
// No sampling of credentials, login input or account text outside two fixed
// preparation labels. Time to the signed-out control is not a signed-in chat.
const repetitions = 7;

function repeatId(phase, value) {
  if (!['before','after'].includes(phase) || (value !== undefined && !/^[1-7]$/.test(value)))
    throw Error('Unrecognized startup trial');
  return value === undefined ? phase : phase+'-repeat-'+value;
}

// Invoked only in the disposable app's account.html. The task is present
// while other components load: count it only when it is actually running.
function openingLabel(doc) {
  if (doc.visibilityState !== 'visible' || doc.body?.dataset.phase !== 'preparing') return false;
  // This function is serialized for the renderer, including the unlocalized
  // baseline. Match one known visible label in the actual page language.
  const labels={ar:'فتح المحرّر ونافذة الدردشة',en:'Opening the editor and chat',
    es:'Apertura del editor y del chat',fr:'Ouverture de l’éditeur et du chat',he:'פתיחת העורך וחלון השיחה'};
  const locale=doc.documentElement?.lang || 'he';
  if (!Object.hasOwn(labels,locale)) return false;
  return [...doc.querySelectorAll('#tasks li[data-state="run"] .name')].some(element=>{
    if (element.textContent.trim() !== labels[locale] ||
        !element.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    const r=element.getBoundingClientRect();
    return r.width>0 && r.height>0 && element.contains(doc.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
  });
}

// The automated lab may interact only with the precise three-button
// installer offer. Reject missing, reordered or mixed-language controls.
function installButtons(buttons) {
  return Array.isArray(buttons) && buttons.length===3 && [
    ['الحفظ والخروج والتثبيت','لاحقًا','إظهار في المجلّد'],
    ['Save, quit and install','Later','Show in folder'],
    ['Guardar, salir e instalar','Más tarde','Mostrar en la carpeta'],
    ['Enregistrer, quitter et installer','Plus tard','Afficher dans le dossier'],
    ['שמירה, יציאה והתקנה','מאוחר יותר','הצגה בתיקייה']
  ].some(row=>row.every((label,i)=>label===buttons[i]));
}

function watchPreparation(win,note) {
  const {pathToFileURL}=require('node:url');
  const expected=pathToFileURL(require('node:path').join(__dirname,'editorlm-access','account.html')).href;
  win.webContents.on('did-finish-load',()=>{
    if (win.isDestroyed() || win.webContents.getURL()!==expected) return;
    note('preparation-loaded');
    win.once('closed',()=>note('preparation-closed'));
    let visible=false;
    const check=async()=>{
      if (win.isDestroyed() || win.webContents.getURL()!==expected) return;
      if (win.isVisible() && !win.isMinimized()) {
        if (!visible) {visible=true;note('preparation-visible');}
        try {
          const hit=await win.webContents.executeJavaScript('('+openingLabel.toString()+')(document)');
          if (hit && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
            note('opening-label-visible');
            return;
          }
        } catch {if (!win.isDestroyed()) note('preparation-sample-error');}
      }
      if (!win.isDestroyed()) setTimeout(check,100).unref();
    };
    void check();
  });
}

function timings(run) {
  const events=run.events || [], startup=run.startup || {};
  const event=(name,valid=()=>true)=>events.find(row=>row.event===name && valid(row));
  const has=(name)=>!!event(name);
  const stamp=(name,valid)=>event(name,valid)?.at ?? null;
  const ms=(end,begin=run.startedAt)=>Number.isSafeInteger(end) && Number.isSafeInteger(begin) && end>=begin ? end-begin : null;
  const relative=(name,valid)=>ms(stamp(name,valid));
  const successful=e=>e.status===200;
  const usable=stamp('editor-usable',e=>e.extensionId==='openai.chatgpt' && e.login===true &&
    e.editable===false && e.assistant===true && e.activeFrame===true &&
    e.unobscured===true && e.width>0 && e.height>0);
  const shown=stamp('editor-visible'), closed=stamp('preparation-closed');
  const label=stamp('opening-label-visible');
  const presented=stamp('present-request');
  const geometry=event('pane-geometry');
  const tabs=event(run.repeat?'repeat-tabs':run.phase==='before'?'dirty-tab-counts':'tabs-before-explicit-open');
  const errors=events.filter(e=>/^(?:error|recovery|probe-error-.+|\/workspace-(?:failed|trust|consent|agent-recovery))$/.test(e.event))
    .map(e=>e.event);
  const markers=['gate','screen','checking','authorized','agents','editor','core','chat','ready','delayed','failed'];
  const clock=Object.fromEntries(markers.map(k=>[k,Number.isSafeInteger(startup[k])?startup[k]:null]));
  const valid=ms(shown,presented)!==null && ms(usable,shown)!==null && ms(usable,closed)!==null &&
    ms(usable)!==null && relative('/workspace-ready',successful)!==null && relative('/ready',successful)!==null &&
    has('active-core-agent') && has('profile-settings') && clock.core!==null && clock.ready!==null &&
    clock.failed===null && !errors.length;
  // /ready may complete after /workspace-ready. Do not use core as a
  // precondition for starting the stopwatch or truncate it at core.
  const waitFromLabel=valid && ms(label,stamp('preparation-visible'))!==null && ms(closed,label)!==null ? ms(usable,label) : null;
  return {phase:run.phase,version:run.version,repeat:run.repeat||0,observed:valid,
    openingWaitMs:waitFromLabel,processToUsableMs:valid?ms(usable):null,
    focusedAtShow:event('editor-visible')?.focused??null,focusedAtUsable:event('editor-usable')?.focused??null,
    restoreWatchMs:ms(stamp('tabs-at-measurement'),stamp('restore-watch-start')),
    editorToReadyMs:ms(clock.ready,clock.editor),delayed:clock.delayed!==null,
    highWaterMs:Object.values(clock).some(Number.isSafeInteger)?Math.max(...Object.values(clock).filter(Number.isSafeInteger)):null,
    relativeMs:{preparation:relative('preparation-visible'),label:ms(label),coreResponse:relative('/ready',successful),
      workspaceRequest:ms(presented),workspaceResponse:relative('/workspace-ready',successful),
      preparationClosed:ms(closed),editorVisible:ms(shown),codexControl:ms(usable)},
    clock,activeGroups:tabs?.groups?.map(g=>g.active) || [],sourceVisible:tabs?.displayed??null,
    bothVisible:run.panesVisible===true,previewVisible:!!geometry?.panes?.some(p=>p.previewText && p.previewHit),
    welcome:!!geometry?.panes?.some(p=>p.welcome),reload:has('reload-visible')||has('codex-reload-visible'),
    noticesSampled:has('reload-sample') && has('codex-reload-sample'),errors,stderrCodes:run.errors||[],
    changed:run.registrationChanged??null,exitCode:run.exitCode,
    peakMainKiB:event('main-peak')?.peakKiB??null,
    agentPreparedAgain:('agentDownload' in startup || 'agentFiles' in startup),
    quitObserved:has('observed-quit-request') && has('observed-window-closed')};
}
function describe(rows,field) {
  const xs=rows.map(row=>row[field]).filter(Number.isSafeInteger).sort((a,b)=>a-b);
  const half=Math.floor(xs.length/2);
  return {samples:xs.length,missing:rows.length-xs.length,
    median:xs.length?(xs[half]+xs[Math.floor((xs.length-1)/2)])/2:null,worst:xs.at(-1)??null};
}
function aggregate(runs,phase) {
  const all=runs.filter(run=>run.phase===phase).map(timings);
  const rows=all.filter(row=>row.repeat>0);
  const count=fn=>rows.filter(fn).length;
  return {first:all.find(row=>!row.repeat)??null,requested:repetitions,attempts:rows.length,
    unattempted:repetitions-rows.length,observed:count(row=>row.observed),delayed:count(row=>row.delayed),
    reload:count(row=>row.reload),bothVisible:count(row=>row.bothVisible),
    processToUsableMs:describe(rows,'processToUsableMs'),openingWaitMs:describe(rows,'openingWaitMs'),
    editorToReadyMs:describe(rows,'editorToReadyMs'),peakMainKiB:describe(rows,'peakMainKiB'),rows};
}
module.exports={repetitions,repeatId,openingLabel,installButtons,watchPreparation,timings,aggregate};
