import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { spawn } from "node:child_process";
import { validXlsxInventory, validXlsxExtractionMap } from "../src/shared/xlsxInventory.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { readSourceRegistry, saveSourceRegistry, registeredComplete, renderCorpus } from "../src/sources/sourceRegistry.js";
import { sourceCoverageComplete } from "../src/shared/sourceCoverage.js";
import { publishFixtureCoverage } from "./coverageFixture.js";
import { createHash } from "node:crypto";

test('XLSX absolute anchors retain uncertainty and grouped charts cannot be approved as standalone charts', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-xlsx-uncertain-'));
  const exec = promisify(execFile), source = 'sources/fixture.xlsx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from xlsx_source_probe import build_uncertain_group_fixture;build_uncertain_group_fixture(sys.argv[1])", path.join(root, 'sources')]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const queue = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(queue.items.length, 4);
    const uncertain = queue.items.find((i: any) => i.locationStatus === 'uncertain');
    assert.equal(uncertain.sourceLocation, 'sheet[1]'); assert.equal(uncertain.cell, null);
    assert.equal(uncertain.embeddedImageReviewEligible, false);
    const group = queue.items.find((i: any) => i.visualKind === 'unsupported');
    assert.ok(group); assert.equal(group.sourceLocation, 'Evidence!H2');
    const base = { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256 };
    await assert.rejects(service.submitSourceReview(source, { ...base, element_id: group.elementId, status: 'not_material',
      note: 'Cannot waive an unhandled grouped object through chart review', mapping: { kind: 'embedded_image' } }), /supported verified viewing/);
    await assert.rejects(service.submitSourceReview(source, { ...base, element_id: uncertain.elementId, status: 'not_material',
      note: 'Unknown cell cannot use plain anchored-image route', mapping: { kind: 'embedded_image', asset_id: uncertain.assetId,
        asset_sha256: uncertain.assetSha256, basis: 'image', context_basis: 'unknown cell' } }), /eligible untransformed/);
    await service.submitSourceReview(source, { ...base, items: [group, uncertain].map((i: any) => ({
      element_id: i.elementId, status: 'unresolved', note: 'Original location or unsupported group needs further inspection' })) });
    const unresolved = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'all' });
    assert.equal(unresolved.items.length, 2);
    assert.deepEqual(new Set(unresolved.items.map((i: any) => i.sourceLocation)), new Set(['sheet[1]', 'Evidence!H2']));
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('legacy XLSX completion requires re-extraction while binary XLS coverage remains valid', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-legacy-xlsx-'));
  const exec = promisify(execFile), source = 'sources/fixture.xlsx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from xlsx_source_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    publishFixtureCoverage(record);
    const p = record.lastProcessed;
    delete p.sourceContainer; delete p.xlsxInventoryBinding; delete p.visualCoverage; p.processorVersion = 1;
    record.navigation = { complete: true, description: 'Previously accepted spreadsheet', summaryKind: 'combined', context: 'Fixture',
      generalSummaryPath: '.editorlm/knowledge/legacy-summary.md', summaryHashes: { '.editorlm/knowledge/legacy-summary.md': 'c'.repeat(64) },
      version: { sourceSha256: record.sourceSha256!, canonicalTextSha256: p.canonicalTextSha256 } };
    assert.equal(sourceCoverageComplete(record, source), false);
    assert.equal(sourceCoverageComplete(record, 'sources/fixture.xls'), true);
    assert.equal(registeredComplete(record, source), false);
    assert.equal(registeredComplete(record, 'sources/fixture.xls'), true);
    assert.match(renderCorpus(registry), /Status: incomplete/);
    await saveSourceRegistry(root, registry);
    const registryPath = path.join(root, '.editorlm/state/source-registry.json');
    const before = await fs.readFile(registryPath);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const status = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(status.state, 'partial'); assert.equal((status.coverage as any).complete, false);
    assert.match(status.nextAction!, /Re-extract this XLSX/);
    assert.deepEqual(await fs.readFile(registryPath), before);
    await assert.rejects(service.submitSourceCoverage(source, { submission_id: 'legacy-cannot-renew',
      version: record.navigation.version, location_map_sha256: p.locationMapSha256,
      domains: p.coverage.domains, results: [], scope: p.coverage.scope, tool: p.coverage.tool }), /Re-extract this XLSX/);
    assert.deepEqual(await fs.readFile(registryPath), before);
    const { loadEmbeddableSources } = await import('../src/embedding/projectCorpus.js');
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.verification, "not_assessed");
    const parity = await exec('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from source_coverage import source_coverage_complete;from registry_state import render_corpus;v=json.load(open(sys.argv[1],encoding='utf-8'));r=v['sources']['sources/fixture.xlsx'];print(json.dumps([source_coverage_complete(r,'sources/fixture.xlsx'),source_coverage_complete(r,'sources/fixture.xls'),'Status: complete' in render_corpus(v)]))", registryPath]);
    assert.deepEqual(JSON.parse(parity.stdout), [false, true, false]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    assert.equal((await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' })).items.length, 4);
    assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.state, 'awaiting_visual_review');
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('XLSX chart mapping requires a current Calc derivative and retains an immutable snapshot', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-xlsx-derivative-'));
  const exec = promisify(execFile), source = 'sources/fixture.xlsx';
  let environmentCurrent = true;
  t.mock.method(require('../src/shared/writerEnvironment.js'), 'createWriterEnvironmentValidator', () => async () => environmentCurrent);
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from xlsx_source_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider calls'); });
    const queue = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    const chart = queue.items.find((i: any) => i.visualKind === 'chart');
    const directory = `.editorlm/tmp/render/${queue.version.sourceSha256.slice(0, 12)}/${'d'.repeat(64)}`;
    await fs.mkdir(path.join(root, directory), { recursive: true });
    // Synthetic bytes isolate publication; real Calc rendering is tested separately.
    const bytes = Buffer.from('%PDF synthetic Calc snapshot');
    const sha = createHash('sha256').update(bytes).digest('hex');
    await fs.writeFile(path.join(root, directory, 'document.pdf'), bytes);
    const manifest = { identity: { kind: 'writer-pdf', sourceSha256: queue.version.sourceSha256 },
      sourceSha256: queue.version.sourceSha256, derivativeId: 'd'.repeat(64), pdfSha256: sha, pages: [{ page: 1 }, { page: 2 }] };
    const manifestPath = path.join(root, directory, 'office.json');
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const request = { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: chart.elementId, status: 'reviewed', note: 'Controlled mapping contract fixture',
      reviewed_text: 'Alpha 12; Beta 7', text_origin: 'visual_description', mapping: {
        derivative_path: directory + '/document.pdf', derivative_id: manifest.derivativeId, derivative_sha256: sha,
        page_start: 1, page_end: 1, basis: 'Evidence!H2 chart identified on the inspected derivative page' } };
    await assert.rejects(service.submitSourceReview(source, request), /identity/);
    manifest.identity.kind = 'calc-pdf'; await fs.writeFile(manifestPath, JSON.stringify(manifest));
    environmentCurrent = false;
    await assert.rejects(service.submitSourceReview(source, request), /environment changed/);
    environmentCurrent = true;
    const registryPath = path.join(root, '.editorlm/state/source-registry.json');
    const registryBefore = await fs.readFile(registryPath), original = await fs.readFile(path.join(root, source));
    for (const failure of ['write', 'source-change']) {
      const native = require('node:fs/promises'), write = native.writeFile;
      const spy = t.mock.method(native, 'writeFile', async (target: any, data: any, options: any) => {
        if (/location-map\.[a-f0-9-]+\.json$/.test(String(target))) {
          if (failure === 'write') throw new Error('injected XLSX publication failure');
          await write(path.join(root, source), 'changed while publishing');
        }
        return write(target, data, options);
      });
      try {
        await assert.rejects(service.submitSourceReview(source, request), /publication failure|changed during visual publication/);
        assert.deepEqual(await fs.readFile(registryPath), registryBefore);
      } finally { spy.mock.restore(); await fs.writeFile(path.join(root, source), original); }
    }
    await service.submitSourceReview(source, request);
    const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' });
    assert.equal(history.items.length, 1); assert.equal(history.items[0].sourceLocation, 'Evidence!H2');
    const mapping = history.items[0].review.mapping;
    assert.deepEqual(await fs.readFile(path.join(root, mapping.derivativePath)), bytes);
    assert.notEqual(mapping.derivativePath, request.mapping.derivative_path);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const map = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.locationMapPath), 'utf8'));
    assert.equal(validXlsxExtractionMap(map, true), true);
    const result = await exec('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from xlsx_inventory_contract import valid_xlsx_extraction_map;print(valid_xlsx_extraction_map(json.load(open(sys.argv[1],encoding='utf-8')),True))", path.join(root, record.lastProcessed.locationMapPath)]);
    assert.equal(result.stdout.trim(), 'True');
    environmentCurrent = false;
    const stale = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(stale.pendingCount, 3, 'The retained reviewed chart survives an environment change');
    environmentCurrent = true;
    await fs.writeFile(path.join(root, mapping.derivativePath), 'damaged');
    const unavailable = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'visual' });
    assert.ok(unavailable.items.length > 0);
    assert.ok(unavailable.items.some((item:any) => item.evidenceUnavailable));
    assert.ok(unavailable.items.every((item:any) => item.status === 'unresolved'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("installed XLSX extraction enters the unified queue and unresolved publication preserves identities", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-xlsx-review-'));
  const exec = promisify(execFile), source = 'sources/fixture.xlsx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;sys.path.insert(0,'test');from xlsx_source_probe import build_fixture;build_fixture(sys.argv[1])", path.join(root, 'sources')]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => {});
    const status = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(status.state, 'awaiting_visual_review');
    const queue = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(queue.items.length, 4); assert.equal(queue.pendingCount, 4);
    assert.equal(queue.items.filter((i: any) => i.visualKind === 'image').length, 3);
    assert.equal(queue.items.filter((i: any) => i.embeddedImageReviewEligible).length, 3);
    const hidden = queue.items.find((i: any) => i.sheetState === 'hidden');
    assert.equal(hidden.sourceLocation, 'Hidden evidence!C3');
    const chart = queue.items.find((i: any) => i.visualKind === 'chart');
    assert.equal(chart.embeddedImageReviewEligible, false);
    const request = { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: chart.elementId, status: 'unresolved', note: 'No verified chart rendering yet' };
    await assert.rejects(service.submitSourceReview(source, { ...request, status: 'reviewed', reviewed_text: 'Stored title only', text_origin: 'visual_description' }), /verified viewing/);
    await service.submitSourceReview(source, request);
    const unresolved = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'all' });
    assert.equal(unresolved.items.length, 1); assert.equal(unresolved.items[0].elementId, chart.elementId);
    assert.equal((await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' })).items.length, 3);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.lastProcessed.xlsxInventoryBinding.locationMapSha256, record.lastProcessed.locationMapSha256);
    assert.equal(record.lastProcessed.visualCoverage.unresolvedCount, 1);
    const current = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    const image = current.items.find((i: any) => i.sheetState === 'hidden');
    const resolvedRequest = { item_type: 'visual', version: current.version, location_map_sha256: current.locationMapSha256,
      element_id: image.elementId, status: 'reviewed', note: 'Inspected the original image at this hidden-sheet anchor',
      reviewed_text: 'SHARED EVIDENCE', text_origin: 'visual_transcription',
      mapping: { kind: 'embedded_image', asset_id: image.assetId, asset_sha256: image.assetSha256,
        basis: 'Read the original embedded image', context_basis: 'Hidden evidence!C3 is this occurrence; plain uncropped image.' } };
    await service.submitSourceReview(source, resolvedRequest);
    assert.equal((await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' })).items.length, 2);
    const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' });
    assert.equal(history.items.length, 1); assert.equal(history.items[0].elementId, image.elementId);
    const after = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
    assert.match(await fs.readFile(path.join(root, after.parsedTextPath), 'utf8'), /Agent visual transcription: Hidden evidence!C3/);
    const published = JSON.parse(await fs.readFile(path.join(root, after.locationMapPath), 'utf8'));
    assert.equal(validXlsxExtractionMap(published, true), true);
    const pythonValidation = await exec('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from xlsx_inventory_contract import valid_xlsx_extraction_map;print(valid_xlsx_extraction_map(json.load(open(sys.argv[1],encoding='utf-8')),True))", path.join(root, after.locationMapPath)]);
    assert.equal(pythonValidation.stdout.trim(), 'True');
    const cases = [published];
    for (const mutate of [
      (v: any, r: any) => { r.mapping.elementId = 'foreign'; },
      (v: any, r: any) => { r.mapping.contextSha256 = 'f'.repeat(64); },
      (v: any, r: any) => { r.mapping.contextBasis = ''; },
      (v: any, r: any) => { r.mapping.assetSha256 = 'f'.repeat(64); },
      (v: any, r: any) => { r.mapping.assetPath = '../outside.png'; },
      (v: any, r: any) => { r.status = 'unresolved'; },
      (v: any, r: any) => { v.entries = v.entries.filter((e: any) => e.kind !== 'visual-review'); },
      (v: any, r: any) => { v.xlsxInventory.visuals.find((x: any) => x.elementId === image.elementId).embeddedImageReviewEligible = false; },
    ]) {
      const v = structuredClone(published);
      mutate(v, v.visualAssets.flatMap((a: any) => a.occurrences).find((o: any) => o.elementId === image.elementId).review);
      cases.push(v);
    }
    const expected = [true, ...Array(cases.length - 1).fill(false)];
    assert.deepEqual(cases.map(v => validXlsxExtractionMap(v, true)), expected);
    const casesPath = path.join(root, '.editorlm/tmp/review-contract-cases.json');
    await fs.writeFile(casesPath, JSON.stringify(cases));
    const parity = await exec('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from xlsx_inventory_contract import valid_xlsx_extraction_map;print(json.dumps([valid_xlsx_extraction_map(v,True) for v in json.load(open(sys.argv[1],encoding='utf-8'))]))", casesPath]);
    assert.deepEqual(JSON.parse(parity.stdout), expected);
    assert.equal((await service.sourceProcessingStatus(source)).sources[0]!.state, 'awaiting_visual_review');
    await assert.rejects(service.submitSourceReview(source, resolvedRequest), /version changed/);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
    const savedMapping = history.items[0].review.mapping;
    await fs.writeFile(path.join(root, savedMapping.assetPath), 'changed image');
    const unavailable = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'visual' });
    assert.ok(unavailable.items.length > 0);
    assert.ok(unavailable.items.some((item:any) => item.evidenceUnavailable));
    assert.ok(unavailable.items.every((item:any) => item.status === 'unresolved'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("XLSX extraction maps require every original occurrence, marker and asset identity", async () => {
  const generated = await promisify(execFile)('python', ['-B', '-c', `import sys,tempfile,json,importlib.util
sys.path[:0]=['test','resources/project-shell/tools']
from xlsx_source_probe import build_fixture
spec=importlib.util.spec_from_file_location('extractor','resources/project-shell/tools/extract-source.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as d:
 meta={};text,entries=m.extract_xlsx(build_fixture(d),meta,{})
 print(json.dumps(dict(meta,format='excel',entries=entries)))`]);
  const map = JSON.parse(generated.stdout), cases = [map];
  for (const mutate of [
    (v: any) => { v.format = 'docx'; },
    (v: any) => { v.schemaVersion = 5; },
    (v: any) => { v.visualAssets = []; },
    (v: any) => { v.entries = v.entries.filter((e: any) => e.kind !== 'visual-marker'); },
    (v: any) => { v.entries = v.entries.filter((e: any) => e.kind !== 'stored-visual-label'); },
    (v: any) => { v.entries.push(v.entries.find((e: any) => e.kind === 'stored-visual-label')); },
    (v: any) => { v.visualAssets[0].occurrences.pop(); },
    (v: any) => { v.visualAssets[0].occurrences.push(v.visualAssets[0].occurrences[0]); },
    (v: any) => { v.visualAssets[0].occurrences[0].contextSha256 = 'f'.repeat(64); },
    (v: any) => { v.visualAssets[0].occurrences[0].review = { status: 'reviewed' }; },
    (v: any) => { v.visualAssets.find((a: any) => !a.renderOnly).path = '../outside.png'; },
    (v: any) => { v.entries[0].parsedTextLineStart = true; },
    (v: any) => { v.entries.find((e: any) => e.kind === 'stored-visual-label').visualParent = 'foreign'; },
    (v: any) => { v.entries[0].sourceLocation = 'invented-sheet'; },
  ]) { const v = structuredClone(map); mutate(v); cases.push(v); }
  const expected = cases.map(v => validXlsxExtractionMap(v));
  assert.deepEqual(expected, [true, ...Array(cases.length - 1).fill(false)]);
  const child = spawn('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from xlsx_inventory_contract import valid_xlsx_extraction_map;print(json.dumps([valid_xlsx_extraction_map(v) for v in json.load(sys.stdin)]))"]);
  let output = '', error = '';
  child.stdout.on('data', v => output += v); child.stderr.on('data', v => error += v);
  const done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  child.stdin.end(JSON.stringify(cases));
  assert.equal(await done, 0, error); assert.deepEqual(JSON.parse(output), expected);
});

test("XLSX inventory validators agree on identities, locations and dependency hashes", async () => {
  const generated = await promisify(execFile)("python", ["-B", "-c", `import sys,tempfile,json
sys.path[:0]=['test','resources/project-shell/tools']
from xlsx_source_probe import build_fixture
from xlsx_source import inventory_xlsx
with tempfile.TemporaryDirectory() as d: print(json.dumps(inventory_xlsx(build_fixture(d))))`]);
  const inventory = JSON.parse(generated.stdout);
  const cases: any[] = [inventory, null, {}, { ...inventory, scanComplete: false }];
  for (const mutate of [
    (v: any) => { v.inventoryVersion = true; },
    (v: any) => { v.sourceSha256 = 'f'.repeat(64); },
    (v: any) => { v.packageParts = []; },
    (v: any) => { v.packageParts.push(v.packageParts[0]); },
    (v: any) => { v.packageParts[0].sourcePart = '../outside.xml'; },
    (v: any) => { v.sheets[0].sheetIndex = true; },
    (v: any) => { v.sheets[1].sheetName = v.sheets[0].sheetName; },
    (v: any) => { v.visuals.push(v.visuals[0]); },
    (v: any) => { v.visuals[0].sheetName = 'another'; },
    (v: any) => { v.visuals[0].cell = 'XFE1'; },
    (v: any) => { v.visuals[0].cell = 'A1048577'; },
    (v: any) => { v.visuals[0].sourceLocation = 'invented'; },
    (v: any) => { v.visuals[0].dependencies[v.visuals[0].sourcePart] = '0'.repeat(64); },
    (v: any) => { v.visuals[0].dependencies['outside.xml'] = '0'.repeat(64); },
    (v: any) => { v.visuals[0].images = [{}]; },
    (v: any) => { v.visuals[0].mappingStatus = 'verified'; },
    (v: any) => { delete v.visuals[0].embeddedImageReviewEligible; },
    (v: any) => { v.visuals.find((x: any) => x.kind === 'chart').embeddedImageReviewEligible = true; },
    (v: any) => { v.externalRelationships[0].external = false; },
    (v: any) => { delete v.gaps; },
    (v: any) => { delete v.alternateChoices; },
    (v: any) => { delete v.visuals[0].labels; },
    (v: any) => { v.visuals.find((x: any) => x.kind === 'chart').labels[0].visualParent = 'foreign'; },
    (v: any) => { delete v.visuals[0].labels; },
    (v: any) => { v.visuals.find((x: any) => x.kind === 'chart').labels[0].visualParent = 'foreign'; },
    (v: any) => { v.alternateChoices = [{ sourcePart: 'missing', structuralPath: 'node', selected: 'Fallback' }]; },
  ]) { const v = structuredClone(inventory); mutate(v); cases.push(v); }
  const expected = cases.map(v => validXlsxInventory(v, inventory.sourceSha256));
  assert.deepEqual(expected, [true, ...Array(cases.length - 1).fill(false)]);
  const child = spawn('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from xlsx_inventory_contract import valid_xlsx_inventory;v=json.load(sys.stdin);print(json.dumps([valid_xlsx_inventory(c,v['sha']) for c in v['cases']]))"]);
  let output = '', error = '';
  child.stdout.on('data', v => output += v); child.stderr.on('data', v => error += v);
  const done = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  child.stdin.end(JSON.stringify({ sha: inventory.sourceSha256, cases }));
  assert.equal(await done, 0, error);
  assert.deepEqual(JSON.parse(output), expected);
});

test("XLSX controlled source preserves cached values, hidden sheets and repeated visual anchors", async () => {
  const result = await promisify(execFile)("python", ["-B", "-m", "unittest", "discover", "-s", "test", "-p", "xlsx_source_*test.py"]);
  assert.match(result.stderr, /Ran 8 tests/);
  assert.match(result.stderr, /OK/);
});

test("Calc preparation preserves stored results without formulas or external relationships", async () => {
  const result = await promisify(execFile)("python", ["-B", "-m", "unittest", "discover", "-s", "test", "-p", "xlsx_renderer_test.py"]);
  assert.match(result.stderr, /Ran 5 tests/);
  assert.match(result.stderr, /OK/);
});
