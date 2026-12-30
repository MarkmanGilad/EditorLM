'use strict';
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');
const sha = data => createHash('sha256').update(data).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file,'utf8'));

// Exercise the packaged extension's actual queue, including the bundled
// interpreter arguments. The fixture has selectable text and needs no provider.
async function verifyInstalledPdfQueue({root,ext,reader,runtime,controls,inspect}) {
  const moduleAt = name => import(pathToFileURL(join(ext,'out','src',name)).href);
  const work=join(root,'queue-project');
  fs.mkdirSync(work);
  const input='sources/word.pdf', pdf=join(work,input);
  const skills=['corpus','source-processing','evidence-assessment','embedding','plan','draft','document-review','finalize','evidence-packet'];
  await (await moduleAt('capabilities/projectState.js')).writeProjectCapabilities(work,{
    schemaVersion:1,hosts:['codex'],pendingReload:false,enabled:{'editorlm.core':{
      version:'1.4.0',enabledAt:new Date().toISOString(),
      skills:skills.map(name=>({name:'editorlm-'+name,description:'Test declaration for '+name+'.'}))
    }}
  });
  await (await moduleAt('project/projectInitializer.js')).initializeProject(work,{conversation:'Hebrew',artifact:'Hebrew'});
  const extract=[
    'import sys,zipfile,json,pathlib,hashlib',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    '    record=next(r for r in json.loads(z.read("expected.json")) if r["kind"]=="table" and "word" in r["producer"].lower())',
    '    data=z.read(record["file"])',
    '    assert hashlib.sha256(data).hexdigest()==record["sha256"]',
    '    pathlib.Path(sys.argv[2]).write_bytes(data)',
    '    print(json.dumps(record["expected"]))',
  ].join('\n');
  const sample=spawnSync(reader,['-IB','-c',extract,controls,pdf],{encoding:'utf8',timeout:25000});
  assert.equal(sample.status,0,'Missing packaged queue test table: '+String(sample.stderr).slice(-320));
  const expected=JSON.parse(sample.stdout);
  const digest=sha(fs.readFileSync(pdf));
  const other=join(work,'sources','other.txt');
  fs.writeFileSync(other,'Unrelated text.');
  await (await moduleAt('sources/basicProcessing.js')).processExistingBasicTextSources(work);
  const entry=()=>json(join(work,'.editorlm','state','source-registry.json')).sources;
  const initial=entry()['sources/other.txt'];
  const {ManagedToolService}=await moduleAt('tools/managedToolService.js');
  const {prepareSourceRestart}=await moduleAt('sources/sourceReprocessing.js');
  const {readSourceText}=await moduleAt('sources/sourceText.js');
  const worker=new ManagedToolService(work,async()=>{throw Error('Unexpected viewer call');});
  const check=async()=>{
    const until=Date.now()+90000;
    while (Date.now()<until) {
      const rec=entry()[input];
      if(!rec.activeOperations?.extraction&&!rec.extractionRequest){
        assert.equal(rec.versions[rec.currentVersion].domains.extraction.status,'finished');
        const r=await readSourceText(work,input,{location:'page[1]'});
        assert.equal(r.tableCells?.length,10);
        for (const c of expected) {
          const item=r.tableCells.find(t=>t.row===c.row&&t.column===c.column);
          assert.equal(item?.pageNumber,1);
          assert.deepEqual([item.value,item.headers,item.rowHeader??null,item.unit??null],[c.value,c.header,c.label,c.unit]);
        }
        assert.deepEqual(entry()['sources/other.txt'],initial);
        assert.equal(sha(fs.readFileSync(pdf)),digest);
        return rec.lastProcessed;
      }
      await new Promise(r=>setTimeout(r,100));
    }
    throw Error('The PDF queue did not complete');
  };
  // Match the installed desktop interpreter selection. There is no login
  // data, provider key or live account in this disposable fixture.
  const vars={EDITORLM_DESKTOP_SESSION_FILE:join(root,'fixture-session'),EDITORLM_DESKTOP_PYTHON:reader,
    EDITORLM_DESKTOP_RUNTIME:runtime};
  const saved=Object.fromEntries(Object.keys(vars).map(k=>[k,process.env[k]]));
  try {
    Object.assign(process.env,vars);
    await worker.extractSource(input);
    const old=await check();
    assert.equal(old.kind,'pdf-extracted');
    inspect('managed-extraction');
    const restart=await prepareSourceRestart(work,input);
    await worker.restartSource(input,restart.fingerprint);
    const current=await check();
    assert.notEqual(current.parsedTextPath,old.parsedTextPath);
    for (const item of [old,current]) {
      assert.equal(sha(fs.readFileSync(join(work,item.parsedTextPath))),item.canonicalTextSha256);
      assert.equal(json(join(work,item.locationMapPath)).sourceSha256,digest);
    }
    inspect('manual-reprocessing');
    console.log('PDF_QUEUE_OK: Word table with 10 cells, direct extraction and manual restart');
  } finally {
    for (const [k,v] of Object.entries(saved)) { if (v===undefined) delete process.env[k]; else process.env[k]=v; }
  }
}

module.exports = { verifyInstalledPdfQueue };
