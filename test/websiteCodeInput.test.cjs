
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function page(withError=false,lifetime){
 const windowEvents={},forms={hidden:false},expiration={hidden:true},timers=[];
 let now=0;
 const listeners={},formEvents={},button={disabled:false},input={value:'',selectionStart:0,selectionEnd:0,focusCount:0,
  addEventListener:(name,callback)=>listeners[name]=callback,setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},focus(){this.focusCount++;}};
 const form={submits:0,querySelector:()=>button,addEventListener:(name,callback)=>formEvents[name]=callback,setAttribute(){},removeAttribute(){},
  requestSubmit(selected){assert.equal(selected,button);if(!/^[0-9]{4}-?[0-9]{4}$/.test(input.value))return;
   let cancelled=false;formEvents.submit({preventDefault(){cancelled=true;}});if(!cancelled)this.submits++;}};
 input.form=form;
 const feedback={focusCount:0,focus(){this.focusCount++;}};
 forms.dataset={flowSeconds:lifetime};
 vm.runInNewContext(fs.readFileSync('gateway/account-service/email-code.js','utf8'),{
  document:{getElementById:id=>({'email-code':input,'signin-feedback':withError?feedback:null,'signin-pending':forms,'signin-expired':expiration})[id]},
  window:{addEventListener:(n,f)=>windowEvents[n]=f},Date:{now:()=>now},setTimeout:(f,ms)=>timers.push({f,at:now+ms})});
 const event=(name,values={})=>{let prevented=false;listeners[name]({preventDefault(){prevented=true;},...values});return prevented;};
 const type=value=>{input.value=value;input.selectionStart=input.selectionEnd=value.length;event('input',{inputType:'insertText'});};
 return {input,form,button,event,type,feedback,forms,expiration,
  advance(ms,flush=true){now+=ms;if(flush)for(const t of timers.splice(0))if(t.at<=now)t.f();else timers.push(t);},
  restore(){windowEvents.pageshow?.({persisted:true});}};
}
test('returning from browser history re-enables valid code input but never submits an expired flow',()=>{
 const p=page(false,20);
 p.type('00123456');p.event('keydown',{key:'Enter'});assert.equal(p.button.disabled,true);
 p.advance(5000);p.restore();assert.equal(p.button.disabled,false);
 assert.equal(p.forms.hidden,false);assert.equal(p.expiration.hidden,true);
 p.advance(15001,false);p.restore();
 assert.equal(p.forms.hidden,true);assert.equal(p.expiration.hidden,false);
 assert.equal(p.input.value,'');p.type('00123456');p.event('keydown',{key:'Enter'});assert.equal(p.form.submits,1);
});
test('the server-provided sign-in lifetime ends even if the page never navigates',()=>{
 const p=page(false,11);p.advance(10999);assert.equal(p.expiration.hidden,true);
 p.advance(1);assert.equal(p.expiration.hidden,false);assert.equal(p.forms.hidden,true);
});
test('the resend-only recovery screen expires without sending a request, including after browser back',()=>{
 const pending={dataset:{flowSeconds:'20'},hidden:false},expired={hidden:true};
 let now=0,submit,prevented=false;
 const resend={querySelector:q=>q.startsWith('button')?{textContent:'Send'}:null,dataset:{},
  addEventListener:(name,fn)=>{if(name==='submit')submit=fn;},removeAttribute(){}};
 const listeners=[];
 vm.runInNewContext(fs.readFileSync('gateway/account-service/email-code.js','utf8'),{
   document:{getElementById:id=>({'signin-pending':pending,'signin-expired':expired})[id],
    querySelectorAll:s=>s==='[data-email-request]'?[resend]:[]},
   Date:{now:()=>now},setTimeout(){},clearInterval(){},window:{addEventListener:(n,f)=>{if(n==='pageshow')listeners.push(f);}}});
 now=21000;
 for(const listener of listeners)listener({persisted:true});
 assert.equal(pending.hidden,true);assert.equal(expired.hidden,false);
 submit({preventDefault(){prevented=true;}});assert.equal(prevented,true);
});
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

function mailPage(cooldown=0,scope='same@example.invalid'){
 let now=0;const formEvents={},emailEvents={},windowEvents={},timers=new Map();let next=0;
 const button={disabled:false,textContent:'Email a sign-in link'},email={value:'same@example.invalid',addEventListener:(n,f)=>emailEvents[n]=f};
 const form={dataset:{emailCooldown:String(cooldown),cooldownEmail:scope},querySelector:s=>s.startsWith('button')?button:email,
  addEventListener:(n,f)=>formEvents[n]=f,setAttribute(){},removeAttribute(){}};
 vm.runInNewContext(fs.readFileSync('gateway/account-service/email-code.js','utf8'),{
  document:{documentElement:{lang:'en'},getElementById:()=>null,querySelectorAll:s=>s==='[data-email-request]'?[form]:[]},
  window:{addEventListener:(n,f)=>windowEvents[n]=f},Date:{now:()=>now},setInterval:f=>{timers.set(++next,f);return next;},clearInterval:i=>timers.delete(i)});
 const submit=()=>{let blocked=false;formEvents.submit({preventDefault(){blocked=true;}});return !blocked;};
 return {button,email,submit,advance(ms){now+=ms;for(const f of [...timers.values()])f();},change(value){email.value=value;emailEvents.input();},restore(){windowEvents.pageshow({persisted:true});}};
}
test('requesting an email blocks double submission and browser-back cannot repeat it during the cooldown',()=>{
 const p=mailPage();assert.equal(p.submit(),true);assert.equal(p.button.disabled,true);assert.equal(p.submit(),false);
 p.restore();assert.equal(p.submit(),false);p.advance(61000);assert.equal(p.button.disabled,false);assert.equal(p.submit(),true);
});
test('the actual email cooldown blocks Enter, counts down and still permits a different address',()=>{
 const p=mailPage(45);assert.equal(p.button.disabled,true);assert.match(p.button.textContent,/45s/);assert.equal(p.submit(),false);
 p.advance(30000);assert.match(p.button.textContent,/15s/);p.change('other@example.invalid');assert.equal(p.button.disabled,false);
 p.change('same@example.invalid');assert.equal(p.button.disabled,true);p.advance(16000);assert.equal(p.submit(),true);
 const shared=mailPage(90,'');shared.change('other@example.invalid');assert.equal(shared.button.disabled,true);assert.equal(shared.submit(),false);
});

test('a returned sign-in error receives focus instead of silently focusing the cleared code field',()=>{
 const p=page(true);assert.equal(p.feedback.focusCount,1);assert.equal(p.input.focusCount,0);
});
