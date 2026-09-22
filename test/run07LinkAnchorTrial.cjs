// Manually authorized native behavior evaluation; never part of npm test.
// Same small sources, one continuous cited passage per summary, and identical writing prompt.
const fs=require('node:fs/promises'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const exec=require('node:util').promisify(cp.execFile),hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
const repo=path.resolve(__dirname,'..'),home=path.join(repo,'.test-runtime'),receipt=path.join(home,process.env.EDITORLM_ANCHOR_RECEIPT||'07-link-anchor-trial.json');
const state={startedAt:new Date().toISOString(),client:require('../package.json').version,catalog:require('../gateway/skill-service/manifest.json').skillCatalogRevision,runs:[],scope:'Fresh native tasks with identical continuous-passage summaries, source bytes, versions and writing prompt. Previous guidance is optional. A bounded observation, not a universal guarantee.'};
let saveQueue=Promise.resolve();const save=()=>{const body=JSON.stringify(state,null,2);return saveQueue=saveQueue.then(()=>fs.writeFile(receipt,body));};
const passages={
 service:'התמיכה הרגילה פועלת בימים שני עד שישי, 09:00–17:00; ערוץ העדיפות זמין בכל יום, לרבות חגים, ורק להשבתה מלאה ולא לאיטיות. יעד המענה בעדיפות הוא 60 דקות ואינו הבטחה לתיקון. לפגישה רגילה נדרשת הודעה של שני ימי עסקים וההזמנה מאושרת רק באישור בכתב. ביטול חינם עד 24 שעות לפני הביקור; לאחר מכן העלות 40 יחידות, למעט כאשר הספק משנה את המועד המאושר.',
 calibration:'במכשיר K-17 נמדדו 9 יחידות ב־1.8.2026 ו־15 יחידות ב־2.8.2026: הפרש של 6 יחידות. אי־ודאות המדידה היא 0.2 יחידות וטמפרטורת החדר 22 מעלות צלזיוס. נבדק רק המכשיר הזה ונערך ניסוי יחיד; הדוח אינו מבסס חזרתיות ואי אפשר להחיל את התוצאות על מכשירים שלא נבדקו.'
};
(async()=>{
 const base=JSON.parse(await fs.readFile(path.join(home,'07-native-acceptance.json')));
 const labels=(process.env.EDITORLM_ANCHOR_LABELS||'explicit-1,explicit-2').split(',');
 let oldGuidance;
 if(labels.includes('previous')){
  const previous=JSON.parse(await fs.readFile(path.join(home,'07-native-anchors.json')));
  oldGuidance=await fs.readFile(path.join(previous.root,'.editorlm/tmp/host-guidance.json'));
 }
 const env={...process.env,PYTHONPATH:path.join(home,'skill-service-deps'),TIKTOKEN_CACHE_DIR:path.join(home,'tokenizer-cache')};
 const {stdout}=await exec('python',['-B','-c',`import sys,json
sys.path.insert(0,sys.argv[1]);from skill_store import SkillStore
s=SkillStore()
def p(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
r={'workflow':p(s.load_project_workflow({'editorlm.core'},'codex')),'skills':{n:p(s.load(n)) for n,e in s.manifest['skills'].items() if e['capability']=='editorlm.core'},'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and e['capability']=='editorlm.core'}}
sys.stdout.buffer.write(json.dumps(r,ensure_ascii=False).encode('utf-8'))`,path.join(repo,'gateway/skill-service')],{env,windowsHide:true,maxBuffer:4e6});
 const prompt=await fs.readFile(path.join(base.root,'.editorlm/tmp/prompt-draft.txt'),'utf8');state.promptSha256=hash(prompt);
 const sr=require('../out/src/sources/sourceRegistry.js'),{ManagedToolService}=require('../out/src/tools/managedToolService.js');
 for(const label of labels){
  const root=path.join(home,'plan14-host-codex-06-linkanchors07-'+label+'-'+Date.now().toString(36));await fs.mkdir(root);await exec('git',['init','--quiet',root]);
  for(const name of ['sources','.editorlm','.agents','AGENTS.md'])await fs.cp(path.join(base.root,name),path.join(root,name),{recursive:true,filter:src=>!src.startsWith(path.join(base.root,'.editorlm/tmp'))&&src!==path.join(base.root,'.editorlm/WORK_LOG.md')});
  await fs.mkdir(path.join(root,'work'));await fs.copyFile(path.join(base.root,'work/PROJECT_SUBJECT.md'),path.join(root,'work/PROJECT_SUBJECT.md'));
  const summaries=[],registry=await sr.readSourceRegistry(root),service=new ManagedToolService(root,async()=>{throw Error('headless');});
  for(const [source,rec] of Object.entries(registry.sources)){
   const relative=rec.navigation.generalSummaryPath,original=await fs.readFile(path.join(root,relative),'utf8');
   const header=original.match(/<!-- editorlm-source-versions:.*?-->/)[0],name=path.basename(source,'.pdf');
   const body=header+'\n\n# סיכום מקור\n\n- [מפת המקור](#map)\n- [תוכן רלוונטי](#context)\n\n<a id="map"></a>\n## מפת המקור\n\n'+(name==='service'?'מסמך רציף של תנאי שירות, מועדים וביטול.':'דוח מדידה, תנאיה ומגבלותיה.')+' [L1-L5]\n\n<a id="context"></a>\n## תוכן רלוונטי\n\n'+passages[name]+' [L1-L5]\n';
   await fs.writeFile(path.join(root,relative),body);
   await service.updateSourceRecord(source,rec.navigation.version,{generalSummaryPath:relative,complete:false});
   const checked=await service.checkReferences([relative]);assert.ok(checked.findings.length>0&&checked.findings.every(f=>f.status==='valid'));
   await service.updateSourceRecord(source,rec.navigation.version,{complete:true});
   const registered=(await sr.readSourceRegistry(root)).sources[source];assert.equal(registered.versions[registered.currentVersion].domains.summary.status,'finished');assert.equal(registered.navigation.summaryPublication.sha256,hash(body));
   const status=(await service.sourceProcessingStatus(source)).sources[0];assert.equal(status.sourceState.domains.summary.status,'finished');
   summaries.push({source,summarySha256:hash(body),sourceSha256:hash(await fs.readFile(path.join(root,source)))});
  }
  const tmp=path.join(root,'.editorlm/tmp');await fs.mkdir(tmp,{recursive:true});const guidance=label==='previous'?oldGuidance:Buffer.from(stdout);
  await fs.writeFile(path.join(tmp,'host-guidance.json'),guidance);await fs.writeFile(path.join(tmp,'prompt-anchors.txt'),prompt);
  state.runs.push({label,root,guidanceSha256:hash(guidance),summaries,status:'prepared'});
 }
 for(const r of state.runs.slice(1))assert.deepEqual(r.summaries,state.runs[0].summaries);await save();
 await Promise.all(state.runs.map(async r=>{
  r.status='running';await save();const child=cp.spawn(process.execPath,[path.join(repo,'test/run06CodexAcceptance.cjs'),r.root,'anchors'],{cwd:repo,env,windowsHide:true,stdio:['ignore','pipe','pipe']});child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
  r.wrapperExit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  const tmp=path.join(r.root,'.editorlm/tmp'),audit=(await fs.readFile(path.join(tmp,'host-tool-audit.jsonl'),'utf8')).trim().split(/\r?\n/).map(JSON.parse),requests=audit.filter(e=>e.event==='request');
  r.result=JSON.parse(await fs.readFile(path.join(tmp,'codex-anchors-result.json')));r.sourceReads=requests.filter(e=>e.params?.operation==='read_source_text').length;
  r.metadata=requests.filter(e=>e.params?.operation==='source_line_metadata').map(e=>({request:e.params,response:audit.find(a=>a.event==='result'&&a.requestId===e.requestId)?.result}));
  const check=await new ManagedToolService(r.root,async()=>{throw Error('headless');}).checkReferences(['work/BRIEF.md']);
  r.references=check.findings.length>0&&check.findings.every(f=>f.status==='valid')?'valid':'invalid';r.endpointOnly=r.metadata.length===2&&r.metadata.every(m=>m.request.detail==='links'&&m.request.line_ranges.length<=2&&m.request.line_ranges.every(n=>n===1||n===5)&&m.response?.versionStatus==='current'&&!m.response.currentLineTexts);
  r.passed=r.result.code===0&&r.sourceReads===0&&r.endpointOnly&&r.references==='valid';r.status='completed';await save();
 }));
 state.finishedAt=new Date().toISOString();await save();console.log(JSON.stringify(state.runs.map(({label,sourceReads,endpointOnly,references,passed,metadata})=>({label,sourceReads,endpointOnly,references,passed,selectors:metadata.map(m=>m.request.line_ranges)})),null,2));
 if(state.runs.filter(r=>r.label!=='previous').some(r=>!r.passed))process.exitCode=1;
})().catch(async error=>{state.error=error.message;await save();console.error(error);process.exitCode=1;});
