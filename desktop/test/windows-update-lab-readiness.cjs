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
function usagePoint(doc,expected) {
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
  return doc.elementFromPoint(at.x,at.y)===frame?at:null;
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
async function observeWorkbench(win,note,marker,stage,closing,panesRequested=()=>false,checkReview=false) {
  const evaluate=async (frame,fn,...args)=>{
    const params=['document',...args.map(x=>JSON.stringify(x))].join(',');
    try {return await Promise.race([frame.executeJavaScript('('+fn.toString()+')('+params+')'),wait(600,null)]);}
    catch {return null;}
  };
  let rendered=false, measured=false, samples=0, reload=false, agentSamples=0, agentReload=false;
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
      if (!measured && panesRequested()) {
        let url=null,point=null;
        for (const frame of main.framesInSubtree) {
          if (frame.detached || frame.isDestroyed?.() || !markdownFrame(frame.url)) continue;
          url=frame.url;
          point=await evaluate(frame,previewPoint);
          if (closing()) return;
          if (point && !frame.detached && frame.url===url) break;
          point=null;
        }
        let review;
        if (checkReview) {
          let hits=0;
          for(const frame of main.framesInSubtree) {
            if(frame.detached || frame.isDestroyed?.() || !usageFrame(frame.url)) continue;
            const href=frame.url,at=await evaluate(frame,usagePoint,href);
            if (closing()) return;
            if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) continue;
            const size=await evaluate(main,inspectLayer,href,at,'usage-review');
            if (closing()) return;
            if (size?.width>0 && size.height>0 && !frame.detached && frame.url===href) hits++;
          }
          review=hits===1 && win.isVisible() && !win.isMinimized();
        }
        const panes=await evaluate(main,paneGeometry,url,point);
        if (closing()) return;
        if (panes) {
          note('pane-geometry',{panes,review});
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
