const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
function harness(hosts,cloud=false,desktop=false){
 const filename=path.resolve('out/src/integrations/agentNavigation.js'),realRequire=createRequire(filename),exports={},commands=new Map(),calls=[],messages=[];
 let selected=hosts,choose,fail;const changes=[],contexts={};const onChange=fn=>{changes.push(fn);return {dispose(){}};};
 const vscode={workspace:{createFileSystemWatcher:()=>({dispose(){},onDidCreate:onChange,onDidChange:onChange,onDidDelete:onChange}),onDidChangeWorkspaceFolders:onChange,workspaceFolders:[{uri:{scheme:'file',fsPath:'/project'}}]},window:{
  showQuickPick:async(items,options)=>{calls.push(['picker',items.map(i=>i.host),options]);return choose?await choose(items):undefined;},
  showInformationMessage:message=>messages.push(message),showErrorMessage:message=>messages.push(message)},
  commands:{registerCommand:(id,fn)=>{commands.set(id,fn);return {dispose(){}};},executeCommand:async(...args)=>{if(args[0]==='setContext'){contexts[args[1]]=args[2];return;}calls.push(args);if(args[0]===fail)throw Error('unavailable');}}};
 const runtime={platform:process.platform,env:desktop?{EDITORLM_DESKTOP_SESSION_FILE:'qa'}:{}};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{exports,process:runtime,require:id=>id==='node:os'?{homedir:()=>cloud?'/srv/editorlm/user':'/desktop'}:id==='../project/setupFolder.js'?{cloudDocumentsRoot:()=>cloud?'/srv/editorlm/user/Documents':undefined}:id==='vscode'?vscode:id==='../capabilities/projectState.js'?{readProjectCapabilitiesOptional:async()=>({hosts:selected,enabled:{'editorlm.core':true}})}:id==='../ui/interfaceLocale.js'?{getInterfaceLocale:()=> 'he'}:realRequire(id)});
 exports.registerAgentNavigation({subscriptions:[]});
 return {calls,messages,exports,contexts,refresh:async()=>{changes.forEach(fn=>fn());await new Promise(r=>setImmediate(r));},command:(id,arg)=>commands.get(id)(arg),select:v=>{selected=v;},choose:fn=>{choose=fn;},fail:id=>{fail=id;},vscode};
}
test('desktop Claude opens in its sidebar once, including on first sign-in',async()=>{
 const h=harness(['claude-code','codex'],false,true);
 assert.equal(await h.command('editorlm.focusAgent','claude-code'),true);
 assert.deepEqual(h.calls,[['claude-vscode.sidebar.open']]);
});
test('explicit navigation focuses the selected native agent, preserving conversations and ignoring arbitrary/unselected hosts',async()=>{
 const h=harness(['claude-code','codex']);
 assert.equal(await h.command('editorlm.focusAgent','claude-code'),true);
 assert.deepEqual(h.calls,[['claude-vscode.sidebar.open'],['claude-vscode.focus']]);
 await h.command('editorlm.focusAgent','codex');assert.equal(h.calls.at(-1)[0],'chatgpt.openSidebar');
 const before=h.calls.length;
 for(const host of ['github-copilot','workbench.action.terminal.new','__proto__',undefined])assert.equal(await h.command('editorlm.focusAgent',host),false);
 assert.equal(h.calls.length,before);
 const copilot=harness(['github-copilot']);await copilot.command('editorlm.focusAgent','github-copilot');
 assert.deepEqual(copilot.calls,[['workbench.action.chat.open']]);
});
test('Agents lists only current selections, handles cancellation and revalidates a stale choice',async()=>{
 const h=harness(['codex','claude-code']);await h.command('editorlm.showAgents');
 assert.deepEqual(Array.from(h.calls[0][1]),['codex','claude-code']);assert.equal(h.calls.length,1);
 h.choose(items=>{h.select(['claude-code']);return items[0];});await h.command('editorlm.showAgents');
 assert.equal(h.calls.length,2);
 h.choose(items=>items[0]);await h.command('editorlm.showAgents');
 assert.deepEqual(h.calls.slice(-2),[['claude-vscode.sidebar.open'],['claude-vscode.focus']]);
 const none=harness([]);await none.command('editorlm.showAgents');assert.equal(none.calls.length,0);assert.equal(none.messages.length,1);
});
test('completion focuses a single selected ready agent and offers the guide for multiple selections',async()=>{
 const one=harness(['codex']);await one.command('editorlm.setupAgentsReady',['codex']);assert.deepEqual(one.calls,[['chatgpt.openSidebar']]);
 const notReady=harness(['codex']);await notReady.command('editorlm.setupAgentsReady',[]);assert.equal(notReady.calls.length,0);
 const many=harness(['codex','claude-code']);await many.command('editorlm.setupAgentsReady',['codex','claude-code']);
 assert.deepEqual(many.calls,[['editorlm.gettingStarted']]);
 const invalid=harness(['codex']);await invalid.command('editorlm.setupAgentsReady',['unknown']);assert.equal(invalid.calls.length,0);
});
test('native focus failure reports a useful message without launching another agent',async()=>{
 const h=harness(['codex']);h.fail('chatgpt.openSidebar');assert.equal(await h.command('editorlm.focusAgent','codex'),false);
 assert.equal(h.messages.length,1);assert.deepEqual(h.calls,[['chatgpt.openSidebar']]);
});

test('recognizable direct buttons focus each selected host and update visibility after selection changes',async()=>{
 const h=harness(['codex','claude-code']);await h.refresh();
 assert.equal(h.contexts['editorlm.agentSelected.codex'],true);assert.equal(h.contexts['editorlm.agentSelected.github-copilot'],false);
 await h.command('editorlm.focusCodex');await h.command('editorlm.focusClaude');
 assert.deepEqual(h.calls,[['chatgpt.openSidebar'],['claude-vscode.sidebar.open'],['claude-vscode.focus']]);
 h.select(['github-copilot']);await h.refresh();assert.equal(h.contexts['editorlm.agentSelected.codex'],false);
 await h.command('editorlm.focusCodex');assert.equal(h.calls.length,3);
 await h.command('editorlm.focusCopilot');assert.equal(h.calls.at(-1)[0],'workbench.action.chat.open');
});

test('cloud navigation exposes all preinstalled agents without a project selection or automatic login',async()=>{
 for(const selected of [[],['codex']]){
  const h=harness(selected,true);h.vscode.workspace.workspaceFolders=undefined;await h.refresh();
  for(const host of ['codex','claude-code','github-copilot'])assert.equal(h.contexts['editorlm.agentSelected.'+host],true);
  assert.deepEqual(h.calls,[]);
  await h.command('editorlm.showAgents');
  assert.deepEqual(Array.from(h.calls[0][1]),['codex','claude-code','github-copilot']);
  assert.equal(h.calls.length,1);
  await h.command('editorlm.focusCopilot');
  assert.deepEqual(h.calls.at(-1),['workbench.action.chat.open']);
  assert.equal(await h.command('editorlm.focusAgent','unknown'),false);
 }
});
