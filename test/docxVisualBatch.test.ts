import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { canonicalValid, readSourceRegistry, saveSourceRegistry, registryRelative } from "../src/sources/sourceRegistry.js";
import { publishFixtureCoverage } from "./coverageFixture.js";
const exec = promisify(execFile);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test('concurrent DOCX visual submissions cannot overwrite each other from one queue version', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-docx-concurrent-'));
  const source = 'sources/fixture.docx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;from pathlib import Path;sys.path.insert(0,'test');from docx_source_probe import build_fixture;build_fixture(Path(sys.argv[1]))", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const queue = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    const targets = queue.items.filter((i: any) => i.embeddedImageReviewEligible).slice(0, 2);
    assert.equal(targets.length, 2);
    const requests = targets.map((item: any, index: number) => ({ item_type: 'visual', version: queue.version,
      location_map_sha256: queue.locationMapSha256, element_id: item.elementId, status: 'reviewed',
      note: 'Synthetic concurrent publication fixture', reviewed_text: `Concurrent evidence ${index}`,
      text_origin: 'visual_description', mapping: { kind: 'embedded_image', asset_id: item.assetId,
        asset_sha256: item.assetSha256, basis: 'Controlled original image', context_basis: item.sourceLocation } }));
    const outcomes = await Promise.allSettled(requests.map((request: any) => service.submitSourceReview(source, request)));
    assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
    const failed = outcomes.findIndex(o => o.status === 'rejected');
    assert.match(String((outcomes[failed] as PromiseRejectedResult).reason), /changed|stale|version|busy|lock/i);
    const next = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(next.resolvedCount, 1); assert.equal(next.pendingCount, 4);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const text = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), 'utf8');
    assert.ok(text.includes(`Concurrent evidence ${1 - failed}`));
    assert.ok(!text.includes(`Concurrent evidence ${failed}`));
    await service.submitSourceReview(source, { ...requests[failed], version: next.version, location_map_sha256: next.locationMapSha256 });
    assert.equal((await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' })).resolvedCount, 2);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('DOCX SmartArt stored labels do not resolve an unseen diagram', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-docx-diagram-'));
  const source = 'sources/fixture.docx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;from pathlib import Path;sys.path.insert(0,'test');from docx_smartart_fixture import build_smartart_fixture;build_smartart_fixture(Path(sys.argv[1]))", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const queue = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(queue.pendingCount, 6);
    const diagram = queue.items.find((i: any) => i.sourceLocation === 'paragraph[12]/visual[1]');
    assert.ok(diagram);
    assert.equal(diagram.embeddedImageReviewEligible, false);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const text = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), 'utf8');
    assert.match(text, /FIRST NODE/); assert.match(text, /SECOND NODE/);
    const request = { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: diagram.elementId, note: 'Stored labels are not a verified rendered diagram' };
    await assert.rejects(service.submitSourceReview(source, { ...request, status: 'reviewed',
      reviewed_text: 'Unverified node relationship', text_origin: 'visual_description' }), /mapping/i);
    await service.submitSourceReview(source, { ...request, status: 'unresolved' });
    const unresolved = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'visual' });
    assert.equal(unresolved.items.length, 1);
    assert.equal(unresolved.items[0].elementId, diagram.elementId);
    assert.equal(unresolved.items[0].review.mapping, undefined);
    const { loadEmbeddableSources } = await import('../src/embedding/projectCorpus.js');
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.verification, "not_assessed");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('DOCX repeated captions keep independent decisions and ambiguous mappings cannot complete', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-docx-ambiguous-'));
  const source = 'sources/fixture.docx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;from pathlib import Path;sys.path.insert(0,'test');from docx_source_probe import build_mapping_fixture;build_mapping_fixture(Path(sys.argv[1]))", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const queue = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(queue.pendingCount, 3);
    for (const item of queue.items) {
      assert.equal(item.status, 'pending');
      assert.equal(item.page, undefined);
      assert.equal(item.derivativePage, undefined);
      assert.equal(item.review, undefined);
    }
    const repeated = queue.items.filter((i: any) => i.sourceLocation.startsWith('table[1]'));
    assert.equal(repeated.length, 2);
    assert.equal(repeated[0].assetId, repeated[1].assetId);
    assert.notEqual(repeated[0].elementId, repeated[1].elementId);
    const first = repeated[0];
    await service.submitSourceReview(source, { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256,
      items: [{ element_id: first.elementId, status: 'reviewed', note: 'Synthetic publication contract decision, not a render-fidelity assertion',
        reviewed_text: 'Synthetic first repeated occurrence', text_origin: 'visual_description',
        mapping: { kind: 'embedded_image', asset_id: first.assetId, asset_sha256: first.assetSha256,
          basis: 'Controlled original image fixture', context_basis: 'Only the first table occurrence is selected in this contract test' } }] });
    const pending = await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' });
    assert.equal(pending.pendingCount, 2);
    assert.ok(pending.items.some((i: any) => i.elementId === repeated[1].elementId));
    await service.submitSourceReview(source, { item_type: 'visual', version: pending.version, location_map_sha256: pending.locationMapSha256,
      items: pending.items.map((i: any) => ({ element_id: i.elementId, status: 'unresolved',
        note: 'Repeated caption or spanning paragraph is not sufficient evidence of a Writer page mapping' })) });
    const unresolved = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'visual' });
    assert.equal(unresolved.unresolvedCount, 2);
    assert.equal(unresolved.resolvedCount, 1);
    for (const item of unresolved.items) assert.equal(item.review.mapping, undefined);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(await canonicalValid(root, source, record), false);
    const { loadEmbeddableSources } = await import('../src/embedding/projectCorpus.js');
    assert.equal((await loadEmbeddableSources(root, [source]))[0]!.reviewState?.verification, "not_assessed");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('DOCX direct image review binds each occurrence and rejects layout-dependent or changed images', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-docx-direct-'));
  const source = 'sources/fixture.docx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', "import sys;from pathlib import Path;sys.path.insert(0,'test');from docx_source_probe import build_fixture;build_fixture(Path(sys.argv[1]))", path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const original = await fs.readFile(path.join(root, source));
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    const eligible = queue.items.filter((i: any) => i.embeddedImageReviewEligible);
    assert.equal(eligible.length, 3);
    assert.equal(new Set(eligible.map((i: any) => i.assetId)).size, 2);
    const item = (row: any) => ({ element_id: row.elementId, status: 'reviewed', note: 'Contract fixture only',
      reviewed_text: `Direct image fixture ${row.sourceLocation}`, text_origin: 'visual_description',
      mapping: { kind: 'embedded_image', asset_id: row.assetId, asset_sha256: row.assetSha256,
        basis: 'Synthetic contract assertion; not a visual fidelity acceptance', context_basis: `Fixture occurrence ${row.sourceLocation} has inline image and independently known context` } });
    const request = { item_type: 'visual', version: queue.version, location_map_sha256: queue.locationMapSha256 };
    const saved = await fs.readFile(path.join(root, registryRelative));
    for (const invalid of [
      ...queue.items.filter((i: any) => !i.embeddedImageReviewEligible).map(item),
      { ...item(eligible[0]), mapping: { ...item(eligible[0]).mapping, context_basis: '' } },
      { ...item(eligible[0]), mapping: { ...item(eligible[0]).mapping, asset_sha256: 'a'.repeat(64) } },
      { ...item(eligible[0]), mapping: { ...item(eligible[0]).mapping, page_start: 1 } },
    ]) {
      await assert.rejects(service.submitSourceReview(source, { ...request, items: [item(eligible[1]), invalid] }), /Direct DOCX image review/);
      assert.deepEqual(await fs.readFile(path.join(root, registryRelative)), saved);
    }
    await service.submitSourceReview(source, { ...request, items: eligible.map(item) });
    const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' });
    assert.equal(history.resolvedCount, 3);
    assert.equal(history.pendingCount, 2);
    assert.equal(new Set(history.items.map((i: any) => i.review.mapping.elementId)).size, 3);
    for (const row of history.items) {
      assert.equal(row.review.mapping.method, 'embedded_image');
      assert.equal(row.review.mapping.derivativePath, undefined);
      assert.equal(row.review.mapping.pageStart, undefined);
    }
    const record = (await readSourceRegistry(root)).sources[source]!;
    const map = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.locationMapPath), 'utf8'));
    const mapCases = [map, ...[
      (m: any) => { m.docxInventory.visuals.forEach((v: any) => { v.embeddedImageReviewEligible = false; }); },
      (m: any) => { m.visualAssets.find((a: any) => a.occurrences.some((o: any) => o.review)).occurrences.find((o: any) => o.review).review.mapping.assetId = 'asset-' + 'f'.repeat(64); },
    ].map(change => { const copy = structuredClone(map); change(copy); return copy; })];
    const { validVisualMap } = await import('../src/shared/visualSourceContract.js');
    assert.deepEqual(mapCases.map(validVisualMap), [true, false, false]);
    const fixturePath = path.join(root, '.editorlm', 'mapping-cases.json');
    await fs.writeFile(fixturePath, JSON.stringify(mapCases));
    const python = await exec('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from visual_source_contract import valid_visual_map;print(json.dumps([valid_visual_map(v) for v in json.load(open(sys.argv[1],encoding='utf-8'))]))", fixturePath]);
    assert.deepEqual(JSON.parse(python.stdout), [true, false, false]);
    const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), 'utf8');
    for (const row of eligible) assert.ok(canonical.includes(`Direct image fixture ${row.sourceLocation}`));
    const assetPath = path.join(root, history.items[0].review.mapping.assetPath);
    const bytes = await fs.readFile(assetPath);
    const publishedRegistry = await fs.readFile(path.join(root, registryRelative));
    const native = require('node:fs/promises'), write = native.writeFile;
    const spy = t.mock.method(native, 'writeFile', async (target: any, data: any, options: any) => {
      if (/location-map\.[a-f0-9-]+\.json$/.test(String(target))) await write(assetPath, 'changed during publication');
      return write(target, data, options);
    });
    try {
      await assert.rejects(service.submitSourceReview(source, { item_type: 'visual', version: history.version,
        location_map_sha256: history.locationMapSha256, items: [{ ...item(eligible[0]), reviewed_text: 'Replacement contract text' }] }), /snapshot changed during visual publication/);
      assert.deepEqual(await fs.readFile(path.join(root, registryRelative)), publishedRegistry);
    } finally { spy.mock.restore(); await fs.writeFile(assetPath, bytes); }
    await fs.writeFile(assetPath, 'changed image');
    const affected = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    assert.equal(affected.unresolvedCount, 2, 'Only the two occurrences sharing this retained image lose verification');
    assert.equal(affected.resolvedCount, 1, 'The independent reviewed image remains verified');
    assert.equal(affected.items.filter((entry:any) => entry.evidenceUnavailable).length, 2);
    const readable: any = await service.readSourceText(source, {});
    assert.equal(readable.reviewState.unverifiedVisualItems.filter((entry:any) => entry.verification === 'evidence_unavailable').length, 2);
    assert.deepEqual(await fs.readFile(path.join(root, registryRelative)), publishedRegistry);
    const independent = eligible.find((entry:any) => entry.assetId !== eligible[0].assetId);
    await service.submitSourceReview(source, { item_type:'visual', version:affected.version, location_map_sha256:affected.locationMapSha256,
      items:[{ ...item(independent), reviewed_text:'Independent image updated while other retained evidence is unavailable.' }] });
    const afterIndependent: any = await service.readSourceText(source, {});
    assert.equal(afterIndependent.reviewState.unverifiedVisualItems.filter((entry:any) => entry.verification === 'evidence_unavailable').length, 2);
    assert.match(JSON.stringify(afterIndependent.lines), /Independent image updated/);
    assert.match(JSON.stringify(afterIndependent.lines), /Direct image fixture paragraph/);
    await fs.writeFile(assetPath, bytes);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
    assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' })).resolvedCount, 3);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const count of [40, 50]) test(`DOCX ${count}-item mapping batch preserves snapshots and rejects publication failures`, async t => {
  // Synthetic PDF exercises publication; real environment identity is tested separately.
  let environmentValid = true;
  t.mock.method(require('../src/shared/writerEnvironment.js'), 'createWriterEnvironmentValidator', () => async () => environmentValid);
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-docx-batch-'));
  const source = 'sources/fixture.docx';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', `import sys,zipfile
from pathlib import Path
from copy import deepcopy
from lxml import etree as X
sys.path.insert(0,'test')
from docx_source_probe import build_fixture
p=build_fixture(Path(sys.argv[1]))
with zipfile.ZipFile(p) as z: files={n:z.read(n) for n in z.namelist()}
r=X.fromstring(files['word/document.xml']);ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'};b=r.find('w:body',ns)
original=b.findall('w:p',ns)[2]
for i in range(46): b.insert(0,deepcopy(original))
files['word/document.xml']=X.tostring(r)
with zipfile.ZipFile(p,'w') as z:
 for n,data in files.items():z.writestr(n,data)
`, path.join(root, 'sources')]);
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const original = await fs.readFile(path.join(root,source));
    const service = new ManagedToolService(root, async () => {});
    const queue = await service.getSourceReviewQueue(source,'all',{item_type:'visual',limit:50});
    assert.equal(queue.occurrenceCount,51); assert.ok(queue.nextCursor);
    const last = await service.getSourceReviewQueue(source,'all',{item_type:'visual',cursor:queue.nextCursor});
    const all = [...queue.items,...last.items];
    const directory = `.editorlm/tmp/render/${queue.version.sourceSha256.slice(0,12)}/${'a'.repeat(64)}`;
    await fs.mkdir(path.join(root,directory),{recursive:true});
    const pdfPath = `${directory}/document.pdf`;
    await exec('python',['-c','from pypdf import PdfWriter;import sys;w=PdfWriter();w.add_blank_page(612,792);w.write(sys.argv[1])',path.join(root,pdfPath)]);
    const pdf = await fs.readFile(path.join(root,pdfPath)), pdfSha = sha(pdf), derivativeId = 'b'.repeat(64);
    await fs.writeFile(path.join(root,directory,'office.json'),JSON.stringify({identity:{kind:'writer-pdf',sourceSha256:queue.version.sourceSha256},
      sourceSha256:queue.version.sourceSha256,derivativeId,pdfSha256:pdfSha,pages:[{page:1}]}));
    const mapping = {derivative_path:pdfPath,derivative_id:derivativeId,derivative_sha256:pdfSha,page_start:1,page_end:1,basis:'Synthetic contract mapping; not a rendered-layout fidelity assertion'};
    const items = all.map((item:any,index:number) => ({element_id:item.elementId,status:'reviewed',note:'Synthetic batch fixture',
      reviewed_text:`Occurrence evidence ${index}`,text_origin:'visual_description',mapping}));
    const request = {item_type:'visual',version:queue.version,location_map_sha256:queue.locationMapSha256};
    const before = await fs.readFile(path.join(root,registryRelative));
    for (const invalid of [items,[items[0],items[0]],[items[0],{...items[1],mapping:{...mapping,page_end:2}}]]) {
      await assert.rejects(service.submitSourceReview(source,{...request,items:invalid}));
      assert.deepEqual(await fs.readFile(path.join(root,registryRelative)),before);
    }
    await service.submitSourceReview(source,{...request,items:items.slice(0,count)});
    const pending = await service.getSourceReviewQueue(source,'pending',{item_type:'visual'});
    assert.equal(pending.pendingCount,51-count);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const canonical = await fs.readFile(path.join(root,record.lastProcessed.parsedTextPath));
    const saved = await fs.readFile(path.join(root,registryRelative));
    const snapshot = path.join(root,path.dirname(record.lastProcessed.locationMapPath),`review-derivative-${derivativeId}.pdf`);
    for (const failure of ['write','source-change','snapshot-change','environment-change']) {
      const native = require('node:fs/promises'), write = native.writeFile;
      const spy = t.mock.method(native,'writeFile',async (target:any,data:any,options:any) => {
        if (/location-map\.[a-f0-9-]+\.json$/.test(String(target))) {
          if (failure==='write') throw new Error('injected DOCX publication failure');
          if (failure === 'environment-change') environmentValid = false;
          else await write(failure==='source-change' ? path.join(root,source) : snapshot,'changed');
        }
        return write(target,data,options);
      });
      try {
        await assert.rejects(service.submitSourceReview(source,{item_type:'visual',version:pending.version,location_map_sha256:pending.locationMapSha256,items:[items[count]]}),/publication failure|changed during visual publication/);
        assert.deepEqual(await fs.readFile(path.join(root,registryRelative)),saved);
        assert.deepEqual(await fs.readFile(path.join(root,record.lastProcessed.parsedTextPath)),canonical);
      } finally {spy.mock.restore();environmentValid = true;await fs.writeFile(path.join(root,source),original);await fs.writeFile(snapshot,pdf);}
    }
    const history = await service.getSourceReviewQueue(source,'all',{item_type:'visual',view:'history',limit:50});
    assert.equal(history.items.length,count);
    assert.equal(new Set(history.items.map((item:any)=>item.review.mapping.derivativePath)).size,1);
    assert.equal(new Set(history.items.map((item:any)=>item.elementId)).size,count);
    environmentValid = false;
    const stale = await service.getSourceReviewQueue(source,'pending',{item_type:'visual',limit:50});
    assert.equal(stale.pendingCount,51-count);
    assert.equal(stale.nextCursor,null);
    assert.equal(stale.items.filter((item:any)=>item.previousReview).length,0);
    assert.deepEqual(await fs.readFile(path.join(root,registryRelative)),saved);
    assert.deepEqual(await fs.readFile(path.join(root,record.lastProcessed.parsedTextPath)),canonical);
    await assert.rejects(service.submitSourceReview(source,{item_type:'visual',version:stale.version,location_map_sha256:stale.locationMapSha256,items:[items[0]]}),process.platform === "linux" ? /supported only on Windows and macOS/ : /Writer environment changed/);
    environmentValid = true;
    assert.equal((await service.getSourceReviewQueue(source,'pending',{item_type:'visual'})).pendingCount,51-count);
    await service.submitSourceReview(source,{item_type:'visual',version:pending.version,location_map_sha256:pending.locationMapSha256,items:items.slice(count)});
    const completed = (await readSourceRegistry(root)).sources[source]!;
    // Synthetic fixture coverage isolates readiness/status from domain review.
    publishFixtureCoverage(completed);
    completed.lastProcessed.coverage.adapter = 'docx:7';
    assert.equal(await canonicalValid(root,source,completed),true);
    const completedRegistry = await readSourceRegistry(root);
    completedRegistry.sources[source] = completed;
    assert.equal(await saveSourceRegistry(root, completedRegistry), undefined);
    const currentStatus = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(currentStatus.state, 'canonically_complete');
    const savedCompleted = await fs.readFile(path.join(root, registryRelative));
    environmentValid = false;
    assert.equal(await canonicalValid(root,source,completed),true);
    const retainedStatus = (await service.sourceProcessingStatus(source)).sources[0]!;
    assert.equal(retainedStatus.state, 'canonically_complete');
    assert.deepEqual(await fs.readFile(path.join(root, registryRelative)), savedCompleted);
  } finally {await fs.rm(root,{recursive:true,force:true});}
});
