import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { removeSourceProcessingFixture, waitForSourceProcessing } from "./sourceProcessingFixtures.js";

const runtime = process.platform === "win32" ? path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe") : "";

test("an unreadable Office package waits for changed bytes, while a temporary access error retries", async () => {
  const { enqueueAutomaticSourceExtraction } = await import("../src/sources/automaticSourceExtraction.js");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-office-reopen-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, ".editorlm"));
    await writeProjectSettings(root, {conversation:"English", artifact:"English", layoutVersion:2});
    const broken = ["sources/קובץ.docx", "sources/ledger.XLSX", "sources/slides.pptx"];
    const locked = "sources/locked.docx";
    for (const source of [...broken,locked]) await fs.writeFile(path.join(root, source), "old-data");
    await processExistingBasicTextSources(root);
    const initial = await readSourceRegistry(root);
    for (const name of [...broken,locked]) {
      const record = initial.sources[name]!;
      record.lastAttempt = {at:new Date().toISOString(), outcome:"failed",
        error:name === locked ? "File temporarily inaccessible" : "File is not a zip file"};
    }
    await saveSourceRegistry(root, initial);
    for (const name of broken) await fs.utimes(path.join(root,name), 1700000000, 1700000000);
    await processExistingBasicTextSources(root);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 1, "only the temporary error can recover without new bytes");
    const checked = await readSourceRegistry(root);
    assert.equal(checked.sources[locked]!.extractionRequest.processor, "extract");
    for (const name of broken) {
      const record = checked.sources[name]!;
      assert.equal(record.lastAttempt.outcome, "failed");
      assert.equal(record.extractionRequest, undefined);
      assert.equal(record.versions[record.currentVersion].domains.extraction.status, "failed");
      await fs.writeFile(path.join(root, name), "new-data");
      await fs.utimes(path.join(root,name), 1700000000, 1700000000);
    }
    await processExistingBasicTextSources(root);
    assert.equal(await enqueueAutomaticSourceExtraction(root), broken.length);
    const updated = await readSourceRegistry(root);
    for (const name of broken) {
      assert.notEqual(updated.sources[name]!.sourceSha256, checked.sources[name]!.sourceSha256);
      assert.equal(updated.sources[name]!.extractionRequest.processor,"extract");
    }
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});

// The launcher and its inventory subprocess both need sibling imports. A long
// source filename alone leaves the installed Python tool path short.
async function pdfProject(prefix: string, deep: boolean, t: import("node:test").TestContext): Promise<string> {
  const parent = await fs.mkdtemp(path.join(tmpdir(), prefix));
  if (!deep) return parent;
  t.after(() => fs.rm(parent, { recursive: true, force: true, maxRetries: 5 }));
  let root = parent;
  while (root.length < 275) root = path.join(root, "לימודים ; English #1 (מקורות)");
  await fs.mkdir(root, { recursive: true });
  assert.ok(path.join(root, ".editorlm/tools/pdf_inventory.py").length > 260);
  return root;
}

for (const deep of [false, true]) test("PDF tool, source queue and manual restart keep the desktop Python runtime unchanged" +
  (deep ? " in a deep Hebrew project" : ""), async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required."); return;
  }
  const { initializeTestProject } = await import("./projectFixture.js");
  const { prepareSourceRestart } = await import("../src/sources/sourceReprocessing.js");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = await pdfProject("editorlm-pdf-runtime-", deep, t);
  const source = "sources/targeted.pdf";
  const queued = deep ? "sources/בדיקה מסכמת #1 (עותק).pdf" : "sources/queued.pdf";
  const cache = path.join(root, "test-bytecode");
  const previous = { PYTHONDONTWRITEBYTECODE: process.env.PYTHONDONTWRITEBYTECODE, PYTHONPYCACHEPREFIX: process.env.PYTHONPYCACHEPREFIX };
  try {
    await initializeTestProject(root);
    await promisify(execFile)(runtime, ["-B", "-c", "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'BT /F1 12 Tf 40 100 Td (A selectable text layer in a signed desktop installation.) Tj ET')", path.join(root, "sources")]);
    await fs.copyFile(path.join(root,source),path.join(root,queued));
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => assert.fail("No viewer expected"));
    // Without the product's protection Python would populate the empty cache
    // even on a machine where the system library already has compiled files.
    await fs.mkdir(cache);
    delete process.env.PYTHONDONTWRITEBYTECODE;
    process.env.PYTHONPYCACHEPREFIX = cache;
    await (service as any).run("extract-source.py", ["--source", source]);
    assert.deepEqual(await fs.readdir(cache), []);
    await service.extractSource(queued);
    const done = await waitForSourceProcessing(root, queued);
    assert.equal(done.lastProcessed.kind, "pdf-extracted");
    assert.deepEqual(await fs.readdir(cache), []);
    const restart = await prepareSourceRestart(root, queued);
    await service.restartSource(queued, restart.fingerprint);
    const current = await waitForSourceProcessing(root, queued);
    assert.equal(current.versions[current.currentVersion].domains.extraction.status, "finished");
    assert.notEqual(current.lastProcessed.parsedTextPath, done.lastProcessed.parsedTextPath);
    assert.deepEqual(await fs.readdir(cache), []);
  } finally {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await removeSourceProcessingFixture(root);
  }
});

test("synchronous publication returns while inventory continues in the existing queue", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) { t.skip("Installed managed Python runtime is required."); return; }
  const { initializeTestProject } = await import("./projectFixture.js");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-tool-pdf-inventory-"));
  const source = "sources/targeted.pdf";
  const release = path.join(root, ".editorlm/tmp/inventory-release");
  let publication: Promise<any> | undefined;
  try {
    await initializeTestProject(root);
    await fs.mkdir(path.dirname(release), { recursive: true });
    await promisify(execFile)(runtime, ["-B", "-c", "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'BT /F1 12 Tf 40 100 Td (Readable native evidence retained during inventory continuation.) Tj ET')", path.join(root, "sources")]);
    const scanner = path.join(root, ".editorlm/tools/pdf_source.py");
    await fs.writeFile(scanner, (await fs.readFile(scanner, "utf8")).replace("MAX_OPERATIONS = 200000", "MAX_OPERATIONS = 2"));
    const continuation = path.join(root, ".editorlm/tools/pdf-inventory-job.py");
    await fs.writeFile(continuation, (await fs.readFile(continuation, "utf8")).replace("    # Heavy parsing is over.",
      '    (root / ".editorlm/tmp/inventory-ready").write_text("ready")\n    import time\n    while not (root / ".editorlm/tmp/inventory-release").exists(): time.sleep(.05)\n    # Heavy parsing is over.'));
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => undefined);
    publication = (service as any).run("extract-source.py", ["--source", source]);
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Tool waited for inventory continuation")), 10_000); });
    try { await Promise.race([publication, timeout]); } finally { clearTimeout(timer!); }
    const deadline = Date.now() + 10_000;
    while (!await fs.access(path.join(root, ".editorlm/tmp/inventory-ready")).then(() => true, () => false)) {
      assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 25));
    }
    const partial = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(partial.extractionRequest.processor, "pdf_inventory");
    assert.ok(partial.activeOperations?.extraction);
    assert.equal(partial.versions[partial.currentVersion].domains.extraction.status, "finished");
    await fs.writeFile(release, "continue");
    const complete = await waitForSourceProcessing(root, source);
    assert.equal(complete.lastProcessed.visualCoverage.inventoryScanComplete, true);
    assert.equal(complete.lastProcessed.canonicalTextSha256, partial.lastProcessed.canonicalTextSha256);
  } finally {
    await fs.writeFile(release, "continue").catch(() => undefined);
    await publication?.catch(() => undefined);
    await waitForSourceProcessing(root, source).catch(() => undefined);
    await removeSourceProcessingFixture(root);
  }
});

for (const deep of [false, true]) test("automatic PDF mapping continuation keeps a single canonical text publication" +
  (deep ? " in a deep Hebrew project" : ""), async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) { t.skip("Installed managed Python runtime is required."); return; }
  const { initializeTestProject } = await import("./projectFixture.js");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { inspectCanonicalTextReadiness } = await import("../src/sources/canonicalTextReadiness.js");
  const root = await pdfProject("editorlm-auto-pdf-inventory-", deep, t);
  const source = "sources/targeted.pdf";
  try {
    await initializeTestProject(root);
    await fs.mkdir(path.join(root, ".editorlm/tmp"), { recursive: true });
    await promisify(execFile)(runtime, ["-B", "-c", "import sys;sys.path.insert(0,'test');from pdf_targeted_review_test import fixture;fixture(sys.argv[1],b'BT /F1 12 Tf 40 100 Td (This source contains enough useful selectable evidence to preserve its ordinary native text route without recognition.) Tj ET')", path.join(root, "sources")]);
    // Fault injection belongs only to the dedicated test project's copies.
    const scanner = path.join(root, ".editorlm/tools/pdf_source.py");
    await fs.writeFile(scanner, (await fs.readFile(scanner, "utf8")).replace("MAX_OPERATIONS = 200000", "MAX_OPERATIONS = 2"));
    const continuation = path.join(root, ".editorlm/tools/pdf-inventory-job.py");
    await fs.writeFile(continuation, (await fs.readFile(continuation, "utf8")).replace("    # Heavy parsing is over.",
      '    (root / ".editorlm/tmp/inventory-ready").write_text("ready")\n    import time\n    time.sleep(2)\n    # Heavy parsing is over.'));
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => undefined);
    await service.resumeSourceProcessing();
    const deadline = Date.now() + 25_000;
    while (!await fs.access(path.join(root, ".editorlm/tmp/inventory-ready")).then(() => true, () => false)) {
      assert.ok(Date.now() < deadline, "The queue did not start the bounded continuation");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const partial = await inspectCanonicalTextReadiness(root, source);
    assert.equal(partial.usableText, true);
    assert.equal(partial.reviewState.inventoryScanComplete, false);
    assert.equal(partial.reviewState.pendingVisualItems, null);
    assert.equal(partial.reviewState.pendingOcrPages, 0);
    const record = await waitForSourceProcessing(root, source);
    const full = await inspectCanonicalTextReadiness(root, source);
    assert.equal(full.reviewState.inventoryScanComplete, true);
    assert.equal(full.text, partial.text);
    assert.equal(full.canonicalTextPath, partial.canonicalTextPath);
    assert.equal(full.version.canonicalRevision, partial.version.canonicalRevision);
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished");
    const log = (await fs.readFile(path.join(root, ".editorlm/state/processing-log.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.equal(log.filter(entry => entry.operation === "pdf-inventory-publication").length, 1);
    assert.equal(log.filter(entry => ["ocr-canonical-publication", "pdf-extraction"].includes(entry.operation)).length, 1);
  } finally { await removeSourceProcessingFixture(root); }
});

test("interrupting the real converter after text write preserves committed artifacts and resumes only the pending revision", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required."); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-interrupted-converter-"));
  const source = "sources/table.csv";
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    await fs.writeFile(path.join(root, source), "label,value\ncommitted,0012\n");
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw new Error("No viewer expected."); });
    await service.resumeSourceProcessing();
    const first = await waitForSourceProcessing(root, source);
    assert.equal(first.versions[first.currentVersion].domains.extraction.status, "finished");
    const originalArtifacts = await Promise.all([first.lastProcessed.parsedTextPath, first.lastProcessed.locationMapPath]
      .map(async (file: string) => ({ file, bytes: await fs.readFile(path.join(root, file)) })));
    const scriptPath = path.join(root, ".editorlm/tools/extract-source.py");
    const script = await fs.readFile(scriptPath, "utf8");
    const checkpoint = '        parsed_path.write_text(text, encoding="utf-8")';
    assert.equal(script.split(checkpoint).length, 2, "Fault injection must target the actual uncommitted text write");
    // Instrument only this dedicated fixture copy; never alter product tools.
    await fs.writeFile(scriptPath, script.replace(checkpoint, checkpoint + '\n        (project_root / "interruption-ready.json").write_text(json.dumps({"candidate": parsed_relative}), encoding="utf-8")\n        import time\n        time.sleep(120)'));
    await fs.writeFile(path.join(root, source), "label,value\nresumed,0099\n");
    await processExistingBasicTextSources(root);
    await service.resumeSourceProcessing();
    const ready = path.join(root, "interruption-ready.json"), deadline = Date.now() + 20_000;
    while (!await fs.access(ready).then(() => true, () => false)) {
      assert.ok(Date.now() < deadline, "Real converter never reached the publication boundary");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const { candidate } = JSON.parse(await fs.readFile(ready, "utf8"));
    assert.match(await fs.readFile(path.join(root, candidate), "utf8"), /0099/);
    const running = (await readSourceRegistry(root)).sources[source]!;
    assert.ok(running.activeOperations?.extraction);
    assert.notEqual(running.lastProcessed?.parsedTextPath, candidate);
    disposeSourceProcessingQueues();
    let stopped = (await readSourceRegistry(root)).sources[source]!;
    while (stopped.activeOperations?.extraction && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      stopped = (await readSourceRegistry(root)).sources[source]!;
    }
    assert.equal(stopped.activeOperations, undefined);
    assert.ok(stopped.extractionRequest);
    assert.equal(stopped.versions[stopped.currentVersion].domains.extraction.status, "pending");
    for (const artifact of originalArtifacts) assert.deepEqual(await fs.readFile(path.join(root, artifact.file)), artifact.bytes);
    await fs.writeFile(scriptPath, script);
    await service.resumeSourceProcessing();
    const resumed = await waitForSourceProcessing(root, source);
    assert.equal(resumed.sourceId, first.sourceId);
    assert.equal(resumed.currentVersion, stopped.currentVersion);
    assert.equal(resumed.versions[resumed.currentVersion].domains.extraction.status, "finished");
    assert.notEqual(resumed.lastProcessed.parsedTextPath, candidate);
    assert.match(await fs.readFile(path.join(root, resumed.lastProcessed.parsedTextPath), "utf8"), /0099/);
    for (const artifact of originalArtifacts) assert.deepEqual(await fs.readFile(path.join(root, artifact.file)), artifact.bytes);
  } finally {
    await removeSourceProcessingFixture(root);
  }
});

test("OCR character-noise boundary preserves readable text at exactly three quarters", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required for this test."); return;
  }
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const script = `import importlib.util,sys,json
from pathlib import Path
tools=Path(sys.argv[1]); sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location("ocr_source",tools/"ocr-source.py")
ocr=importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
quality={"contentTokenCount": 1}
print(json.dumps([{ "readable": n, "reasons": ocr.text_anomalies("a"*n+"@"*(100-n),quality,[]), "selectable": ocr.selectable_is_usable("a"*n+"@"*(100-n)) } for n in [74,75,76]]))
`;
  const { stdout } = await promisify(execFile)(runtime, ["-B", "-c", script, path.resolve("resources/project-shell/tools")]);
  assert.deepEqual(JSON.parse(stdout), [
    { readable: 74, reasons: ["character-noise"], selectable: false },
    { readable: 75, reasons: [], selectable: true },
    { readable: 76, reasons: [], selectable: true },
  ]);
});

for (const fault of ["launch", "deadline"] as const) test("the Windows extraction queue recovers after a " + fault + " failure", { timeout: 45_000 }, async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed document Python required."); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "elm-pipe-check-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
    const source = "sources/fixture.csv", original = "name,value\nfixture,1203\n";
    await fs.writeFile(path.join(root, source), original);
    await processExistingBasicTextSources(root);
    const before = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
    const service = new ManagedToolService(root, async () => { throw Error("No viewer expected"); });
    const cp: typeof import("node:child_process") = require("node:child_process");
    const start = cp.spawn;
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    const limit = t.mock.method(AbortSignal, "timeout", (ms: number) =>
      deadline(fault === "deadline" && ms === 120_000 ? 300 : ms));
    let failed = 0;
    const stub = t.mock.method(cp, "spawn", (cmd: string, argv: string[], options: import("node:child_process").SpawnOptions) => {
      if (!options.env?.EDITORLM_SOURCE_OPERATION) return start(cmd, argv, options);
      failed++;
      if (fault === "deadline") {
        // Bound the fixture even if the shorter deadline stops working.
        return start(process.execPath, ["-e", "setTimeout(() => {}, 3500)"], options);
      }
      return start(cmd, argv, { ...options, cwd: path.join(root, "missing", ...Array(8).fill("deleted-working-directory-123456")) });
    });
    await service.extractSource(source);
    const state = await waitForSourceProcessing(root, source);
    stub.mock.restore();
    limit.mock.restore();
    assert.ok(failed > 0);
    assert.equal(state.versions[state.currentVersion].domains.extraction.status, "failed");
    assert.deepEqual(state.lastProcessed, before);
    assert.match(state.lastAttempt.error, fault === "launch" ? /executable or working directory was not found/ : /process was terminated/);
    assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
    await service.extractSource(source);
    const done = await waitForSourceProcessing(root, source);
    assert.equal(done.versions[done.currentVersion].domains.extraction.status, "finished");
    assert.match(await fs.readFile(path.join(root, done.lastProcessed.parsedTextPath), "utf8"), /1203/);
  } finally { await removeSourceProcessingFixture(root); }
});

test("automatic CSV and RTF processing uses real managed workers and publishes current canonical text", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required for this end-to-end test."); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-auto-converters-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, ".editorlm"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    const originals = { "sources/table.csv": "name,value\nentry,0012\n", "sources/note.rtf": "{\\rtf1\\ansi A local source with original text.}" };
    for (const [source, text] of Object.entries(originals)) await fs.writeFile(path.join(root, source), text);
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw new Error("No viewer is needed for automatic extraction."); });
    await service.resumeSourceProcessing();
    const deadline = Date.now() + 20000;
    let registry = await readSourceRegistry(root);
    while (Object.values(registry.sources).some(record => record.activeOperations || record.extractionRequest) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      registry = await readSourceRegistry(root);
    }
    for (const [source, original] of Object.entries(originals)) {
      const record = registry.sources[source]!;
      const state = record.versions[record.currentVersion];
      assert.equal(record.activeOperations, undefined, JSON.stringify(record));
      assert.equal(record.extractionRequest, undefined);
      assert.equal(state.domains.extraction.status, "finished", JSON.stringify(record));
      assert.ok(state.canonicalRevision > 0);
      const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
      assert.ok(canonical.includes(source.endsWith("csv") ? "0012" : "original text"));
      assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
      assert.equal(record.lastProcessed.sourceSha256, record.sourceSha256);
      assert.equal(state.canonicalTextSha256, record.lastProcessed.canonicalTextSha256);
    }
    const before = await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8");
    await service.resumeSourceProcessing();
    assert.equal(await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"), "utf8"), before);
    await assert.rejects(fs.access(path.join(root, ".editorlm/state/ocr-jobs")), { code: "ENOENT" });
  } finally {
    await removeSourceProcessingFixture(root);
  }
});

test("automatic Office, HTML, notebook and selectable PDF conversion publish through the shared queue", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required for this end-to-end test."); return;
  }
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-auto-formats-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, ".editorlm"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    const script = `import sys,json
from pathlib import Path
from docx import Document
from openpyxl import Workbook
from pptx import Presentation
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
root=Path(sys.argv[1])/'sources'
doc=Document();doc.add_paragraph('Automatic fixture Office text');doc.save(root/'document.docx')
book=Workbook();book.active.append(['Automatic fixture','0012']);book.save(root/'book.xlsx')
slides=Presentation();slide=slides.slides.add_slide(slides.slide_layouts[1]);slide.shapes.title.text='Automatic fixture slides';slides.save(root/'slides.pptx')
(root/'page.html').write_text('<html><body><p>Automatic fixture HTML</p></body></html>',encoding='utf-8')
(root/'book.ipynb').write_text(json.dumps({'nbformat':4,'nbformat_minor':5,'metadata':{},'cells':[{'cell_type':'markdown','id':'fixture','metadata':{},'source':['Automatic fixture notebook']}]}),encoding='utf-8')
writer=PdfWriter();page=writer.add_blank_page(width=612,height=792)
font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
stream=DecodedStreamObject();stream.set_data(b'BT /F1 12 Tf 72 700 Td (Automatic fixture selectable PDF text for local extraction.) Tj ET')
page[NameObject('/Contents')]=writer._add_object(stream)
with (root/'selectable.pdf').open('wb') as output: writer.write(output)`;
    await promisify(execFile)(runtime, ["-B", "-c", script, root], { windowsHide: true, timeout: 15000 });
    // xlwt is a test-fixture generator only, not a managed runtime dependency.
    await promisify(execFile)("python", ["-B", "-c", "import xlwt,sys; book=xlwt.Workbook(); sheet=book.add_sheet('Legacy'); sheet.write(0,0,'Automatic fixture binary workbook'); sheet.write(1,1,42); book.save(sys.argv[1])",
      path.join(root, "sources", "legacy.xls")], { windowsHide: true, timeout: 15000 });
    const sources = (await fs.readdir(path.join(root, "sources"))).map(name => `sources/${name}`);
    const originalBytes = await Promise.all(sources.map(source => fs.readFile(path.join(root, source))));
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw new Error("No agent review during automatic extraction."); });
    await service.resumeSourceProcessing();
    let registry = await readSourceRegistry(root);
    const deadline = Date.now() + 30000;
    while (Object.values(registry.sources).some(record => record.activeOperations || record.extractionRequest) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 30)); registry = await readSourceRegistry(root);
    }
    for (const [index, source] of sources.entries()) {
      const record = registry.sources[source]!;
      assert.equal(record.activeOperations, undefined, source);
      assert.equal(record.extractionRequest, undefined, source);
      assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished", source + JSON.stringify(record));
      const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
      assert.match(canonical, /Automatic fixture/);
      assert.deepEqual(await fs.readFile(path.join(root, source)), originalBytes[index]);
      assert.ok(record.lastProcessed.locationMapSha256, source);
      if (source.endsWith(".xls")) {
        assert.deepEqual(originalBytes[index]!.subarray(0, 8), Buffer.from("d0cf11e0a1b11ae1", "hex"));
        assert.match(canonical, /42/);
        const { readSourceText } = await import("../src/sources/sourceText.js");
        const result = await readSourceText(root, source, { max_lines: 100 });
        assert.ok(result.lines.some(line => line.text.includes("Automatic fixture binary workbook") && line.locations.length > 0));
      }
    }
  } finally { await removeSourceProcessingFixture(root); }
});

test("automatic EML indexing preserves source and separates MIME alternatives, attachments and required image checks", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required."); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-eml-"));
  const encode = (s: string) => Buffer.from(s).toString("base64");
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "Hebrew", artifact: "Hebrew", layoutVersion: 2 });
    const source = "sources/הודעה.EML", htmlSource = "sources/page.eml", broken = "sources/broken.eml";
    const original = [
      "Subject: =?utf-8?B?" + encode("בדיקת קבלה") + "?=", "From: Sender <sender@example.invalid>", "MIME-Version: 1.0",
      "Received: Private transport value", 'Content-Type: multipart/mixed; boundary="pack"', "",
      "--pack", 'Content-Type: multipart/alternative; boundary="body"', "",
      "--body", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", encode("תוכן מקורי 123"),
      "--body", "Content-Type: text/html", "", '<p>SECOND_RENDERING</p><img src="https://example.invalid/remote.png">',
      "--body--", "--pack", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="../../hidden.txt"',
      "", "ATTACHMENT_BODY", "--pack", "Content-Type: message/rfc822", "", "Subject: FORWARDED", "", "NESTED_MESSAGE",
      "--pack--", "",
    ].join("\r\n");
    await fs.writeFile(path.join(root, source), original);
    await fs.writeFile(path.join(root, htmlSource), ["Subject: HTML", "Content-Type: text/html; charset=utf-8", "",
      "<p>מכתב מקורי</p><script>NO_SCRIPT</script>"].join("\r\n"));
    await fs.writeFile(path.join(root, broken), "Subject: damaged\r\nContent-Type: text/plain; charset=invalid-encoding\r\n\r\ntext");
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw Error("No viewer required"); });
    await service.resumeSourceProcessing();
    const records = await Promise.all([source, htmlSource, broken].map(s => waitForSourceProcessing(root, s)));
    const [mail, html, damaged] = records.map(record => {
      assert.equal(record.format, "email");
      assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished");
      return record.lastProcessed;
    });
    const text = await fs.readFile(path.join(root, mail.parsedTextPath), "utf8");
    assert.match(text, /בדיקת קבלה/);
    assert.match(text, /תוכן מקורי 123/);
    assert.match(text, /hidden\.txt/);
    assert.doesNotMatch(text, /Private transport|SECOND_RENDERING|ATTACHMENT_BODY|FORWARDED|NESTED_MESSAGE/);
    const body = await fs.readFile(path.join(root, html.parsedTextPath), "utf8");
    assert.match(body, /מכתב מקורי/); assert.doesNotMatch(body, /NO_SCRIPT/);
    const { readSourceText } = await import("../src/sources/sourceText.js");
    const read = await readSourceText(root, source, {max_lines: 80});
    assert.ok(read.lines.find(line => line.text.includes("תוכן מקורי"))?.locations.length);
    assert.equal(damaged.coverage.domains.find((d: any) => d.id === "text").status, "pending");
    const domains = mail.coverage.domains;
    assert.equal(domains.find((d: any) => d.id === "attachments").occurrenceCount, 2);
    assert.equal(domains.filter((d: any) => d.id.startsWith("email:attachment:") && d.status === "pending").length, 2);
    const queue = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
    assert.equal(queue.items.length, 1);
    assert.equal(queue.items[0].completionRequired, true);
    await assert.rejects(service.submitSourceCoverage(source, { submission_id: "check-eml", version: queue.version,
      location_map_sha256: mail.locationMapSha256, scope: {kind:"whole", context:"Test", description:"Test"},
      tool: {name:"Test", version:"1"}, domains: domains.slice(0, -1), results: [] }), /every detected image/);
    assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
    assert.deepEqual((await fs.readdir(path.join(root, "sources"))).sort(), [source, htmlSource, broken].map(s => path.basename(s)).sort());
    await assert.rejects(fs.access(path.join(root, "hidden.txt")), { code: "ENOENT" });
  } finally { await removeSourceProcessingFixture(root); }
});

test("historical desktop Tesseract OCR acceptance", { skip: "Desktop Tesseract is retired; cloud queue acceptance is in ocrCreditWorker.test.ts." }, async t => {
  const tesseract = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/ocr/tesseract-5.5.3/tesseract.exe");
  if (!runtime || !await fs.access(runtime).then(() => true, () => false) || !await fs.access(tesseract).then(() => true, () => false)) {
    t.skip("Installed managed Python and Tesseract are required for real OCR acceptance."); return;
  }
  const { configureAzureOcr } = await import("../src/sources/azureOcrWork.js");
  const { createHash } = await import("node:crypto");
  let providerCalls=0, polls=0;
  const locales: Array<string | undefined> = [];
  const value=JSON.stringify({status:'succeeded',analyzeResult:{modelId:'prebuilt-read',apiVersion:'2024-11-30',pages:[{
    pageNumber:1,width:1600,height:800,unit:'pixel',angle:0,
    lines:[{content:'CLOUD AUTOMATIC OCR TEST 123456',polygon:[80,100,1500,100,1500,150,80,150]}],words:[]
  }]}});
  configureAzureOcr({async submit(_id,_data,_sha,_pages,_type,_signal,locale){providerCalls++;locales.push(locale);return {status:'running'};},
    async poll(){polls++;return {status:'succeeded',resultJson:value,resultSha256:createHash('sha256').update(value).digest('hex')};},
    async acknowledge(){return {status:'acknowledged'};}});
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  // Keep the project itself usable while forcing generated OCR artifact paths
  // past the Windows engine's legacy path limit.
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-auto-real-ocr-" + "long-project-folder-".repeat(3)));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, ".editorlm"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    const script = `import sys
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
root=Path(sys.argv[1])/'sources'
image=Image.new('RGB',(1600,800),'white');draw=ImageDraw.Draw(image)
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',48)
for index,line in enumerate(['CLOUD AUTOMATIC OCR TEST','The source text must remain available.','The invoice number is 123456.','This page contains readable printed words.']):
    draw.text((80,100+index*120),line,fill='black',font=font)
image.save(root/'printed.png');image.save(root/'scanned.pdf',resolution=150)`;
    await promisify(execFile)(runtime, ["-B", "-c", script, root], { windowsHide: true, timeout: 15000 });
    const sources = ["sources/printed.png", "sources/scanned.pdf"];
    const originals = await Promise.all(sources.map(source => fs.readFile(path.join(root, source))));
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw new Error("Automatic OCR must not launch agent review."); });
    await service.resumeSourceProcessing();
    const deadline = Date.now() + 60000;
    let registry = await readSourceRegistry(root);
    while (Object.values(registry.sources).some(record => record.activeOperations || record.extractionRequest) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50)); registry = await readSourceRegistry(root);
    }
    for (const [index, source] of sources.entries()) {
      const record = registry.sources[source]!;
      const domains = record.versions[record.currentVersion].domains;
      assert.equal(record.activeOperations, undefined, source);
      assert.equal(record.extractionRequest, undefined, source);
      assert.equal(domains.extraction.status, "finished", source + JSON.stringify(record));
      assert.equal(record.lastProcessed.ocrRequiredReviewCount, 0);
      assert.equal(domains.completion.status, "not_required", source + JSON.stringify(record));
      assert.equal(record.lastProcessed.ocrRecordedDecisionCount, 0);
      assert.ok(record.lastProcessed.kind.endsWith("-unreviewed"));
      assert.deepEqual(Object.keys(domains).sort(), ["completion", "embedding", "extraction"]);
      assert.equal(domains.embedding.status, "pending");
      assert.ok(record.lastProcessed.ocrPageCount > 0);
      assert.ok(path.join(root, record.lastProcessed.ocrManifestPath).length > 260);
      assert.equal(record.lastProcessed.ocrLanguages, "eng");
      const text = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
      assert.match(text, /CLOUD AUTOMATIC OCR TEST/);
      assert.match(text, /123456/);
      assert.deepEqual(await fs.readFile(path.join(root, source)), originals[index]);
    }
    assert.equal(providerCalls,2);
    assert.equal(polls,2,'The queue must resume saved provider jobs instead of resubmitting');
    const before=registry.sources['sources/printed.png']!.lastProcessed.canonicalTextSha256;
    await service.startSourceOcr('sources/printed.png','ocr');
    const reused=await waitForSourceProcessing(root,'sources/printed.png');
    assert.equal(reused.lastProcessed.canonicalTextSha256,before);
    assert.equal(providerCalls,2,'Unchanged OCR must not incur another provider request');
    assert.deepEqual(locales,['en','en']);
    await service.startSourceOcr('sources/printed.png','ocr',undefined,['auto']);
    const automatic=await waitForSourceProcessing(root,'sources/printed.png');
    assert.equal(automatic.lastProcessed.ocrLanguages,'auto');
    assert.equal(automatic.lastProcessed.canonicalTextSha256,before);
    assert.deepEqual(locales,['en','en',undefined],'Explicit auto must reach Azure without a forced locale');
  } finally { configureAzureOcr(undefined); await removeSourceProcessingFixture(root); }
});

test("a source replaced after dispatch cannot publish through the old owner and the latest request completes", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required."); return;
  }
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { enqueueAutomaticSourceExtraction } = await import("../src/sources/automaticSourceExtraction.js");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-auto-replaced-"));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const failures: string[] = [];
  const errors: unknown[] = [];
  let dispatched = 0;
  const queue = new SourceProcessingQueue(root, async (source, _request, operation) => {
    dispatched++;
    if (dispatched === 1) await gate;
    try {
      await promisify(execFile)(runtime, [path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source], {
        windowsHide: true, timeout: 15000, env: { ...process.env, EDITORLM_MANAGED_RUNTIME: runtime, EDITORLM_MANAGED_RUNTIME_VERSION: "3.12.10",
          EDITORLM_SOURCE_OPERATION: JSON.stringify({ domain: "extraction", operation }) },
      });
    } catch (error) { failures.push(String(error)); throw error; }
  }, error => errors.push(error));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, ".editorlm"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
    const source = "sources/table.csv";
    await fs.writeFile(path.join(root, source), "name,value\nobsolete,0012\n");
    await processExistingBasicTextSources(root);
    await enqueueAutomaticSourceExtraction(root);
    const pumping = queue.wake();
    assert.equal(queue.hasPendingWork, true, "A queued pump is work even before its microtask starts");
    await pumping;
    assert.equal(dispatched, 1);
    assert.equal(queue.hasPendingWork, true, "A quiet worker awaiting its gate still prevents idle shutdown");
    await fs.writeFile(path.join(root, source), "name,value\nreplacement,9988\n");
    await processExistingBasicTextSources(root);
    await enqueueAutomaticSourceExtraction(root);
    release();
    const deadline = Date.now() + 15000;
    let record = (await readSourceRegistry(root)).sources[source]!;
    // The registry write is visible before the worker releases its slot and
    // its final queue scan completes. A dispatch alone is not an idle barrier.
    while ((record.activeOperations || record.extractionRequest || queue.hasPendingWork) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25)); record = (await readSourceRegistry(root)).sources[source]!;
    }
    assert.equal(queue.hasPendingWork, false);
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.extractionRequest, undefined);
    assert.equal(dispatched, 2);
    assert.equal(failures.length, 1);
    assert.equal(errors.length, 0);
    assert.equal(record.currentVersion, "v2");
    assert.equal(record.versions.v2.domains.extraction.status, "finished", JSON.stringify(record));
    assert.equal(record.versions.v1.canonicalRevision, 0);
    const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
    assert.match(canonical, /replacement/);
    assert.doesNotMatch(canonical, /obsolete/);
  } finally { release(); queue.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});

test("a trailing wake supersedes a retry requested late in the previous scan", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const queue = new SourceProcessingQueue("unused", async () => {}, error => assert.fail(String(error)), 60_000);
  const scans = queue as unknown as { pump(): Promise<Set<string>>; schedule(): void };
  let count = 0;
  let trailing!: Promise<Set<string>>;
  scans.pump = async () => {
    if (++count === 1) {
      trailing = queue.wake();
      scans.schedule();
    }
    return new Set();
  };
  try {
    await queue.wake();
    await trailing;
    assert.equal(count, 2);
    assert.equal(queue.hasPendingWork, false);
  } finally { queue.dispose(); }
});

test("processing remains visible to idle checks until an aborted worker actually finishes", async () => {
  const { SourceProcessingQueue } = await import("../src/sources/sourceProcessingQueue.js");
  const { enqueueAutomaticSourceExtraction } = await import("../src/sources/automaticSourceExtraction.js");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-idle-queue-"));
  let release!: () => void, entered = false, aborted = false;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const queue = new SourceProcessingQueue(root, async (_source, _request, _operation, signal) => {
    entered = true;
    signal.addEventListener("abort", () => { aborted = true; });
    await pending;
  }, () => {});
  try {
    await fs.mkdir(path.join(root, "sources")); await fs.mkdir(path.join(root, ".editorlm"));
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
    await fs.writeFile(path.join(root, "sources/table.csv"), "name,value\nsynthetic,1\n");
    await processExistingBasicTextSources(root); await enqueueAutomaticSourceExtraction(root);
    await queue.wake(); assert.equal(entered, true);
    queue.dispose(); assert.equal(aborted, true); assert.equal(queue.hasPendingWork, true);
    release();
    const deadline = Date.now() + 5000;
    while (queue.hasPendingWork && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(queue.hasPendingWork, false);
  } finally { release(); queue.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});


test("agent notebook extraction retains output limits and publishes through the owned queue", async t => {
  if (!runtime || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip("Installed managed Python runtime is required for this end-to-end test."); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-agent-extraction-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await fs.cp(path.resolve("resources/project-shell/tools"), path.join(root, ".editorlm/tools"), { recursive: true });
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    const source = "sources/saved.ipynb";
    const original = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
      { cell_type: "code", id: "local-test", metadata: {}, source: ["raise RuntimeError('never execute')"], execution_count: 1,
        outputs: [{ output_type: "stream", name: "stdout", text: ["first line\n", "second line\n", "third line\n"] }] },
    ] });
    await fs.writeFile(path.join(root, source), original);
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => {});
    const response = await service.extractSource(source, { max_output_lines: 1 }) as { status: string };
    assert.ok(["queued", "started"].includes(response.status));
    const deadline = Date.now() + 20000;
    let record = (await readSourceRegistry(root)).sources[source]!;
    while ((record.activeOperations || record.extractionRequest) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
      record = (await readSourceRegistry(root)).sources[source]!;
    }
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.extractionRequest, undefined);
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished", JSON.stringify(record));
    const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
    assert.match(canonical, /first line/);
    assert.doesNotMatch(canonical, /third line/);
    assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
  } finally { await removeSourceProcessingFixture(root); }
});


test("direct extraction decides completion from literal text and Markdown inventory without an agent report", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-direct-completion-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    for (const [name, text] of Object.entries({ "clean.txt": "Plain source", "clean.md": "# Clean heading\nSome text.",
      "linked.md": "# Source\n![figure](missing.png)", "embedded.md": '<iframe src="https://example.invalid"></iframe>',
      "literal.py": "raise RuntimeError('never execute')" })) {
      await fs.writeFile(path.join(root, "sources", name), text);
    }
    await processExistingBasicTextSources(root);
    const registry = await readSourceRegistry(root);
    for (const name of ["clean.txt", "clean.md", "literal.py"]) {
      const record = registry.sources[`sources/${name}`]!;
      const domains = record.versions[record.currentVersion].domains;
      assert.equal(domains.extraction.status, "finished");
      assert.equal(domains.completion.status, "not_required", JSON.stringify(record));
      assert.deepEqual(Object.keys(domains).sort(), ["completion", "embedding", "extraction"]);
      assert.equal(domains.embedding.status, "pending");
      assert.equal(record.navigation, undefined);
      assert.match(record.lastProcessed.coverage.domains[0].note, /no agent verification/);
    }
    for (const name of ["linked.md", "embedded.md"]) {
      const record = registry.sources[`sources/${name}`]!;
      assert.equal(record.versions[record.currentVersion].domains.completion.status, "pending");
      assert.equal(record.lastProcessed.coverage.domains.find((d: any) => d.id === "linked-content").status, "pending");
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("automatic host resumption requires the same trusted initialized project before dispatch", async () => {
  const { resumeAutomaticSourceWork } = await import("../src/sources/automaticSourceExtraction.js");
  let trusted: string | undefined, initialized = true, initializationChecks = 0;
  const dispatched: string[] = [];
  const environment = { trustedRoot: () => trusted,
    initialized: async (_root: string) => { initializationChecks++; return initialized; },
    resume: async (root: string) => { dispatched.push(root); } };
  assert.equal(await resumeAutomaticSourceWork("project-a", environment), false);
  assert.equal(initializationChecks, 0);
  trusted = "project-b";
  assert.equal(await resumeAutomaticSourceWork("project-a", environment), false);
  assert.equal(initializationChecks, 0);
  trusted = "project-a"; initialized = false;
  assert.equal(await resumeAutomaticSourceWork("project-a", environment), false);
  initialized = true;
  environment.initialized = async () => { trusted = "project-b"; return true; };
  assert.equal(await resumeAutomaticSourceWork("project-a", environment), false);
  assert.deepEqual(dispatched, []);
  trusted = "project-a";
  environment.initialized = async () => true;
  assert.equal(await resumeAutomaticSourceWork("project-a", environment), true);
  assert.deepEqual(dispatched, ["project-a"]);
});


test("workspace disposal during automatic request discovery cannot create a replacement running queue", async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-disposed-resume-"));
  try {
    await fs.mkdir(path.join(root, "sources"));
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2, ocrLanguages: ["eng"] });
    await fs.writeFile(path.join(root, "sources/pending.csv"), "id,value\n1,2\n");
    await processExistingBasicTextSources(root);
    const nodeFs = require("node:fs/promises"), original = nodeFs.readFile;
    let disposed = false;
    t.mock.method(nodeFs, "readFile", (...args: any[]) => {
      if (!disposed && String(args[0]).includes("source-registry.json")) { disposed = true; disposeSourceProcessingQueues(); }
      return original(...args);
    });
    await new ManagedToolService(root, async () => {}).resumeSourceProcessing();
    assert.equal(disposed, true);
    const record = (await readSourceRegistry(root)).sources["sources/pending.csv"]!;
    assert.ok(record.extractionRequest);
    assert.equal(record.activeOperations, undefined);
    assert.equal(record.versions[record.currentVersion].domains.extraction.status, "pending");
  } finally { await removeSourceProcessingFixture(root); }
});
