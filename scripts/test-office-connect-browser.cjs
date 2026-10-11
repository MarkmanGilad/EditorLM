// Offline Chromium regression for the real Office HTML, middleware CSP and script.
// No Microsoft request or personal browser profile is used.
const assert = require('node:assert/strict');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const puppeteer = require(process.env.EDITORLM_TEST_PUPPETEER || path.join(root, 'vendor/rtf-markdown-editor/node_modules/puppeteer-core'));
const fixtures = JSON.parse(execFileSync(process.env.EDITORLM_TEST_PYTHON || 'python', ['-c', `
import json
from types import SimpleNamespace
from fastapi import FastAPI
from fastapi.testclient import TestClient
from web_app import SafeRequests, page
from office_routes import register_office_routes
from browser_routes import register_browser_routes, SESSION_COOKIE
app=FastAPI()
app.add_middleware(SafeRequests,origin='https://app.editorlm.com')
context=SimpleNamespace(user_id='fixture',csrf='fixture-csrf',locale='en',access_token='fixture-token')
sessions=SimpleNamespace(read=lambda cookie:context,csrf_matches=lambda ctx,value:value=='fixture-csrf')
service=SimpleNamespace(require_user=lambda user:None,status=lambda user:dict(connected=False,label=''),begin=lambda *args:'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?fixture=1')
connect_office=register_office_routes(app,service,sessions,None,'https://app.editorlm.com',page,SimpleNamespace(overview=lambda token:dict(status='active')))
register_browser_routes(app,SimpleNamespace(bind=lambda *args:dict(existing=True,target='/account/office/connect')),sessions,'https://app.editorlm.com',page,office_connect=connect_office)
with TestClient(app,base_url='https://app.editorlm.com') as client:
 client.cookies.set(SESSION_COOKIE,'fixture-cookie')
 responses={p:client.get(p) for p in ['/account/office','/account/office/connect','/assets/office-connect.js']}
 responses['HANDOFF']=client.get('/auth/browser?state=fixture&code=fixture',follow_redirects=False)
 responses['POST']=client.post('/account/office/connect',data={'csrf':'fixture-csrf'},headers={'Origin':'https://app.editorlm.com'})
 print(json.dumps({p:dict(status=r.status_code,headers={k:v for k,v in r.headers.items() if k!='content-length'},body=r.text) for p,r in responses.items()}))
`], {cwd:path.join(root,'gateway/account-service'),encoding:'utf8',windowsHide:true}));
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.EDITORLM_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
 try {
  for(const scenario of ['old-redirect','fixed-button','direct-from-editor','native-handoff']) {
   const page=await browser.newPage();let reached=false,blocked=false,posts=0;
   page.on('console',m=>{if(m.text().includes('form-action'))blocked=true;});
   await page.setRequestInterception(true);
   page.on('request',request=>{
    const u=new URL(request.url());
    if(u.hostname==='login.microsoftonline.com'){reached=true;return request.respond({status:200,contentType:'text/html',body:'<h1>Microsoft sign-in fixture</h1>'});}
    if(u.origin!=='https://app.editorlm.com')return request.abort();
    if(request.method()==='POST'){
     posts++;assert.equal(u.pathname,'/account/office/connect');assert.equal(request.postData(),'csrf=fixture-csrf');
     if(scenario==='old-redirect')return request.respond({status:303,headers:{...fixtures.POST.headers,location:'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?fixture=1'},body:''});
     return request.respond(fixtures.POST);
    }
    return request.respond((u.pathname==='/auth/browser'?fixtures.HANDOFF:fixtures[u.pathname]) || {status:404,body:''});
   });
   await page.goto('https://app.editorlm.com'+(scenario==='native-handoff'?'/auth/browser?state=fixture&code=fixture':scenario==='direct-from-editor'?'/account/office/connect':'/account/office'));
   if(!['direct-from-editor','native-handoff'].includes(scenario))await page.click('button');
   for(let i=0;i<40&&!reached&&!blocked;i++)await new Promise(r=>setTimeout(r,100));
   assert.equal(posts,scenario==='native-handoff'?0:1,scenario);
   if(scenario==='old-redirect'){assert.equal(reached,false);assert.equal(blocked,true);}
   else {assert.equal(reached,true,scenario);assert.equal(blocked,false,scenario);}
   console.log(scenario+': passed');await page.close();
  }
 } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
