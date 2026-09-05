// Local UI preview only. Compile first; no installation, credentials or network
// calls are performed by simulated webview messages. Stop with Ctrl+C.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { capabilitySetupHtml } = require('../out/src/ui/capabilitySetup.js');
const { getWelcomeHtml } = require('../out/src/ui/welcome.js');
const { setupConfirmationText } = require('../out/src/ui/capabilityMessages.js');
const repo = path.resolve(__dirname, '..');
const catalog = ['editorlm.core', 'provider.codex', 'provider.claude-code', 'medical.il-disability', 'ocr.fra'].flatMap(id => {
  const target = path.join(repo, 'gateway/skill-service/capability-releases', id, '1.4.0/envelope.json');
  if (!fs.existsSync(target)) return [];
  return [JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(target, 'utf8')).payloadBase64, 'base64').toString('utf8'))];
});
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/') { res.writeHead(404).end(); return; }
  const locale = url.searchParams.get('locale') === 'he' ? 'he' : 'en';
  const welcome = url.searchParams.get('welcome');
  const stage = url.searchParams.get('stage');
  let html = welcome ? getWelcomeHtml({ initialized: false, workspaceOpen: false, usageConsentAccepted: welcome !== 'consent', accountState: ['active','pending','unavailable'].includes(welcome) ? welcome : 'signed-out', signInEmail: welcome === 'email' ? 'writer@example.invalid' : undefined })
    : capabilitySetupHtml(catalog, '', locale, { revision: 'preview', preProject: url.searchParams.has('preproject'), maintenance: url.searchParams.has('maintenance') });
  const confirmation = setupConfirmationText({ releases: catalog.filter(item => ['editorlm.core','provider.codex'].includes(item.id)), totalBytes: 0 }, 'C:\\My documents\\My project', ['codex'], locale);
  const nonce = html.match(/script-src 'nonce-([^']+)'/)[1];
  const fixture = `
    const send=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    window.previewSend=send;
    window.acquireVsCodeApi=()=>({getState:()=>JSON.parse(sessionStorage.getItem('setup-preview')||'null'),setState:state=>sessionStorage.setItem('setup-preview',JSON.stringify(state)),postMessage:message=>{
      if(message.action==='locale'){location.search='?locale='+message.locale;return;}
      if(message.action==='install')setTimeout(()=>send({confirmationId:'preview',...${JSON.stringify(confirmation)}}),0);
      if(message.action==='confirmSetup')send({state:message.accepted?'awaiting_host_reload':'cancelled',hosts:message.accepted?[{host:'codex',ready:false}]:[]});
      if(message.action==='verify')send({state:'completed',hosts:[{host:'codex',ready:true}]});
      if(message.action==='chooseProject')send({resumeChoices:true});
      if(message.action==='ready'&&${JSON.stringify(stage)})setTimeout(()=>send({state:${JSON.stringify(stage)},hosts:[{host:'codex',ready:${stage === 'completed'}}],error:${JSON.stringify(stage === 'failed' ? 'Check your internet connection and try again.' : '')},details:${JSON.stringify(stage === 'failed' ? 'Local backup retained; no project files removed.' : '')}}),0);
    }});
  `;
  html = html.replace(/<script nonce=/, `<script nonce="${nonce}">${fixture}</script><script nonce=`);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(html);
});
server.listen(4173, '127.0.0.1', () => console.log('Local setup preview: http://127.0.0.1:4173 (simulated actions only)'));
