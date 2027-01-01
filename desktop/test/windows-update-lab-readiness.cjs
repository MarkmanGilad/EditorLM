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
        login:true,editable:false,width:size.width,height:size.height});
      marker('usable');
      return;
    }
    await wait(220);
  }
}
module.exports={codexFrame,inspectLayer,observeCodex,isolateProtocol};
