'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const titlebar=require('../infrastructure/azure/cloud-project-titlebar.cjs');
test('native top-right menu registers exactly one localized project action and preserves other controls',()=>{
 const input=titlebar.anchor+'title:"chat"});function visibility(e){'+titlebar.actionsAnchor+';}';
 const text=titlebar.patch(input);
 assert.equal(titlebar.strip(text),input);assert.equal(titlebar.patch(text),text);
 assert.throws(()=>titlebar.patch('unknown bundle'),/Unknown pinned/);
 for(const locale of ['en','he'])for(const cloud of [false,true]){
  const entries=[],context={'editorlm.cloudProjectFolders':cloud,'editorlm.interfaceLocale':locale};
  const scope={Ee:{appendMenuItem:(menu,item)=>entries.push({menu,item})},O:{TitleBar:'top-right',LayoutControlMenu:'layout',ChatTitleBarMenu:'chat'},
   _:{has:key=>()=>Boolean(context[key]),equals:(key,value)=>()=>context[key]===value,notEquals:(key,value)=>()=>context[key]!==value,and:(...all)=>()=>all.every(fn=>fn())}};
  vm.runInNewContext(text,scope);
  for(const id of ['editorlm.projects','ordinary.view']){let visible;scope.visibility.call({id,headerContainer:{classList:{toggle:(name,value)=>{visible=value;}}}},false);assert.equal(visible,id==='editorlm.projects');}
  assert.equal(entries.at(-1).item.title,'chat');
  const visible=entries.filter(row=>row.item.command&&row.item.when());assert.equal(visible.length,cloud?1:0);
  if(cloud){assert.equal(visible[0].menu,'layout');assert.equal(visible[0].item.command.id,'editorlm.manageProjectFolders');
   assert.equal(visible[0].item.command.title,locale==='he'?'ניהול פרויקטים':'Manage Projects');assert.equal(visible[0].item.command.icon.id,'folder-opened');}
 }
});
