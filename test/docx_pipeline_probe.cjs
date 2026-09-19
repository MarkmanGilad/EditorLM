// Manual two-phase acceptance: inspect prepare's images before running complete.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const exec = promisify(execFile);
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { readSourceRegistry, currentSourceVersion, updateSourceNavigation, sourceSummaryDirectory } = require('../out/src/sources/sourceRegistry.js');
const { getVisualReview, submitVisualReview } = require('../out/src/sources/visualReview.js');
const { submitSourceCoverage } = require('../out/src/sources/sourceCoverage.js');
const { loadEmbeddableSources } = require('../out/src/embedding/projectCorpus.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { readSourceText } = require('../out/src/sources/sourceText.js');
const source = 'sources/fixture.docx';
async function main() {
  const [phase, supplied] = process.argv.slice(2);
  const root = path.resolve(supplied);
  if (phase === 'prepare') {
    const measurements = { platform: process.platform, extractionMs: 0, pageRequestsMs: [], imageRequestsMs: [] };
    await fs.mkdir(root); // Never overwrite an earlier experiment.
    await initializeTestProject(root);
    const input = path.join(root, '.editorlm/tmp/input'); await fs.mkdir(input, { recursive: true });
    await exec('python', ['-B', '-c', "import sys;from pathlib import Path;sys.path.insert(0,'test');from docx_source_probe import build_fixture;build_fixture(Path(sys.argv[1]))", input]);
    await fs.copyFile(path.join(input, 'fixture.docx'), path.join(root, source));
    await processBasicTextSource(root, source);
    const extractionStarted = performance.now();
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    measurements.extractionMs = Math.round(performance.now() - extractionStarted);
    const runtime = path.join(process.env.LOCALAPPDATA, 'EditorLM/runtime/python-3.12.10/Scripts/python.exe');
    const pages = [];
    for (const page of [1, 2]) {
      const started = performance.now();
      const result = await exec(runtime, [path.join(root, '.editorlm/tools/render-source-page.py'), '--project-root', root,
        '--request', JSON.stringify({source, page}), '--lease', randomUUID(), '--owner-pid', String(process.pid)], {timeout: 180000});
      pages.push(JSON.parse(result.stdout).images[0]);
      measurements.pageRequestsMs.push(Math.round(performance.now() - started));
    }
    assert.deepEqual(pages[0].derivative, pages[1].derivative);
    const queue = await getVisualReview(root, source);
    const embeddedImages = [];
    for (const item of queue.items.filter(i => i.embeddedImageReviewEligible)) {
      if (embeddedImages.some(i => i.assetId === item.assetId)) continue;
      const started = performance.now();
      const result = await exec(runtime, [path.join(root, '.editorlm/tools/render-source-page.py'), '--project-root', root,
        '--request', JSON.stringify({source, asset_id:item.assetId, source_sha256:queue.version.sourceSha256}), '--lease', randomUUID(), '--owner-pid', String(process.pid)], {timeout: 180000});
      embeddedImages.push({assetId:item.assetId, ...JSON.parse(result.stdout).images[0]});
      measurements.imageRequestsMs.push(Math.round(performance.now() - started));
    }
    await fs.writeFile(path.join(root, 'acceptance-input.json'), JSON.stringify({ pages, embeddedImages, queue }, null, 2));
    const cache = path.join(root, '.editorlm/tmp/render');
    async function size(directory) {
      let total = 0;
      for (const entry of await fs.readdir(directory, {withFileTypes:true})) {
        const file = path.join(directory, entry.name);
        total += entry.isDirectory() ? await size(file) : (await fs.stat(file)).size;
      }
      return total;
    }
    measurements.renderCacheBytes = await size(cache);
    measurements.imagesProduced = pages.length + embeddedImages.length;
    measurements.imagesInspected = 0; // Updated only after actual visual inspection.
    await fs.writeFile(path.join(root, 'measurements.json'), JSON.stringify(measurements, null, 2));
    console.log(JSON.stringify({root, images: [...pages,...embeddedImages].map(p => path.join(root, p.imagePath)), items: queue.items.map(i => ({elementId:i.elementId, location:i.sourceLocation}))}));
  } else if (phase === 'complete') {
    const {pages, embeddedImages, queue} = JSON.parse(await fs.readFile(path.join(root, 'acceptance-input.json'), 'utf8'));
    const d = pages[0].derivative;
    const observed = [
      ['paragraph[3]/visual[1]', 1, 'A SHARED in a blue rectangle; first inline occurrence on Writer page 1.'],
      ['paragraph[4]/visual[1]', 1, 'C FLOAT in an orange rectangle, right of FLOAT ANCHOR on Writer page 1.'],
      ['paragraph[7]/visual[1]', 2, 'A SHARED in a blue rectangle; second inline occurrence under PAGE TWO on Writer page 2.'],
      ['table[1]/row[1]/cell[2]/paragraph[1]/visual[1]', 2, 'B TABLE in a green rectangle in the second table cell, beside TABLE EVIDENCE on Writer page 2.'],
      ['paragraph[8]/visual[1]', 2, 'VML GROUP EVIDENCE inside a pale-yellow rectangle with a black outline, right of GROUP ANCHOR and below the table image on Writer page 2.'],
    ];
    assert.equal(queue.items.length, observed.length);
    const earlyText = await loadEmbeddableSources(root, [source]);
    assert.equal(earlyText.length, 1);
    assert.equal(earlyText[0].reviewState.pendingVisualItems, observed.length);
    const items = observed.map(([location, page, text]) => {
      const item = queue.items.find(i => i.sourceLocation === location); assert.ok(item, location);
      const direct = item.embeddedImageReviewEligible && embeddedImages?.some(i => i.assetId === item.assetId);
      return {element_id:item.elementId, status:'reviewed', note:'Inspected both actual Writer page images and matched the controlled fixture OOXML occurrence.',
        reviewed_text:text, text_origin:'visual_description', mapping:direct
          ? {kind:'embedded_image',asset_id:item.assetId,asset_sha256:item.assetSha256,basis:'Inspected the separately rendered original embedded PNG: '+text,
            context_basis:'Matched controlled fixture OOXML logical occurrence '+location+' and surrounding text against the Writer view; no crop, effect or transform changes its content.'}
          : {derivative_path:d.path, derivative_id:d.id, derivative_sha256:d.sha256,
            page_start:page, page_end:page, basis:text}};
    });
    const currentQueue = await getVisualReview(root,source);
    if (currentQueue.resolvedCount !== observed.length) {
      await submitVisualReview(root, source, {version:queue.version, location_map_sha256:queue.locationMapSha256, items});
    } else {
      assert.equal(currentQueue.version.sourceSha256,queue.version.sourceSha256);
      for (const item of items) assert.equal(currentQueue.items.find(i => i.elementId === item.element_id).review.text,item.reviewed_text);
    }
    let record = (await readSourceRegistry(root)).sources[source];
    const map = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.locationMapPath), 'utf8'));
    // python-docx's default package contains an empty bibliography custom part
    // and its schema metadata. Inspect them independently; unknown parts may
    // never be waived merely because this fixture normally contains these two.
    await exec('python',['-B','-c',`import sys,zipfile,xml.etree.ElementTree as E,hashlib
from lxml import etree as X
with zipfile.ZipFile(sys.argv[1]) as z:
 a=E.fromstring(z.read('customXml/item1.xml'));b=E.fromstring(z.read('customXml/itemProps1.xml'))
 assert a.tag=='{http://schemas.openxmlformats.org/officeDocument/2006/bibliography}Sources' and len(a)==0
 ns='{http://schemas.openxmlformats.org/officeDocument/2006/customXml}'
 assert b.tag==ns+'datastoreItem' and len(b)==1 and b[0].tag==ns+'schemaRefs' and len(b[0])==1
 assert b[0][0].tag==ns+'schemaRef' and b[0][0].get(ns+'uri')=='http://schemas.openxmlformats.org/officeDocument/2006/bibliography'
 # Independently inspected fixture properties: auto-width two-column table,
 # 4320-twip cells, Letter section/margins and default header/footer styles.
 # Exact canonical XML hashes prevent this acceptance from waiving new content.
 expected=[
 'b92280351c0b81f1ee564afe02ea3a6d36f61551a44f8ed26d9b84ea75987b57',
 '54568d843166620bc0337b03e8c85fcf984fb8d3974abf6bd7e598852f2d6dfa',
 'bfc2744d69e52239dff857f5a6b650630e76b99e003c59cb4422db72beefe175',
 'bfc2744d69e52239dff857f5a6b650630e76b99e003c59cb4422db72beefe175',
 '3cf70a5c83e77621e0f3b975bd22b47d7afdf3863bfd1087bba9f374cd16a7ee',
 '8154513cbd1bd61e0543a28c22b8ae630f19419a9ee893036aa778f48d6ec354',
 'a18a1b7b8c3d0a741b5123a3fda3a3d8b84faf880f56aa9dcb97e178b51b7643']
 actual=[]
 for part in ['word/document.xml','word/header1.xml','word/footer1.xml']:
  tree=X.fromstring(z.read(part))
  for node in tree.xpath('//w:pPr|//w:rPr|//w:tblPr|//w:tcPr|//w:tblGrid|//w:sectPr',namespaces={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}):
   actual.append(hashlib.sha256(X.tostring(node,method='c14n',exclusive=True)).hexdigest())
 assert actual==expected,actual
`,path.join(root,source)]);
    assert.equal(map.docxInventory.gaps.filter(g => g.reason === 'word_properties_require_review').length, 7);
    assert.ok(map.docxInventory.gaps.every(g => g.reason === 'word_properties_require_review'
      || g.reason==='uninterpreted_package_part' && ['customXml/item1.xml','customXml/itemProps1.xml'].includes(g.sourcePart)));
    if (!record.lastProcessed.coverageSubmissions?.['inspected-controlled-docx']) await submitSourceCoverage(root, source, {submission_id:'inspected-controlled-docx', version:await currentSourceVersion(root,source,record),
      location_map_sha256:record.lastProcessed.locationMapSha256, scope:{kind:'whole',context:'Controlled DOCX acceptance fixture',description:'All known fixture elements and both rendered pages inspected'},
      tool:{name:'OOXML fixture inspection and LibreOffice Writer',version:'26.8.0.3'}, results:[],
      domains:record.lastProcessed.coverage.domains.map(d => ({...d,status:'reviewed',presence:'present',scanned:true,capabilities:['detect','extract','verify'],
        basis:'Complete controlled producer/XML inspected; both Writer pages inspected; all five visual occurrences submitted with distinct mapping. No other fixture content.',canonicalRanges:[[1,record.lastProcessed.lineCount]]}))});
    record = (await readSourceRegistry(root)).sources[source];
    const folder = sourceSummaryDirectory(source), summary = `${folder}/GENERAL_SUMMARY.md`;
    await fs.mkdir(path.join(root,folder),{recursive:true});
    await fs.writeFile(path.join(root,summary),`Controlled fixture: shared blue image twice, orange floating image, green table image, yellow VML group; header/footer retained. [L1-L${record.lastProcessed.lineCount}]`);
    await updateSourceNavigation(root,source,await currentSourceVersion(root,source,record),{description:'Controlled two-page DOCX fixture',context:'general',generalSummaryPath:summary,complete:true});
    const corpus = await loadEmbeddableSources(root,[source]);
    for (const [, , text] of observed) assert.ok(corpus[0].text.includes(text));
    const history = await getVisualReview(root,source);
    const snapshot = history.items[0].review.mapping.assetPath ?? history.items[0].review.mapping.derivativePath;
    const bytes = await fs.readFile(path.join(root,snapshot));
    const registryBefore = await fs.readFile(path.join(root,'.editorlm/state/source-registry.json'));
    await fs.writeFile(path.join(root,snapshot),'changed snapshot');
    const partial = await loadEmbeddableSources(root,[source]);
    assert.equal(partial[0].text, corpus[0].text);
    assert.ok(partial[0].reviewState.unverifiedVisualItems.some(item => item.verification === 'evidence_unavailable'));
    const affected = await getVisualReview(root, source);
    assert.ok(affected.items.some(item => item.evidenceUnavailable));
    const limited = await readSourceText(root, source);
    assert.ok(limited.lines.some(line => line.locations.some(location => location.verification === 'evidence_unavailable')));
    assert.deepEqual(await fs.readFile(path.join(root,'.editorlm/state/source-registry.json')),registryBefore);
    await fs.writeFile(path.join(root,snapshot),bytes);
    assert.equal((await getVisualReview(root,source)).resolvedCount, observed.length);
    assert.equal((await loadEmbeddableSources(root,[source]))[0].reviewState.unverifiedVisualItems.length,0);
    const report = {source, visualOccurrences:items.length, embeddingInputs:corpus.length, earlyTextAvailable:true,
      snapshotCorruptionDowngradesOnlyAffectedOccurrences:true, independentTextPreserved:true, statusReadsWriteNothing:true, providerCalled:false};
    await fs.writeFile(path.join(root,'acceptance-result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  } else throw new Error('Use prepare or complete; inspect generated images between phases.');
}
main().catch(error => {console.error(error);process.exitCode=1;});
