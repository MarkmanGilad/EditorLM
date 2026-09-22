// User-authorized, bounded notation experiment. Never run by npm test.
// This evaluates an alternative input notation; it does not change the production contract.
const fs=require('node:fs/promises'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const exec=require('node:util').promisify(cp.execFile),hash=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
const repo=path.resolve(__dirname,'..'),home=path.join(repo,'.test-runtime'),receipt=path.join(home,'07-notation-trial.json');
const state={startedAt:new Date().toISOString(),runs:[],scope:'Only citation notation in user-selected summary input copies differs. Both arms use the same original soft start/end guidance and the same prompt/legend. Registered production summaries remain unchanged because comma notation is not supported by the current completion checker. This tests agent interpretation, not registry compatibility. Two fresh native tasks; synthetic sources only; not a statistically established effect.'};
const save=()=>fs.writeFile(receipt,JSON.stringify(state,null,2));
(async()=>{
 const base=JSON.parse(await fs.readFile(path.join(home,'07-native-acceptance.json'))),sr=require('../out/src/sources/sourceRegistry.js');
 const guidance=await fs.readFile(path.join(base.root,'.editorlm/tmp/host-guidance.json'));
 const prompt=(await fs.readFile(path.join(base.root,'.editorlm/tmp/prompt-draft.txt'),'utf8'))+'\nהשתמש לצורך הכתיבה בשני קובצי הסיכום העדכניים שב־.editorlm/tmp/summary-inputs/service.md וב־.editorlm/tmp/summary-inputs/calibration.md. הבהרת סימון לצורך ניסוי זה בלבד: [L123-L145] וגם [123,145] מציינים אותו טווח רציף של שורות קנוניות 123 עד 145; [L123] וגם [123] מציינים שורה יחידה. שתי הצורות הן הפניות מקור בסיכומים.';
 state.guidanceSha256=hash(guidance);state.promptSha256=hash(prompt);state.baselineRoot=base.root;
 for(const notation of ['standard','comma']){
  const root=path.join(home,'plan14-host-codex-06-notation07-'+notation+'-'+Date.now().toString(36));await fs.mkdir(root);await exec('git',['init','--quiet',root]);
  for(const name of ['sources','.editorlm','.agents','AGENTS.md'])await fs.cp(path.join(base.root,name),path.join(root,name),{recursive:true,filter:src=>!src.startsWith(path.join(base.root,'.editorlm','tmp'))&&src!==path.join(base.root,'.editorlm','WORK_LOG.md')});
  await fs.mkdir(path.join(root,'work'));await fs.copyFile(path.join(base.root,'work/PROJECT_SUBJECT.md'),path.join(root,'work/PROJECT_SUBJECT.md'));
  const tmp=path.join(root,'.editorlm/tmp');await fs.mkdir(path.join(tmp,'summary-inputs'),{recursive:true});
  const registry=await sr.readSourceRegistry(root),summaries=[];
  for(const [source,rec] of Object.entries(registry.sources)){
   const relative=rec.navigation.generalSummaryPath,file=path.join(root,relative),original=await fs.readFile(file,'utf8');
   const body=notation==='comma'?original.replace(/\[L(\d+)-L(\d+)\]/g,'[$1,$2]').replace(/\[L(\d+)\]/g,'[$1]'):original;
   const normalized=notation==='comma'?body.replace(/\[(\d+),(\d+)\]/g,'[L$1-L$2]').replace(/\[(\d+)\]/g,'[L$1]'):body;
   const input=path.join(tmp,'summary-inputs',path.basename(source,'.pdf')+'.md');
   assert.equal(normalized,original);await fs.writeFile(input,body);
   summaries.push({source,path:path.relative(root,input),sha256:hash(body),normalizedSha256:hash(normalized),sourceSha256:hash(await fs.readFile(path.join(root,source)))});
  }
  await fs.writeFile(path.join(tmp,'host-guidance.json'),guidance);await fs.writeFile(path.join(tmp,'prompt-format.txt'),prompt);
  state.runs.push({notation,root,summaries,status:'prepared'});
 }
 assert.deepEqual(state.runs[0].summaries.map(s=>s.normalizedSha256),state.runs[1].summaries.map(s=>s.normalizedSha256));await save();
 await Promise.all(state.runs.map(async item=>{
  item.status='running';await save();
  const child=cp.spawn(process.execPath,[path.join(repo,'test/run06CodexAcceptance.cjs'),item.root,'format'],{cwd:repo,env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.stdout.pipe(process.stdout);child.stderr.pipe(process.stderr);
  item.runnerExit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  const tmp=path.join(item.root,'.editorlm/tmp'),audit=(await fs.readFile(path.join(tmp,'host-tool-audit.jsonl'),'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  item.result=JSON.parse(await fs.readFile(path.join(tmp,'codex-format-result.json')));
  const requests=audit.filter(e=>e.event==='request');
  item.metadata=requests.filter(e=>e.params?.operation==='source_line_metadata').map(e=>({source:e.params.source,line_ranges:e.params.line_ranges,detail:e.params.detail}));
  item.sourceReads=requests.filter(e=>e.params?.operation==='read_source_text').length;
  item.errors=audit.filter(e=>e.event==='error').map(e=>e.error);item.status=item.result.code===0?'completed':'failed';await save();
 }));
 state.finishedAt=new Date().toISOString();await save();console.log(JSON.stringify(state.runs.map(({notation,metadata,sourceReads,status})=>({notation,metadata,sourceReads,status})),null,2));
})().catch(async e=>{state.error=e.message;await save();console.error(e);process.exitCode=1;});
