// Animate the native Explorer badge without invalidating the native hover.
'use strict';
const marker=/\/\*EDITORLM-SOURCE-SPINNER\*\/[\s\S]*?\/\*EDITORLM-SOURCE-SPINNER-END\*\//g;
const anchor='appendCSSRules(o){Array.isArray(this.data)?this._appendForMany(this.data,o):this._appendForOne(this.data,o)';
function decorate(rule, element, addRule) {
 const data=Array.isArray(rule.data)?rule.data:[rule.data];
 const badges=data.filter(item=>item.letter);
 if(badges.length!==1||badges[0].letter!=='◜'||badges[0].color!=='editorlm.source.gray')return;
 const selector='.'+rule.itemBadgeClassName+'.'+rule.itemBadgeClassName+'::after';
 addRule(selector,'content:"";box-sizing:border-box;width:12px;height:12px;display:inline-block;border:1.5px solid currentColor;border-right-color:transparent;border-radius:50%;animation:codicon-spin 1s linear infinite;transform-origin:center center;@media (prefers-reduced-motion: reduce){animation:none}',element);
 // Nested media stays inside this rule so native selector cleanup removes it.
}
function strip(text){return text.replace(marker,'');}
function patch(text){
 text=strip(text);
 if(text.split(anchor).length!==2)throw Error('Unknown pinned source decoration renderer; no files changed');
 return text.replace(anchor,anchor+'/*EDITORLM-SOURCE-SPINNER*/;('+decorate.toString()+')(this,o,Vf);/*EDITORLM-SOURCE-SPINNER-END*/');
}
module.exports={decorate,strip,patch,anchor};
