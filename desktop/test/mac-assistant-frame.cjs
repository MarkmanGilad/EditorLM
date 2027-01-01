'use strict';
// Isolated Chromium, synthetic pages only. No extension or account is loaded.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {withTestBrowser} = require('../../scripts/qa-browser.cjs');
const vendor = path.resolve(__dirname,'../../vendor/rtf-markdown-editor');
const pkg = process.env.EDITORLM_TEST_PUPPETEER_CORE || path.join(vendor,'node_modules/puppeteer-core');
assert.ok(path.isAbsolute(pkg));
const manifest = require(path.join(pkg,'package.json'));
assert.equal(manifest.name,'puppeteer-core');
assert.equal(manifest.version,require(path.join(vendor,'package-lock.json')).packages['node_modules/puppeteer-core'].version);
const script = fs.readFileSync(require.resolve('../assistant-controls-mac.js'),'utf8');
const launcher = {launch: options => require(pkg).launch({...options,pipe:true,args:[...options.args,
  '--disable-sync','--disable-extensions','--disable-component-update','--disable-domain-reliability',
  '--host-resolver-rules=MAP * ~NOTFOUND','--no-service-autorun']})};

async function exercise(browser) {
  const page = await browser.newPage();
  await page.setOfflineMode(true);
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  await page.setContent('<!DOCTYPE html><body></body>');
  const result = await page.evaluate(async source => {
    const tick = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const tests = [];
    const login = '<div class="fixed inset-0"><div class="wrap-anywhere"><button class="w-full"><span>כניסה</span></button></div></div>';
    const enterprise = '<div class="methodSelection_opaque"><button class="fullWidthButton_opaque">SSO</button><p class="noteBeneathButton_x"></p></div>';
    const composer = '<div data-codex-composer-root><div role="textbox" contenteditable="true"> </div></div>';
    const claude = '<div class="messageInput_x" contenteditable="plaintext-only" role="textbox"></div>';
    const help = '<button>?</button><input type="search"><button><svg width="12" height="12"></svg></button>';
    const mount = new Function('newFrame','searchParams','hostMessaging',
      'const onElectron=true;function createKeyEventToken(){const bytes=new Uint8Array(16);'+
      'crypto.getRandomValues(bytes);return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}'+
      'const getActiveFrame=()=>document.getElementById("active-frame");const getPendingFrame=()=>document.getElementById("pending-frame");\n'+
      source+'\neditorlmFrame=editorlmControls(newFrame,newFrame.contentDocument,newFrame.contentWindow,'+
      '()=>hostMessaging.postMessage("layout",editorlmFrame.state));return editorlmFrame;');
    function listen(frame, params, provider, events) {
      params.set('editorlmAssistant','1');params.set('editorlmProvider',provider);
      const port=new MessageChannel();
      const mounted=mount(frame,params,{
        onMessage(channel,handler){
          port.port1.onmessage=e=>{if(e.data.channel===channel) handler(e,e.data.args);};
        },
        postMessage(channel,state){port.port1.postMessage({channel,state});}
      });
      const nonce=crypto.getRandomValues(new Uint8Array(16));
      const id=(mounted?.state.editorlmProbe || 'a'.repeat(32))+Array.from(nonce,v=>v.toString(16).padStart(2,'0')).join('');
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Unexpected mount identifier');
      port.port2.onmessage=e=>events.push(e.data.state.editorlmProbe===id && e.data.state.editorlmInteractive===true);
      return {
        check(){port.port2.postMessage({channel:'editorlm-check-assistant',args:{id,cancel:false}});},
        dispose(){mounted?.dispose();port.port1.close();port.port2.close();}
      };
    }
    async function probe(name, provider, initial, update, success=true, mismatched=false) {
      const frame = document.createElement('iframe');
      frame.id = 'active-frame';
      frame.width = '375';frame.height = name==='zero height frame'?'0':'340';
      document.body.replaceChildren(frame);
      const doc = frame.contentDocument;
      doc.open();doc.write('<!DOCTYPE html><html><body></body></html>');doc.close();
      doc.documentElement.dir = 'rtl';
      const styles = '<style>button,[contenteditable],a {display:block;width:145px;min-height:28px} .cover{position:fixed;inset:0;z-index:50;background:white}</style>';
      doc.body.innerHTML = styles+initial;
      const events = [];
      const id = (provider==='codex') !== mismatched ? 'OpenAI.ChatGPT' : 'Anthropic.Claude-Code';
      const scroll = doc.documentElement.scrollTop;
      const focus = doc.activeElement;
      const probe=listen(frame,new URLSearchParams({extensionId:id}),provider,events);
      probe.check();
      await tick();
      const early = [...events];
      update(doc,frame);
      await tick();
      tests.push({name,pass:early.length===0 && (success ? events.length===1&&events[0]===true : events.length===0) &&
        doc.activeElement===focus && doc.documentElement.scrollTop===scroll});
      probe.dispose();
    }
    const append = markup=>d=>d.body.insertAdjacentHTML('beforeend',markup);
    await probe('help before login','codex',help,append(login));
    await probe('help before SSO','claude-code',help,append(enterprise));
    await probe('existing Codex session','codex',help,append(composer));
    await probe('existing Claude session','claude-code',help,append(claude));
    await probe('terminal sign-in','claude-code',help,append('<div class="baseState_x"><a class="terminalLink_x" href="#">SSO</a></div>'));
    await probe('fixed login without body height','codex','<style>body{margin:0}.fixed{position:fixed;inset:0}</style>',append(login));
    await probe('cancel and setup guide','claude-code','<div class="methodSelection_x"><button class="fullWidthButton_x">Cancel</button><button class="fullWidthButton_x"><svg></svg></button><p class="noteBeneathButton_x"></p></div>',append(help),false);
    await probe('wrong extension','codex',help,append(login),false,true);
    await probe('wrong provider','codex',help,append(enterprise),false);
    await probe('zero height frame','codex',login,(d,f)=>{f.height='340';});
    await probe('obscured login','codex',login+'<div class="cover"></div>',d=>d.querySelector('.cover').remove());
    await probe('disabled login','codex',login.replace('<button','<button disabled'),d=>d.querySelector('button').disabled=false);
    for (const attr of ['hidden','inert','aria-hidden="true"','aria-readonly="true"','aria-disabled="true"','aria-busy="true"',
      'style="opacity:0"','style="visibility:hidden"','style="pointer-events:none"','style="position:fixed;left:-600px"']) {
      await probe('suppressed input '+attr,'codex','<div '+attr+'>'+composer+'</div>',d=>d.querySelector('div').removeAttribute(attr.split('=')[0]));
    }
    await probe('pending replacement','codex',help,(d,f)=>{f.id='pending-frame';append(login)(d);},false);
    await probe('detached overlay','codex',help,(d,f)=>{f.remove();append(login)(d);},false);
    for (const [name,hide] of [
      ['replaced login', (body,control)=>control.remove()],
      ['React disabled login', (body,control)=>control.disabled=true],
      ['hidden login', (body,control)=>control.hidden=true],
      ['overlay raised', body=>body.insertAdjacentHTML('beforeend','<div class="cover"></div>')],
    ]) {
      const frame = document.createElement('iframe');
      frame.id='active-frame';
      document.body.replaceChildren(frame);
      const doc=frame.contentDocument;
      doc.body.innerHTML='<style>.cover{position:fixed;inset:0;background:white}</style>'+login;
      const events=[];
      const probe=listen(frame,new URLSearchParams({extensionId:'openai.chatgpt'}),'codex',events);
      await tick();
      hide(doc.body,doc.querySelector('button'));
      probe.check();await tick();
      const premature=events.length;
      doc.body.innerHTML=composer;
      await tick();
      tests.push({name,pass:premature===0 && JSON.stringify(events)==='[true]'});
      probe.dispose();
    }
    return tests;
  },script);
  assert.deepEqual(errors,[]);
  assert.deepEqual(result.filter(item=>!item.pass),[]);
  console.log('Verified '+result.length+' isolated assistant DOM cases');
  fs.writeFileSync(path.join(process.env.EDITORLM_TEST_REPORT,'mac-assistant-dom.json'),JSON.stringify({synthetic:true,tests:result},null,2)+'\n');
}

withTestBrowser(launcher,exercise).catch(error=>{console.error(error);process.exitCode=1;});
