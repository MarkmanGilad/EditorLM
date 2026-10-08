'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const hover=require('../infrastructure/azure/cloud-source-hover.cjs');
test('processing hover direction follows the localized status, never the source filename',()=>{
 for(const [text,dir,align] of [
  ['English.pdf\nEditorLM\nעיבוד טקסטואלי: מתבצע','rtl','right'],
  ['מסמך.pdf\nEditorLM\nText processing: In progress','ltr','left'],
  ['EditorLM: מצב המקור מתעדכן','rtl','right'],
  ['unrelated Hebrew עברית',undefined,undefined],
 ]){const element={textContent:text,style:{}};hover.align(element);assert.equal(element.dir,dir);assert.equal(element.style.textAlign,align);assert.equal(element.textContent,text);}
});
test('native source hover hook is reversible, idempotent and rejects unknown browser builds',()=>{
 const original='function render(l,c){'+hover.anchor+'false){}}';
 const patched=hover.patch(original);assert.equal(hover.strip(patched),original);assert.equal(hover.patch(patched),patched);
 assert.throws(()=>hover.patch('other bundle'),/Unknown pinned/);
 const scope={};vm.runInNewContext(patched,scope);const element={textContent:'EditorLM\nעיבוד טקסטואלי: הטקסט זמין',style:{}};
 scope.render.call({_hover:{contentsDomNode:{appendChild(){}}}},element,{appendChild(){}});assert.equal(element.dir,'rtl');
});