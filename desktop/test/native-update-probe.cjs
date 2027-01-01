// Copied only into disposable --native-test bundles, never into an installer.
'use strict';
const fs=require('node:fs'),path=require('node:path');
// Exercise actual preload IPC, rather than closing a window from the test's
// main process. A timed-out result can stay open while the user tries again.
async function verifyRetry(view) {
  const {showUpdateProgress,downloadProgress}=require('./update-progress.cjs');
  const {waitForUpdateStep}=require('./manual-update.cjs');
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const requireClosed=async candidate=>{
    for(let i=0;i<60;i++){
      if(candidate.signal.aborted && candidate.window.isDestroyed())return;
      await delay(50);
    }
    throw Error('update_window_not_closed');
  };
  const getPhase=async (candidate,phase)=>{
    const contents=candidate.window.webContents;
    for(let i=0;i<40;i++){
      const result=await contents.executeJavaScript(`({
        phase:document.body.dataset.phase,
        countdown:document.getElementById('amount').textContent,
        file:!document.getElementById('showFile').hidden,
        restart:(()=>{const button=document.getElementById('restart'),rect=button.getBoundingClientRect();
          return !button.hidden && !button.disabled && rect.width>0 && rect.height>0 &&
            rect.top>=0 && rect.bottom<=innerHeight && rect.left>=0 && rect.right<=innerWidth;})(),
        progress:!document.getElementById('progress').hidden,
        percent:document.getElementById('progress').hasAttribute('value'),
        close:document.getElementById('close').getBoundingClientRect().bottom<=innerHeight
      })`);
      if(result.phase===phase)return result;
      await delay(50);
    }
    throw Error('missing_'+phase);
  };
  const start=()=>showUpdateProgress({version:'9.9.9',bytes:256,unsigned:true});
  let timedOut,retry,component;
  let requests=0;
  const offerRestart=async()=>{
    const candidate=showUpdateProgress({version:'9.9.9',bytes:256,unsigned:false});
    component=candidate;
    await candidate.ready;
    // Exercise the real preload and buttons without restarting the CI process.
    candidate.finish('componentReady',undefined,async()=>++requests===1?'saveIncomplete':'requested');
    const visible=await getPhase(candidate,'componentReady');
    if(!visible.restart || !visible.close || visible.progress || visible.file || downloadProgress())
      throw Error('component_restart_not_visible');
    return candidate.window.webContents;
  };
  try{
    const pending=waitForUpdateStep(view.signal,new Promise(()=>{}))
      .then(()=>false,error=>error.name==='AbortError');
    await view.window.webContents.executeJavaScript("setTimeout(()=>document.getElementById('close').click(),0);true");
    await requireClosed(view);
    if(!await pending || downloadProgress())throw Error('update_cancel_still_busy');
    timedOut=start();
    await timedOut.ready;
    timedOut.update({phase:'waitingWindows',windows:true,waitUntil:Date.now()+180000});
    const waiting=await getPhase(timedOut,'waitingWindows');
    if(!waiting.countdown || waiting.percent || !waiting.progress || !waiting.close || waiting.file)
      throw Error('update_wait_not_actionable');
    timedOut.finish('windowsTimeout',()=>{});
    const result=await getPhase(timedOut,'windowsTimeout');
    if(downloadProgress() || !result.file || result.progress || !result.close)throw Error('update_timeout_still_busy');
    retry=start();
    await retry.ready;
    await requireClosed(timedOut);
    retry.update({phase:'downloading',bytes:64});
    const resumed=await getPhase(retry,'downloading');
    if(!resumed.close || !resumed.progress || downloadProgress()?.percent!==25)throw Error('update_retry_failed');
    retry.close();
    await requireClosed(retry);
    if(downloadProgress())throw Error('update_retry_still_busy');
    const deferred=await offerRestart();
    await deferred.executeJavaScript("setTimeout(()=>document.getElementById('close').click(),0);true");
    await requireClosed(component);
    if(requests)throw Error('component_defer_restarted');
    const resultPage=await offerRestart();
    const clickRestart=()=>resultPage.executeJavaScript("setTimeout(()=>document.getElementById('restart').click(),0);true");
    await clickRestart();
    const refused=await getPhase(component,'saveIncomplete');
    if(requests!==1 || !refused.restart || !refused.close || refused.progress)throw Error('component_save_retry_failed');
    await clickRestart();
    await requireClosed(component);
    if(requests!==2 || downloadProgress())throw Error('component_restart_failed');
  }finally{
    timedOut?.close();
    retry?.close();
    component?.close();
  }
}

// Exercise the adapter from this build, including the shell's private
// MessagePort. Only the provider markup and panel lifecycle are synthetic.
function hiddenAssistantExpression(frame,workbench){
  function section(text,start,end){
    const i=text.indexOf(start),j=text.indexOf(end,i+start.length);
    if(i<0||j<i||j-i>24000||text.indexOf(start,i+start.length)>=0)throw Error('hidden_assistant_anchor');
    return text.slice(i,j);
  }
  const shell=[
    section(frame,'const getActiveFrame =','\n\t\t/**\n\t\t * @template T'),
    section(frame,'const nativeCall =','const defaultStyles ='),
    section(frame,'const hostMessaging =','const unloadMonitor ='),
    section(frame,'const postSize =','const resizeObserver ='),
    section(workbench,'const editorlmAssistantViews=',';\n/*!')+';'
  ].join('\n');
  const methods=[
    section(workbench,'async _send(e,t,i=[])','_createElement(e,t)'),
    section(workbench,'doPostMessage(e,t,i=[]){','on(e,t){')
  ].join(',\n');
  if(!shell.includes('function macAssistantViews(')||!shell.includes('function editorlmControls(')||
     !shell.includes('...editorlmFrame?.state')||!methods.includes('this._messagePort.postMessage({channel:e,args:t}'))
    throw Error('hidden_assistant_adapter');
  return '('+hiddenFrameCase.toString()
    .replace('/* bundle:wrapper */',()=>shell).replace('/* bundle:port */',()=>methods)+')()';
}

async function hiddenFrameCase(){
  const start=performance.now();
  const visibilityBefore=document.visibilityState;
  const onElectron=true;
  const searchParams=new URLSearchParams({extensionId:'openai.chatgpt',editorlmAssistant:'1',editorlmProvider:'codex'});
  const newFrame=document.createElement('iframe');
  newFrame.id='active-frame';newFrame.width='350';newFrame.height='280';
  document.body.appendChild(newFrame);
  const {contentDocument,contentWindow}=newFrame,docEl=contentDocument.documentElement;
  docEl.style.height='100%';
  contentDocument.body.innerHTML='<button type="button">?</button>';
  /* bundle:wrapper */
  const wrapper={element:newFrame,_state:{type:1},_messagePort:hostMessaging.channel.port2,
    /* bundle:port */
  };
  const id='chatgpt.sidebarView',ignore=()=>({dispose(){}});
  const overlay={providedViewType:id,extension:{id:{value:'openai.chatgpt'}},_webview:{value:wrapper},onDidDispose:ignore};
  const panel={id,_webview:{value:overlay},isBodyVisible:()=>true,onDidChangeBodyVisibility:ignore,onDispose:ignore};
  let observe;
  const resolved=editorlmAssistantViews.watch(panel,overlay,fn=>{observe=fn;return ignore();});
  if(!resolved)throw Error('hidden_assistant_provider');
  editorlmFrame=editorlmControls(newFrame,contentDocument,contentWindow,postSize);
  let stage=0,visibilityAtReply,replyMs,cover;
  const width=docEl.offsetWidth,height=docEl.offsetHeight;
  try {
    return await new Promise((resolve,reject)=>{
      // Flush another same-size layout after the native listener checked
      // the help-only panel, then again after the covered login is mounted.
      hostMessaging.onMessage('editorlm-check-assistant',(_event,request)=>{
        if(request?.cancel===false)postSize();
      });
      wrapper._messagePort.onmessage=({data:{channel,data}})=>{
        try {
          if(channel!=='updated-intrinsic-content-size'||width!==data.width||height!==data.height||
              !width||!height||data.editorlmInteractive!==(stage===3))throw Error('hidden_assistant_sequence');
          overlay.intrinsicContentSize=data;
          observe({readObservable:value=>value});
          if(stage===0){
            stage=1;
            resolved();
            editorlmAssistantViews.wait('codex').then(ready=>{
              if(!ready||stage!==4)return reject(Error('hidden_assistant_unready'));
              resolve({synthetic:true,privatePort:true,helpRejected:true,coveredRejected:true,
                loginUsable:true,sameDimensions:true,visibilityBefore,visibilityAtReply,replyMs});
            },reject);
          }else if(stage===1){
            stage=2;
            contentDocument.body.innerHTML='<div class="fixed inset-0"><div class="wrap-anywhere">'+
              '<button type="button" class="w-full" style="width:180px;height:36px">Sign in</button></div></div>'+
              '<div id="cover" style="position:fixed;inset:0;background:white;z-index:10"></div>';
            cover=contentDocument.getElementById('cover');
            if(contentDocument.elementFromPoint(22,22)!==cover)throw Error('hidden_assistant_cover');
            queueMicrotask(postSize);
          }else if(stage===2){
            stage=3;
            cover.remove();
          }else{
            stage=4;
            visibilityAtReply=document.visibilityState;
            replyMs=performance.now()-start;
          }
        }catch(error){reject(error);}
      };
      postSize();
    });
  }finally{
    editorlmFrame?.dispose();
    hostMessaging.channel.port1.close();hostMessaging.channel.port2.close();
    newFrame.remove();
  }
}

async function hiddenAssistantWindow(BrowserWindow,isolated,expression){
  const start=performance.now(),timeoutMs=10000;
  let win,timer,shown=false,focused=false,didFinishLoadMs,proof;
  isolated.webRequest.onBeforeRequest((request,complete)=>complete({cancel:request.url!=='about:blank'}));
  try{
    win=new BrowserWindow({show:false,webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false}});
    win.on('show',()=>{shown=true;});
    win.on('focus',()=>{focused=true;});
    const contents=win.webContents;
    contents.setWindowOpenHandler(()=>({action:'deny'}));
    contents.once('did-finish-load',()=>{didFinishLoadMs=performance.now()-start;});
    const snapshot=()=>({visible:win.isVisible(),focused:win.isFocused()});
    const run=async()=>{
      await win.loadURL('about:blank');
      if(contents.session!==isolated||contents.getURL()!=='about:blank'||didFinishLoadMs===undefined)
        throw Error('hidden_assistant_load');
      const before=snapshot();
      const sample=await contents.executeJavaScript(expression);
      return {before,after:snapshot(),sample,timeoutMs,didFinishLoadMs,elapsedMs:performance.now()-start};
    };
    proof=await Promise.race([run(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('hidden_assistant_timeout')),timeoutMs);
    })]);
  }finally{
    clearTimeout(timer);
    try{if(win&&!win.isDestroyed())win.destroy();}
    finally{isolated.webRequest.onBeforeRequest(null);}
  }
  if(shown||focused||!win.isDestroyed())throw Error('hidden_assistant_presentation');
  return {...proof,shown,focused,destroyed:true};
}

function assertHiddenAssistant(result){
  const assert=require('node:assert/strict');
  assert.deepEqual(Object.keys(result).sort(),
    ['after','before','destroyed','didFinishLoadMs','elapsedMs','focused','sample','shown','timeoutMs']);
  for(const state of [result.before,result.after])assert.deepEqual(state,{visible:false,focused:false});
  assert.equal(result.shown,false);
  assert.equal(result.focused,false);
  assert.equal(result.destroyed,true);
  const {visibilityBefore,visibilityAtReply,replyMs,...checks}=result.sample;
  for(const visibility of [visibilityBefore,visibilityAtReply])assert.ok(['visible','hidden'].includes(visibility));
  assert.deepEqual(checks,{synthetic:true,privatePort:true,helpRejected:true,coveredRejected:true,
    loginUsable:true,sameDimensions:true});
  for(const ms of [result.didFinishLoadMs,result.elapsedMs,replyMs])assert.ok(Number.isFinite(ms)&&ms>=0);
  assert.equal(result.timeoutMs,10000);
  assert.ok(result.didFinishLoadMs<=result.elapsedMs&&result.elapsedMs<=result.timeoutMs);
  assert.ok(replyMs<=result.elapsedMs);
}

function install(root){
  if(process.env.GITHUB_ACTIONS!=='true')throw Error('Native update probe requires an isolated CI runner');
  const {app,session,BrowserWindow}=require('electron');
  const resultFile=path.join(root,'editorlm-native-update-window.json');
  const checkAssistant=process.platform==='darwin'&&fs.existsSync(path.join(root,'mac-hidden-test.request'));
  // Stop exactly the disposable instance that opened the test workbench.
  // An OS URL-handler process must not consume the request.
  const quit=path.join(root,'finish-native-'+process.pid);
  app.on('web-contents-created',(_event,contents)=>contents.on('did-finish-load',()=>{
    if(!contents.getURL().includes('/workbench.html'))return;
    fs.writeFileSync(path.join(root,'workbench-pid'),String(process.pid));
    const timer=setInterval(()=>{if(fs.existsSync(quit))app.exit(0);},150);
    timer.unref();
    contents.once('destroyed',()=>clearInterval(timer));
  }));
  // The first workbench exercises the window before the lease renewal can relaunch the editor.
  if(fs.existsSync(resultFile))return;
  let started=false;
  app.on('web-contents-created',(_event,contents)=>contents.on('did-finish-load',()=>{
    if(started||!contents.getURL().includes('/workbench.html'))return;
    started=true;
    setTimeout(async()=>{
      let view;
      try{
        // The real Code - OSS file protocol restrictions are active at this point.
        view=require('./update-progress.cjs').showUpdateProgress({version:'9.9.9',bytes:256,unsigned:true});
        await view.ready;
        view.update({phase:'downloading',bytes:128});
        await new Promise(resolve=>setTimeout(resolve,150));
        const dom=await view.window.webContents.executeJavaScript('({phase:document.body.dataset.phase,version:document.getElementById("version").textContent,percent:document.getElementById("progress").value,message:document.getElementById("message").textContent})');
        const isolated=view.window.webContents.session===session.fromPartition('editorlm-update');
        if(!isolated||dom.phase!=='downloading'||dom.version!=='9.9.9'||dom.percent!==50||!dom.message)throw Error('update_window_not_rendered');
        await verifyRetry(view);
        const {componentRoot}=require('./updates.cjs');
        const iconsRoot=componentRoot(app.getPath('userData'),'native-test');
        await fs.promises.mkdir(iconsRoot,{recursive:true});
        const sample=await fs.promises.mkdtemp(path.join(iconsRoot,'icons-'));
        try {
          const theme=path.join(sample,'theme-seti');
          await fs.promises.symlink(path.join(app.getAppPath(),'extensions','theme-seti'),theme,process.platform==='win32'?'junction':'dir');
          const font=require('node:url').pathToFileURL(path.join(theme,'icons','seti.woff'));
          const url='vscode-file://vscode-app'+font.pathname;
          const loaded=await contents.executeJavaScript(`new FontFace('EditorLMSetiProbe','url('+JSON.stringify(${JSON.stringify(url)})+')').load().then(f=>f.status)`);
          if(loaded!=='loaded')throw Error('component_icon_font_not_loaded');
        } finally {await fs.promises.rm(sample,{recursive:true,force:true});}
        let hiddenAssistant;
        if(checkAssistant){
          if(process.arch!=='arm64')throw Error('hidden_assistant_platform');
          const out=path.join(app.getAppPath(),'out/vs/workbench');
          const expression=hiddenAssistantExpression(
            fs.readFileSync(path.join(out,'contrib/webview/browser/pre/index.html'),'utf8'),
            fs.readFileSync(path.join(out,'workbench.desktop.main.js'),'utf8'));
          const ephemeral=session.fromPartition('editorlm-hidden-'+process.pid,{cache:false});
          hiddenAssistant=await hiddenAssistantWindow(BrowserWindow,ephemeral,expression);
          assertHiddenAssistant(hiddenAssistant);
        }
        fs.writeFileSync(resultFile,JSON.stringify({passed:true,closeReleasedWait:true,retryDismissedResult:true,componentRestartRetry:true,componentIconFontLoaded:true,platform:process.platform,isolatedSession:true,phase:dom.phase,percent:dom.percent,realEditorProtocolActive:true,hiddenAssistant}));
        console.log('EDITORLM_NATIVE_UPDATE_WINDOW_PASS');
      }catch(error){
        const reason=/^(?:component_|update_|missing_|hidden_assistant_)[A-Za-z_]+$/.test(error.message)?error.message:'native_probe_failed';
        fs.writeFileSync(resultFile,JSON.stringify({passed:false,platform:process.platform,reason}));
        app.exit(1);
      }finally{view?.close();}
    },1000);
  }));
}
module.exports={install,hiddenAssistantWindow,hiddenAssistantExpression,assertHiddenAssistant};
