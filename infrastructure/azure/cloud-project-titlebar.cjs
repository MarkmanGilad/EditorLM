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
 const entry=(title,language)=>'Ee.appendMenuItem(O.LayoutControlMenu,{command:{id:"editorlm.manageProjectFolders",title:'+JSON.stringify(title)+',icon:{id:"folder-opened"}},group:"navigation",order:-100,when:_.and(_.has("editorlm.cloudProjectFolders"),_.'+language+'("editorlm.interfaceLocale","he"))}),';
 return text.replace(anchor,'/*EDITORLM-PROJECT-TITLEBAR*/'+entry('ניהול פרויקטים','equals')+entry('Manage Projects','notEquals')+'/*EDITORLM-PROJECT-TITLEBAR-END*/'+anchor);
}
module.exports={patch,strip,anchor,actionsAnchor};
