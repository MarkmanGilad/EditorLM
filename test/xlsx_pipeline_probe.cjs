// Two-phase controlled acceptance: create a fresh project, inspect images, then complete.
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const exec = promisify(execFile);
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { getVisualReview } = require('../out/src/sources/visualReview.js');
const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
const { readSourceRegistry, currentSourceVersion, sourceSummaryDirectory, updateSourceNavigation } = require('../out/src/sources/sourceRegistry.js');
const { loadEmbeddableSources } = require('../out/src/embedding/projectCorpus.js');

(async () => {
  const [phase, supplied] = process.argv.slice(2);
  if (!supplied || !['prepare','complete'].includes(phase)) throw new Error('Use prepare or complete with a new test directory; inspect generated images before complete.');
  const root = path.resolve(supplied), source = 'sources/fixture.xlsx';
  if (phase === 'prepare') {
    await fs.mkdir(root);
    await initializeTestProject(root);
    await exec('python',['-B','-c',`import sys,zipfile
from pathlib import Path
from lxml import etree as E
sys.path.insert(0,'test')
from xlsx_source_probe import build_fixture
p=build_fixture(Path(sys.argv[1]))
with zipfile.ZipFile(p) as z: files={n:z.read(n) for n in z.namelist()}
r=E.fromstring(files['xl/worksheets/sheet1.xml']);ns='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
r.find('.//'+ns+'c[@r="E2"]/'+ns+'v').text='0.875';files['xl/worksheets/sheet1.xml']=E.tostring(r)
with zipfile.ZipFile(p,'w',zipfile.ZIP_DEFLATED) as z:
 for n,b in files.items():z.writestr(n,b)
`,path.join(root,'sources')]);
    await processBasicTextSource(root,source);
    await exec('python',['-B',path.join(root,'.editorlm/tools/extract-source.py'),'--project-root',root,'--source',source]);
    const early = await loadEmbeddableSources(root,[source]);
    assert.equal(early.length,1); assert.equal(early[0].reviewState.pendingVisualItems,4);
    const runtime=path.join(process.env.LOCALAPPDATA,'EditorLM/runtime/python-3.12.10/Scripts/python.exe');
    const views=[];
    for (const page of [1,2]) {
      const output=await exec(runtime,[path.join(root,'.editorlm/tools/render-source-page.py'),'--project-root',root,
        '--request',JSON.stringify({source,page}),'--lease',randomUUID(),'--owner-pid',String(process.pid)],{timeout:180000});
      views.push(JSON.parse(output.stdout).images[0]);
    }
    const pdf=path.join(root,views[0].derivative.path);
    const viewed=JSON.parse(await fs.readFile(path.join(path.dirname(pdf),'office.json'),'utf8'));
    Object.assign(viewed,{path:pdf,viewMetadata:views[0],images:views.map(v=>path.join(root,v.imagePath)),
      limitations:['Hidden-sheet A1 display may be clipped; retain full original stored text.'],earlyTextAvailable:true});
    const service=new ManagedToolService(root,async()=>{throw new Error('No provider call expected');});
    const queue=await service.getSourceReviewQueue(source,'pending',{item_type:'visual'});
    const image=queue.items.find(item=>item.embeddedImageReviewEligible);
    const output=await exec(runtime,[path.join(root,'.editorlm/tools/render-source-page.py'),'--project-root',root,
      '--request',JSON.stringify({source,asset_id:image.assetId,source_sha256:queue.version.sourceSha256}),'--lease',randomUUID(),'--owner-pid',String(process.pid)],{timeout:180000});
    viewed.images.push(path.join(root,JSON.parse(output.stdout).images[0].imagePath));
    await fs.writeFile(path.join(root,'result.json'),JSON.stringify(viewed,null,2));
    console.log(JSON.stringify({root,images:viewed.images})); return;
  }
  const viewed = JSON.parse(await fs.readFile(path.join(root, 'result.json'), 'utf8'));
  assert.equal(viewed.identity.kind,'calc-pdf');
  const original=await fs.readFile(path.join(root,source));
  const service = new ManagedToolService(root, async () => { throw new Error('Provider calls are outside this probe'); });
  const queue = await getVisualReview(root, source);
  assert.equal(queue.version.sourceSha256, viewed.sourceSha256);
  const chart = queue.items.find(item => item.visualKind === 'chart');
  assert.equal(chart.sourceLocation, 'Evidence!H2');
  const result = chart.review?.status === 'reviewed' ? queue : await service.submitSourceReview(source, {
    item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
    element_id: chart.elementId, status: 'reviewed', note: 'Controlled source chart visually inspected in the active Calc page image.',
    reviewed_text: 'Observed values: Alpha 12; Beta 7. Two bars with a Value legend and a vertical scale from 0 to 14.',
    text_origin: 'visual_description', mapping: {
      derivative_path: viewed.viewMetadata.derivative.path,
      derivative_id: viewed.derivativeId, derivative_sha256: viewed.pdfSha256,
      page_start: 1, page_end: 1,
      basis: 'The unique Observed values chart on inspected Calc page 1 matches the original Evidence!H2 chart occurrence, Alpha/Beta categories, 12/7 values and adjacent source cells.'
    }
  });
  assert.ok(result.resolvedCount >= 1); assert.ok(result.pendingCount <= 3);
  const record = (await readSourceRegistry(root)).sources[source];
  const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), 'utf8');
  assert.match(canonical, /Agent visual description: Evidence!H2/);
  assert.match(canonical, /Alpha 12; Beta 7/);
  assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' });
  const mapping = history.items.find(item => item.elementId === chart.elementId).review.mapping;
  assert.deepEqual(await fs.readFile(path.join(root, mapping.derivativePath)), await fs.readFile(viewed.path));
  const receipt = { source, result, mapping, originalUnchanged: true, immutableSnapshotMatches: true,
    scope: 'Inspected chart publication; separate image/coverage work follows.' };
  await fs.writeFile(path.join(root, 'publication-result.json'), JSON.stringify(receipt, null, 2));
  const images = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
  assert.ok([0,3].includes(images.items.length));
  assert.ok(images.items.every(item => item.embeddedImageReviewEligible));
  if (images.items.length) await service.submitSourceReview(source, { item_type: 'visual', version: images.version, location_map_sha256: images.locationMapSha256,
    items: images.items.map(item => ({ element_id: item.elementId, status: 'reviewed',
      note: 'Image text and blue rectangular context inspected in the two Calc page images.', reviewed_text: 'SHARED EVIDENCE',
      text_origin: 'visual_transcription', mapping: { derivative_path: viewed.viewMetadata.derivative.path,
        derivative_id: viewed.derivativeId, derivative_sha256: viewed.pdfSha256,
        page_start: item.sheetState === 'hidden' ? 2 : 1, page_end: item.sheetState === 'hidden' ? 2 : 1,
        basis: `Inspected the distinct blue image at original anchor ${item.sourceLocation}; matched its occurrence to the worksheet drawing inventory and rendered position.` } })) });
  assert.equal((await loadEmbeddableSources(root, [source])).length, 1);
  const inspected = await promisify(execFile)('python', ['-B', '-c',
    "import sys,json,openpyxl; a=openpyxl.load_workbook(sys.argv[1],data_only=False);b=openpyxl.load_workbook(sys.argv[1],data_only=True);s=a['Evidence'];print(json.dumps(dict(fraction=s['D2'].value,format=s['D2'].number_format,formula=s['E2'].value,cached=b['Evidence']['E2'].value,comment=s['D2'].comment.text,link=s['F2'].hyperlink.target,hidden=a['Hidden evidence'].sheet_state,hiddenText=a['Hidden evidence']['A1'].value)));a.close();b.close()", path.join(root, source)]);
  const facts = JSON.parse(inspected.stdout);
  assert.deepEqual(facts, { fraction: 0.25, format: '0%', formula: '=D2*2', cached: 0.875,
    comment: 'A stored fraction; display units matter.', link: 'https://invalid.example/never-fetch', hidden: 'hidden', hiddenText: 'HIDDEN EVIDENCE' });
  const reviewed = (await readSourceRegistry(root)).sources[source];
  const bases = {
    cells: 'Compared this complete synthetic workbook with its fixture definition and independently read original cells, formula text, cached result and comment; no formula evaluation.',
    objects: 'All four drawing occurrences visually inspected and mapped; the original D2 comment is published below. Remaining VML is the fixture comment representation.',
    presentation: 'Both Calc pages inspected: D2 displays 25%; stored E2 is 0.875; hidden A1 is visually clipped and full stored wording is retained. No general Excel fidelity claim.',
    structure: 'Fixture has exactly Evidence and Hidden evidence worksheets, with original hidden state retained in provenance; original OOXML relationships/anchors and all fixture data inspected.',
    'external-content': 'Only the controlled passive invalid.example hyperlink exists; its remote content is not evidence for this fixture and was not fetched.'
  };
  const coverage = await service.submitSourceCoverage(source, { submission_id: 'controlled-full-xlsx-acceptance',
    version: await currentSourceVersion(root, source, reviewed), location_map_sha256: reviewed.lastProcessed.locationMapSha256,
    scope: { kind: 'whole', context: 'Controlled XLSX acceptance fixture only', description: 'All known fixture cells, images, chart, comment and display limitations inspected' },
    tool: { name: 'Existing Calc and independent original-cell inspection', version: viewed.rendererVersion },
    domains: reviewed.lastProcessed.coverage.domains.map(d => ({ ...d, scanned: true, presence: 'present',
      status: d.domain === 'external-content' ? 'not_material' : 'reviewed', basis: bases[d.domain], note: bases[d.domain],
      canonicalRanges: [[1, reviewed.lastProcessed.lineCount]] })),
    results: [
      { id: 'percent-comment', domain_id: 'cells', source_location: 'Evidence!D2', location_basis: 'Original worksheet cell D2, number format and comment',
        text: 'Stored fraction 0.25 displays as 25%. Comment: A stored fraction; display units matter.', verification: bases.cells, limitations: 'Fixture-specific original inspection; no recalculation' },
      { id: 'stored-result', domain_id: 'cells', source_location: 'Evidence!E2', location_basis: 'Original worksheet cell E2 formula and stored v',
        text: 'Formula =D2*2; stored result 0.875. The stored result differs from the current arithmetic result and is not asserted current.', verification: bases.cells, limitations: 'Stored value only; not recomputed' }
    ] });
  assert.equal(coverage.coverageComplete, true);
  const completed = (await readSourceRegistry(root)).sources[source];
  const folder = sourceSummaryDirectory(source), summary = folder + '/GENERAL_SUMMARY.md';
  await fs.mkdir(path.join(root, folder), { recursive: true });
  await fs.writeFile(path.join(root, summary), `# Controlled workbook\n\nEvidence contains Alpha=12 and Beta=7 and the matching bar chart. D2 stores 0.25 and displays 25%, with a comment about units. E2 stores =D2*2 with deliberately inconsistent cached result 0.875; no recalculation or currency is asserted. Three independent images read SHARED EVIDENCE. Hidden evidence contains HIDDEN EVIDENCE and 99; its A1 display is clipped, and its original hidden state is retained. The passive fixture hyperlink was not fetched or used as evidence. [L1-L${completed.lastProcessed.lineCount}]\n`);
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, completed), {
    description: 'Controlled XLSX visual and stored-value acceptance fixture', context: 'general', generalSummaryPath: summary, complete: true });
  const corpus = await loadEmbeddableSources(root, [source]);
  assert.equal(corpus.length, 1);
  assert.match(corpus[0].text, /0\.875/); assert.match(corpus[0].text, /25%/); assert.match(corpus[0].text, /A stored fraction/);
  assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  await fs.writeFile(path.join(root, 'acceptance-result.json'), JSON.stringify({ source, originalUnchanged: true,
    visualOccurrences: 4, resolved: 4, coverageComplete: true, embeddingInputs: corpus.length, providerCalls: 0,
    independentlyInspected: facts, limitations: viewed.limitations }, null, 2));
  console.log(JSON.stringify({ resolved: 4, coverageComplete: true, embeddingInputs: corpus.length, providerCalls: 0, originalUnchanged: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
