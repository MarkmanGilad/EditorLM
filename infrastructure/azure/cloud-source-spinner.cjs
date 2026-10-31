// Animate the native Explorer badge without invalidating the native hover.
'use strict';
const marker=/\/\*EDITORLM-SOURCE-SPINNER\*\/[\s\S]*?\/\*EDITORLM-SOURCE-SPINNER-END\*\//g;
const anchor='appendCSSRules(o){Array.isArray(this.data)?this._appendForMany(this.data,o):this._appendForOne(this.data,o)';
function decorate(rule, element, addRule) {
 const data=Array.isArray(rule.data)?rule.data:[rule.data];
 // Git can contribute a color without a badge (notably ignored sources).
 // Native composition then puts Git's color ahead of the readiness color.
 // Keep its badges/tooltips intact; only EditorLM-marked source colors win.
 const readiness=data.filter(item=>['●','◜'].includes(item.letter)
  && /^editorlm\.source\.(gray|blue|orange|green|red)$/.test(item.color));
 if(readiness.length===1&&data.some(item=>item!==readiness[0]&&item.color)) {
  const color='color:var(--vscode-'+readiness[0].color.replace(/\./g,'-')+')';
  for(const [name,suffix] of [[rule.itemColorClassName,''],[rule.itemBadgeClassName,'::after'],[rule.bubbleBadgeClassName,'::after']]) {
   if(name)addRule('.'+name+'.'+name+suffix,color,element);
  }
 }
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
