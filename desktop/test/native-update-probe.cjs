// Copied only into disposable --native-test bundles, never into an installer.
'use strict';
const {app,session}=require('electron');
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
function install(root){
  if(process.env.GITHUB_ACTIONS!=='true')throw Error('Native update probe requires an isolated CI runner');
  const resultFile=path.join(root,'editorlm-native-update-window.json');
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
        const root=componentRoot(app.getPath('userData'),'native-test');
        await fs.promises.mkdir(root,{recursive:true});
        const sample=await fs.promises.mkdtemp(path.join(root,'icons-'));
        try {
          const theme=path.join(sample,'theme-seti');
          await fs.promises.symlink(path.join(app.getAppPath(),'extensions','theme-seti'),theme,process.platform==='win32'?'junction':'dir');
          const font=require('node:url').pathToFileURL(path.join(theme,'icons','seti.woff'));
          const url='vscode-file://vscode-app'+font.pathname;
          const loaded=await contents.executeJavaScript(`new FontFace('EditorLMSetiProbe','url('+JSON.stringify(${JSON.stringify(url)})+')').load().then(f=>f.status)`);
          if(loaded!=='loaded')throw Error('component_icon_font_not_loaded');
        } finally {await fs.promises.rm(sample,{recursive:true,force:true});}
        fs.writeFileSync(resultFile,JSON.stringify({passed:true,closeReleasedWait:true,retryDismissedResult:true,componentRestartRetry:true,componentIconFontLoaded:true,platform:process.platform,isolatedSession:true,phase:dom.phase,percent:dom.percent,realEditorProtocolActive:true}));
        console.log('EDITORLM_NATIVE_UPDATE_WINDOW_PASS');
      }catch(error){
        const reason=/^(?:component_|update_|missing_)[A-Za-z_]+$/.test(error.message)?error.message:'native_probe_failed';
        fs.writeFileSync(resultFile,JSON.stringify({passed:false,platform:process.platform,reason}));
        app.exit(1);
      }finally{view?.close();}
    },1000);
  }));
}
module.exports={install};
