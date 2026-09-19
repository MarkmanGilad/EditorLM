// Two-phase visual acceptance in a fresh project. Inspect prepare's image and
// occurrence context, then pass the actual observed description to complete.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { readSourceRegistry } = require('../out/src/sources/sourceRegistry.js');
const { readSourceText } = require('../out/src/sources/sourceText.js');
const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
const { loadEmbeddableSources } = require('../out/src/embedding/projectCorpus.js');
const exec = promisify(execFile);
const sources = ['sources/diagram.md','sources/diagram.html','sources/diagram.rtf'];
(async () => {
  const [phase, supplied, observation] = process.argv.slice(2);
  assert.ok(supplied && ['prepare','complete'].includes(phase));
  const root = path.resolve(supplied);
  const service = new ManagedToolService(root,async()=>{throw new Error('No provider call expected');});
  if (phase === 'prepare') {
    await fs.mkdir(root); await initializeTestProject(root);
    await exec('python',['-B','-c',`import sys
from pathlib import Path
from PIL import Image,ImageDraw
root=Path(sys.argv[1]);p=root/'sources/diagram.png'
i=Image.new('RGB',(680,260),'white');d=ImageDraw.Draw(i)
d.ellipse((35,70,195,230),fill='#9ac9ef',outline='black',width=3)
d.text((107,128),'A',fill='black',font_size=36)
d.polygon([(540,65),(435,230),(645,230)],fill='#a6d99b',outline='black',width=3)
d.text((530,148),'B',fill='black',font_size=36)
d.line((220,150,405,150),fill='black',width=8);d.polygon([(405,150),(380,130),(380,170)],fill='black')
d.text((28,16),'Controlled diagram',fill='black',font_size=25)
i.save(p)
(root/'sources/diagram.md').write_text('# Process diagram\\nFirst occurrence:\\n![Diagram](diagram.png)\\nSecond occurrence:\\n![Diagram again][graph]\\n\\n[graph]: diagram.png\\n',encoding='utf-8')
(root/'sources/diagram.html').write_text('<h1>Process diagram</h1><p>One independent diagram follows.</p><img src="diagram.png" alt="Diagram">',encoding='utf-8')
(root/'sources/diagram.rtf').write_text('{\\\\rtf1\\\\ansi Process diagram. {\\\\pict\\\\pngblip '+p.read_bytes().hex()+'}}',encoding='ascii')
`,root]);
    const contexts=[];
    for(const source of sources) {
      await processBasicTextSource(root,source);
      if(!source.endsWith('.md')) await exec('python',['-B',path.join(root,'.editorlm/tools/extract-source.py'),'--project-root',root,'--source',source]);
      const queue=await service.getSourceReviewQueue(source,'all',{item_type:'visual'});
      assert.equal(queue.items.length,source.endsWith('.md')?2:1);
      assert.equal((await loadEmbeddableSources(root,[source])).length,1);
      contexts.push({source,lines:(await readSourceText(root,source)).lines,items:queue.items});
    }
    await fs.writeFile(path.join(root,'acceptance-input.json'),JSON.stringify(contexts,null,2));
    console.log(JSON.stringify({image:path.join(root,'sources/diagram.png'),contexts}));return;
  }
  assert.ok(observation && observation.length > 20,'Supply the description established by actual visual inspection.');
  const png=await fs.readFile(path.join(root,'sources/diagram.png'));
  assert.ok((await fs.readFile(path.join(root,'sources/diagram.rtf'),'ascii')).includes(png.toString('hex')));
  await fs.writeFile(path.join(root,'.editorlm/tmp/inspected-diagram.png'),png);
  const results=[];
  for(const source of sources) {
    const original=await fs.readFile(path.join(root,source));
    const queue=await service.getSourceReviewQueue(source,'all',{item_type:'visual'});
    const record=(await readSourceRegistry(root)).sources[source];
    const oldText=(await loadEmbeddableSources(root,[source]))[0].text;
    const domains=record.lastProcessed.coverage?.domains ?? [
      {id:'text',domain:'text',status:'reviewed',scanned:true,presence:'present',capabilities:['detect','extract'],basis:'Read original controlled Markdown text.',note:'Controlled text',canonicalRanges:[[1,oldText.trimEnd().split('\n').length]]},
      {id:'linked-content',domain:'linked-content',status:'pending',scanned:true,presence:'present',capabilities:['detect'],note:'Images at original occurrences'},
      ...record.lastProcessed.markdownImageInventory.domains];
    const ids=new Set(queue.items.map(item=>item.id));
    const published=await service.submitSourceCoverage(source,{
      submission_id:'visually-inspected-diagram',version:queue.version,location_map_sha256:queue.locationMapSha256,
      scope:{kind:'whole',context:'Controlled diagram visual acceptance',description:'Review each identified diagram occurrence; retain other coverage gaps'},
      tool:{name:'Active agent visual inspection of original PNG and source occurrence context',version:'2026-09-19'},
      domains:domains.map(domain=>ids.has(domain.id)?{...domain,status:'reviewed',basis:'Inspected original diagram and matched this exact source occurrence.'}:domain),
      derivative:{path:'.editorlm/tmp/inspected-diagram.png',sha256:createHash('sha256').update(png).digest('hex')},
      results:queue.items.map((item,index)=>({id:'observed-'+index,domain_id:item.id,source_location:item.sourceLocation,
        location_basis:'Matched the image reference or exact embedded PNG bytes and the original recorded occurrence context.',text:observation,
        verification:'Original full PNG viewed by the active agent; each source occurrence context read separately.',
        limitations:'Controlled fixture only. Other coverage domains retain their prior statuses.'}))});
    const current=await readSourceText(root,source);
    assert.equal(current.reviewState.pendingVisualItems,0);
    assert.equal((await service.getSourceReviewQueue(source,'all',{item_type:'visual',view:'history'})).items.length,queue.items.length);
    const text=(await loadEmbeddableSources(root,[source]))[0].text;
    assert.ok(text.startsWith(oldText.trimEnd()));assert.ok(text.includes(observation));
    assert.deepEqual(await fs.readFile(path.join(root,source)),original);
    results.push({source,reviewedOccurrences:queue.items.length,earlyTextAvailable:true,originalUnchanged:true,canonicalRevision:published.version.canonicalRevision});
  }
  await fs.writeFile(path.join(root,'acceptance-result.json'),JSON.stringify({results,observation,providerCalls:0},null,2));
  console.log(JSON.stringify({results,providerCalls:0}));
})().catch(error=>{console.error(error);process.exitCode=1;});
