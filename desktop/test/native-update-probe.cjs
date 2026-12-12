// Copied only into disposable --native-test bundles, never into an installer.
'use strict';
const {app,session}=require('electron');
const fs=require('node:fs'),path=require('node:path');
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
        fs.writeFileSync(resultFile,JSON.stringify({passed:true,componentIconFontLoaded:true,platform:process.platform,isolatedSession:true,phase:dom.phase,percent:dom.percent,realEditorProtocolActive:true}));
        console.log('EDITORLM_NATIVE_UPDATE_WINDOW_PASS');
      }catch{
        fs.writeFileSync(resultFile,JSON.stringify({passed:false,platform:process.platform}));
        app.exit(1);
      }finally{view?.close();}
    },1000);
  }));
}
module.exports={install};
