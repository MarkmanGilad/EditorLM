'use strict';
// Native AHP metadata only: never subscribe to chats, send a message or select a model.
const SOCKET = process.env.EDITORLM_IDLE_SOCKET;
const TOKEN = process.env.EDITORLM_IDLE_TOKEN;
function inactive(status) {
  return Number.isInteger(status) && status >= 0 && (status & ~123) === 0
    && (status & 24) === 0 && (status & 3) !== 0;
}
function idleCatalog(result) {
  if (!result || !Array.isArray(result.items) || result.nextCursor) return false;
  return result.items.every(s => inactive(s.status) && Array.isArray(s.chats)
    && s.chats.every(c => inactive(c.status)));
}
function emptyAutomationCatalog(snapshot) {
  return snapshot?.resource === 'ahp-automations://' && Array.isArray(snapshot.state?.entries)
    && snapshot.state.entries.length === 0;
}
if (process.argv.includes('--self-test')) {
  const assert = require('node:assert/strict');
  for (const s of [1, 2, 33, 65, 34, 66]) assert.equal(inactive(s), true);
  for (const s of [8, 24, 40, 56, 72, 9, 17, 0, 128, 'idle', null]) assert.equal(inactive(s), false);
  assert.equal(idleCatalog({items: []}), true);
  assert.equal(idleCatalog({items: [{status: 1, chats: [{status: 8}]}]}), false);
  assert.equal(idleCatalog({items: [{status: 1}]}), false);
  assert.equal(idleCatalog({items: [], nextCursor:'more'}), false);
  assert.equal(emptyAutomationCatalog({resource:'ahp-automations://',state:{entries:[]}}),true);
  assert.equal(emptyAutomationCatalog({resource:'other',state:{entries:[]}}),false);
  assert.equal(emptyAutomationCatalog({resource:'ahp-automations://',state:{entries:[{enabled:false}]}}),false);
  assert.equal(emptyAutomationCatalog({resource:'ahp-automations://',state:{}}),false);
  console.log('Native idle status guards passed'); process.exit(0);
}
if (!SOCKET || !TOKEN) { console.log(JSON.stringify({schemaVersion:1,state:'unknown'})); process.exit(0); }
const WS = require('/opt/editorlm/code-server/lib/vscode/node_modules/ws');
let finished = false;
const finish = state => { if (finished) return; finished=true; clearTimeout(timer); console.log(JSON.stringify({schemaVersion:1,state})); ws.terminate(); };
const ws = new WS('ws+unix://' + SOCKET + ':/?tkn=' + encodeURIComponent(TOKEN), {maxPayload:2*1024*1024, handshakeTimeout:2000});
const timer = setTimeout(()=>finish('unknown'),4000);
ws.on('error',()=>finish('unknown'));
ws.on('close',()=>{if(!finished)finish('unknown');});
ws.on('open',()=>ws.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{channel:'ahp-root://',protocolVersions:['0.9.0'],clientId:'editorlm-idle-guard',clientInfo:{name:'editorlm-idle-guard'},initialSubscriptions:[]}})));
ws.on('message',data=>{
  let v;try{v=JSON.parse(data.toString());}catch{return finish('unknown');}
  if(v.id===1){
    if(v.error||v.result?.protocolVersion!=='0.9.0')return finish('unknown');
    // Inspect only the native catalog. Any automation entry retains compute.
    if(v.result.automations)return ws.send(JSON.stringify({jsonrpc:'2.0',id:3,method:'subscribe',params:{channel:'ahp-automations://'}}));
    ws.send(JSON.stringify({jsonrpc:'2.0',id:2,method:'listSessions',params:{channel:'ahp-root://',limit:100}}));
  } else if(v.id===3){
    if(v.error || !emptyAutomationCatalog(v.result?.snapshot))return finish('unknown');
    ws.send(JSON.stringify({jsonrpc:'2.0',id:2,method:'listSessions',params:{channel:'ahp-root://',limit:100}}));
  } else if(v.id===2){
    if(v.error)return finish('unknown');
    finish(idleCatalog(v.result)?'idle':'busy');
  }
});