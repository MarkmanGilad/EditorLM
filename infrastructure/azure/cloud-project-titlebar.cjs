// Native title-bar menu entry for the verified cloud workbench, not a DOM overlay.
'use strict';
const marker=/\/\*EDITORLM-PROJECT-TITLEBAR\*\/[\s\S]*?\/\*EDITORLM-PROJECT-TITLEBAR-END\*\//g;
const anchor='Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,';
const actionsAnchor='this.headerContainer.classList.toggle("actions-always-visible",e)';
const actionsMarker=/\/\*EDITORLM-PROJECT-ACTIONS\*\/[\s\S]*?\/\*EDITORLM-PROJECT-ACTIONS-END\*\//g;
function strip(text){return text.replace(marker,'').replace(actionsMarker,'');}
function patch(text){
 text=strip(text);
 const nextAnchor='_e.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,';
 const selected=text.split(anchor).length===2?{anchor,menu:'Ee',context:'_'}:{anchor:nextAnchor,menu:'_e',context:'T'};
 if(text.split(selected.anchor).length!==2)throw Error('Unknown pinned title-bar menu; no files changed');
 if(text.split(actionsAnchor).length!==2)throw Error('Unknown pinned view-header action visibility; no files changed');
 text=text.replace(actionsAnchor,actionsAnchor.replace(',e)',',/*EDITORLM-PROJECT-ACTIONS*/this.id==="editorlm.projects"||/*EDITORLM-PROJECT-ACTIONS-END*/e)'));
 const entry=(title,language,id,icon,order,ready=false)=>'Ee.appendMenuItem(O.LayoutControlMenu,{command:{id:'+JSON.stringify(id)+',title:'+JSON.stringify(title)+',icon:{id:'+JSON.stringify(icon)+'}},group:"navigation",order:'+order+',when:_.and(_.has("editorlm.cloudProjectFolders"),'+(ready?'_.has("editorlm.accountActionsReady"),':'')+'_.'+language+'("editorlm.interfaceLocale","he"))}),';
 const projects=(title,language)=>entry(title,language,'editorlm.manageProjectFolders','folder-opened',-100);
 // Resolve the actual extension-contributed light/dark SVG, after extensions register.
 // Saved agent selection controls navigation independently of account-switch readiness.
 // Menu visibility changes with project selection, so icons render with their native assets.
 const agent=(host,suffix,label,native,order)=>['he','en'].map(locale=>
  'Ee.appendMenuItem(O.LayoutControlMenu,{command:{id:'+JSON.stringify('editorlm.focus'+suffix)+',title:'+JSON.stringify(locale==='he'?'מעבר ל־'+label:'Switch to '+label)+',get icon(){return Ee.getCommand('+JSON.stringify(native)+')?.icon'+(host==='github-copilot'?'||{id:"copilot"}':'')+'}},group:"navigation",order:'+order+',when:_.and(_.has("editorlm.cloudProjectFolders"),_.has('+JSON.stringify('editorlm.agentSelected.'+host)+'),_.'+(locale==='he'?'equals':'notEquals')+'("editorlm.interfaceLocale","he"))}),').join('');
 const agents=agent('claude-code','Claude','Claude Code','claude-vscode.sidebar.open',-99)+agent('codex','Codex','ChatGPT / Codex','chatgpt.openSidebar',-98)+agent('github-copilot','Copilot','GitHub Copilot','workbench.action.chat.open',-97);
 const signout=(title,language)=>entry(title,language,'editorlm.signOut','sign-out',-96,true);
 const additions=projects('ניהול פרויקטים','equals')+projects('Manage Projects','notEquals')+agents+signout('יציאה והחלפת משתמש','equals')+signout('Sign out and switch account','notEquals');
 return text.replace(selected.anchor,'/*EDITORLM-PROJECT-TITLEBAR*/'+additions.replaceAll('Ee.',selected.menu+'.').replaceAll('_.',selected.context+'.')+'/*EDITORLM-PROJECT-TITLEBAR-END*/'+selected.anchor);
}
module.exports={patch,strip,anchor,actionsAnchor};
