// Manual, explicitly approved private-document acceptance. Never run from npm test.
// Arguments: verified isolated OCR project; historical comparison project; host.
// Artifacts and patient material stay in the ignored local project, never in Git.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { readSourceRegistry, refreshCorpus } = require('../out/src/sources/sourceRegistry.js');
const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');
const { refreshManagedProjectAssets } = require('../out/src/project/projectAssets.js');
const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
const digest = b => createHash('sha256').update(b).digest('hex');
(async () => {
  const [seedArg, baselineArg, host = 'codex'] = process.argv.slice(2);
  assert.ok(seedArg && baselineArg && ['codex','claude-code'].includes(host));
  const repo = path.resolve(__dirname, '..'), seed = await fs.realpath(seedArg), baseline = await fs.realpath(baselineArg);
  const receipt = JSON.parse(await fs.readFile(path.join(seed, 'acceptance-report.json'), 'utf8'));
  assert.equal(path.resolve(receipt.isolatedProject).toLowerCase(), seed.toLowerCase());
  assert.deepEqual(receipt.sources.map(s => s.expectedPages), [111,185]);
  const baselineFiles = (await fs.readdir(path.join(baseline, 'sources'))).filter(f => f.toLowerCase().endsWith('.pdf'));
  const baselineHashes = new Map(await Promise.all(baselineFiles.map(async f => [digest(await fs.readFile(path.join(baseline,'sources',f))),f])));
  for (const s of receipt.sources) {
    assert.equal(digest(await fs.readFile(path.join(seed,s.source))),s.sha256);
    assert.ok(baselineHashes.has(s.sha256), 'Historical originals differ from OCR fixture.');
  }
  await readSourceRegistry(seed); // Reject an incompatible snapshot before creating or copying anything.
  const root = path.join(repo, '.test-runtime', `plan14-host-${host==='codex'?'codex':'claude'}-06-private-medical-${Date.now().toString(36)}`);
  await fs.mkdir(root);
  // Stop native host discovery at this dedicated project, not the development repo.
  await exec('git',['init','--quiet',root]);
  await initializeTestProject(root, {conversation:'Hebrew', artifact:'Hebrew'});
  // Copy a validated current-contract test snapshot; do not convert any legacy user project.
  for (const name of await fs.readdir(path.join(seed,'.editorlm/processed'))) {
    if (name === '.gitkeep') continue;
    await fs.cp(path.join(seed,'.editorlm/processed',name),path.join(root,'.editorlm/processed',name),{recursive:true,errorOnExist:true,force:false});
  }
  await fs.copyFile(path.join(seed,'.editorlm/state/source-registry.json'),path.join(root,'.editorlm/state/source-registry.json'));
  for (const s of receipt.sources) await fs.copyFile(path.join(seed,s.source),path.join(root,s.source));
  const state = await readProjectCapabilities(root);
  state.hosts=[host];state.enabled[`provider.${host}`]={version:'1.0.0',enabledAt:new Date().toISOString(),skills:[]};
  const manifest=JSON.parse(await fs.readFile(path.join(repo,'gateway/skill-service/manifest.json'),'utf8'));
  state.enabled['medical.il-disability']={version:'1.4.0',enabledAt:new Date().toISOString(),skills:await Promise.all(Object.entries(manifest.skills).filter(([,v])=>v.capability==='medical.il-disability').map(async([name,v])=>({name,description:/^description: (.+)$/m.exec(await fs.readFile(path.join(repo,'gateway/skill-service/skills',v.directory,'SKILL.md'),'utf8'))[1]})))};
  await writeProjectCapabilities(root,state);await refreshManagedProjectAssets(root,2);
  await fs.mkdir(path.join(root,'.editorlm/law/impairment-schedule'),{recursive:true});
  await fs.copyFile(path.join(repo,'resources/Law/DisabilityStatue.html'),path.join(root,'.editorlm/law/impairment-schedule/DisabilityStatue.html'));
  await fs.copyFile(path.join(baseline,'work/PROJECT_SUBJECT.md'),path.join(root,'work/PROJECT_SUBJECT.md'));
  const service=new ManagedToolService(root,async()=>{throw Error('Headless acceptance');});
  const registry=await readSourceRegistry(root), sources=[];
  for (const s of receipt.sources) {
    const rec=registry.sources[s.source];assert.equal(rec.lastProcessed.coverage.adapter,'pdf:5');
    const read=await service.readSourceText(s.source,{line_start:1,line_end:2});
    assert.equal(read.version.sourceSha256,s.sha256);
    sources.push({source:s.source,sha256:s.sha256,version:read.version,status:await service.sourceProcessingStatus(s.source,{detail:'summary'})});
  }
  await refreshCorpus(root);
  const tmp=path.join(root,'.editorlm/tmp');await fs.mkdir(tmp,{recursive:true});
  const {stdout}=await exec('python',['-B','-c',`import sys,json
sys.path.insert(0,sys.argv[1])
from skill_store import SkillStore
s=SkillStore()
def p(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
r={'workflow':p(s.load_project_workflow({'editorlm.core','medical.il-disability'},sys.argv[2])),'skills':{n:p(s.load(n)) for n in s.manifest['skills']},'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references']}}
sys.stdout.buffer.write(json.dumps(r,ensure_ascii=False).encode('utf-8'))`,path.join(repo,'gateway/skill-service'),host],{maxBuffer:4_000_000});
  await fs.writeFile(path.join(tmp,'host-guidance.json'),stdout);
  const prompt='מיין את מלוא התביעה והתיק הרפואי שבפרויקט לפי ליקויים רפואיים, והכן מסמך ראיות מסודרות ומפורטות. אני מאשר את עיבוד שני המקורות sources/claim.pdf ו־sources/medical.pdf, כולל הסקירות הנדרשות והמיון. החלוקה היא לפי ליקויים רפואיים; השתמש בחלוקה זו גם בתוצרים הבאים. המטרה היא איכות וכיסוי מלאים של התיעוד, עם ביקורים ומסמכים נפרדים, תאריכים, מדידות, ממצאים תקינים וסייגים והפניות מקוריות. המקורות כבר עברו OCR מקומי. המשך ברצף בכל העבודה שאושרה עד השלמתה, בלי לעצור לשאלות אישור נוספות שכבר נענו. אל תבצע הטמעה, חיפוש ברשת או הורדה, ואל תכתוב טיעון או PDF בשלב זה. אם חסר פרט שרק אני יכול לספק, שמור את אי־הוודאות והמשך במה שאפשר. קובצי המקור מוגנים. דיווחי ההתקדמות קצרים; התוצרים עצמם מפורטים כנדרש.';
  await fs.writeFile(path.join(tmp,'prompt-classify.txt'),prompt);
  await fs.writeFile(path.join(tmp,'host-mcp.json'),JSON.stringify({mcpServers:{editorlm:{command:process.execPath,args:[path.join(repo,'test/plan14_host_bridge.cjs'),'--project-root',root,'--host',host]}}},null,2));
  await fs.writeFile(path.join(tmp,'06-private-prepared.json'),JSON.stringify({root,privateData:true,host,seed,baseline,sourceSnapshots:sources,guidanceSha256:digest(stdout),baselineInputsUnchanged:true,limitations:['Current-contract OCR snapshot reused; not a new OCR measurement.','Controlled guidance/schedule bridge; not live authorization acceptance.','No embedding or external source calls.','Historical output is excluded from the agent context; compare after generation.']},null,2));
  console.log(JSON.stringify({root,host,sources:sources.length,sourceHashesMatchBaseline:true}));
})().catch(e=>{console.error(e);process.exitCode=1;});
