// Native title-bar menu entry for the verified cloud workbench, not a DOM overlay.
'use strict';
const marker=/\/\*EDITORLM-PROJECT-TITLEBAR\*\/[\s\S]*?\/\*EDITORLM-PROJECT-TITLEBAR-END\*\//g;
const anchor='Ee.appendMenuItem(O.TitleBar,{submenu:O.ChatTitleBarMenu,';
const actionsAnchor='this.headerContainer.classList.toggle("actions-always-visible",e)';
const actionsMarker=/\/\*EDITORLM-PROJECT-ACTIONS\*\/[\s\S]*?\/\*EDITORLM-PROJECT-ACTIONS-END\*\//g;
function strip(text){return text.replace(marker,'').replace(actionsMarker,'');}
function patch(text){
 text=strip(text);
 if(text.split(anchor).length!==2)throw Error('Unknown pinned title-bar menu; no files changed');
 if(text.split(actionsAnchor).length!==2)throw Error('Unknown pinned view-header action visibility; no files changed');
 text=text.replace(actionsAnchor,actionsAnchor.replace(',e)',',/*EDITORLM-PROJECT-ACTIONS*/this.id==="editorlm.projects"||/*EDITORLM-PROJECT-ACTIONS-END*/e)'));
 const entry=(title,language,id,icon,order,ready=false)=>'Ee.appendMenuItem(O.LayoutControlMenu,{command:{id:'+JSON.stringify(id)+',title:'+JSON.stringify(title)+',icon:{id:'+JSON.stringify(icon)+'}},group:"navigation",order:'+order+',when:_.and(_.has("editorlm.cloudProjectFolders"),'+(ready?'_.has("editorlm.accountActionsReady"),':'')+'_.'+language+'("editorlm.interfaceLocale","he"))}),';
 const projects=(title,language)=>entry(title,language,'editorlm.manageProjectFolders','folder-opened',-100);
 const agents=(title,language)=>entry(title,language,'editorlm.showAgents','comment-discussion',-99,true);
 const signout=(title,language)=>entry(title,language,'editorlm.signOut','sign-out',-98,true);
 return text.replace(anchor,'/*EDITORLM-PROJECT-TITLEBAR*/'+projects('ניהול פרויקטים','equals')+projects('Manage Projects','notEquals')+agents('סוכנים','equals')+agents('Agents','notEquals')+signout('יציאה והחלפת משתמש','equals')+signout('Sign out and switch account','notEquals')+'/*EDITORLM-PROJECT-TITLEBAR-END*/'+anchor);
}
module.exports={patch,strip,anchor,actionsAnchor};
