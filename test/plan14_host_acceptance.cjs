// Explicitly authorized, manual multi-turn agent acceptance. Never run in npm test.
// prepare composes local product guidance and seeds previously inspected synthetic
// Office evidence. claude invokes an authenticated host; it does not install it.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const exec = promisify(execFile);
const repo = path.resolve(__dirname, '..');
const sha = b => createHash('sha256').update(b).digest('hex');
async function main() {
  const [phase, supplied, turn] = process.argv.slice(2);
  const root = await fs.realpath(path.resolve(supplied));
  const permittedBases = [await fs.realpath(path.join(repo, '.test-runtime')),
    await fs.realpath(path.join(require('node:os').tmpdir(), 'editorlm-06-native')).catch(() => undefined)].filter(Boolean);
  assert.ok(permittedBases.some(base => path.dirname(root).toLowerCase() === base.toLowerCase()));
  assert.match(path.basename(root), /^plan14-host-(codex|claude)-[a-z0-9-]+$/);
  const host = path.basename(root).includes('-claude-') ? 'claude-code' : 'codex';
  const tmp = path.join(root, '.editorlm/tmp');
  await fs.mkdir(tmp, { recursive:true });
  if (phase === 'verify-long') {
    const { readSourceRegistry } = require('../out/src/sources/sourceRegistry.js');
    const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
    const receipt=JSON.parse(await fs.readFile(path.join(root,'fixture-receipt.json'),'utf8'));
    const source=receipt.source, record=(await readSourceRegistry(root)).sources[source], p=record.lastProcessed;
    assert.equal(receipt.pageCount,111); assert.equal(receipt.queue.items.length,5);
    assert.equal(sha(await fs.readFile(path.join(root,source))),receipt.sourceSha256);
    assert.equal(record.sourceId,receipt.sourceId);
    const map=JSON.parse(await fs.readFile(path.join(root,p.locationMapPath),'utf8'));
    assert.equal(map.pdfInventory.pages.length,111);
    assert.ok(map.pdfInventory.pages.every(page=>page.scanPage&&!page.appearanceRequired));
    const text=await fs.readFile(path.join(root,p.parsedTextPath),'utf8');
    for(let n=1;n<=5;n++) assert.ok(text.includes(`SCAN PAGE ${n}: VALUE ${100+n}`));
    assert.equal(p.ocrRequiredReviewCount,5); assert.equal(p.ocrRecordedDecisionCount,5);
    assert.equal(p.ocrReviewPendingCount,0); assert.equal(p.ocrUnresolvedCount,0);
    assert.equal(p.coverage.domains.find(d=>d.id==='appearance').status,'not_material');
    const queue=await new ManagedToolService(root,async()=>{}).getSourceReviewQueue(source,'all',{item_type:'all',view:'work'});
    assert.equal(queue.items.length,0);
    const audit=(await fs.readFile(path.join(tmp,'host-tool-audit.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    const renders=audit.filter(e=>e.event==='request'&&e.params?.operation==='get_rendered_source_page').map(e=>e.params);
    assert.deepEqual(renders.map(p=>p.page),[1,2,3,4,5]);
    assert.ok(renders.every(p=>p.mode==='review'&&p.source===source&&!p.crop));
    const current=record.versions[record.currentVersion];
    assert.equal(current.canonicalRevision,receipt.canonicalRevision+1);
    assert.equal(current.domains.summary.status,'pending'); assert.equal(current.domains.embedding.status,'pending');
    const result={host,pageCount:111,initialMandatoryPages:receipt.queue.items.map(i=>i.page),renderedPages:renders.map(p=>p.page),
      sourceSha256:record.sourceSha256,canonicalRevision:current.canonicalRevision,canonicalTextSha256:p.canonicalTextSha256,
      remainingReviewItems:0,appearanceRequiredPages:0,originalUnchanged:true,summaryStatus:current.domains.summary.status,
      embeddingStatus:current.domains.embedding.status,auditSha256:sha(await fs.readFile(path.join(tmp,'host-tool-audit.jsonl'))),
      limitation:'Controlled OCR recognizer; structural postconditions complement, not replace, actual agent image inspection.'};
    await fs.writeFile(path.join(tmp,'host-long-postconditions.json'),JSON.stringify(result,null,2)); console.log(JSON.stringify(result)); return;
  }
  if (phase === 'verify') {
    // Structural postconditions only. Actual model inspection and conversational
    // behavior must be assessed from the separate host transcripts/replies.
    const { readSourceRegistry } = require('../out/src/sources/sourceRegistry.js');
    const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
    const registry = await readSourceRegistry(root);
    const source = 'sources/host-evidence.pdf', record = registry.sources[source];
    const before = JSON.parse(await fs.readFile(path.join(tmp,'host-before-reviews.json'),'utf8'));
    assert.equal(sha(await fs.readFile(path.join(root,source))),before.originalSha256);
    assert.equal(record.sourceId,before.sourceId);
    const current = record.versions[record.currentVersion];
    assert.equal(current.canonicalRevision,4);
    assert.equal(current.domains.summary.status,'pending');
    assert.equal(current.domains.embedding.status,'pending');
    const text = await fs.readFile(path.join(root,record.lastProcessed.parsedTextPath),'utf8');
    for (const expected of ['COUNT 17','TOTAL 29','VALUE 42','CLEAN 64']) assert.ok(text.includes(expected),expected);
    assert.match(text,/ALPHA[^\n]*12/); assert.match(text,/BETA[^\n]*7/);
    assert.notEqual(sha(text),before.canonicalTextSha256);
    const queue = await new ManagedToolService(root,async()=>{}).getSourceReviewQueue(source,'all',{item_type:'all',view:'work'});
    assert.equal(queue.items.length,0);
    assert.equal(record.lastProcessed.ocrRequiredReviewCount,3);
    assert.equal(record.lastProcessed.ocrReviewPendingCount,0);
    assert.equal(record.lastProcessed.visualCoverage.occurrenceCount,1);
    const suggestions=record.lastProcessed.coverage.domains.find(d=>d.id==='appearance').reviewSuggestions;
    assert.equal(suggestions.length,1); assert.equal(suggestions[0].pageNumber,6); assert.equal(suggestions[0].deferred,true);
    const office='sources/fixture.docx';
    const seed=await readSourceRegistry(path.join(repo,'.test-runtime/plan14-docx-visual-20260919'));
    assert.deepEqual(registry.sources[office],seed.sources[office],'Retained viewing must not modify the Office record.');
    const audit=(await fs.readFile(path.join(tmp,'host-tool-audit.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    const retained=audit.filter(e=>e.event==='result').flatMap(e=>e.result?.images??[]).filter(i=>i.source===office&&i.retainedEvidence);
    assert.ok(retained.some(i=>i.origin==='retained_visual_evidence'&&i.unitKind==='writer-page'));
    const officeRequests=audit.filter(e=>e.event==='request'&&e.params?.source===office).map(e=>e.params);
    assert.ok(officeRequests.every(p=>p.operation==='get_source_review_queue'||p.operation==='get_rendered_source_page'&&p.mode==='review'));
    const receipt={host,verifiedAt:new Date().toISOString(),originalSha256:before.originalSha256,sourceId:record.sourceId,
      canonicalRevision:current.canonicalRevision,canonicalTextSha256:sha(text),mandatoryOcrPages:3,independentImagePages:1,
      remainingWorkItems:queue.items.length,optionalVectorDeferred:true,summaryStatus:current.domains.summary.status,
      embeddingStatus:current.domains.embedding.status,officeRecordUnchanged:true,
      retainedEvidence:retained.map(i=>({origin:i.origin,sourceSha256:i.sourceSha256,evidenceSha256:i.evidenceSha256,sourceLocation:i.sourceLocation})),
      auditSha256:sha(await fs.readFile(path.join(tmp,'host-tool-audit.jsonl'))),
      limitation:'These are structural postconditions, not an automated assertion that the model visually inspected the images or followed conversational policy.'};
    await fs.writeFile(path.join(tmp,'host-postconditions.json'),JSON.stringify(receipt,null,2));
    console.log(JSON.stringify(receipt)); return;
  }
  if (phase === 'prepare') {
    const guidance = await exec('python', ['-B','-c', `import sys,json
sys.path.insert(0,sys.argv[1])
from skill_store import SkillStore
s=SkillStore();host=sys.argv[2]
def payload(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
result={'workflow':payload(s.load_project_workflow({'editorlm.core'},host)), 'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and e['capability']=='editorlm.core'}, 'skills':{n:payload(s.load(n)) for n,e in s.manifest['skills'].items() if e['capability']=='editorlm.core'}}
sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))`, path.join(repo,'gateway/skill-service'), host], { maxBuffer:4_000_000, encoding:'utf8' });
    await fs.writeFile(path.join(tmp,'host-guidance.json'),guidance.stdout,'utf8');
    const { readSourceRegistry, saveSourceRegistry, refreshCorpus } = require('../out/src/sources/sourceRegistry.js');
    const { getVisualReview } = require('../out/src/sources/visualReview.js');
    const seed = path.join(repo,'.test-runtime/plan14-docx-visual-20260919');
    const old = await readSourceRegistry(seed), registry = await readSourceRegistry(root);
    const source='sources/fixture.docx';
    assert.equal(await fs.access(path.join(tmp,'host-prepared.json')).then(()=>true,()=>false),false,'Never overwrite a prepared run.');
    const accepted = JSON.parse(await fs.readFile(path.join(seed,'acceptance-result.json'),'utf8'));
    assert.equal(accepted.visualOccurrences,5);
    if (!registry.sources[source]) {
    await fs.copyFile(path.join(seed,source),path.join(root,source));
    for (const folder of ['.editorlm/processed','.editorlm/knowledge/documents']) {
      await fs.mkdir(path.join(root,folder),{recursive:true});
      for (const name of await fs.readdir(path.join(seed,folder))) {
        await fs.cp(path.join(seed,folder,name),path.join(root,folder,name),{recursive:true,errorOnExist:true,force:false});
      }
    }
    registry.sources[source]=structuredClone(old.sources[source]);
    await saveSourceRegistry(root,registry);
    await refreshCorpus(root);
    } else {
      assert.equal(registry.sources[source].sourceId,old.sources[source].sourceId);
      assert.equal(registry.sources[source].lastProcessed.canonicalTextSha256,old.sources[source].lastProcessed.canonicalTextSha256);
      assert.equal(sha(await fs.readFile(path.join(root,source))),sha(await fs.readFile(path.join(seed,source))));
    }
    const q=await getVisualReview(root,source,undefined,20,{status:'all',view:'history'});
    assert.equal(q.resolvedCount,5); assert.equal(q.pendingCount+q.unresolvedCount,0);
    const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');
    const capabilities=await readProjectCapabilities(root);
    capabilities.hosts=[host];
    capabilities.enabled[`provider.${host}`]={version:'1.0.0',enabledAt:new Date().toISOString(),skills:[]};
    await writeProjectCapabilities(root,capabilities);
    await fs.writeFile(path.join(root,'CLAUDE.md'),await fs.readFile(path.join(root,'AGENTS.md')));
    await fs.writeFile(path.join(root,'work/PROJECT_SUBJECT.md'),'# Project subject\n\nDescribe the observations in the controlled study source, distinguishing reported measurements from uncertain readings. Use only the registered local sources and preserve original locations. Do not infer numerical values from unlabelled shapes.\n');
    const tools={mcpServers:{editorlm:{command:process.execPath,args:[path.join(repo,'test/plan14_host_bridge.cjs'),'--project-root',root,'--host',host]}}};
    await fs.writeFile(path.join(tmp,'host-mcp.json'),JSON.stringify(tools,null,2));
    await fs.writeFile(path.join(tmp,'host-prepared.json'),JSON.stringify({host,preparedAt:new Date().toISOString(),guidanceSha256:sha(guidance.stdout),retainedSource:source,retainedSourceSha256:sha(await fs.readFile(path.join(root,source))),retainedItems:q.items.map(i=>({elementId:i.elementId,sourceLocation:i.sourceLocation,kind:i.review.mapping.kind})),limitations:['Synthetic OCR recognizer outputs are controlled, not an accuracy benchmark.','Office starting state copied from prior actually inspected current-contract synthetic acceptance.','Local guidance/account transport replaces live service; no installation/deployment.']},null,2));
    console.log(JSON.stringify({root,host,retainedResolved:q.resolvedCount})); return;
  }
  assert.ok(['claude','claude-new','claude-native','claude-native-new'].includes(phase)); assert.equal(host,'claude-code'); assert.match(turn,/^[a-z0-9-]+$/);
  const prompt=await fs.readFile(path.join(tmp,`prompt-${turn}.txt`),'utf8');
  const sessionPath=path.join(tmp,'claude-session.json');
  const saved=phase.endsWith('-new')?null:await fs.readFile(sessionPath,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
  const session=saved?.sessionId??randomUUID();
  // Restricted mode disables project settings sources and, in this host build,
  // project skill discovery. The native-discovery variant reads project settings
  // only; still no command/network tool, global settings or ambient MCP servers.
  const hostMode=phase.startsWith('claude-native')?['--setting-sources','project']:['--restricted'];
  const args=['--print','--verbose','--output-format','stream-json',...hostMode,'--strict-mcp-config','--mcp-config',path.join(tmp,'host-mcp.json'),'--permission-mode','dontAsk','--permission-prompts','none','--tools','Read,Write,Edit,Skill','--allowedTools','mcp__editorlm__*','Read','Write','Edit','Skill','--no-chrome',...(saved?['--resume',session]:['--session-id',session])];
  const executable=path.join(process.env.USERPROFILE,'.vscode/extensions/anthropic.claude-code-2.1.278-win32-x64/resources/native-binary/claude.exe');
  const logPath=path.join(tmp,`claude-${turn}.jsonl`), errorPath=path.join(tmp,`claude-${turn}.stderr.log`);
  const log=await fs.open(logPath,'wx'), errors=await fs.open(errorPath,'wx');
  const child=spawn(executable,args,{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  await fs.writeFile(sessionPath,JSON.stringify({sessionId:session,pid:child.pid,lastTurn:turn,startedAt:new Date().toISOString()}));
  let logWrites=Promise.resolve(), errorWrites=Promise.resolve();
  child.stdout.on('data',d=>{logWrites=logWrites.then(()=>log.write(d));});
  child.stderr.on('data',d=>{errorWrites=errorWrites.then(()=>errors.write(d));});
  child.stdin.end(prompt);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  await Promise.all([logWrites,errorWrites]);
  await log.close(); await errors.close();
  const events=(await fs.readFile(logPath,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const result=events.findLast(e=>e.type==='result');
  await fs.writeFile(path.join(tmp,`claude-${turn}-result.json`),JSON.stringify({code,result},null,2));
  console.log(JSON.stringify({code,sessionId:session,result:result?.result,isError:result?.is_error,permissionDenials:result?.permission_denials,logPath}));
  if(code!==0||result?.is_error)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
