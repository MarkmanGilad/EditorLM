'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const titlebar=require('../infrastructure/azure/cloud-project-titlebar.cjs');
test('native toolbar uses selected assistants own familiar icons and one-click focus commands',()=>{
 const input=titlebar.anchor+'title:"chat"});function visibility(e){'+titlebar.actionsAnchor+';}';
 const text=titlebar.patch(input);assert.equal(titlebar.strip(text),input);assert.equal(titlebar.patch(text),text);
 assert.throws(()=>titlebar.patch('unknown bundle'),/Unknown pinned/);assert.ok(!text.includes('editorlm.showAgents'));
 for(const locale of ['en','he'])for(const cloud of [false,true]){
  const entries=[],icons={},context={'editorlm.cloudProjectFolders':cloud,'editorlm.interfaceLocale':locale,'editorlm.accountActionsReady':true,'editorlm.agentSelected.codex':true,'editorlm.agentSelected.claude-code':true};
  const scope={Ee:{appendMenuItem:(menu,item)=>entries.push({menu,item}),getCommand:id=>icons[id]},O:{TitleBar:'top-right',LayoutControlMenu:'layout',ChatTitleBarMenu:'chat'},
   _:{has:key=>()=>Boolean(context[key]),equals:(key,value)=>()=>context[key]===value,notEquals:(key,value)=>()=>context[key]!==value,and:(...all)=>()=>all.every(fn=>fn())}};
  vm.runInNewContext(text,scope);
  icons['chatgpt.openSidebar']={icon:{light:'native/blossom-black.svg',dark:'native/blossom-white.svg'}};
  icons['claude-vscode.sidebar.open']={icon:{light:'native/claude-logo.svg',dark:'native/claude-logo.svg'}};
  const visible=()=>entries.filter(row=>row.item.command&&row.item.when()).map(row=>row.item.command);
  assert.deepEqual(visible().map(c=>c.id),cloud?['editorlm.manageProjectFolders','editorlm.focusClaude','editorlm.focusCodex','editorlm.signOut']:[]);
  if(cloud){assert.equal(visible()[1].icon,icons['claude-vscode.sidebar.open'].icon);assert.equal(visible()[2].icon,icons['chatgpt.openSidebar'].icon);}
  context['editorlm.agentSelected.github-copilot']=true;
  if(cloud){const copilot=visible().find(c=>c.id==='editorlm.focusCopilot');assert.equal(copilot.icon.id,'copilot');}
  context['editorlm.accountActionsReady']=false;
  assert.deepEqual(visible().map(c=>c.id),cloud?['editorlm.manageProjectFolders','editorlm.focusClaude','editorlm.focusCodex','editorlm.focusCopilot']:[]);
  assert.equal(entries.at(-1).item.title,'chat');
  for(const id of ['editorlm.projects','ordinary.view']){let visible;scope.visibility.call({id,headerContainer:{classList:{toggle:(name,value)=>{visible=value;}}}},false);assert.equal(visible,id==='editorlm.projects');}
 }
});
