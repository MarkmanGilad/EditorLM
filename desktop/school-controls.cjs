// Local compatibility extension for the 2.7.34 pilot. The next Desktop release
// owns these commands in its own panel. Never override the built-in editor.
'use strict';
const vscode=require('vscode');
const {desktopSessionFile,desktopSession}=require('./out/src/gateway/desktopSession.js');
const {connectClassroom,manageSchool,schoolStatus}=require('./out/src/ui/schoolMcp.js');
const {desktopSchoolHome,desktopSchoolNode,changeSchool}=require('./out/src/integrations/schoolMcp.js');
const {join}=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');

async function activate(context) {
  if(!desktopSessionFile() || vscode.extensions.getExtension('editorlm.editorlm')?.packageJSON.version!=='2.7.34')return;
  async function refresh() {
    const info=await schoolStatus();
    await vscode.commands.executeCommand('setContext','editorlm.schoolPilot',!!info && !info.conflict);
    await vscode.commands.executeCommand('setContext','editorlm.schoolConnected',!!info?.version);
  }
  const command=(name,action)=>context.subscriptions.push(vscode.commands.registerCommand('editorlm.schoolPilot.'+name,async()=>{
    if(!vscode.workspace.isTrusted || !desktopSessionFile())return;
    try {await action();}
    catch {void vscode.window.showWarningMessage('לא ניתן לשנות את חיבור בית הספר. בדקו את ההתקנה המקומית.');}
    finally {await refresh();}
  }));
  command('classroom',()=>connectClassroom(context.extensionPath,true));
  command('update',()=>manageSchool(context.extensionPath,false,true));
  command('disable',()=>manageSchool(context.extensionPath,true,true));
  command('enable',async()=>{
    if(!await desktopSession('session'))return;
    const home=desktopSchoolHome();
    const manifest=JSON.parse(await fs.readFile(join(context.extensionPath,'local-manifest.json'),'utf8'));
    const directory=join(home,'school-mcp','0.7.0');
    if(!(await fs.lstat(directory)).isDirectory()) throw Error('unsafe');
    const bundle={};
    for(const name of (await fs.readdir(directory)).sort()){
      const file=join(directory,name);
      const stat=await fs.lstat(file);
      if(!stat.isFile() || stat.size>2000000)throw Error('unsafe');
      bundle[name]=(await fs.readFile(file)).toString('base64');
    }
    if(crypto.createHash('sha256').update(JSON.stringify(bundle)).digest('hex')!==manifest.sha256)throw Error('invalid');
    await changeSchool(home,{command:await desktopSchoolNode(),release:{manifest,bundle,keys:new Map()}});
    void vscode.window.showInformationMessage('חיבור בית הספר הופעל. טען את חלון EditorLM מחדש.');
  });
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(refresh));
  await refresh();
}
module.exports={activate};
