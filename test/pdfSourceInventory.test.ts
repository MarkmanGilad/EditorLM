import { renderPython } from './renderFixtures.js';
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { initializeTestProject } from './projectFixture.js';
import { readSourceRegistry, registeredComplete, saveSourceRegistry, updateSourceNavigation } from '../src/sources/sourceRegistry.js';
import { sourceCoverageComplete, validCoverage } from '../src/shared/sourceCoverage.js';
import { loadPdfReviewState, publishPdfAppearance } from '../src/sources/pdfReview.js';
import { createHash } from 'node:crypto';
import { ManagedToolService } from '../src/tools/managedToolService.js';

test('PDF reader recovers bounded structural defects without changing originals', async () => {
  const result = await promisify(execFile)(renderPython, ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'pdf_reader_test.py'], { timeout: 90_000 });
  assert.match(result.stderr, /OK/);
});

test('PDF resource budgets retain text, attachment findings and indexing state', async () => {
  const result = await promisify(execFile)(renderPython, ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'pdf_inventory_budget_test.py'], { timeout: 90_000 });
  assert.match(result.stderr, /OK/);
});

test('PDF physical inventory keeps raster occurrences, vectors and scanned pages distinct', async () => {
  const result = await promisify(execFile)('python', ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'pdf_source_inventory_test.py']);
  assert.match(result.stderr, /Ran [1-9][0-9]* tests?/);
  assert.match(result.stderr, /OK/);
});

test('PDF multilayer scan masks satisfy the current contract', async () => {
  const result = await promisify(execFile)('python', ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'pdf_multilayer_scan_test.py']);
  assert.match(result.stderr, /OK/);
});

test('shared raster and OCR cores preserve pixels, orientation and retained recognition', async () => {
  const result = await promisify(execFile)(renderPython, ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'image_processing_core_test.py']);
  assert.match(result.stderr, /OK/);
});

test('OCR route changes preserve current text and native provenance', async () => {
  const result = await promisify(execFile)('python', ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'ocr_route_preservation_test.py']);
  assert.match(result.stderr, /OK/);
});

test('PDF targeted scan geometry and vector proposals satisfy the current contract', async () => {
  const result = await promisify(execFile)('python', ['-B', '-m', 'unittest', 'discover', '-s', 'test', '-p', 'pdf_targeted_review_test.py']);
  assert.match(result.stderr, /OK/);
});

test('111 scan pages produce exactly five mandatory OCR items and no blanket appearance', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-111-'));
  const exec = promisify(execFile), source = 'sources/targeted.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_multilayer_scan_test import multilayer_fixture;multilayer_fixture(sys.argv[1],count=111)", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider calls'); });
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'all' })).items.length, 0);
    await exec('python', ['-B', '-c', `import sys,json,importlib.util
from pathlib import Path
root=Path(sys.argv[1]);tools=root/'.editorlm/tools';sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('ocr',tools/'ocr-source.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
source='sources/targeted.pdf';original=root/source
ocr=root/'.editorlm/processed'/m.artifact_id(source)/'ocr';ocr.mkdir(parents=True,exist_ok=True)
pages=[];queue=[]
reasons=['empty-output','character-noise','low-confidence-rate','low-confidence-rate','low-confidence-rate']
for number in range(1,112):
 raw=ocr/(str(number)+'.txt');raw.write_text('Readable evidence on physical page '+str(number),encoding='utf-8')
 pages.append({'page':number,'mode':'ocr','ocrReviewReasons':[reasons[number-1]] if number<=5 else [],'rawTextPath':raw.relative_to(root).as_posix()})
 if number<=5: queue.append({'id':f'page-{number:04d}','page':number,'reasons':[reasons[number-1]],'imagePath':'fixture-only.png','viewRequest':dict(source=source,page=number,mode='review',source_sha256=m.file_fingerprint(original),rotation=0),'rawTextPath':raw.relative_to(root).as_posix()})
manifest={'sourcePath':source,'sourceFingerprint':m.file_fingerprint(original),'pages':pages,'engineVersion':'fixture','runtimeSignature':'fixture','languages':'eng'}
(ocr/'manifest.json').write_text(json.dumps(manifest))
(ocr/'review-queue.json').write_text(json.dumps({'sourcePath':source,'items':queue}))
registry_path=root/'.editorlm/state/source-registry.json';registry=json.loads(registry_path.read_text())
binding=m.source_content_binding(registry['sources'][source]);manifest['sourceBinding']=binding
(ocr/'manifest.json').write_text(json.dumps(manifest))
queue_state=json.loads((ocr/'review-queue.json').read_text());queue_state['sourceBinding']=binding
(ocr/'review-queue.json').write_text(json.dumps(queue_state))
registry['sources'][source]['ocrPending']={'reviewQueuePath':(ocr/'review-queue.json').relative_to(root).as_posix()}
registry_path.write_text(json.dumps(registry))
m.complete_review(root,source,original,registry,publish_pending=True)`, root]);
    const { inspectCanonicalTextReadiness } = await import('../src/sources/canonicalTextReadiness.js');
    const { loadEmbeddableSources } = await import('../src/embedding/projectCorpus.js');
    const early = await inspectCanonicalTextReadiness(root, source);
    assert.match(early.text, /Readable evidence on physical page 111/);
    assert.equal(early.reviewState.ocrReviewStatus, 'required');
    assert.equal(early.reviewState.pendingOcrPages, 5);
    assert.equal(early.entries[0]!.kind, 'ocr-unreviewed');
    assert.equal(early.entries[5]!.kind, 'ocr-high-confidence');
    assert.equal(early.entries[0]!.visualReviewStatus, 'pending');
    assert.equal(registeredComplete(early.record, source), false);
    assert.equal(sourceCoverageComplete(early.record, source), false);
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.pendingOcrPages, 5);
    await assert.rejects(service.extractSource(source), /current canonical OCR text/);
    await assert.rejects(exec('python', ['-B', path.join(root, '.editorlm/tools/ocr-source.py'), '--project-root', root, '--source', source, '--complete-review']), /OCR review is incomplete/);
    assert.equal((await inspectCanonicalTextReadiness(root, source)).version.canonicalTextSha256, early.version.canonicalTextSha256);
    const status = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(status.state, 'awaiting_review');
    assert.equal(status.canonicalText?.usable, true);
    assert.equal(status.canonicalText?.reviewState?.pendingOcrPages, 5);
    const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
    assert.deepEqual(queue.items.map((item: any) => item.page), [1, 2, 3, 4, 5]);
    assert.deepEqual(queue.items.slice(0, 3).map((item: any) => item.transcription.reviewReasons[0]),
      ['empty-output', 'character-noise', 'low-confidence-rate']);
    assert.ok(queue.items.every((item: any) => item.transcription.status === 'pending' && !item.appearance.required));
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' })).items.length, 0);
    for (const item of queue.items) await service.submitSourceReview(source, { version: queue.version, item_id: item.itemId, status: 'confirmed' });
    await exec('python', ['-B', path.join(root, '.editorlm/tools/ocr-source.py'), '--project-root', root, '--source', source, '--complete-review']);
    const state = await loadPdfReviewState(root, source);
    assert.equal(state.items.length, 111);
    assert.equal(state.p.visualCoverage.occurrenceCount, 0);
    assert.equal(sourceCoverageComplete(state.record, source), true);
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'all' })).items.length, 0);
    assert.equal((await service.getSourceReviewQueue(source, 'all', { view: 'history', item_type: 'all' })).items.length, 5);
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'attachments').presence, 'absent');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('optional vectors remain visible after completion and deferral never certifies inspection', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-vector-'));
  const exec = promisify(execFile), source = 'sources/targeted.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'30 40 100 100 re S BT /F1 12 Tf 40 100 Td (Evidence without any mention of a graph) Tj ET')", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider calls'); });
    let state = await loadPdfReviewState(root, source);
    assert.equal(sourceCoverageComplete(state.record, source), true);
    const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
    assert.equal(queue.items.length, 1);
    assert.equal(queue.items[0].appearance.required, false);
    assert.equal(queue.items[0].appearance.status, 'not_required');
    assert.equal(queue.items[0].status, 'suggested');
    assert.deepEqual(queue.optionalSuggestions, { kind: 'vector_drawing', unreviewedPageCount: 1, offeredPageCount: 1, deferredPageCount: 0 });
    const visual = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(visual.items[0].status, 'suggested', 'the default filter retains the visible optional proposal without calling it a pending obligation');
    assert.equal((await service.getSourceReviewQueue(source, 'pending', { item_type: 'page' })).items.length, 0);
    assert.match(queue.items[0].appearance.suggestion.note, /not reviewed/);
    await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: queue.items[0].elementId, status: 'deferred', note: 'User declined the optional vector inspection' });
    state = await loadPdfReviewState(root, source);
    assert.equal(sourceCoverageComplete(state.record, source), true);
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'appearance').status, 'not_material');
    const proposal = state.p.coverage.domains.find((d: any) => d.id === 'appearance').reviewSuggestions[0];
    assert.match(proposal.note, /not reviewed/);
    assert.equal(proposal.deferred, true);
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'all' })).items.length, 0);
    const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'all', view: 'history' });
    assert.equal(history.items[0].appearance.status, 'deferred');
    assert.deepEqual(history.optionalSuggestions, { kind: 'vector_drawing', unreviewedPageCount: 1, offeredPageCount: 0, deferredPageCount: 1 });
    assert.match(history.items[0].appearance.suggestion.note, /not reviewed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('installed PDF extractor preserves physical inventory and leaves missing text, appearance and attachments pending', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-inventory-'));
  const exec = promisify(execFile), source = 'sources/mixed.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_visual_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const p = record.lastProcessed;
    const map = JSON.parse(await fs.readFile(path.join(root, p.locationMapPath), 'utf8'));
    assert.equal(p.processorVersion, 2);
    assert.equal(map.pdfInventory.sourceSha256, record.sourceSha256);
    assert.equal(map.pdfInventory.pages.length, 3);
    assert.equal(map.pdfInventory.images.length, 3);
    assert.deepEqual(map.entries.map((entry: any) => entry.sourceLocation), ['page[1]', 'page[2]']);
    const coverage = p.coverage;
    assert.equal(coverage.adapter, 'pdf:5');
    assert.equal(validCoverage(coverage, 'pdf'), true);
    const domain = (id: string) => coverage.domains.find((row: any) => row.id === id);
    assert.deepEqual(domain('text').missingPhysicalPages, [3]);
    for (const id of ['text', 'appearance', 'attachments']) assert.equal(domain(id).status, 'pending');
    assert.equal(domain('appearance').occurrenceCount, 3);
    assert.equal(domain('attachments').occurrenceCount, 1);
    assert.equal(domain('attachments').presence, 'present');
    assert.equal(domain('attachments').scanned, true);
    assert.equal(sourceCoverageComplete(record, source), false);
    assert.equal(registeredComplete(record, source), false);
    const registryPath = path.join(root, '.editorlm/state/source-registry.json');
    const registryBefore = await fs.readFile(registryPath);
    const state = await loadPdfReviewState(root, source);
    assert.deepEqual([...state.canonicalPages], [1, 2]);
    assert.equal(state.items.length, 3);
    assert.ok(state.items.every(item => item.appearance.status === 'pending'));
    assert.deepEqual(await fs.readFile(registryPath), registryBefore);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
    const { loadEmbeddableSources } = await import('../src/embedding/projectCorpus.js');
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.pendingVisualItems, 3);
    // Even an explicit generic coverage claim cannot bypass three unreviewed
    // physical-page appearance obligations. Provide a real summary so the
    // attempted completion is rejected by canonical readiness, not its absence.
    const service = new ManagedToolService(root, async () => { throw new Error('No provider calls'); });
    const reported = await service.submitSourceCoverage(source, { submission_id: 'cannot-bypass-appearance',
      version: state.version, location_map_sha256: p.locationMapSha256,
      scope: coverage.scope, tool: coverage.tool, results: [], domains: coverage.domains.map((d: any) => ({ ...d,
        status: 'reviewed', scanned: true, presence: 'present', basis: 'Deliberate generic claim in a gate regression fixture',
        canonicalRanges: [[1, p.lineCount]] })) });
    assert.equal((reported as any).coverageComplete, true);
    await assert.rejects(updateSourceNavigation(root, source, state.version, { description: 'PDF gate regression',
      complete: true }), /Completion requires valid canonical text/);
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' })).items.length, 3);
    assert.equal(registeredComplete((await readSourceRegistry(root)).sources[source]!, source), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('PDF review loader rejects unpublished decisions and stale committed artifacts', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-review-state-'));
  const exec = promisify(execFile), source = 'sources/mixed.pdf';
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_visual_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const state = await loadPdfReviewState(root, source), page = state.map.pdfInventory.pages[0];
    const reviewText = 'Raster bars are labelled 12 and 7.';
    state.map.pdfAppearanceReviews = { [page.elementId]: { sourceSha256: state.version.sourceSha256,
      elementId: page.elementId, pageNumber: 1, status: 'reviewed', note: 'Read original chart',
      basis: 'Whole original physical page inspected', reviewScope: 'whole_physical_page', text: reviewText, textOrigin: 'visual_description' } };
    async function publishSyntheticMap() {
      const bytes = JSON.stringify(state.map) + '\n';
      await fs.writeFile(state.mapPath, bytes);
      state.p.locationMapSha256 = digest(bytes);
      await saveSourceRegistry(root, state.registry);
    }
    await publishSyntheticMap();
    await assert.rejects(loadPdfReviewState(root, source), /PDF review inputs/);
    const canonical = state.canonical.replace(/\n*$/, '') + '\n\n' + reviewText + '\n';
    const line = canonical.trimEnd().split('\n').length;
    await fs.writeFile(state.canonicalPath, canonical);
    state.p.canonicalTextSha256 = state.map.canonicalTextSha256 = digest(canonical);
    state.map.entries.push({ sourceLocation: 'page[1]', kind: 'pdf-appearance-review', elementId: page.elementId,
      textOrigin: 'visual_description', parsedTextLineStart: line, parsedTextLineEnd: line });
    await publishSyntheticMap();
    assert.equal((await loadPdfReviewState(root, source)).items[0]!.appearance.status, 'reviewed');
    await fs.appendFile(state.mapPath, ' ');
    await assert.rejects(loadPdfReviewState(root, source), /PDF review inputs/);
    await publishSyntheticMap();
    await fs.appendFile(state.canonicalPath, 'stale');
    await assert.rejects(loadPdfReviewState(root, source), /PDF review inputs/);
    await fs.writeFile(state.canonicalPath, canonical);
    await fs.appendFile(path.join(root, source), '\n% changed source\n');
    await assert.rejects(loadPdfReviewState(root, source), /PDF review inputs/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('PDF appearance publication is atomic and replaces only its own canonical ranges', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-publication-'));
  const exec = promisify(execFile), source = 'sources/mixed.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_visual_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const initial = await loadPdfReviewState(root, source);
    const original = await fs.readFile(path.join(root, source));
    const page = initial.map.pdfInventory.pages[0];
    const decision = { sourceSha256: initial.version.sourceSha256, elementId: page.elementId, pageNumber: 1,
      status: 'reviewed' as const, reviewScope: 'whole_physical_page' as const, basis: 'Inspected original chart in its complete page context',
      note: 'Distinct bar values', text: 'Bars show 12 and 7.', textOrigin: 'visual_description' as const };
    const request = { version: initial.version, locationMapSha256: initial.p.locationMapSha256, decisions: [decision] };
    const registryPath = path.join(root, '.editorlm/state/source-registry.json'), before = await fs.readFile(registryPath);
    const native = require('node:fs/promises'), writeFile = native.writeFile;
    const failure = t.mock.method(native, 'writeFile', async (file: any, ...args: any[]) => {
      if (/location-map\.[^.]+\.json$/.test(String(file))) throw new Error('Injected PDF map publication failure');
      return writeFile(file, ...args);
    });
    await assert.rejects(publishPdfAppearance(root, source, request), /Injected PDF/);
    failure.mock.restore();
    assert.deepEqual(await fs.readFile(registryPath), before);
    await publishPdfAppearance(root, source, request);
    let state = await loadPdfReviewState(root, source);
    assert.equal(state.items[0]!.appearance.status, 'reviewed');
    assert.ok(state.canonical.includes('Selectable evidence page one'));
    assert.ok(state.canonical.includes('Bars show 12 and 7.'));
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'appearance').status, 'pending');
    await assert.rejects(publishPdfAppearance(root, source, request), /PDF review inputs/);
    const same = await publishPdfAppearance(root, source, { ...request, version: state.version, locationMapSha256: state.p.locationMapSha256 });
    assert.equal(same.unchanged, true);
    // Simulate an independent committed coverage result following the first
    // appearance generation; renewing a review must retain it and its location.
    const extra = 'Independently published attachment description';
    const text = state.canonical + extra + '\n', line = text.trimEnd().split('\n').length;
    await fs.writeFile(state.canonicalPath, text);
    state.p.canonicalTextSha256 = state.map.canonicalTextSha256 = createHash('sha256').update(text).digest('hex');
    state.map.entries.push({ sourceLocation: 'document', kind: 'alternative-result', parsedTextLineStart: line, parsedTextLineEnd: line });
    const bytes = JSON.stringify(state.map) + '\n'; await fs.writeFile(state.mapPath, bytes);
    state.p.locationMapSha256 = createHash('sha256').update(bytes).digest('hex');
    const attachment = state.p.coverage.domains.find((d: any) => d.id === 'attachments');
    attachment.canonicalRanges = [[line, line]];
    const appearanceEntry = state.map.entries.find((e: any) => e.kind === 'pdf-appearance-review');
    state.p.coverage.domains.find((d: any) => d.id === 'text').canonicalRanges = [[appearanceEntry.parsedTextLineStart, appearanceEntry.parsedTextLineEnd]];
    await saveSourceRegistry(root, state.registry);
    state = await loadPdfReviewState(root, source);
    await publishPdfAppearance(root, source, { version: state.version, locationMapSha256: state.p.locationMapSha256,
      decisions: [{ ...decision, text: 'Corrected chart description: 12 and 7.' }] });
    state = await loadPdfReviewState(root, source);
    assert.ok(!state.canonical.includes('Bars show 12 and 7.'));
    assert.ok(state.canonical.includes('Corrected chart description: 12 and 7.'));
    const entry = state.map.entries.find((e: any) => e.kind === 'alternative-result');
    assert.equal(state.canonical.split('\n')[entry.parsedTextLineStart - 1], extra);
    assert.deepEqual(state.p.coverage.domains.find((d: any) => d.id === 'attachments').canonicalRanges,
      [[entry.parsedTextLineStart, entry.parsedTextLineEnd]]);
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'text').canonicalRanges, undefined);
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'text').status, 'pending');
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('public PDF page queue and appearance submission survive OCR completion without duplicate pages', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-public-'));
  const exec = promisify(execFile), source = 'sources/mixed.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_visual_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    let queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
    assert.deepEqual(queue.items.map((item: any) => item.page), [1, 2, 3]);
    assert.equal(queue.items[2].transcription.status, 'requires_processing');
    const first = await service.getSourceReviewQueue(source, 'all', { item_type: 'all', limit: 1 });
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'all', limit: 1, cursor: first.nextCursor })).items[0].page, 2);
    const row = queue.items[0];
    const mapping = { kind: 'original_pdf', page: row.page, source_sha256: queue.version.sourceSha256,
      basis: 'Inspected complete original page including chart and surrounding text', review_scope: 'whole_physical_page' };
    await assert.rejects(service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: row.elementId, status: 'not_material', note: 'Must reject crop-only approval', mapping: { ...mapping, review_scope: 'crop' } }), /whole-page/);
    await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: row.elementId, status: 'reviewed', note: 'Raster chart checked', reviewed_text: 'Raster chart bars show 12 and 7.', text_origin: 'visual_description', mapping });
    await assert.rejects(service.getSourceReviewQueue(source, 'all', { item_type: 'all', limit: 1, cursor: first.nextCursor }), /queue changed/);
    const visualHistory = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' });
    assert.equal(visualHistory.items[0].itemType, 'visual');
    assert.equal(visualHistory.items[0].status, 'reviewed');
    queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: queue.items[0].elementId, status: 'unresolved', note: 'Vector legend needs a closer inspection' });
    assert.deepEqual((await service.getSourceUnresolvedPages(source)).items,
      [{ itemId: 'page-0002', page: 2, note: 'Vector legend needs a closer inspection', hasReviewedText: false }]);
    // Prepare controlled OCR state; exercise the real installed completion
    // script without invoking an OCR engine or an external provider.
    await exec('python', ['-B', '-c', `import sys,json,importlib.util
from pathlib import Path
root=Path(sys.argv[1]);tools=root/'.editorlm/tools';sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('ocr',tools/'ocr-source.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
source='sources/mixed.pdf';original=root/source
ocr=root/'.editorlm/processed'/m.artifact_id(source)/'ocr';ocr.mkdir(parents=True,exist_ok=True)
from pypdf import PdfReader
pages=[]
for number,page in enumerate(PdfReader(original).pages,1):
 raw=ocr/(str(number)+'.txt');raw.write_text(page.extract_text() or '',encoding='utf-8')
 pages.append({'page':number,'mode':'agent-vision' if number==3 else 'selectable','rawTextPath':raw.relative_to(root).as_posix()})
manifest={'sourcePath':source,'sourceFingerprint':m.file_fingerprint(original),'pages':pages,'engineVersion':'fixture','runtimeSignature':'fixture','languages':'eng'}
(ocr/'manifest.json').write_text(json.dumps(manifest))
(ocr/'review-queue.json').write_text(json.dumps({'sourcePath':source,'items':[{'id':'page-0003','page':3}]}))
registry_path=root/'.editorlm/state/source-registry.json';registry=json.loads(registry_path.read_text())
binding=m.source_content_binding(registry['sources'][source]);manifest['sourceBinding']=binding
(ocr/'manifest.json').write_text(json.dumps(manifest))
queue_state=json.loads((ocr/'review-queue.json').read_text());queue_state['sourceBinding']=binding
(ocr/'review-queue.json').write_text(json.dumps(queue_state))
registry['sources'][source]['ocrPending']={'reviewQueuePath':(ocr/'review-queue.json').relative_to(root).as_posix()}
registry_path.write_text(json.dumps(registry))`, root]);
    queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
    assert.deepEqual(queue.items.map((item: any) => item.page), [2, 3]);
    assert.equal(queue.items[1].transcription.status, 'pending');
    await service.submitSourceReview(source, { version: queue.version, item_id: 'page-0003', status: 'corrected', reviewed_text: 'SCANNED EVIDENCE 42' });
    queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      items: queue.items.map((item: any) => ({ element_id: item.elementId, status: 'reviewed', note: 'Whole original page inspected',
        reviewed_text: item.page === 2 ? 'Vector graphic has two bars; raster chart repeats.' : 'Scanned page shows the evidence label and number 42.',
        text_origin: 'visual_description', mapping: { ...mapping, page: item.page } })) });
    await exec('python', ['-B', path.join(root, '.editorlm/tools/ocr-source.py'), '--project-root', root, '--source', source, '--complete-review']);
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'all' })).items.length, 0);
    const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'all', view: 'history' });
    assert.deepEqual(history.items.map((item: any) => item.page), [1, 2, 3]);
    const state = await loadPdfReviewState(root, source);
    assert.ok(state.canonical.includes('SCANNED EVIDENCE 42'));
    assert.equal(state.canonical.split('Raster chart bars show 12 and 7.').length - 1, 1);
    assert.equal(state.p.visualCoverage.resolvedCount, 3);
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'appearance').status, 'reviewed');
    assert.equal(state.p.coverage.domains.find((d: any) => d.id === 'attachments').status, 'pending');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('PDF accepted page text alternatives satisfy transcription but not appearance or active OCR review', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-alternative-'));
  const exec = promisify(execFile), source = 'sources/mixed.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_visual_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider calls'); });
    let state = await loadPdfReviewState(root, source);
    assert.equal(state.items[2]!.transcription.status, 'requires_processing');
    await service.submitSourceCoverage(source, { submission_id: 'page-three-text', version: state.version,
      location_map_sha256: state.p.locationMapSha256, scope: state.p.coverage.scope, tool: state.p.coverage.tool,
      domains: state.p.coverage.domains.map((d: any) => d.id === 'text' ? { ...d, status: 'reviewed', presence: 'present',
        scanned: true, basis: 'All selectable text and the complete scanned fixture page independently checked' } : d),
      results: [{ id: 'scan-text', domain_id: 'text', source_location: 'page[3]', location_basis: 'Original physical page 3',
        text: 'SCANNED EVIDENCE 42', verification: 'Complete known fixture page transcription', limitations: 'Controlled fixture' }] });
    state = await loadPdfReviewState(root, source);
    assert.equal(state.items[2]!.transcription.status, 'published');
    assert.equal(state.items[2]!.appearance.status, 'pending');
    const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'all' });
    assert.equal(queue.items.find((item: any) => item.page === 3).transcription.status, 'published');
    assert.equal(sourceCoverageComplete(state.record, source), false);
    const { projectPdfReview } = await import('../src/shared/pdfReview.js');
    const projected = projectPdfReview(state.map.pdfInventory, state.canonicalPages, {}, {
      sourceSha256: state.version.sourceSha256, pages: [{ page: 1, mode: 'selectable' }, { page: 2, mode: 'selectable' }, { page: 3, mode: 'agent-vision' }],
      queued: new Set(['page-0003']), corrections: new Map() });
    assert.equal(projected[2]!.transcription.status, 'pending');
    // An unrelated coverage refresh must not revoke the accepted transcription.
    await service.submitSourceCoverage(source, { submission_id: 'refresh-coverage', version: state.version,
      location_map_sha256: state.p.locationMapSha256, scope: state.p.coverage.scope, tool: state.p.coverage.tool,
      domains: state.p.coverage.domains, results: [] });
    state = await loadPdfReviewState(root, source);
    assert.equal(state.items[2]!.transcription.status, 'published');
    // Reopening text coverage removes the completion claim without deleting text.
    await service.submitSourceCoverage(source, { submission_id: 'reopen-text', version: state.version,
      location_map_sha256: state.p.locationMapSha256, scope: state.p.coverage.scope, tool: state.p.coverage.tool,
      domains: state.p.coverage.domains.map((d: any) => d.id === 'text' ? { ...d, status: 'pending' } : d), results: [] });
    state = await loadPdfReviewState(root, source);
    assert.equal(state.items[2]!.transcription.status, 'requires_processing');
    assert.ok(state.canonical.includes('SCANNED EVIDENCE 42'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('PDF annotations stay independently pending and obsolete coverage cannot omit their gap', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-pdf-annotation-'));
  const exec = promisify(execFile), source = 'sources/mixed.pdf';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from pdf_visual_probe import build_annotation_fixture;build_annotation_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', ['-B', path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider calls'); });
    const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      items: queue.items.map((item: any) => ({ element_id: item.elementId, status: 'reviewed', note: 'Controlled fixture appearance only',
        reviewed_text: 'Known raster/vector/text content in this controlled page; annotations remain separate.', text_origin: 'visual_description',
        mapping: { kind: 'original_pdf', page: item.page, source_sha256: queue.version.sourceSha256,
          review_scope: 'whole_physical_page', basis: 'Known complete physical fixture page; not a review of annotation contents' } })) });
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    assert.equal(record.lastProcessed.coverage.domains.find((d: any) => d.id === 'appearance').status, 'reviewed');
    assert.equal(record.lastProcessed.coverage.domains.find((d: any) => d.id === 'pdf-uninterpreted-content').status, 'pending');
    assert.equal(sourceCoverageComplete(record, source), false);
    // A record approved by an older adapter may lack the added item. Derive
    // the requirement from its hashed inventory, not only its previous report.
    record.lastProcessed.coverage.adapter = 'pdf:2';
    record.lastProcessed.coverage.domains = record.lastProcessed.coverage.domains.filter((d: any) => d.id !== 'pdf-uninterpreted-content');
    await saveSourceRegistry(root, registry);
    const state = await loadPdfReviewState(root, source);
    await assert.rejects(service.submitSourceCoverage(source, { submission_id: 'cannot-drop-annotation', version: state.version,
      location_map_sha256: state.p.locationMapSha256, scope: state.p.coverage.scope, tool: state.p.coverage.tool,
      domains: state.p.coverage.domains, results: [] }), /pdf-uninterpreted-content/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
