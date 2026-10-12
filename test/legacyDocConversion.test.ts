import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { initializeTestProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { enqueueAutomaticSourceExtraction } from "../src/sources/automaticSourceExtraction.js";
import { ManagedToolService, disposeSourceProcessingQueues, sourceProcessingDiagnostic } from "../src/tools/managedToolService.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import { isSupportedSourcePath, getSourceFormat } from "../src/shared/sourceFormats.js";

const run = promisify(execFile);
const runtime = process.env.EDITORLM_TEST_PYTHON ?? (process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe")
  : path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME ?? "", ".local/share"), "EditorLM/runtime/python-3.12.10/bin/python3"));

test("DOC is queued for conversion, preserving ordinary DOCX extraction and reserved sources", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-doc-queue-"));
  try {
    await initializeTestProject(root);
    for (const source of ["sources/legacy.DOC", "sources/current.docx", "sources/unknown.bin", "sources/starter/template.doc", "sources/~$busy.doc"]) {
      await fs.mkdir(path.dirname(path.join(root, source)), { recursive: true });
      await fs.writeFile(path.join(root, source), "synthetic registration fixture");
    }
    await processExistingBasicTextSources(root);
    assert.equal(isSupportedSourcePath("sources/legacy.DOC"), true);
    assert.equal(getSourceFormat("sources/legacy.DOC"), "opaque");
    assert.equal(await enqueueAutomaticSourceExtraction(root), 2);
    const registry = await readSourceRegistry(root);
    assert.equal(registry.sources["sources/legacy.DOC"]!.extractionRequest.processor, "convert_doc");
    assert.equal(registry.sources["sources/current.docx"]!.extractionRequest.processor, "extract");
    assert.equal(registry.sources["sources/unknown.bin"]!.extractionRequest, undefined);
    assert.equal(registry.sources["sources/starter/template.doc"], undefined);
    assert.equal(registry.sources["sources/~$busy.doc"], undefined);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
    const service = new ManagedToolService(root, async () => {});
    (service as any).processingQueue = () => ({ submit: async (_source: string, input: any) => input });
    assert.equal((await service.extractSource("sources/legacy.DOC") as any).processor, "convert_doc");
    assert.equal(sourceProcessingDiagnostic("doc_conversion_conflict: untrusted path")?.code, "doc_conversion_conflict");
    assert.ok(!sourceProcessingDiagnostic("doc_conversion_conflict: untrusted path")!.message.includes("untrusted"));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("DOC conversion protects originals, conflicts, fencing and interrupted publication", async t => {
  if (!await fs.access(runtime).then(() => true, () => false)) { t.skip("Installed Python runtime required"); return; }
  await run(runtime, ["-B", "test/legacy_doc_conversion_test.py"], { timeout: 60_000 });
});

test("real LibreOffice DOC conversion flows through registration and automatic DOCX extraction without watcher events", async t => {
  if (!await fs.access(runtime).then(() => true, () => false)) { t.skip("Installed Python runtime required"); return; }
  const probe = await run(runtime, ["-B", "-c", "import sys;sys.path.insert(0,'resources/project-shell/tools');from office_renderer import find_soffice;print(find_soffice() or '')"]);
  if (!probe.stdout.trim()) { t.skip("Existing LibreOffice runtime required"); return; }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-doc-live-"));
  const source = "sources/טבלת בדיקה.doc", converted = "sources/טבלת בדיקה.docx";
  try {
    await initializeTestProject(root);
    if (process.env.EDITORLM_DOC_TEST_FIXTURE) {
      await fs.copyFile(process.env.EDITORLM_DOC_TEST_FIXTURE, path.join(root, source));
    } else {
      await run(runtime, ["-B", "-c", [
        "import sys;from pathlib import Path;sys.path.insert(0,'resources/project-shell/tools')",
        "from docx import Document;from office_renderer import find_soffice,run_office",
        "root=Path(sys.argv[1]); d=Document();d.add_paragraph('Synthetic DOC conversion fixture')",
        "t=d.add_table(rows=3,cols=3);t.cell(0,0).text='Header';t.cell(0,0).merge(t.cell(0,2));t.cell(1,0).text='17.5%';t.cell(1,0).merge(t.cell(2,0));t.cell(2,2).text='-125.75'",
        "p=root/'.editorlm/tmp';p.mkdir(parents=True,exist_ok=True);d.save(p/'input.docx')",
        "def fail(code): raise RuntimeError(code)",
        "run_office(find_soffice(),['-env:UserInstallation='+(p/'profile').as_uri(),'--headless','--convert-to','doc:MS Word 97','--outdir',str(p),str(p/'input.docx')],60,fail)",
        "(p/'input.doc').rename(root/sys.argv[2])",
      ].join("\n"), root, source], { timeout: 90_000 });
    }
    const original = await fs.readFile(path.join(root, source));
    await processExistingBasicTextSources(root);
    const originalId = (await readSourceRegistry(root)).sources[source]!.sourceId;
    const service = new ManagedToolService(root, async () => { throw Error("No viewer required for ingestion"); });
    await service.resumeSourceProcessing();
    const deadline = Date.now() + 90_000;
    let record;
    for (;;) {
      const registry = await readSourceRegistry(root);
      const old = registry.sources[source];
      if (old?.versions[old.currentVersion].domains.extraction.status === "failed") assert.fail(old.lastAttempt?.error);
      record = registry.sources[converted];
      if (record && !record.extractionRequest && !record.activeOperations?.extraction && record.lastProcessed?.canonicalTextSha256) break;
      assert.ok(Date.now() < deadline, "Conversion did not publish and extract DOCX");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.notEqual(record.sourceId, originalId);
    assert.equal(await fs.access(path.join(root, source)).then(() => true, () => false), false);
    const archiveRoot = path.join(root, ".editorlm/excluded/doc-originals");
    const folders = await fs.readdir(archiveRoot);
    assert.equal(folders.length, 1);
    assert.deepEqual(await fs.readFile(path.join(archiveRoot, folders[0]!, "original.doc")), original);
    const receipt = JSON.parse(await fs.readFile(path.join(archiveRoot, folders[0]!, "conversion.json"), "utf8"));
    assert.equal(receipt.source, source); assert.equal(receipt.output, converted);
    const readiness = await inspectCanonicalTextReadiness(root, converted);
    assert.equal(readiness.usableText, true);
    assert.match(readiness.text!, /-125\.75/);
    assert.equal((await readSourceRegistry(root)).sources[source], undefined);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
  } finally {
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
});
