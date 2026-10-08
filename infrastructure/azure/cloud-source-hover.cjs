'use strict';
const marker=/\/\*EDITORLM-SOURCE-HOVER\*\/[\s\S]*?\/\*EDITORLM-SOURCE-HOVER-END\*\//g;
const anchor='if(c.appendChild(l),this._hover.contentsDomNode.appendChild(c),';
function align(element) {
 const text=element.textContent||'';
 const he=text.includes('EditorLM')&&(text.includes('עיבוד טקסטואלי:')||text.includes('מצב המקור'));
 const en=text.includes('EditorLM')&&(text.includes('Text processing:')||text.includes('source status'));
 if(!he&&!en)return;
 element.dir=he?'rtl':'ltr';
 element.lang=he?'he':'en';
 element.style.textAlign=he?'right':'left';
}
function strip(text){return text.replace(marker,'');}
function patch(text){
 text=strip(text);
 if(text.split(anchor).length!==2)throw Error('Unknown pinned source hover renderer; no files changed');
 return text.replace(anchor,'/*EDITORLM-SOURCE-HOVER*/('+align.toString()+')(l);/*EDITORLM-SOURCE-HOVER-END*/'+anchor);
}
module.exports={align,strip,patch,anchor};