// Private pilot only. The full School integration owns its panel on newer releases.
'use strict';
const vscode=require('vscode');
const {desktopSessionFile,desktopSession}=require('./out/src/gateway/desktopSession.js');
const {connectClassroom,manageSchool,schoolStatus}=require('./out/src/ui/schoolMcp.js');
const {desktopSchoolHome,desktopSchoolNode,changeSchool}=require('./out/src/integrations/schoolMcp.js');
const {join}=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const {readBuildTrust}=require('./out/src/capabilities/trust.js');

async function activate(context) {
  const base=context.extension.packageJSON.editorlmBaseVersion;
  if(!desktopSessionFile() || !['2.7.34','2.7.39'].includes(base)
      || vscode.extensions.getExtension('editorlm.editorlm')?.packageJSON.version!==base)return;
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
    const root=join(home,'school-mcp');
    if(!(await fs.lstat(root)).isDirectory()) throw Error('unsafe');
    const installed=(await fs.readdir(root)).filter(v=>/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v));
    const [version]=installed.sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
    if(!version)throw Error('missing');
    const directory=join(root,version);
    if(!(await fs.lstat(directory)).isDirectory()) throw Error('unsafe');
    const bundle=Object.create(null), names=(await fs.readdir(directory)).sort();
    if(names.length!==16)throw Error('invalid');
    let bytes=0;
    for(const name of names){
      const file=join(directory,name);
      const stat=await fs.lstat(file);
      bytes+=stat.size;
      if(!stat.isFile() || bytes>2000000)throw Error('unsafe');
      bundle[name]=(await fs.readFile(file)).toString('base64');
    }
    // The first pilot can be checked against the immutable pin in the verified client.
    // Subsequent installations require their original signed receipt and the client's build trust.
    let manifest;
    if(version==='0.7.0'){
      const raw=Buffer.from(JSON.stringify(bundle));
      manifest={kind:'editorlm.school-mcp.v1',version,sha256:crypto.createHash('sha256').update(raw).digest('hex'),bytes:raw.length,signature:''};
    }else{
      const file=join(root,version+'.manifest.json'), info=await fs.lstat(file);
      if(!info.isFile() || info.size>4096)throw Error('invalid');
      manifest=JSON.parse(await fs.readFile(file,'utf8'));
      if(manifest.version!==version || Object.hasOwn(manifest,'classroom'))throw Error('invalid');
    }
    const keys=await readBuildTrust(context.extensionPath);
    await changeSchool(home,{command:await desktopSchoolNode(),release:{manifest,bundle,keys}});
    void vscode.window.showInformationMessage('חיבור בית הספר הופעל. טען את חלון EditorLM מחדש.');
  });
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(refresh));
  await refresh();
}
module.exports={activate};
