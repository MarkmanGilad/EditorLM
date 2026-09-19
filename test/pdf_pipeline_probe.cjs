// Run only after inspecting all images produced by pdf_render_probe.py.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
const { readSourceRegistry, currentSourceVersion, sourceSummaryDirectory, updateSourceNavigation } = require('../out/src/sources/sourceRegistry.js');
const { loadEmbeddableSources } = require('../out/src/embedding/projectCorpus.js');

(async () => {
  const root = path.resolve(process.argv[2] ?? '.test-runtime/group13-physical-render-probe'), source = 'sources/mixed.pdf';
  const viewed = JSON.parse(await fs.readFile(path.join(root, 'result.json'), 'utf8'));
  const original = await fs.readFile(path.join(root, source));
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest(original), viewed.sourceSha256);
  for (const image of viewed.images) assert.equal(digest(await fs.readFile(path.join(root, image.imagePath))), image.imageSha256);
  await initializeTestProject(root);
  const exec = promisify(execFile);
  await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
  const service = new ManagedToolService(root, async () => { throw new Error('No provider calls in acceptance probe'); });
  let queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
  assert.equal(queue.items.length, 3);
  const descriptions = [
    'Page one has selectable heading Selectable evidence page one and a raster chart titled RASTER CHART. The blue bar is labelled 12 and the shorter green bar 7.',
    'The second physical page is rotated clockwise. It has heading Vector evidence page two, a smaller repeat of the raster chart labelled 12 and 7, and a separate vector drawing with an axis and two unequal bars. The vector drawing has no numeric scale or category labels; no numeric values are inferred for it.',
    'The third physical page contains a scanned image reading SCANNED EVIDENCE 42.'
  ];
  await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
    items: queue.items.map(item => ({ element_id: item.elementId, status: 'reviewed', note: 'Inspected full-page output of the active original PDF viewer',
      reviewed_text: descriptions[item.page - 1], text_origin: 'visual_description', mapping: { kind: 'original_pdf', page: item.page,
        source_sha256: viewed.sourceSha256, review_scope: 'whole_physical_page', basis: 'Full original physical page inspected at the recorded source hash; page one close-up confirms labels. Sheet used only for navigation.' } })) });
  await assert.rejects(loadEmbeddableSources(root, [source]), /not complete/);
  // Controlled OCR state carries the visually inspected page-three transcription;
  // this exercises installed completion without inventing an OCR-engine result.
  await exec('python', ['-B', '-c', `import sys,json,importlib.util
from pathlib import Path
root=Path(sys.argv[1]);tools=root/'.editorlm/tools';sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('ocr',tools/'ocr-source.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
source='sources/mixed.pdf';original=root/source;ocr=root/'.editorlm/processed'/m.artifact_id(source)/'ocr';ocr.mkdir(parents=True,exist_ok=True)
from pypdf import PdfReader
pages=[]
for number,page in enumerate(PdfReader(original).pages,1):
 raw=ocr/(str(number)+'.txt');raw.write_text(page.extract_text() or '',encoding='utf-8')
 pages.append({'page':number,'mode':'agent-vision' if number==3 else 'selectable','rawTextPath':raw.relative_to(root).as_posix()})
manifest={'sourcePath':source,'sourceFingerprint':m.file_fingerprint(original),'pages':pages,'engineVersion':'controlled-vision-fixture','runtimeSignature':'fixture','languages':'eng'}
(ocr/'manifest.json').write_text(json.dumps(manifest))
(ocr/'review-queue.json').write_text(json.dumps({'sourcePath':source,'items':[{'id':'page-0003','page':3}]}))
(ocr/'corrections.jsonl').write_text('')
registry_path=root/'.editorlm/state/source-registry.json';registry=json.loads(registry_path.read_text())
registry['sources'][source]['ocrPending']={'reviewQueuePath':(ocr/'review-queue.json').relative_to(root).as_posix()}
registry_path.write_text(json.dumps(registry))`, root]);
  await service.submitSourceReview(source, { item_id: 'page-0003', status: 'corrected', reviewed_text: 'SCANNED EVIDENCE 42', text_origin: 'original_verified' });
  await exec('python', ['-B', path.join(root, '.editorlm/tools/ocr-source.py'), '--project-root', root, '--source', source, '--complete-review']);
  queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
  assert.equal(queue.items.length, 0);
  await assert.rejects(loadEmbeddableSources(root, [source]), /not complete/);
  const inspection = await exec('python', ['-B', '-c', "import sys,json;from pypdf import PdfReader;r=PdfReader(sys.argv[1]);print(json.dumps({name:[data.decode('utf-8') for data in payloads] for name,payloads in r.attachments.items()}))", path.join(root, source)]);
  const attachments = JSON.parse(inspection.stdout);
  assert.deepEqual(attachments, { 'fixture-note.txt': ['Attachment remains a separate coverage gap.'] });
  let record = (await readSourceRegistry(root)).sources[source];
  assert.equal(record.lastProcessed.coverage.domains.find(d => d.id === 'attachments').status, 'pending');
  const coverage = await service.submitSourceCoverage(source, { submission_id: 'pdf-controlled-attachment',
    version: await currentSourceVersion(root, source, record), location_map_sha256: record.lastProcessed.locationMapSha256,
    scope: { kind: 'whole', context: 'Controlled mixed PDF fixture', description: 'All three original pages and the sole embedded fixture note inspected' },
    tool: { name: 'Active PDF viewer plus independent embedded-note inspection', version: '1' },
    domains: record.lastProcessed.coverage.domains.map(d => d.id !== 'attachments' ? d : { ...d,
      status: 'reviewed', presence: 'present', scanned: true, basis: 'Known fixture contains exactly one embedded UTF-8 note, independently read from the original PDF; no other attachment holders were authored.', note: 'Embedded note published with attachment provenance.' }),
    results: [{ id: 'attachment-note', domain_id: 'attachments', source_location: 'document',
      location_basis: 'Original PDF catalog EmbeddedFiles entry fixture-note.txt; attachment has no physical page',
      text: 'Embedded attachment fixture-note.txt: Attachment remains a separate coverage gap.',
      verification: 'Original embedded payload independently decoded as UTF-8 and checked against the controlled fixture.',
      limitations: 'Fixture-specific full attachment inventory; no assertion that catalog enumeration alone covers arbitrary PDFs.' }] });
  assert.equal(coverage.coverageComplete, true);
  record = (await readSourceRegistry(root)).sources[source];
  const folder = sourceSummaryDirectory(source), summary = folder + '/GENERAL_SUMMARY.md';
  await fs.mkdir(path.join(root, folder), { recursive: true });
  await fs.writeFile(path.join(root, summary), `# Controlled mixed PDF\n\nPage one shows a raster chart labelled 12 and 7. Rotated page two repeats it and adds an unlabelled vector drawing with two unequal bars; no numeric values are inferred for that drawing. Page three reads SCANNED EVIDENCE 42. The original embedded note fixture-note.txt says Attachment remains a separate coverage gap. Physical pages and attachment provenance are distinct. [L1-L${record.lastProcessed.lineCount}]\n`);
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
    description: 'Controlled mixed PDF with raster/vector content, scanned page and embedded note', context: 'general', generalSummaryPath: summary, complete: true });
  const inputs = await loadEmbeddableSources(root, [source]);
  assert.equal(inputs.length, 1);
  assert.ok(inputs[0].text.includes('SCANNED EVIDENCE 42'));
  assert.ok(inputs[0].text.includes('fixture-note.txt'));
  assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  const receipt = { source, sourceSha256: viewed.sourceSha256, visualPages: 3, coverageComplete: true, embeddingInputs: 1,
    providerCalls: 0, originalUnchanged: true, independentlyReadAttachments: attachments,
    limitations: ['OCR preparation is controlled, not an OCR-engine accuracy evaluation.', 'Unlabelled vector bars have no inferred numeric values.', 'Attachment closure is specific to this fully known fixture.'] };
  await fs.writeFile(path.join(root, 'acceptance-result.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
})().catch(error => { console.error(error); process.exitCode = 1; });
