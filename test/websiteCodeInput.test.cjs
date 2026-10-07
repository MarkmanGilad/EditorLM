
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function page(){
 const listeners={},formEvents={},button={disabled:false},input={value:'',selectionStart:0,selectionEnd:0,focusCount:0,
  addEventListener:(name,callback)=>listeners[name]=callback,setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},focus(){this.focusCount++;}};
 const form={submits:0,querySelector:()=>button,addEventListener:(name,callback)=>formEvents[name]=callback,setAttribute(){},
  requestSubmit(selected){assert.equal(selected,button);if(!/^[0-9]{4}-?[0-9]{4}$/.test(input.value))return;
   let cancelled=false;formEvents.submit({preventDefault(){cancelled=true;}});if(!cancelled)this.submits++;}};
 input.form=form;
 vm.runInNewContext(fs.readFileSync('gateway/account-service/email-code.js','utf8'),{document:{getElementById:()=>input}});
 const event=(name,values={})=>{let prevented=false;listeners[name]({preventDefault(){prevented=true;},...values});return prevented;};
 const type=value=>{input.value=value;input.selectionStart=input.selectionEnd=value.length;event('input',{inputType:'insertText'});};
 return {input,form,button,event,type};
}
test('email code receives focus, preserves leading zeros and inserts the fourth-digit separator',()=>{
 const p=page();assert.equal(p.input.focusCount,1);p.type('0012');assert.equal(p.input.value,'0012-');assert.equal(p.input.selectionStart,5);
 p.type('0012-3456');assert.equal(p.input.value,'0012-3456');assert.equal(p.input.selectionStart,9);
});
test('pasting a full code with whitespace or a dash keeps all eight digits',()=>{
 for(const text of ['00123456','0012-3456','0012 3456']){const p=page();assert.equal(p.event('paste',{clipboardData:{getData:()=>text}}),true);assert.equal(p.input.value,'0012-3456');}
});
test('Enter uses only the code form, validates it and prevents a second submission',()=>{
 const p=page();p.type('0012');p.event('keydown',{key:'Enter'});assert.equal(p.form.submits,0);assert.equal(p.button.disabled,false);
 p.type('0012-3456');p.event('keydown',{key:'Enter',isComposing:true});assert.equal(p.form.submits,0);
 p.event('keydown',{key:'Enter'});assert.equal(p.form.submits,1);assert.equal(p.button.disabled,true);
 p.event('keydown',{key:'Enter'});assert.equal(p.form.submits,1);
});
test('the input mask permits editing and deleting at the separator',()=>{
 const p=page();p.type('0012-3456');p.input.setSelectionRange(5,5);p.event('beforeinput',{inputType:'deleteContentBackward'});assert.equal(p.input.value,'0013-456');assert.equal(p.input.selectionStart,3);
 p.type('0012-3456');p.input.setSelectionRange(4,4);p.event('beforeinput',{inputType:'deleteContentForward'});assert.equal(p.input.value,'0012-456');
});
