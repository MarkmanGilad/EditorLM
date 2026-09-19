// Fresh host acceptance fixture. No model call and no recorded review decision.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
const { readSourceRegistry } = require('../out/src/sources/sourceRegistry.js');
const { readSourceText } = require('../out/src/sources/sourceText.js');
const { loadEmbeddableSources } = require('../out/src/embedding/projectCorpus.js');
const exec = promisify(execFile);
(async () => {
  const root = path.resolve(process.argv[2]);
  const long = process.argv[3] === 'long';
  assert.ok(root.startsWith(path.resolve('.test-runtime') + path.sep), 'Dedicated fixture must be under .test-runtime');
  await fs.mkdir(root); await initializeTestProject(root);
  const python = process.env.EDITORLM_TEST_PDF_PYTHON || path.join(process.env.LOCALAPPDATA, 'EditorLM/runtime/python-3.12.10/Scripts/python.exe');
  const helper = path.resolve('test/plan14_host_fixture.py'), source = 'sources/host-evidence.pdf';
  await exec(python, ['-B', helper, long ? 'build-long' : 'build', root]);
  await processBasicTextSource(root, source);
  if (!long) await exec(python, ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
  await exec(python, ['-B', helper, long ? 'publish-long' : 'publish', root], { maxBuffer: 1024 * 1024 });
  const service = new ManagedToolService(root, async () => { throw new Error('No provider in fixture preparation'); });
  const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
  const record = (await readSourceRegistry(root)).sources[source];
  const manifest = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.ocrManifestPath), 'utf8'));
  assert.deepEqual(manifest.pages.map(p => p.ocrReviewReasons || []), long
    ? Array.from({length:111},(_,i)=>i<5?['low-confidence-rate']:[])
    : [['empty-output'], ['character-noise'], ['low-confidence-rate'], [], [], []]);
  const text = await readSourceText(root, source);
  assert.ok(text.lines.length); assert.equal((await loadEmbeddableSources(root, [source])).length, 1);
  assert.deepEqual(queue.items.map(item => item.page), long ? [1,2,3,4,5] : [1, 2, 3, 5, 6]);
  assert.deepEqual(queue.items.filter(item => item.appearance?.required).map(item => item.page), long ? [] : [5]);
  if (!long) assert.equal(queue.items.find(item => item.page === 6).appearance.suggestion.kind, 'vector_drawing');
  const receipt = { source, sourceSha256: record.sourceSha256, sourceId: queue.version.sourceId, versionId: queue.version.versionId,
    canonicalRevision: queue.version.canonicalRevision, pageCount: long ? 111 : 6, fullPageScanCount: long ? 111 : 4,
    expectedOcrReviewPages: long ? [1,2,3,4,5] : [1, 2, 3], expectedIndependentImagePage: long ? null : 5, expectedOptionalVectorPage: long ? null : 6,
    expectedNoObligationPages: long ? '6-111' : [4], providerCalls: 0, preRecordedReviews: 0,
    limitation: 'OCR recognition output is controlled. Production extraction, classification, quality thresholds, page rendering, canonical publication and queue construction are real. This does not measure OCR-engine accuracy.',
    queue, manifestPages: manifest.pages.map(({page, mode, ocrReviewReasons, quality}) => ({page, mode, ocrReviewReasons, quality})) };
  await fs.writeFile(path.join(root, 'fixture-receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
})().catch(error => { console.error(error); process.exitCode = 1; });
