import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { currentSourceVersion, readSourceRegistry, saveSourceRegistry, sourceComplete, updateSourceNavigation } from "../src/sources/sourceRegistry.js";
import { coverageDomainComplete, coverageDomains, sourceCoverageComplete, validCoverage } from "../src/shared/sourceCoverage.js";
import { submitSourceCoverage } from "../src/sources/sourceCoverage.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { loadEmbeddableSources, readCorpusProcessingStatus } from "../src/embedding/projectCorpus.js";
import { applyManagedSourceDescription } from "../src/sources/regulationsDescription.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { submitVisualReview } from "../src/sources/visualReview.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
const exec = promisify(execFile);

test("partial PDF text is readable with unknown totals and technical coverage cannot be waived", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-pdf-partial-")), source = "sources/targeted.pdf";
  try {
    await initializeTestProject(root);
    await exec("python", ["-B", "-c", "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'BT /F1 12 Tf 40 100 Td (Current readable evidence) Tj ET')", path.join(root, "sources")]);
    await processBasicTextSource(root, source);
    for (const budget of ["import pdf_source;pdf_source.MAX_OPERATIONS=2", "import pdf_inventory;pdf_inventory.INITIAL_SECONDS=0"]) {
      await exec("python", ["-B", "-c", `import sys,runpy;from pathlib import Path
root=Path(sys.argv[1]);sys.path.insert(0,str(root/'.editorlm/tools'))
${budget}
sys.argv=['extract-source.py','--project-root',str(root),'--source','${source}']
runpy.run_path(str(root/'.editorlm/tools/extract-source.py'),run_name='__main__')`, root]);
      const ready = await inspectCanonicalTextReadiness(root, source);
      assert.equal(ready.usableText, true);
      assert.equal(ready.reviewState.pendingVisualItems, null);
      assert.equal(ready.reviewState.knownPendingVisualItems, 0);
      assert.equal(ready.reviewState.inventoryScanComplete, false);
      assert.equal(sourceCoverageComplete(ready.record, source), false);
      const submission = await request(root, source);
      submission.domains = structuredClone(ready.record.lastProcessed.coverage.domains);
      const gap = submission.domains.find((d: any) => d.id === "pdf-inventory-incomplete");
      assert.ok(gap);
      Object.assign(gap, { status: "not_material", presence: "absent", scanned: true, basis: "Agent inspected the page" });
      await assert.rejects(submitSourceCoverage(root, source, submission), /technical PDF inventory gap/);
      const queue = await new ManagedToolService(root, async () => undefined).getSourceReviewQueue(source, "all", { item_type: "all" });
      assert.equal(queue.items.length, 0, "a resource limit alone adds no agent review");
      assert.equal(queue.inventory.scanComplete, false);
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("PDF attachment scan-limit uncertainty is nonblocking only for zero findings in both coverage implementations", async () => {
  const limited = { id: "attachments", domain: "attachments", status: "pending", presence: "unknown",
    occurrenceCount: 0, scanned: false, completionRequired: false, inventoryBasis: "attachment_scan_limit_no_findings" };
  const cases = [limited, { ...limited, occurrenceCount: 1 }, { ...limited, presence: "present" },
    { ...limited, completionRequired: true }, { ...limited, inventoryBasis: "unreadable_holder" },
    { ...limited, status: "unresolved" }, { ...limited, id: "pdf-uninterpreted-content", domain: "appearance" }];
  const expected = [true, false, false, false, false, false, false];
  assert.deepEqual(cases.map(row => coverageDomainComplete(row, "pdf")), expected);
  const { stdout } = await exec("python", ["-B", "-c",
    "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from source_coverage import coverage_domain_complete;print(json.dumps([coverage_domain_complete(row,'pdf') for row in json.loads(sys.argv[1])]))",
    JSON.stringify(cases)]);
  assert.deepEqual(JSON.parse(stdout), expected);
  assert.equal(coverageDomainComplete(limited, "docx"), false);
});

test("PDF depth-budget uncertainty remains nonblocking through actual coverage publication", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-pdf-budget-"));
  const source = "sources/targeted.pdf";
  try {
    await initializeTestProject(root);
    const code = [
      "import sys;sys.path.insert(0,'test')",
      "from pdf_targeted_review_test import fixture",
      "from pypdf import PdfWriter",
      "from pypdf.generic import DictionaryObject,NameObject",
      "source=fixture(sys.argv[1],b'BT /F1 12 Tf 40 100 Td (Current readable evidence) Tj ET')",
      "writer=PdfWriter(clone_from=source);branch=writer.root_object",
      "for _ in range(35):",
      " child=DictionaryObject();branch[NameObject('/Nested')]=child;branch=child",
      "writer.write(source);writer.close()",
    ].join("\n");
    await exec("python", ["-B", "-c", code, path.join(root, "sources")]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec("python", ["-B", path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const record = (await readSourceRegistry(root)).sources[source]!;
    const coverage = record.lastProcessed.coverage;
    const attachments = coverage.domains.find((d: any) => d.id === "attachments");
    assert.equal(attachments.presence, "unknown");
    assert.equal(attachments.completionRequired, false);
    assert.equal(attachments.inventoryBasis, "attachment_scan_limit_no_findings");
    assert.equal(coverage.domains.some((d: any) => d.id === "pdf-uninterpreted-content"), false);
    const submission = await request(root, source);
    submission.domains = structuredClone(coverage.domains);
    const published = await submitSourceCoverage(root, source, submission);
    assert.equal(published.coverageComplete, true);
    const after = (await readSourceRegistry(root)).sources[source]!;
    const retained = after.lastProcessed.coverage.domains.find((d: any) => d.id === "attachments");
    assert.equal(retained.presence, "unknown");
    assert.deepEqual(retained.scanLimits, attachments.scanLimits);
    assert.equal(sourceCoverageComplete(after, source), true);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("RTF preserved destinations retain logical locations and keep completion separate from usable text", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-rtf-coverage-"));
  const source = "sources/notes.rtf";
  try {
    await initializeTestProject(root, { conversation: "English", artifact: "English" });
    const raw = String.raw`{\rtf1\ansi\ansicpg1255 Body{\header Header evidence}{\footnote Footnote evidence}{\*\annotation Annotation evidence}{\field{\*\fldinst DATE}{\fldrslt Stored field result}}\par Hebrew: \'f9\'ec\'e5\'ed}`;
    await fs.writeFile(path.join(root, source), raw, "ascii");
    await processBasicTextSource(root, source);
    await exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const r = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(r.lastProcessed.processorVersion, 4);
    assert.equal(r.lastProcessed.coverage.adapter, "rtf:4");
    assert.equal(validCoverage({ ...r.lastProcessed.coverage, adapter: "rtf:2" }, "rtf"), false);
    const map = JSON.parse(await fs.readFile(path.join(root, r.lastProcessed.locationMapPath), "utf8"));
    assert.equal(map.rtfInventory.version, 4);
    for (const [destination, text] of [["header", "Header evidence"], ["footnote", "Footnote evidence"], ["annotation", "Annotation evidence"], ["fldrslt", "Stored field result"]]) {
      const entry = map.entries.find((e: any) => e.rtfDestination.startsWith(destination + "["));
      assert.ok(entry);
      assert.ok(JSON.stringify(await readSourceText(root, source, { location: entry.sourceLocation })).includes(text!));
      assert.equal(entry.pageNumber, undefined);
    }
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    const q = await request(root, source);
    q.domains = q.domains.map((d: any) => ({ ...d, basis: "Compared all text destinations against this complete synthetic RTF; no embedded objects or font switching; layout not material to these text assertions.", canonicalRanges: [[1, r.lastProcessed.lineCount]] }));
    await submitSourceCoverage(root, source, q);
    await completeFixtureSource(root, source);
    const corpus = await loadEmbeddableSources(root, [source]);
    for (const text of ["Footnote evidence", "Annotation evidence", "Stored field result", "שלום"]) assert.ok(corpus[0]!.text.includes(text));
    assert.equal(await fs.readFile(path.join(root, source), "ascii"), raw);
    const canonical = await fs.readFile(path.join(root, r.lastProcessed.parsedTextPath));
    const mapBytes = await fs.readFile(path.join(root, r.lastProcessed.locationMapPath));
    await fs.writeFile(path.join(root, source), String.raw`{\rtf1 truncated`, "ascii");
    await processBasicTextSource(root, source);
    await assert.rejects(exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]), /Unbalanced RTF/);
    const failed = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(failed.lastAttempt.outcome, "failed");
    assert.equal(failed.versions.v1.parsedTextPath, r.lastProcessed.parsedTextPath, "the earlier canonical publication remains in its original version history");
    assert.deepEqual(await fs.readFile(path.join(root, r.lastProcessed.parsedTextPath)), canonical);
    assert.deepEqual(await fs.readFile(path.join(root, r.lastProcessed.locationMapPath)), mapBytes);
    await assert.rejects(loadEmbeddableSources(root, [source]), /Canonical text is unavailable/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("UTF-16 CSV publishes multiline record locations and keeps text usable when coverage requires renewal", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-csv-coverage-"));
  const source = "sources/hebrew.csv";
  try {
    await initializeTestProject(root, { conversation: "English", artifact: "English" });
    const original = Buffer.from('\ufeffname,value\r\n"שלום\r\nעולם",0012\r\n', "utf16le");
    await fs.writeFile(path.join(root, source), original);
    await processBasicTextSource(root, source);
    await exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const page = await readSourceText(root, source, { location: "row[2]" });
    assert.match(JSON.stringify(page), /שלום/);
    assert.match(JSON.stringify(page), /עולם \| 0012/);
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    await submitSourceCoverage(root, source, await request(root, source));
    await completeFixtureSource(root, source);
    const corpus = await loadEmbeddableSources(root, [source]);
    assert.match(corpus[0]!.text, /שלום\nעולם \| 0012/);
    const registry = await readSourceRegistry(root);
    const coverage = registry.sources[source]!.lastProcessed.coverage;
    assert.equal(coverage.adapter, "csv:2");
    coverage.adapter = "csv:1";
    await saveSourceRegistry(root, registry);
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.coverage.adapter, "csv:1");
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
const tool = { name: "Python standard library inspection", version: "unknown" };
const scope = { kind: "whole", context: "Synthetic acceptance", description: "All source units inspected" };
const row = (id: string, presence = "present") => ({ id, domain: id, status: "reviewed", presence, scanned: true,
  capabilities: ["detect", "extract"], note: "Synthetic source inspected", basis: "Full fixture inspected using local standard library", canonicalRanges: [[1, 1]] });
async function fixture(source: string, content: string) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-coverage-"));
  await initializeTestProject(root, { conversation: "English", artifact: "English" });
  await fs.writeFile(path.join(root, source), content);
  await processBasicTextSource(root, source);
  return root;
}
async function request(root: string, source: string, id = "review-1") {
  const record = (await readSourceRegistry(root)).sources[source]!;
  return { submission_id: id, version: await currentSourceVersion(root, source, record), location_map_sha256: record.lastProcessed?.locationMapSha256 ?? null,
    scope, tool, domains: coverageDomains[record.format]!.map(d => row(d)), results: [] as any[] };
}

for (const [format, content, currentVersion] of [["csv", "name,value\na,1", 2], ["rtf", String.raw`{\rtf1\ansi Current text}`, 4]] as const) {
  test(`${format} obsolete extraction cannot renew coverage even without an old coverage record`, async () => {
    const source = `sources/legacy.${format}`, root = await fixture(source, content);
    try {
      const extract = () => exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
      await extract();
      const current = (await readSourceRegistry(root)).sources[source]!;
      for (const processorVersion of [undefined, currentVersion - 1]) {
        for (const keepCoverage of [false, true]) {
          const registry = await readSourceRegistry(root);
          registry.sources[source] = structuredClone(current);
          registry.sources[source]!.lastProcessed.processorVersion = processorVersion;
          if (!keepCoverage) delete registry.sources[source]!.lastProcessed.coverage;
          await saveSourceRegistry(root, registry);
          const before = await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"));
          const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
          assert.match(status.sources[0]!.nextAction!, /Re-extract.*editorlm_extract_source/);
          await assert.rejects(submitSourceCoverage(root, source, await request(root, source)), /Re-extract/);
          assert.deepEqual(await fs.readFile(path.join(root, ".editorlm/state/source-registry.json")), before);
        }
      }
      await extract();
      assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.processorVersion, currentVersion);
      await submitSourceCoverage(root, source, await request(root, source));
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
}
async function completeFixtureSource(root: string, source: string) {
  const record = (await readSourceRegistry(root)).sources[source]!;
  const count = record.lastProcessed.lineCount;
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), { description: "Synthetic evidence", complete: true });
}

test('plain mixed-language DOCX completes through explicit coverage without a render or zero-asset bypass', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-docx-text-only-'));
  const source = 'sources/plain.docx', heading = 'כותרת English 42', body = 'שלום world 123';
  try {
    await initializeTestProject(root);
    await exec('python', ['-B', '-c', `import sys,json
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
v=json.loads(sys.argv[2]);d=Document();d.add_heading(v[0],level=1)
p=d.add_paragraph(v[1]);bidi=OxmlElement('w:bidi');p._p.get_or_add_pPr().append(bidi)
table=d.add_table(rows=1,cols=2);table.cell(0,0).text='MERGED CELL';table.cell(0,0).merge(table.cell(0,1))
d.save(sys.argv[1])`, path.join(root, source), JSON.stringify([heading, body])]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const service = new ManagedToolService(root, async () => { throw new Error('No provider call expected'); });
    const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
    assert.equal(queue.occurrenceCount, 0);
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    const record = (await readSourceRegistry(root)).sources[source]!;
    const text = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), 'utf8');
    assert.ok(text.includes(heading)); assert.ok(text.includes(body));
    assert.equal(text.split('MERGED CELL').length - 1, 1);
    const map = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.locationMapPath), 'utf8'));
    assert.equal(map.docxInventory.scanComplete, true);
    assert.equal(map.docxInventory.visuals.length, 0);
    const q = await request(root, source);
    q.domains = q.domains.map(d => ({ ...d, canonicalRanges: [[1, record.lastProcessed.lineCount]],
      basis: 'Synthetic full producer/XML fixture known: two text paragraphs, one merged cell, no visual objects' }));
    await submitSourceCoverage(root, source, q);
    await completeFixtureSource(root, source);
    const corpus = await loadEmbeddableSources(root, [source]);
    assert.equal(corpus.length, 1); assert.ok(corpus[0].text.includes(body));
    await assert.rejects(fs.access(path.join(root, '.editorlm/tmp/render')), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("binary XLS gaps stay open until independently inspected presentation is published", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-xls-coverage-"));
  const source = "sources/legacy.xls";
  try {
    await initializeTestProject(root, { conversation: "English", artifact: "English" });
    await exec("python", ["-c", `import sys,xlwt,datetime
w=xlwt.Workbook(); s=w.add_sheet('Data')
s.write(0,0,'0012'); s.write(1,0,0.25,xlwt.easyxf(num_format_str='0%'))
s.write(2,0,datetime.datetime(2026,9,17),xlwt.easyxf(num_format_str='YYYY-MM-DD'))
h=w.add_sheet('Hidden'); h.visibility=1; h.write(0,0,'hidden evidence')
w.save(sys.argv[1])`, path.join(root, source)]);
    const original = await fs.readFile(path.join(root, source));
    await processBasicTextSource(root, source);
    await exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.ok(record.lastProcessed.coverage.domains.every((d: any) => d.status === "pending"));
    assert.match(record.lastProcessed.coverage.domains.find((d: any) => d.id === "structure").note, /Legacy XLS.*OOXML/);
    assert.match(JSON.stringify(await readSourceText(root, source, { location: "Hidden!A1" })), /hidden evidence/);
    await assert.rejects(completeFixtureSource(root, source), /Completion requires/);
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    // Read the actual binary workbook and its formatting independently of the extractor.
    const inspected = await exec("python", ["-c", `import sys,json,xlrd
w=xlrd.open_workbook(sys.argv[1],formatting_info=True); s=w.sheet_by_name('Data')
fmt=lambda r:w.format_map[w.xf_list[s.cell_xf_index(r,0)].format_key].format_str
print(json.dumps(dict(value=s.cell_value(1,0),percentFormat=fmt(1),dateFormat=fmt(2),date=xlrd.xldate_as_datetime(s.cell_value(2,0),w.datemode).isoformat(),hidden=w.sheet_by_name('Hidden').visibility)))`, path.join(root, source)]);
    const values = JSON.parse(inspected.stdout);
    assert.deepEqual(values, { value: 0.25, percentFormat: "0%", dateFormat: "YYYY-MM-DD", date: "2026-09-17T00:00:00", hidden: 1 });
    const q = await request(root, source, "xls-inspected");
    q.domains = q.domains.map((d: any) => ({ ...d, basis: "Inspected this generated BIFF fixture and its complete producer definition; only text, numbers, formatting and one hidden sheet; no formulas, links or objects." }));
    q.results = [
      { id: "percentage", domain_id: "presentation", source_location: "Data!A2", location_basis: "BIFF worksheet/cell and XF number format", text: "25%", verification: `Stored value ${values.value} with number format ${values.percentFormat}`, limitations: "Inspected stored value and format; no calculation or general Excel rendering" },
      { id: "date", domain_id: "presentation", source_location: "Data!A3", location_basis: "BIFF worksheet/cell and workbook date mode", text: "2026-09-17", verification: `xlrd date conversion ${values.date}; format ${values.dateFormat}`, limitations: "Date value only; no rendered page" },
    ];
    assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, true);
    await completeFixtureSource(root, source);
    const corpus = await loadEmbeddableSources(root, [source]);
    for (const text of ["0012", "hidden evidence", "25%", "2026-09-17"]) assert.ok(corpus[0]!.text.includes(text));
    assert.match(JSON.stringify(await readSourceText(root, source, { location: "Data!A2" })), /25%/);
    assert.deepEqual(await fs.readFile(path.join(root, source)), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("opaque registration is metadata-only; alternative results publish once and enter embedding inputs", async () => {
  const source = "sources/data.custom", root = await fixture(source, '{"value":42}');
  try {
    let r = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(r.format, "opaque"); assert.equal(r.mimeType, "application/octet-stream");
    assert.equal(r.lastProcessed.canonicalTextSha256, null); assert.equal(r.lastProcessed.coverage, undefined);
    const gap = await request(root, source, "gap");
    gap.domains = gap.domains.map(({ canonicalRanges, ...d }) => ({ ...d, status: "pending", presence: "unknown", scanned: false })) as any;
    assert.equal((await submitSourceCoverage(root, source, gap)).coverageComplete, false);
    assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.canonicalTextSha256, null);
    // An available independent tool actually reads the unsupported fixture.
    const inspected = await exec("python", ["-c", "import json,sys; print(json.load(open(sys.argv[1]))['value'])", path.join(root, source)]);
    const q = await request(root, source);
    q.results = [{ id: "value", domain_id: "content", source_location: "document", location_basis: "JSON document, no physical page mapping",
      text: `Value: ${inspected.stdout.trim()}`, verification: "Read the entire JSON object; one key", limitations: "Document-level location only" }];
    const first = await submitSourceCoverage(root, source, q);
    assert.equal(first.coverageComplete, true);
    const repeated = await submitSourceCoverage(root, source, q); assert.equal(repeated.unchanged, true);
    await assert.rejects(submitSourceCoverage(root, source, { ...q, results: [{ ...q.results[0], text: "different" }] }), /Submission ID/);
    await completeFixtureSource(root, source);
    const corpus = await loadEmbeddableSources(root, [source]);
    assert.match(corpus[0]!.text, /Value: 42/); assert.match(corpus[0]!.text, /Document-level location only/);
    assert.equal((corpus[0]!.text.match(/Value: 42/g) ?? []).length, 1);
    r = (await readSourceRegistry(root)).sources[source]!;
    await fs.appendFile(path.join(root, r.lastProcessed.parsedTextPath), "tampered");
    assert.equal(await sourceComplete(root, source, r), false);
    await assert.rejects(submitSourceCoverage(root, source, q), /changed/);
    await assert.rejects(loadEmbeddableSources(root, [source]), /Source text version changed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("status, estimate and repeated managed-source reads cannot create or renew coverage", async () => {
  const source = "sources/law.txt", root = await fixture(source, "Law text\n");
  try {
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    delete record.lastProcessed.coverage; // Missing evidence must not be recreated by a read.
    applyManagedSourceDescription(record, { packageId: "medical.il-disability", packageVersion: "1.0.0", sourceVersion: "1", sha256: record.sourceSha256! });
    await saveSourceRegistry(root, registry);
    const service = new ManagedToolService(root, async () => {});
    for (let i = 0; i < 2; i++) {
      assert.notEqual((await service.sourceProcessingStatus(source)).sources[0]!.state, "complete");
      assert.ok((await service.estimateEmbeddingTokens([source])).inputTokens > 0);
      assert.equal((await readCorpusProcessingStatus(root)).processedSources, 0);
      assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.coverage, undefined);
    }
    const q = await request(root, source); await submitSourceCoverage(root, source, q);
    await updateSourceNavigation(root, source, q.version, { description: "Managed law", complete: true });
    assert.equal(await sourceComplete(root, source, (await readSourceRegistry(root)).sources[source]!), true);
    assert.ok((await service.estimateEmbeddingTokens([source])).inputTokens > 0);
    const current = await readSourceRegistry(root); current.sources[source]!.lastProcessed.coverage.adapter = "text:999";
    await saveSourceRegistry(root, current);
    for (let i = 0; i < 2; i++) {
      assert.notEqual((await service.sourceProcessingStatus(source)).sources[0]!.state, "complete");
      assert.ok((await service.estimateEmbeddingTokens([source])).inputTokens > 0);
      assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.coverage.adapter, "text:999");
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("unknown, partial, stale, invalid derivative and failed batches never publish ready coverage", async () => {
  const source = "sources/item.custom", root = await fixture(source, "raw");
  try {
    const q = await request(root, source);
    q.results = [{ id: "r", domain_id: "content", source_location: "document", location_basis: "Whole fixture", text: "raw", verification: "Compared bytes", limitations: "No finer location" }];
    const before = JSON.stringify(await readSourceRegistry(root));
    for (const bad of [
      { ...q, domains: [] },
      { ...q, domains: q.domains.map(d => ({ ...d, presence: "unknown", status: "not_material" })) },
      { ...q, version: { ...q.version, sourceSha256: "f".repeat(64) } },
      { ...q, results: [...q.results, { ...q.results[0], id: "r2", domain_id: "missing" }] },
      { ...q, derivative: { path: source, sha256: q.version.sourceSha256 } },
    ]) {
      await assert.rejects(submitSourceCoverage(root, source, bad));
      assert.equal(JSON.stringify(await readSourceRegistry(root)), before);
    }
    await submitSourceCoverage(root, source, { ...q, scope: { ...scope, kind: "partial", description: "Preview only" } });
    assert.equal(sourceCoverageComplete((await readSourceRegistry(root)).sources[source]!), false);
    await assert.rejects(completeFixtureSource(root, source), /Completion requires/);
    const next = await request(root, source, "review-2");
    await Promise.all([submitSourceCoverage(root, source, next), submitSourceCoverage(root, source, next)]);
    assert.equal(sourceCoverageComplete((await readSourceRegistry(root)).sources[source]!), true);
    await fs.writeFile(path.join(root, source), "changed");
    await assert.rejects(submitSourceCoverage(root, source, next), /changed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("TypeScript and Python enforce the same versioned coverage contract", async () => {
  const base: any = { schemaVersion: 1, adapter: "text:1", sourceSha256: "a".repeat(64), canonicalTextSha256: "b".repeat(64), locationMapSha256: null, scope, tool, domains: [row("text")] };
  const { locationMapSha256: omitted, ...missingMap } = base;
  const cases = [base, missingMap, { ...base, schemaVersion: true }, { ...base, invalidated: true }, { ...base, domains: [] }, { ...base, adapter: "text:2" }, { ...base, scope: { ...scope, kind: "partial" } },
    ...["pending", "unresolved", "reviewed", "not_material"].flatMap(status => [true, false].map(scanned => ({ ...base, domains: [{ ...row("text"), status, scanned, presence: "unknown" }] })))];
  const result = await exec("python", ["-c", "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from source_coverage import valid_coverage;print(json.dumps([valid_coverage(c,'text') for c in json.loads(sys.argv[1])]))", JSON.stringify(cases)]);
  assert.deepEqual(JSON.parse(result.stdout), cases.map(c => validCoverage(c, "text")));
});

test("a failed snapshot write or source change during publication leaves the previous registry intact", async t => {
  const source = "sources/atomic.custom", root = await fixture(source, "original");
  try {
    const q = await request(root, source);
    q.results = [{ id: "r", domain_id: "content", source_location: "document", location_basis: "Fixture bytes", text: "original",
      verification: "Compared entire fixture", limitations: "Document location only" }];
    const before = JSON.stringify(await readSourceRegistry(root));
    const nodeFs = require("node:fs/promises"), originalWrite = nodeFs.writeFile;
    const blocked = t.mock.method(nodeFs, "writeFile", async (...args: any[]) => {
      if (String(args[0]).includes("location-map.")) throw new Error("synthetic disk failure");
      return originalWrite(...args);
    });
    await assert.rejects(submitSourceCoverage(root, source, q), /synthetic disk failure/);
    assert.equal(JSON.stringify(await readSourceRegistry(root)), before);
    blocked.mock.restore();
    const changed = t.mock.method(nodeFs, "writeFile", async (...args: any[]) => {
      await originalWrite(...args);
      if (String(args[0]).includes("location-map.")) await originalWrite(path.join(root, source), "changed");
    });
    await assert.rejects(submitSourceCoverage(root, source, q), /Input changed/);
    assert.equal(JSON.stringify(await readSourceRegistry(root)), before);
    changed.mock.restore();
    await fs.writeFile(path.join(root, source), "original");
    assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Excel chart XML data can be published but cannot bypass a pending visual occurrence", async () => {
  const source = "sources/book.xlsx", root = await fixture(source, "placeholder");
  try {
    await exec("python", ["-c", "import sys;from openpyxl import Workbook;from openpyxl.chart import BarChart,Reference;w=Workbook();s=w.active;s.append(['Count']);s.append([7]);c=BarChart();c.add_data(Reference(s,min_col=1,min_row=1,max_row=2),titles_from_data=True);s.add_chart(c,'C1');w.save(sys.argv[1])", path.join(root, source)]);
    await processBasicTextSource(root, source);
    await exec("python", [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    const r = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(sourceCoverageComplete(r), false);
    assert.equal(r.lastProcessed.coverage.domains.find((d: any) => d.id === "objects").presence, "present");
    const alternative = await exec("python", ["-c", "import sys,zipfile,xml.etree.ElementTree as E;z=zipfile.ZipFile(sys.argv[1]);t=E.fromstring(z.read('xl/charts/chart1.xml'));print('|'.join(e.text for e in t.iter() if e.tag.endswith('}f'))) ", path.join(root, source)]);
    assert.match(alternative.stdout, /Sheet.*A\$2/);
    const q = await request(root, source);
    q.domains = r.lastProcessed.coverage.domains.map((d: any) => ({ ...d, status: "reviewed", scanned: true,
      presence: d.presence === "unknown" ? "present" : d.presence, basis: "Inspected all fixture XML parts, cells and chart relationships; no meaningful styles or filters", canonicalRanges: [[1, r.lastProcessed.lineCount]] }));
    q.results = [{ id: "chart", domain_id: "objects", source_location: "Sheet!C1", location_basis: "OOXML drawing relationship to chart1.xml",
      text: `Single bar chart uses ${alternative.stdout.trim()}; source cell A2 is 7.`, verification: "Checked all chart series against extracted cells and OOXML relationships", limitations: "No rendering; simple fixture has no color or layout-dependent claim" }];
    await submitSourceCoverage(root, source, q);
    await assert.rejects(completeFixtureSource(root, source), /Completion requires/);
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    const updated = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(updated.lastProcessed.visualCoverage.pendingCount, 1);
    assert.equal(updated.lastProcessed.xlsxInventoryBinding.version, 1);
    assert.match(await fs.readFile(path.join(root, updated.lastProcessed.parsedTextPath), 'utf8'), /Single bar chart/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const format of ['docx', 'rtf']) {
  test(`${format} omitted text remains a coverage gap after every other domain is closed`, async t => {
    // This synthetic derivative tests coverage publication, not Writer environment identity.
    if (format === 'docx') t.mock.method(require('../src/shared/writerEnvironment.js'), 'createWriterEnvironmentValidator', () => async () => true);
    const source = `sources/omitted.${format}`;
    const root = await fixture(source, format === 'html'
      ? '<html><head><title>T</title></head><body><p>PARA_TEXT</p><div>DIV_ONLY_FINDING</div><section>SECTION_ONLY_FINDING</section><span>SPAN_ONLY_FINDING</span><img alt="IMAGE_ALT_FINDING"></body></html>'
      : String.raw`{\rtf1\ansi PARA_TEXT{\footnote FOOTNOTE_FINDING}{\*\unknowntext UNKNOWN_FINDING}}`);
    try {
      if (format === 'docx') {
        await exec('python', ['-c', `import sys
from docx import Document
from docx.oxml import parse_xml
d = Document()
p = d.add_paragraph('PARA_TEXT')
d.sections[0].header.paragraphs[0].text = 'HEADER_FINDING'
d.sections[0].footer.paragraphs[0].text = 'FOOTER_FINDING'
p._p.append(parse_xml('<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:instrText>UNKNOWN_FINDING</w:instrText></w:r>'))
p._p.append(parse_xml('<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml"><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>TEXTBOX_FINDING</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>'))
d.save(sys.argv[1])`, path.join(root, source)]);
        await processBasicTextSource(root, source);
      }
      await processBasicTextSource(root, source);
      await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
      const r = (await readSourceRegistry(root)).sources[source]!;
      const extracted = await fs.readFile(path.join(root, r.lastProcessed.parsedTextPath), 'utf8');
      assert.match(extracted, /PARA_TEXT/);
      const missing = format === 'html' ? ['DIV_ONLY_FINDING', 'SECTION_ONLY_FINDING', 'SPAN_ONLY_FINDING', 'IMAGE_ALT_FINDING']
        : ['UNKNOWN_FINDING'];
      if (format === 'docx') {
        assert.match(extracted, /TEXTBOX_FINDING/);
        assert.match(extracted, /HEADER_FINDING/);
        assert.match(extracted, /FOOTER_FINDING/);
        assert.equal(validCoverage({ ...r.lastProcessed.coverage, adapter: 'docx:2' }, format), false);
        const map = JSON.parse(await fs.readFile(path.join(root, r.lastProcessed.locationMapPath), 'utf8'));
        assert.equal(map.docxInventory.scanComplete, true);
        assert.equal(map.docxInventory.visuals.length, 1);
        const objects = r.lastProcessed.coverage.domains.find((d: any) => d.id === "objects");
        assert.equal(objects.inventoryLocation, "docxInventory.visuals");
        assert.equal(objects.occurrenceCount, map.docxInventory.visuals.length);
        assert.deepEqual(objects.capabilities, ["detect"]);
        for (const id of ["text", "structure"]) {
          assert.equal(r.lastProcessed.coverage.domains.find((d: any) => d.id === id).inventoryLocation, "docxInventory");
        }
        assert.ok(map.docxInventory.gaps.some((g: any) => g.reason === 'unsupported_semantic_component:instrText'));
        assert.equal(r.lastProcessed.processorVersion, 4);
      }
      for (const text of missing) assert.ok(!extracted.includes(text), `Fixture must exercise omitted text: ${text}`);
      const coverage = r.lastProcessed.coverage;
      const textDomain = coverage.domains.find((d: any) => d.id === 'text');
      assert.equal(textDomain.status, 'pending');
      assert.equal(textDomain.scanned, false);
      assert.equal(textDomain.presence, 'unknown');
      assert.equal(textDomain.basis, undefined);
      assert.match(textDomain.note, /publish missing text/);
      assert.equal(coverage.adapter, `${format}:${format === "docx" ? 7 : 4}`);
      if (format === "rtf") assert.match(extracted, /FOOTNOTE_FINDING/);
      assert.equal(validCoverage(coverage, format), true);
      const legacy = { ...coverage, adapter: `${format}:1` };
      assert.equal(validCoverage(legacy, format), false);
      const parity = await exec('python', ['-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from source_coverage import valid_coverage;print(json.dumps([valid_coverage(c,sys.argv[2]) for c in json.loads(sys.argv[1])]))", JSON.stringify([coverage, legacy]), format]);
      assert.deepEqual(JSON.parse(parity.stdout), [true, false]);
      const q = await request(root, source);
      q.domains = coverage.domains.map((d: any) => d.id === 'text' ? d : row(d.id));
      assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, false);
      await assert.rejects(completeFixtureSource(root, source), /Completion requires/);
      assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
      if (format === 'docx') {
        const service = new ManagedToolService(root, async () => {});
        const queue = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual' });
        assert.equal(queue.items.length, 1);
        assert.equal(queue.items[0].unitKind, 'docx-element');
        assert.match(queue.items[0].sourceLocation, /paragraph\[1\]\/visual\[1\]/);
        const visualRequest = { version: queue.version, location_map_sha256: queue.locationMapSha256,
          element_id: queue.items[0].elementId, status: 'reviewed', note: 'Fixture text visible',
          reviewed_text: 'TEXTBOX_FINDING', text_origin: 'visual_transcription' };
        await assert.rejects(submitVisualReview(root, source, visualRequest), /verified derivative mapping/);
        await submitVisualReview(root, source, { version: queue.version, location_map_sha256: queue.locationMapSha256,
          element_id: queue.items[0].elementId, status: 'unresolved', note: 'Mapping requires verification' });
        const unresolved = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'visual' });
        assert.equal(unresolved.items.length, 1);
        assert.equal((await service.getSourceReviewQueue(source, 'pending', { item_type: 'visual' })).items.length, 0);
        const derivativeDir = `.editorlm/tmp/render/${unresolved.version.sourceSha256.slice(0, 12)}/${'e'.repeat(64)}`;
        await fs.mkdir(path.join(root, derivativeDir), { recursive: true });
        const derivativePath = `${derivativeDir}/document.pdf`;
        await exec('python', ['-c', 'from pypdf import PdfWriter;import sys;w=PdfWriter();w.add_blank_page(612,792);w.write(sys.argv[1])', path.join(root, derivativePath)]);
        const { createHash: digest } = await import('node:crypto');
        const pdfHash = digest('sha256').update(await fs.readFile(path.join(root, derivativePath))).digest('hex');
        await fs.writeFile(path.join(root, derivativeDir, 'office.json'), JSON.stringify({
          identity: { kind: 'writer-pdf', sourceSha256: unresolved.version.sourceSha256 },
          sourceSha256: unresolved.version.sourceSha256, derivativeId: 'f'.repeat(64), pdfSha256: pdfHash, pages: [{page: 1}] }));
        const mapping = { derivative_path: derivativePath, derivative_id: 'f'.repeat(64), derivative_sha256: pdfHash,
          page_start: 1, page_end: 1, basis: 'Synthetic submission contract fixture; no real visual verification is asserted by this test' };
        const resolvedRequest = { ...visualRequest, version: unresolved.version, location_map_sha256: unresolved.locationMapSha256, mapping };
        const registryPath = path.join(root, '.editorlm/state/source-registry.json');
        const unchanged = await fs.readFile(registryPath);
        await assert.rejects(submitVisualReview(root, source, { ...resolvedRequest, mapping: { ...mapping, page_end: 2 } }), /page range/);
        await assert.rejects(submitVisualReview(root, source, { version: unresolved.version, location_map_sha256: unresolved.locationMapSha256,
          items: [{ element_id: unresolved.items[0].elementId, status: 'not_material', note: 'fixture', mapping },
                  { element_id: 'unknown', status: 'unresolved', note: 'fixture' }] }), /does not belong/);
        assert.deepEqual(await fs.readFile(registryPath), unchanged);
        const finished = await submitVisualReview(root, source, resolvedRequest);
        assert.equal(finished.resolvedCount, 1);
        const history = await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' });
        assert.equal(history.items.length, 1);
        const saved = history.items[0].review.mapping;
        assert.match(saved.derivativePath, /^\.editorlm\/processed\//);
        assert.deepEqual(await fs.readFile(path.join(root, saved.derivativePath)), await fs.readFile(path.join(root, derivativePath)));
        // Disposable-cache eviction does not destroy the reviewed snapshot.
        await fs.rm(path.join(root, derivativeDir), { recursive: true });
        assert.equal((await service.getSourceReviewQueue(source, 'all', { item_type: 'visual', view: 'history' })).items.length, 1);
        const snapshot = await fs.readFile(path.join(root, saved.derivativePath));
        await fs.writeFile(path.join(root, saved.derivativePath), 'changed');
        const unavailable = await service.getSourceReviewQueue(source, 'unresolved', { item_type: 'visual' });
        assert.equal(unavailable.items.length, 1);
        assert.equal(unavailable.items[0].evidenceUnavailable, true);
        await fs.writeFile(path.join(root, saved.derivativePath), snapshot);

        const registry = await readSourceRegistry(root);
        const processed = registry.sources[source]!.lastProcessed;
        const mapPath = path.join(root, processed.locationMapPath);
        const map = JSON.parse(await fs.readFile(mapPath, 'utf8'));
        delete map.docxInventory;
        const bytes = JSON.stringify(map);
        const { createHash } = await import('node:crypto');
        processed.locationMapSha256 = createHash('sha256').update(bytes).digest('hex');
        await fs.writeFile(mapPath, bytes);
        await saveSourceRegistry(root, registry);
        const before = await fs.readFile(path.join(root, '.editorlm/state/source-registry.json'));
        const missingInventory = await request(root, source);
        missingInventory.submission_id = 'missing-docx-inventory';
        await assert.rejects(submitSourceCoverage(root, source, missingInventory), /current valid DOCX inventory is required/);
        assert.deepEqual(await fs.readFile(path.join(root, '.editorlm/state/source-registry.json')), before);
      }
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
}

test('HTML independent node preservation and fixed normalization expectations', async () => {
  await exec('python', ['test/html_source_test.py']);
});

test('HTML static text is retained while every object remains an independent completion gate', async () => {
  const source = 'sources/static.html';
  const root = await fixture(source, '<html><body><div>BEFORE<p>PARA</p>AFTER</div><section>SECTION</section><span>SPAN</span><img src="local.png" alt="ALT"><svg><title>SVG</title><rect/></svg></body></html>');
  try {
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    let record = (await readSourceRegistry(root)).sources[source]!;
    const output = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), 'utf8');
    for (const value of ['BEFORE', 'PARA', 'AFTER', 'SECTION', 'SPAN', 'ALT', 'SVG']) assert.ok(output.includes(value));
    const c = record.lastProcessed.coverage;
    assert.equal(c.adapter, 'html:4');
    assert.equal(c.domains.find((d: any) => d.id === 'text').status, 'reviewed');
    const objects = c.domains.filter((d: any) => d.domain === 'objects' && d.id !== 'objects');
    assert.equal(objects.length, 2);
    assert.ok(objects.every((d: any) => d.status === 'pending'));
    const cases = [c, { ...c, adapter: 'html:1' }, { ...c, adapter: 'html:2' }, { ...c, adapter: 'html:3' },
      { ...c, domains: c.domains.filter((d: any) => d.domain !== 'objects') }];
    const parity = await exec('python', ['-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from source_coverage import valid_coverage;print(json.dumps([valid_coverage(c,'html') for c in json.loads(sys.argv[1])]))", JSON.stringify(cases)]);
    assert.deepEqual(cases.map(value => validCoverage(value, 'html')), [true, false, false, false, false]);
    assert.deepEqual(JSON.parse(parity.stdout), [true, false, false, false, false]);
    let q: any = await request(root, source, 'html-presentation');
    q.domains = c.domains.map((d: any) => d.domain === 'objects' || d.id === 'text' ? d
      : { ...d, status: 'not_material', presence: 'present', scanned: true, basis: 'Synthetic fixture inspected: no styles; local reference does not add text. Object interpretation is still pending.' });
    assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, false);
    await assert.rejects(completeFixtureSource(root, source), /Completion requires/);
    assert.ok((await loadEmbeddableSources(root, [source]))[0]!.text.trim());
    q = await request(root, source, 'html-omit-object');
    record = (await readSourceRegistry(root)).sources[source]!;
    q.domains = record.lastProcessed.coverage.domains.filter((d: any) => d.id !== objects[1].id);
    await assert.rejects(submitSourceCoverage(root, source, q), /Keep every existing coverage item/);
    q = await request(root, source, 'html-first-object');
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVxoAAAAASUVORK5CYII=', 'base64');
    await fs.writeFile(path.join(root, 'sources/local.png'), image);
    await fs.writeFile(path.join(root, '.editorlm/tmp/html-image-review.png'), image);
    const { createHash } = await import('node:crypto');
    q.derivative = { path: '.editorlm/tmp/html-image-review.png', sha256: createHash('sha256').update(image).digest('hex') };
    q.domains = record.lastProcessed.coverage.domains.map((d: any) => d.id === objects[0].id || d.id === 'objects'
      ? { ...d, status: 'reviewed', presence: 'present', scanned: true, basis: 'Checked synthetic object inventory and first occurrence', canonicalRanges: [[1, record.lastProcessed.lineCount]] } : d);
    q.results = [{ id: 'first', domain_id: objects[0].id, source_location: objects[0].sourceLocation,
      location_basis: 'Exact fixture DOM occurrence', text: 'Synthetic first object inspection result.',
      verification: 'Test publication for first occurrence only', limitations: 'Synthetic pipeline acceptance, not image fidelity verification' }];
    assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, false);
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.lastProcessed.coverage.domains.find((d: any) => d.id === objects[1].id).status, 'pending');
    q = await request(root, source, 'html-second-object');
    q.domains = record.lastProcessed.coverage.domains.map((d: any) => d.id === objects[1].id
      ? { ...d, status: 'reviewed', basis: 'Inspected SVG title and rect in fixture' } : d);
    await assert.rejects(submitSourceCoverage(root, source, q), /published result text or checked canonical ranges/);
    q.results = [{ id: 'second', domain_id: objects[1].id, source_location: objects[1].sourceLocation,
      location_basis: 'Exact inline SVG DOM occurrence', text: 'Inline SVG contains a rect and the title SVG.',
      verification: 'Compared the SVG element in the synthetic original', limitations: 'No rendered appearance claim' }];
    assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, true);
    await completeFixtureSource(root, source);
    assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Inline SVG contains a rect/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('HTML absence requires a completed scan; legacy or failed inventories cannot approve text or objects', async () => {
  const result = await exec('python', ['-c', `import json,sys
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from source_coverage import extraction_coverage
r={'format':'html','sourceSha256':'a'*64,'lastProcessed':{'canonicalTextSha256':'b'*64,'locationMapSha256':'c'*64}}
print(json.dumps([extraction_coverage(Path('unused.html'),r,m) for m in [{},{'htmlInventory':{'version':4,'scanComplete':False}}, {'htmlInventory':{'version':4,'scanComplete':True,'textComplete':True,'nodes':[],'objects':[],'summaries':{}}}]]))`]);
  const [missing, failed, empty] = JSON.parse(result.stdout);
  for (const value of [missing, failed]) {
    assert.equal(value.domains.find((d: any) => d.id === 'objects').presence, 'unknown');
    assert.equal(value.domains.find((d: any) => d.id === 'text').status, 'pending');
  }
  assert.equal(empty.domains.find((d: any) => d.id === 'objects').presence, 'absent');
});


test('Word-style HTML stays bounded and can complete through explicit review', async () => {
  const source = 'sources/word.html';
  const root = await fixture(source, '<html><body>' + Array.from({ length: 600 }, (_, i) => `<p style="font-weight:bold"><span style="color:black">Paragraph ${i}</span></p>`).join('') + '</body></html>');
  try {
    await processBasicTextSource(root, source);
    await exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    const r = (await readSourceRegistry(root)).sources[source]!;
    const c = r.lastProcessed.coverage;
    assert.equal(validCoverage(c, 'html'), true);
    assert.equal(c.domains.length, 4);
    assert.equal(c.domains.find((d: any) => d.id === 'presentation').occurrenceCount, 1200);
    assert.equal(c.domains.find((d: any) => d.id === 'objects').presence, 'unknown');
    assert.ok(Buffer.byteLength(JSON.stringify(c)) < 8_000);
    const q = await request(root, source);
    q.domains = c.domains.map((d: any) => ({ ...d, status: 'reviewed', scanned: true,
      presence: ['objects', 'external-content'].includes(d.id) ? 'absent' : 'present',
      basis: 'Inspected the generated fixture: only bold black paragraphs, no generated CSS content, resource dependencies or objects; all 600 paragraph strings retained.',
      canonicalRanges: [[1, r.lastProcessed.lineCount]] }));
    assert.equal((await submitSourceCoverage(root, source, q)).coverageComplete, true);
    await completeFixtureSource(root, source);
    assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Paragraph 599/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test('obsolete oversized HTML coverage directs re-extraction without returning every old row', async () => {
  const source = 'sources/old.html', root = await fixture(source, '<p>Retained original</p>');
  try {
    const extract = () => exec('python', [path.join(root, '.editorlm/tools/extract-source.py'), '--project-root', root, '--source', source]);
    await extract();
    const registry = await readSourceRegistry(root), record = registry.sources[source]!;
    record.lastProcessed.coverage.adapter = 'html:3';
    record.lastProcessed.coverage.domains.push(...Array.from({ length: 1200 }, (_, i) => ({ ...row('old-' + i), domain: 'presentation' })));
    await saveSourceRegistry(root, registry);
    const status = await new ManagedToolService(root, async () => {}).sourceProcessingStatus(source);
    assert.match(status.sources[0]!.nextAction!, /Re-extract.*editorlm_extract_source/);
    assert.ok(Buffer.byteLength(JSON.stringify(status)) < 16_000);
    const q = await request(root, source);
    await assert.rejects(submitSourceCoverage(root, source, q), /Re-extract HTML/);
    await extract();
    const current = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(current.lastProcessed.coverage.adapter, 'html:4');
    assert.equal(current.lastProcessed.coverage.domains.length, 4);
    assert.equal(validCoverage(current.lastProcessed.coverage, 'html'), true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("coverage publication waits for the active canonical owner before changing artifacts", async () => {
  const { acquireRegisteredSourceOperation, finishRegisteredSourceOperation } = await import("../src/sources/sourceOperationRegistry.js");
  const { sourceRevision } = await import("../src/shared/sourceState.js");
  const source = "sources/owned.txt", root = await fixture(source, "Current literal text.");
  try {
    const submission = await request(root, source);
    for (const domain of ["extraction", "completion"] as const) {
      const record = (await readSourceRegistry(root)).sources[source]!;
      const operation = (await acquireRegisteredSourceOperation(root, source, sourceRevision(record as any), domain,
        { ownerId: "held-for-publication-test", ownerPid: process.pid }))!;
      const before = await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8");
      await assert.rejects(submitSourceCoverage(root, source, submission), /canonical writer is active/);
      assert.equal(await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8"), before);
      await finishRegisteredSourceOperation(root, domain, operation);
    }
    assert.equal((await submitSourceCoverage(root, source, submission)).coverageComplete, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
