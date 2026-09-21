import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry, inspectSourceReadiness, renderCorpus } from "../src/sources/sourceRegistry.js";
import { pendingCompletionNote, scanDetectionNote } from "../src/sources/sourceStatePublication.js";
import { managedProcessDiagnostic } from "../src/tools/managedToolService.js";

const exec = promisify(execFile);
async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-completion-notes-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await initializeTestProject(root);
  return root;
}

test("stable OCR registration diagnostic survives the process boundary without exposing stderr content", () => {
  const result = managedProcessDiagnostic("ocr-source.py", { code: 1, stderr: "EDITORLM_DIAGNOSTIC source_registration_pending\nprivate text with changed wording" });
  assert.equal(result.code, "source_registration_pending");
  assert.match(result.message, /Wait for local registration/);
  assert.doesNotMatch(result.message, /private text/);
});

test("route conflict diagnostic keeps the stable code without exposing source text", () => {
  const result = managedProcessDiagnostic('ocr-source.py', { code: 1,
    stderr: 'EDITORLM_DIAGNOSTIC source_review_route_conflict\nprivate diagnostic details' });
  assert.equal(result.code, 'source_review_route_conflict');
  assert.match(result.message, /protected text or decisions/);
  assert.doesNotMatch(result.message, /private diagnostic/);
});

test("completion notes count mandatory OCR pages separately from image occurrences and exclude optional vectors", async t => {
  const root = await fixture(t), source = "sources/host-evidence.pdf";
  await exec("python", ["-B", "test/plan14_host_fixture.py", "build", root]);
  await processBasicTextSource(root, source);
  await exec("python", ["-B", path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
  const registry = await readSourceRegistry(root), record = registry.sources[source]!;
  // Controlled aggregate review counts exercise status presentation, not OCR accuracy.
  Object.assign(record.lastProcessed!, { ocrReviewPendingCount: 2, ocrUnresolvedCount: 1, ocrReviewStatus: "required" });
  await saveSourceRegistry(root, registry);
  const note = await pendingCompletionNote(root, source, record);
  assert.match(note, /OCR pages 3; visual occurrences 1\./);
  assert.match(note, /Page-scan detection limit \(pages 1-4\)/);
  const state = path.join(root, ".editorlm/state/source-registry.json"), before = await fs.readFile(state);
  const projected = await inspectSourceReadiness(root, source, record, true);
  assert.equal(projected.record.versions.v1.domains.completion.note, note);
  assert.deepEqual(await fs.readFile(state), before);
  const corpus = renderCorpus(registry);
  assert.equal((corpus.match(/Page-scan detection limit \(pages 1-4\)/g) ?? []).length, 1);
  assert.match(corpus, /pages 1-4/);
  const script = `import sys,json
from pathlib import Path
sys.path.insert(0,'resources/project-shell/tools')
from registry_state import read_registry_file,pending_completion_note,render_corpus
root=Path(sys.argv[1]);r=read_registry_file(root/'.editorlm/state/source-registry.json')
print(json.dumps(dict(note=pending_completion_note(root,sys.argv[2],r['sources'][sys.argv[2]]),corpus=render_corpus(r))))`;
  const python = JSON.parse((await exec("python", ["-B", "-c", script, root, source])).stdout);
  assert.equal(python.note, note);
  assert.equal((python.corpus.match(/Page-scan detection limit \(pages 1-4\)/g) ?? []).length, 1);
  assert.deepEqual(await fs.readFile(state), before);
});

test("linked image counts are per occurrence while scan-limit lists stay grouped and bounded", async t => {
  const root = await fixture(t), source = "sources/linked.md";
  await fs.writeFile(path.join(root, source), "Text.\n![First](same.png)\n![Second](same.png)\n");
  await processBasicTextSource(root, source);
  const record = (await readSourceRegistry(root)).sources[source]!;
  assert.match(await pendingCompletionNote(root, source, record), /OCR pages 0; visual occurrences 2\./);
  const pdf: any = { format: "pdf", sourceSha256: "source", lastProcessed: { canonicalTextSha256: "text", coverage: {
    sourceSha256: "source", canonicalTextSha256: "text", domains: [{ id: "appearance", scanDetectionLimits: Array.from({ length: 50 }, (_, i) => ({ pageNumber: 1 + 2 * i })) }] } } };
  const note = scanDetectionNote(pdf);
  assert.match(note, /30 more ranges in the inventory/);
  assert.ok(note.length < 500);
  pdf.lastProcessed.coverage.sourceSha256 = "old";
  assert.equal(scanDetectionNote(pdf), "");
});
