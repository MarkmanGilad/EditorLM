'use strict';
// Observer for the disposable Windows copy. Only booleans and dimensions
// leave the renderer. Never click or focus an authentication control.
const {setTimeout:wait} = require('node:timers/promises');
const path = require('node:path');

function isolateProtocol(app, executable, scratch, note) {
  if (path.relative(path.join(scratch,'EditorLM.exe'),executable) ||
      typeof app.setAsDefaultProtocolClient !== 'function') throw Error('Unexpected copy');
  // VSCodium's Windows mainImpl registers its *own* executable on startup.
  // Validate its request in the scratch copy without ever changing HKCU.
  app.setAsDefaultProtocolClient = (...args) => {
    const [scheme, file, switches] = args;
    const ok = args.length===3 && scheme==='editorlm' && file===executable &&
      Array.isArray(switches) && switches.length===2 && switches[0]==='--open-url' && switches[1]==='--';
    note('protocol-registration-isolated',{exactArguments:ok});
    return ok;
  };
}

function codexFrame(href) {
  try {
    const url=new URL(href);
    return url.protocol==='vscode-webview:' && url.pathname.endsWith('/index.html') &&
      url.searchParams.get('extensionId')?.toLowerCase()==='openai.chatgpt' &&
      url.searchParams.get('editorlmAssistant')==='1' && !!url.searchParams.get('id');
  } catch {return false;}
}

// This function runs once inside the matching webview wrapper and once in
// the workbench. Check the same point through the active frame and both
// iframe boundaries. A hidden tab or a covering dialog must fail this check.
function inspectLayer(doc, expected, point, mode) {
  const nativeProbe = mode === 'native-agent-probe';
  if (nativeProbe && doc.visibilityState !== 'visible') return null;
  const visible = element => {
    if (!element?.isConnected || !element.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
        element.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[aria-readonly="true"]')) return false;
    const rect=element.getBoundingClientRect();
    return rect.width>0 && rect.height>0;
  };
  const project = (frame, x, y) => {
    const r=frame.getBoundingClientRect();
    const px=r.left+(frame.clientLeft+x)*r.width/frame.offsetWidth;
    const py=r.top+(frame.clientTop+y)*r.height/frame.offsetHeight;
    if (!Number.isFinite(px) || !Number.isFinite(py) || doc.elementFromPoint(px,py)!==frame) return null;
    return {x:px,y:py,width:r.width,height:r.height};
  };
  if (point) {
    const matches=[...doc.querySelectorAll('iframe')].filter(item=>item.src===expected && visible(item));
    if (matches.length!==1) return null;
    const hit=project(matches[0],point.x,point.y);
    if (hit && mode==='usage-review' && ![...doc.querySelectorAll('.part.sidebar')].some(side=>{
      const box=side.getBoundingClientRect();
      return visible(side) && hit.x>=box.left && hit.x<box.right && hit.y>=box.top && hit.y<box.bottom;
    })) return null;
    return hit && {width:Math.floor(hit.width),height:Math.floor(hit.height)};
  }
  if (doc.location.href!==expected) return null;
  const inner=doc.getElementById('active-frame');
  if (!visible(inner) || !inner.contentDocument) return null;
  const body=inner.contentDocument;
  if (nativeProbe && body.visibilityState !== 'visible') return null;
  const composer = ':is([data-codex-composer],[data-codex-composer-root]) ' +
    ':is(.ProseMirror,[role="textbox"])[contenteditable="true"]';
  const controls = nativeProbe ? 'button,[role=button],' + composer : 'button,[role=button]';
  let candidate;
  for (const control of body.querySelectorAll(controls)) {
    if (control.disabled || !visible(control)) continue;
    const r=control.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
    const hit=body.elementFromPoint(x,y);
    if (!hit || !control.contains(hit)) continue;
    const at=project(inner,x,y);
    if (!at) continue;
    if (nativeProbe && control.matches(composer)) {
      if (control.isContentEditable && !control.readOnly) candidate ??= {x:at.x,y:at.y,kind:'composer'};
      continue;
    }
    const label=(control.getAttribute('aria-label') || control.innerText || '').trim();
    if (/^(Try again|Reload window|Go to home)$/i.test(label))
      return nativeProbe ? {x:at.x,y:at.y,kind:'recovery'} : {recovery:true};
    // The QA editor runs with --locale=en and a fresh, signed-out profile.
    if (nativeProbe) {
      if (/^(sign|log) in with ChatGPT$/i.test(label)) candidate = {x:at.x,y:at.y,kind:'login'};
    } else if (/^Sign in with ChatGPT$/i.test(label)) return {x:at.x,y:at.y};
  }
  return candidate || null;
}

async function observeCodex(win, note, marker) {
  async function observe(frame, url, point) {
    const source='('+inspectLayer.toString()+')(document,'+JSON.stringify(url)+','+JSON.stringify(point)+')';
    try {
      return await Promise.race([frame.executeJavaScript(source),wait(600,null)]);
    } catch {return null;}
  }
  for (let n=0;n<65 && !win.isDestroyed();n++) {
    const main=win.webContents.mainFrame;
    for (const frame of main.framesInSubtree) {
      if (frame===main || (frame.detached || frame.isDestroyed?.()) || !codexFrame(frame.url)) continue;
      const url=frame.url;
      const point=await observe(frame,url,null);
      if (point?.recovery) {note('recovery');return;}
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      const size=await observe(main,url,point);
      if (!size || size.width<=0 || size.height<=0 || (frame.detached || frame.isDestroyed?.()) || frame.url!==url ||
          win.isDestroyed() || !win.isVisible() || win.isMinimized()) continue;
      note('editor-usable',{extensionId:'openai.chatgpt',assistant:true,activeFrame:true,unobscured:true,
        login:true,editable:false,focused:win.isFocused(),width:size.width,height:size.height});
      marker('usable');
      return;
    }
    await wait(220);
  }
}
// A visible source tab alone does not prove the mandatory review was
// presented. Only inspect EditorLM's isolated webview. No text or account
// state leaves the frame. The last controls can be below the fold.
function usageFrame(href) {
  try {
    const url=new URL(href);
    return url.protocol==='vscode-webview:' && url.pathname.endsWith('/index.html') &&
      url.searchParams.get('extensionId')?.toLowerCase()==='editorlm.editorlm' && !!url.searchParams.get('id');
  } catch {return false;}
}
function usagePoint(doc,expected,layout=false) {
  const frame=doc.getElementById('active-frame'), body=frame?.contentDocument;
  const visible=node=>node?.isConnected && node.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    !node.closest('[hidden],[inert],[aria-hidden="true"]');
  if (doc.location.href!==expected || doc.visibilityState!=='visible' || !visible(frame) ||
      body?.visibilityState!=='visible') return null;
  const single=selector=>{
    const items=body.querySelectorAll(selector);
    return items.length===1?items[0]:null;
  };
  const review=single('#usage-review'),heading=single('#usage-heading');
  const boxes=[single('#local-tools-consent'),single('#editorlm-token-consent')];
  const button=single('button[data-command="accept-usage-consent"]');
  const width=body.defaultView.innerWidth, root=body.documentElement;
  const scroll=body.scrollingElement || root;
  const canScroll=![root,body.body].some(el=>['hidden','clip'].includes(body.defaultView.getComputedStyle(el).overflowY));
  if (!visible(review) || review.getAttribute('aria-labelledby')!=='usage-heading' ||
      !['Before you continue','לפני שממשיכים'].includes(heading?.textContent.trim()) ||
      root.scrollWidth>width+1 || body.querySelectorAll('#usage-review input').length!==2 ||
      !boxes.every(box=>box?.type==='checkbox' && box.checked===false && box.disabled===false) ||
      button?.disabled!==true || ![heading,...boxes,button].every(el=>{
        if (!visible(el) || !review.contains(el)) return false;
        const r=el.getBoundingClientRect();
        return r.width>0 && r.height>0 && r.left>=0 && r.right<=width &&
          r.top+scroll.scrollTop>=-0.5 && r.bottom+scroll.scrollTop<=scroll.scrollHeight+0.5 &&
          (canScroll || (r.top>=0 && r.bottom<=body.defaultView.innerHeight));
      })) return null;
  const r=heading.getBoundingClientRect(), box=frame.getBoundingClientRect();
  const x=r.left+r.width/2,y=r.top+r.height/2;
  if (!heading.contains(body.elementFromPoint(x,y))) return null;
  const at={x:box.left+(frame.clientLeft+x)*box.width/frame.offsetWidth,
    y:box.top+(frame.clientTop+y)*box.height/frame.offsetHeight};
  if (doc.elementFromPoint(at.x,at.y)!==frame) return null;
  if (layout) at.controls=[...boxes,button].map(control=>{
    const b=control.getBoundingClientRect();
    if (b.top<0 || b.bottom>body.defaultView.innerHeight) return 'scroll';
    const cx=b.left+b.width/2,cy=b.top+b.height/2;
    if (!control.contains(body.elementFromPoint(cx,cy))) return 'unproven';
    const p={x:box.left+(frame.clientLeft+cx)*box.width/frame.offsetWidth,
      y:box.top+(frame.clientTop+cy)*box.height/frame.offsetHeight};
    return doc.elementFromPoint(p.x,p.y)===frame?p:'unproven';
  });
  return at;
}

const restoreWatchMs=5000;
function requiresReview(version) {
  const [major,minor]=version.split('.').map(Number);
  return major>2 || (major===2 && minor>=8);
}
// Called by both guest and host. Only a delayed observation in the original
// window, before any explicit open, qualifies for a new-series pass.
function stableReview(run) {
  if (!Array.isArray(run?.events)) return false;
  const one=key=>{
    const hits=run.events.filter(e=>e.event===key);
    return hits.length===1?hits[0]:undefined;
  };
  const start=one('restore-watch-start'),final=one('tabs-at-measurement'),geometry=one('pane-geometry');
  const at=e=>Number.isSafeInteger(e?.at) && e.at>0;
  const follows=(a,b)=>at(a) && at(b) && b.at>=a.at && run.events.indexOf(a)<run.events.indexOf(b);
  return ['editor-usable','/workspace-ready','/ready','restored-preview-rendered'].every(k=>follows(one(k),start)) &&
    follows(start,final) && final.at-start.at>=restoreWatchMs && follows(final,geometry) &&
    follows(geometry,one('tabs-before-explicit-open')) && follows(one('tabs-before-explicit-open'),one('explicit-open')) &&
    geometry.review===true && visiblePair(start,geometry.panes) && visiblePair(final,geometry.panes) &&
    visiblePair(one('tabs-before-explicit-open'),geometry.panes) &&
    !run.events.some(e=>e.event==='restore-interrupted');
}

function markdownFrame(href) {
  try {
    const url = new URL(href);
    return url.protocol==='vscode-webview:' && url.pathname.endsWith('/index.html') &&
      url.searchParams.get('extensionId')?.toLowerCase()==='vscode.markdown-language-features' &&
      !!url.searchParams.get('id');
  } catch { return false; }
}

// Only the built-in Markdown frame of the scratch profile is inspected.
// Return a point for an unobscured occurrence of our exact synthetic text.
function previewPoint(doc) {
  const frame=doc.getElementById('active-frame');
  const body=frame?.contentDocument;
  if (!body || !frame.checkVisibility({opacityProperty:true,visibilityProperty:true})) return null;
  const matches=[...body.querySelectorAll('p')].filter(p=>
    p.textContent.replace(/\s+/g,' ').trim()==='Saved text. Preserved after update.');
  if (matches.length!==1) return null;
  const p=matches[0], r=p.getBoundingClientRect(), box=frame.getBoundingClientRect();
  const x=r.left+r.width/2, y=r.top+r.height/2;
  if (!r.width || !r.height || !p.contains(body.elementFromPoint(x,y)) ||
      doc.elementFromPoint(box.left+x,box.top+y)!==frame) return null;
  return {x:box.left+x,y:box.top+y};
}

// Record only dimensions and matches for this fixture's fixed text. A
// restored model or inactive tab is insufficient proof of rendered text.
function paneGeometry(doc,previewUrl,point) {
  const shown=e=>e.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const groups=[...doc.querySelectorAll('.editor-group-container')].filter(shown)
    .sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left);
  const preview=point && [...doc.querySelectorAll('iframe')].find(e=>e.src===previewUrl && shown(e));
  const report=[];
  for (const group of groups) {
    const box=group.getBoundingClientRect();
    const inside=(x,y)=>x>=box.left && x<box.right && y>=box.top && y<box.bottom;
    const entry={width:Math.floor(box.width),height:Math.floor(box.height),
      welcome:[...group.querySelectorAll('.tab.active,[role=tab][aria-selected=true]')]
        .some(tab=>shown(tab) && /^EditorLM (?:Setup|· (?:Setup|הגדרה))$/.test(tab.innerText.trim())),
      sourceText:false,sourceHit:false,previewText:false,previewHit:false};
    for(const editor of group.querySelectorAll('.monaco-editor')) {
      if(!shown(editor)) continue;
      const r=editor.getBoundingClientRect();
      const lines=[...editor.querySelectorAll('.view-lines .view-line')];
      const flat=lines.map(line=>line.textContent).join('').replace(/[\s\u200B-\u200F\uFEFF]/gu,'');
      if (flat!=='#QAdraftSavedtext.Preservedafterupdate.') continue;
      entry.sourceText=true;
      entry.sourceWidth=Math.floor(r.width);
      entry.sourceHeight=Math.floor(r.height);
      entry.sourceHit=lines.some(line=>{
        if (!shown(line) || !line.textContent.trim()) return false;
        const lineBox=line.getBoundingClientRect();
        const x=Math.max(r.left,lineBox.left)+6,y=lineBox.top+lineBox.height/2;
        return lineBox.height>0 && x<r.right && y>=r.top && y<r.bottom &&
          inside(x,y) && editor.contains(doc.elementFromPoint(x,y));
      });
    }
    if (preview) {
      const r=preview.getBoundingClientRect();
      const x=r.left+(preview.clientLeft+point.x)*r.width/preview.offsetWidth;
      const y=r.top+(preview.clientTop+point.y)*r.height/preview.offsetHeight;
      if (inside(x,y)) {
        entry.previewText=true;
        entry.previewWidth=Math.floor(r.width);
        entry.previewHeight=Math.floor(r.height);
        entry.previewHit=doc.elementFromPoint(x,y)===preview;
      }
    }
    report.push(entry);
  }
  return report;
}

function visiblePair(tabs,panes) {
  if (tabs?.source!==1 || tabs.preview!==1 || tabs.displayed!==1 || tabs.custom!==0 ||
      !Array.isArray(tabs.groups) || tabs.groups.length!==2 || !Array.isArray(panes) || panes.length!==2 ||
      tabs.groups.filter(g=>g.focused===true).length!==1) return false;
  const dimensions=(w,h)=>Number.isSafeInteger(w) && Number.isSafeInteger(h) && w>0 && h>0;
  return ['source-text','preview'].every(kind=>{
    const i=tabs.groups.findIndex(g=>g.active===kind),g=tabs.groups[i],p=panes[i];
    if (!g || !Array.isArray(g.tabs) || !g.tabs.includes(kind) || g.column!==i+1 ||
        !p || p.welcome!==false || !dimensions(p.width,p.height)) return false;
    return kind==='source-text'?p.sourceText===true && p.sourceHit===true && dimensions(p.sourceWidth,p.sourceHeight):
      p.previewText===true && p.previewHit===true && dimensions(p.previewWidth,p.previewHeight);
  });
}

function reloadVisible(doc,assistant=false) {
  const frame=assistant && doc.getElementById('active-frame');
  const scope=assistant?frame?.contentDocument:doc;
  const visible=element=>element?.checkVisibility({opacityProperty:true,visibilityProperty:true});
  if (!scope || (assistant && !visible(frame))) return null;
  const selectors=assistant?'[role="alert"],[role="status"],button,[role="button"]':
    '.notifications-toasts .notification-list-item,.notifications-center .notification-list-item,.monaco-dialog-box';
  return [...scope.querySelectorAll(selectors)].some(item=>{
    if (!visible(item)) return false;
    const r=item.getBoundingClientRect();
    return r.width>0 && r.height>0 && /\breload(?: window)?\b|טעינה מחדש|טען מחדש/i.test(item.innerText);
  });
}

// Do not even dereference a renderer after a verified app-initiated quit.
// A lost window, missing request or early quit is independently fatal.
function observeLifetime(app,win,note,expected) {
  let closing=false;
  app.once('before-quit',()=>{
    if (!expected()) {note('error',{reason:'early-quit'});return;}
    note('observed-quit-request');
    closing=true;
  });
  win.once('closed',()=>{
    if (closing) note('observed-window-closed');
    else note('error',{reason:'early-window-loss'});
  });
  return ()=>{
    if (closing) return true;
    if (win.isDestroyed()) throw Error('Unplanned window loss');
    return false;
  };
}
async function observeWorkbench(win,note,marker,stage,closing,panesRequested=()=>false,checkReview=false,layout=false,expiryWatch=()=>false,expiryRetry) {
  const evaluate=async (frame,fn,...args)=>{
    const params=['document',...args.map(x=>JSON.stringify(x))].join(',');
    try {return await Promise.race([frame.executeJavaScript('('+fn.toString()+')('+params+')'),wait(600,null)]);}
    catch {return null;}
  };
  let rendered=false, measured=false, samples=0, reload=false, agentSamples=0, agentReload=false, firstFrame=false;
  const deadline=Date.now()+300000;
  while (!closing() && Date.now()<deadline) {
    const main=win.webContents.mainFrame;
    if (win.isVisible() && !win.isMinimized()) {
      const observed=await evaluate(main,reloadVisible);
      if (closing()) return;
      if (typeof observed==='boolean') {
        samples++;
        if (observed && !reload) {note('reload-visible');reload=true;}
        if (samples===1 || samples%5===0) note('reload-sample',{samples,seen:reload});
      }
      for (const frame of main.framesInSubtree) {
        if (frame.detached || frame.isDestroyed?.() || !codexFrame(frame.url)) continue;
        const observed=await evaluate(frame,reloadVisible,true);
        if (closing()) return;
        if (typeof observed!=='boolean') continue;
        agentSamples++;
        if (observed && !agentReload) {note('codex-reload-visible');agentReload=true;}
        if (agentSamples===1 || agentSamples%5===0) note('codex-reload-sample',{samples:agentSamples,seen:agentReload});
      }
      const final=!measured && panesRequested();
      if (final || (!measured && expiryWatch())) {
        let url=null,point=null;
        for (const frame of main.framesInSubtree) {
          if (frame.detached || frame.isDestroyed?.() || !markdownFrame(frame.url)) continue;
          url=frame.url;
          point=await evaluate(frame,previewPoint);
          if (closing()) return;
          if (point && !frame.detached && frame.url===url) break;
          point=null;
        }
        let review,reviewLayout;
        if (final && checkReview) {
          let hits=0;
          for(const frame of main.framesInSubtree) {
            if(frame.detached || frame.isDestroyed?.() || !usageFrame(frame.url)) continue;
            const href=frame.url,at=await evaluate(frame,usagePoint,href,layout);
            if (closing()) return;
            if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) continue;
            const size=await evaluate(main,inspectLayer,href,at,'usage-review');
            if (closing()) return;
            if (size?.width>0 && size.height>0 && !frame.detached && frame.url===href) {
              if(layout && at.controls?.length===3) {
                reviewLayout=[];
                for(const control of at.controls) {
                  if(control==='scroll'||control==='unproven'){reviewLayout.push(control);continue;}
                  const outer=await evaluate(main,inspectLayer,href,control,'usage-review');
                  if(closing()) return;
                  reviewLayout.push(outer?.width>0 && outer.height>0?'visible':'unproven');
                }
              }
              if(!frame.detached && frame.url===href) hits++;
            }
          }
          review=hits===1 && win.isVisible() && !win.isMinimized();
        }
        const extra=expiryRetry && expiryWatch() ?
          {sidebarRetry:await expiryRetry(main,evaluate,{usageFrame,inspectLayer})} : {};
        const panes=await evaluate(main,paneGeometry,url,point);
        if (closing()) return;
        if (!final) {
          if (panes && win.isVisible() && !win.isMinimized()) {
            note('expiry-geometry',{panes,...extra});
            if (!firstFrame) {firstFrame=true;marker('expiry-first-frame');}
          } else note('expiry-frame-missed');
        } else if (panes) {
          note('pane-geometry',{panes,review,...extra,...(review && layout ? {reviewLayout}:{})});
          marker('panes');
          measured=true;
        }
      }
      if (!rendered) {
        for (const frame of main.framesInSubtree) {
          if (frame.detached || frame.isDestroyed?.() || !markdownFrame(frame.url)) continue;
          const url=frame.url, p=await evaluate(frame,previewPoint);
          if (closing()) return;
          if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          const size=await evaluate(main,inspectLayer,url,p);
          if (closing()) return;
          if (!size || size.width<=0 || size.height<=0 || frame.detached || frame.url!==url) continue;
          note(stage==='after'?'restored-preview-rendered':'dirty-preview-rendered',size);
          marker('preview-rendered');
          rendered=true;
          break;
        }
      }
    }
    await wait(320);
  }
}
module.exports={usageFrame,usagePoint,restoreWatchMs,requiresReview,stableReview,codexFrame,inspectLayer,observeCodex,isolateProtocol,observeWorkbench,observeLifetime,markdownFrame,previewPoint,reloadVisible,paneGeometry,visiblePair};

// Supplemental, disconnected QA only. Never open a tab, call a service, read a
// document, or record an extension's identifiers, session value or URL here.
function startupContext(vscode, env, sample, active) {
  const {window,workspace}=vscode;
  const kind=tab=>{
    const i=tab?.input;
    if (!i) return 'none';
    if (i.uri?.scheme==='file' && i instanceof vscode.TabInputText)
      return i.uri.fsPath.toLowerCase()===sample.toLowerCase()?'sample-text':'local-text';
    if (i.uri?.scheme==='file' && i instanceof vscode.TabInputCustom)
      return i.viewType==='vscode.markdown.preview.editor'?'preview':'local-custom';
    if (i.uri?.scheme==='untitled') return 'untitled';
    if (String(i.viewType).endsWith('editorlm.welcome')) return 'welcome';
    if (String(i.viewType).endsWith('editorlm.initializing')) return 'initializing';
    return i instanceof vscode.TabInputWebview?'webview':'other';
  };
  const editor=window.activeTextEditor?.document.uri;
  const groups=window.tabGroups.all;
  const trusted=workspace.isTrusted===true, folder=!!workspace.workspaceFolders?.length;
  const workspaceFile=!!workspace.workspaceFile;
  const local=editor?.scheme==='file';
  const documentInView=trusted && !folder && !workspaceFile &&
    (!groups.some(g=>g.activeTab)?local:groups.some(g=>['sample-text','local-text','local-custom','preview'].includes(kind(g.activeTab))));
  return {trusted,folder,workspaceFile,documentInView,coreActive:active===true,
    session:!!env.EDITORLM_DESKTOP_SESSION_FILE, owner:!!env.EDITORLM_DESKTOP_OWNER,
    waitChat:env.EDITORLM_DESKTOP_WAIT_CHAT==='1',openingEvidence:!!env.EDITORLM_DESKTOP_OPENING_EVIDENCE,
    activeEditor:local?(editor.fsPath.toLowerCase()===sample.toLowerCase()?'sample':'local'):editor?'other':'none',
    sampleVisible:window.visibleTextEditors.some(e=>e.document.uri.scheme==='file' &&
      e.document.uri.fsPath.toLowerCase()===sample.toLowerCase()),
    groups:groups.slice(0,4).map(g=>({active:g.isActive===true,selected:kind(g.activeTab),tabs:g.tabs.slice(0,8).map(kind)}))};
}

// A transport failure is an observation about the RPC, never a claim about
// the account status. Do not inspect request/response bodies or headers.
function billingEvent(topic, data) {
  const request=data?.request;
  if (request?.method!=='POST' ||
      !['/rest/v1/rpc/get_current_editorlm_credit_billing','/rest/v1/rpc/get_current_editorlm_billing_v2'].includes(request.path)) return;
  if (topic==='create') return 'attempt';
  if (topic==='error') return 'transport-error';
  if (topic!=='headers') return;
  const code=data.response?.statusCode;
  return code===200?'http-ok':[401,403].includes(code)?'denied':code===404?'not-found':'other-response';
}

function observeStartupContext(vscode, context, core, sample, note) {
  const dc=require('node:diagnostics_channel');
  let last='',changes=0,replies=0,stopped=false;
  const listeners=[];
  const sampleState=()=>{
    if (stopped || changes>=32) return;
    try {
      const state=startupContext(vscode,process.env,sample,core?.isActive);
      const key=JSON.stringify(state);
      if (last!==key) {last=key;changes++;note('lab-context',state);}
    } catch { if (!stopped) {stopped=true;note('lab-context-unavailable');} }
  };
  for (const tag of ['create','headers','error']) {
    const channel=dc.channel('undici:request:'+tag);
    const watch=data=>{
      // Diagnostics subscribers must never throw inside the observed call.
      try {
        if (stopped || replies>=24) return;
        const outcome=billingEvent(tag,data);
        if (outcome) {replies++;note('lab-billing-rpc',{outcome});}
      } catch {}
    };
    channel.subscribe(watch);
    listeners.push({dispose:()=>channel.unsubscribe(watch)});
  }
  sampleState();
  const timer=setInterval(sampleState,240);
  timer.unref?.();
  const groups=vscode.window.tabGroups;
  listeners.push(groups.onDidChangeTabs(sampleState),groups.onDidChangeTabGroups(sampleState),
    vscode.window.onDidChangeActiveTextEditor(sampleState),vscode.window.onDidChangeVisibleTextEditors(sampleState));
  const close=()=>{
    stopped=true;
    clearInterval(timer);
    while(listeners.length) listeners.pop().dispose();
  };
  const deadline=setTimeout(close,60000);
  deadline.unref?.();
  context.subscriptions.push({dispose(){clearTimeout(deadline);close();}});
}

// Runs inside an EditorLM frame in an isolated lab profile. Look only for
// fixed product markers. The terms screen can mask the account branch.
// A missing marker is unknown. No form input, account value or page text leaves this function.
function inspectStartupMarkers(doc, expected) {
  if (doc.location.href!==expected) return null;
  const frame=doc.getElementById('active-frame'), body=frame?.contentDocument;
  if (!body) return null;
  const nodes={}, one=selector=>{const hits=body.querySelectorAll(selector);return hits.length===1?hits[0]:null;};
  const plain=one('header.panel-head > p.warning');
  const nested=one('header.panel-head > #account-retry[role="alert"] > p.warning');
  if (plain && nested) return null;
  const warning=plain || nested;
  const fixed=warning?.lastChild?.nodeType===3 ? warning.lastChild.nodeValue : '';
  const active=one('header.panel-head > p.status.account-active');
  const project=one('header.panel-head > p.status:first-child');
  if (active && !warning) nodes.active=active;
  if (warning && !active) {
    if (fixed.startsWith('EditorLM could not verify your account status.') ||
        fixed.startsWith('EditorLM לא הצליח לבדוק את מצב החשבון.')) nodes.unavailable=warning;
    else if (warning.lang==='en' && warning.dir==='ltr' &&
        fixed.startsWith('The account linked to your saved sign-in could not be found.')) nodes.missing=warning;
    else if (['EditorLM account service is not configured.','שירות חשבון EditorLM אינו מוגדר.'].includes(fixed)) nodes.unconfigured=warning;
    else if (['Sign in to your EditorLM account.','התחבר לחשבון EditorLM שלך.'].includes(fixed)) nodes.signedOut=warning;
    else nodes.otherWarning=warning;
  }
  if (project) {
    if (['Project: not initialized','פרויקט: טרם הוגדר'].includes(project.textContent.trim())) nodes.uninitialized=project;
    if (['Project: initialized','פרויקט: מוגדר'].includes(project.textContent.trim())) nodes.initialized=project;
  }
  nodes.home=one('header.panel-head');
  nodes.install=one('#install-title');
  nodes.trust=one('#trust-heading');
  nodes.terms=one('#usage-review #usage-heading');
  nodes.setup=one('button[data-command="open-setup"]');
  nodes.loginForm=one('form[data-sign-in-command="editorlm-sign-in"]');
  nodes.retry=one('button[data-command="refresh-account"]');
  const missing=one('section[lang="en"][dir="ltr"] > h2');
  if (missing?.textContent.trim()==='Sign out and sign in again') nodes.missingStep=missing;
  const visible=e=>e?.isConnected && e.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    !e.closest('[hidden],[inert],[aria-hidden="true"]');
  const center=node=>{
    if (doc.visibilityState!=='visible' || body.visibilityState!=='visible' || !visible(frame) || !visible(node)) return null;
    const r=node.getBoundingClientRect(), box=frame.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;
    if (!r.width || !r.height || !node.contains(body.elementFromPoint(x,y))) return null;
    const px=box.left+(frame.clientLeft+x)*box.width/frame.offsetWidth;
    const py=box.top+(frame.clientTop+y)*box.height/frame.offsetHeight;
    if (!Number.isFinite(px) || !Number.isFinite(py) || doc.elementFromPoint(px,py)!==frame) return null;
    return {x:px,y:py};
  };
  return Object.entries(nodes).filter(([,node])=>!!node).map(([marker,node])=>({marker,point:center(node)}));
}

// Runs in the top-level workbench. Visibility requires both frame boundaries
// and a hit within the corresponding side bar or editor group.
function locateStartupMarkers(doc,expected,rows) {
  const frames=[...doc.querySelectorAll('iframe')].filter(f=>f.src===expected);
  if (doc.visibilityState!=='visible' || frames.length!==1) return [];
  const frame=frames[0];
  const shown=el=>el.isConnected && el.checkVisibility({opacityProperty:true,visibilityProperty:true}) &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]');
  if (!shown(frame)) return [];
  const r=frame.getBoundingClientRect();
  return rows.map(({point})=>{
    if (!point) return 'hidden';
    const x=r.left+(frame.clientLeft+point.x)*r.width/frame.offsetWidth;
    const y=r.top+(frame.clientTop+point.y)*r.height/frame.offsetHeight;
    if (!Number.isFinite(x) || !Number.isFinite(y) || doc.elementFromPoint(x,y)!==frame) return 'hidden';
    const inside=name=>[...doc.querySelectorAll(name)].some(el=>{
      const b=el.getBoundingClientRect();
      return shown(el) && x>=b.left && x<b.right && y>=b.top && y<b.bottom;
    });
    const side=inside('.part.sidebar'), group=inside('.editor-group-container');
    return side===group?'unlocated':side?'sidebar':'editor';
  });
}

const approvedMarkers=['home','active','missing','unavailable','signedOut','unconfigured','otherWarning',
  'uninitialized','initialized','install','trust','terms','setup','loginForm','retry','missingStep'];
function closedMarkers(rows,positions,exposed) {
  if (!Array.isArray(rows) || rows.length>approvedMarkers.length) return;
  const labels=rows.map(r=>r?.marker);
  if (!labels.every(x=>approvedMarkers.includes(x)) || new Set(labels).size!==labels.length) return;
  const markers={};
  for (let i=0;i<rows.length;i++) {
    const point=rows[i].point;
    const position=Array.isArray(positions) && positions.length===rows.length?positions[i]:undefined;
    markers[labels[i]]=exposed===true && Number.isFinite(point?.x) && Number.isFinite(point?.y) &&
      ['sidebar','editor'].includes(position)?position:'present-only';
  }
  return markers;
}

async function observeStartupMarkers(win,note) {
  const contents=win.webContents, end=Date.now()+55000;
  const valid=()=>!win.isDestroyed() && !contents.isDestroyed() &&
    /\/workbench\.html(?:[?#]|$)/.test(contents.getURL());
  const exposed=()=>valid() && win.isVisible() && !win.isMinimized();
  const evaluate=(frame,fn,...args)=>{
    const inputs=['document',...args.map(a=>JSON.stringify(a))].join(',');
    return Promise.race([frame.executeJavaScript('('+fn.toString()+')('+inputs+')'),wait(500,null)]);
  };
  let last='',changes=0;
  while(valid() && Date.now()<end && changes<32) {
    const main=contents.mainFrame, snapshots=[];
    let unavailable=0;
    const visible=exposed();
    for (const frame of main.framesInSubtree) {
      if (frame.detached || frame.isDestroyed?.() || !usageFrame(frame.url)) continue;
      if (snapshots.length+unavailable>=4) break;
      try {
        const expected=frame.url;
        const rows=await evaluate(frame,inspectStartupMarkers,expected);
        if (!closedMarkers(rows,[],false)) {unavailable++;continue;}
        const locations=visible && exposed()?await evaluate(main,locateStartupMarkers,expected,rows):[];
        if (!valid()) return;
        if (frame.detached || frame.url!==expected) {unavailable++;continue;}
        const markers=closedMarkers(rows,locations,visible && exposed());
        if (markers) snapshots.push(markers);else unavailable++;
      } catch {unavailable++;}
    }
    if (!valid()) return;
    const state={visible:visible && exposed(),snapshots,unavailable};
    const key=JSON.stringify(state);
    if (key!==last) {note('lab-surfaces',state);last=key;changes++;}
    await wait(250);
  }
}

Object.assign(module.exports,{startupContext,billingEvent,observeStartupContext,inspectStartupMarkers,
  locateStartupMarkers,closedMarkers,observeStartupMarkers});

// Local evidence only, pinned to the separately verified archives for this
// comparison. Service descriptors are installation inputs outside the VSIX.
const comparisonComponents=Object.freeze({
  '2.7.65':{count:818,bytes:22262499,
    vsixSha256:'ccb04635356d652794b1a1133ad5c99814d5b281e68a54357804bf59373b996b',
    tree:'0f1e001fc963f397996af4f4bec37859e7f8693d6b0a3defe20deaa70685663c'},
  '2.8.0':{count:856,bytes:23097779,
    vsixSha256:'96e21e429a58e79532a16fc5926ab8c5be2728ca8821e08e597f39958adb0acb',
    tree:'bbe6127c40b6a039e456b3e0b965844a9e48bec45dc60f16616c7ebd9d1a5a59'},
  '2.8.60000':{count:856,bytes:23097789,
    vsixSha256:'eb4ad7e5718bd061020700741587f76bd20e0556f1a50030939af62b6d1a7c27',
    tree:'32db2bcc0d742f1a59d4d7b43e7715d38171da1f854572a3c71fc3a84aade2a0'}
});
// Inventory observations are a separate, non-release experiment on a
// disposable upgrade. The default observer still requires the exact tree.
const inventoryHash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
function inventoryCheck(ok,code) {
  if (!ok) throw Object.assign(Error(code),{labError:code});
}
const previousIcon='resources/pdf-viewer/assets/pdf.js/web/images/toolbarButton-sidebarToggle.svg';
const previousIconHash='88098d3e47fd921122c5263dce50ee67c662c9cb65908be0481891dfe521a6c5';
const overlayTree='389247c7d9af9b0f5f12ed46464ae00c6cb41fa20f6101422cc713c63d45ee18';
const byName=([a],[b])=>a<b?-1:a>b?1:0;
function inventoryReference(version,encoded) {
  const spec=comparisonComponents[version];
  inventoryCheck(['2.7.65','2.8.0'].includes(version) && typeof encoded==='string' &&
    encoded.length<110000 && /^[A-Za-z0-9+/]+=*$/.test(encoded),'inventory-reference');
  let raw;
  try {raw=require('node:zlib').gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:200000}).toString('utf8');}
  catch {inventoryCheck(false,'inventory-reference');}
  const rows=raw.split('\n').map(line=>[line.slice(65),line.slice(0,64)]).sort(byName);
  inventoryCheck(rows.length===spec.count && inventoryHash(JSON.stringify(rows))===spec.tree,'inventory-reference');
  return rows;
}
function compareInventory(version,reference,entries,oldBytes) {
  const spec=comparisonComponents[version];
  inventoryCheck(['2.7.65','2.8.0'].includes(version) && Array.isArray(reference) &&
    reference.length===spec.count && inventoryHash(JSON.stringify(reference))===spec.tree,'inventory-reference');
  const expected=new Map(reference), actual=new Map(entries);
  inventoryCheck(actual.size===entries.length && expected.size===spec.count,'inventory-duplicate');
  const matched=reference.filter(([name,hash])=>actual.get(name)===hash).length;
  const missing=reference.filter(([name])=>!actual.has(name)).length;
  const changed=spec.count-matched-missing,extra=entries.length-matched-changed;
  const tree=inventoryHash(JSON.stringify(entries));
  const exact=matched===spec.count && extra===0 && tree===spec.tree;
  const legacyAssetPresent=version==='2.8.0' && oldBytes===1560 && actual.get(previousIcon)===previousIconHash;
  const onlyPriorIcon=legacyAssetPresent && extra===1 && matched===856 && !missing && !changed && tree===overlayTree;
  return {version,expected:spec.count,physical:entries.length,matched,missing,changed,extra,tree,
    exact,legacyAssetPresent,onlyPriorIcon,eligibleForObservation:exact || onlyPriorIcon};
}
function observedComponent(dir,version) {
  return readComponent(dir,version);
}
function inspectInstalled(dir,version,reference,record) {
  inventoryCheck(typeof record==='function' && Array.isArray(reference),'inventory-input');
  return readComponent(dir,version,{reference,record});
}
function readComponent(dir,version,audit) {
  const fs=require('node:fs'),crypto=require('node:crypto');
  const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
  const spec=Object.hasOwn(comparisonComponents,version) && comparisonComponents[version];
  const receiptPath=path.join(dir,'out/editorlm-access/shared-extension-receipt.json');
  if (!spec || !fs.lstatSync(receiptPath).isFile()) inventoryCheck(false,'inventory-receipt-absent');
  const receipt=JSON.parse(fs.readFileSync(receiptPath,'utf8').replace(/^\uFEFF/,''));
  if (receipt.version!==version || receipt.files!==spec.count || receipt.vsixSha256!==spec.vsixSha256 ||
      receipt.vsixBytes!==spec.bytes) inventoryCheck(false,'inventory-receipt');
  const root=path.join(dir,'extensions/editorlm');
  const entries=[];
  let oldBytes;
  const collect=(folder,prefix='')=>{
    if (!fs.lstatSync(folder).isDirectory() || path.relative(fs.realpathSync.native(folder),folder))
      inventoryCheck(false,'inventory-path');
    for (const leaf of fs.readdirSync(folder)) {
      const file=path.join(folder,leaf), info=fs.lstatSync(file);
      if (info.isDirectory()) {collect(file,prefix+leaf+'/');continue;}
      inventoryCheck(info.isFile() && !path.relative(fs.realpathSync.native(file),file),'inventory-entry');
      if (!prefix && ['desktop-service.json','desktop-ocr.json'].includes(leaf)) continue;
      inventoryCheck(entries.length<spec.count+(audit?64:0) && info.size<=64*1024*1024,'inventory-size');
      if (prefix+leaf===previousIcon) oldBytes=info.size;
      entries.push([prefix+leaf,sha(fs.readFileSync(file))]);
    }
  };
  collect(root);
  entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
  const tree=sha(JSON.stringify(entries)), extensionJs=entries.find(([name])=>name==='out/src/extension.js')?.[1];
  if (audit) {
    const inventory=compareInventory(version,audit.reference,entries,oldBytes);
    audit.record(inventory);
    inventoryCheck(inventory.eligibleForObservation && extensionJs,'inventory-unexpected-files');
    return {...spec,extensionJs,inventory};
  }
  inventoryCheck(extensionJs && entries.length===spec.count && tree===spec.tree,'inventory-tree');
  return {...spec,extensionJs};
}
Object.assign(module.exports,{observedComponent,inspectInstalled,inventoryReference,compareInventory});
