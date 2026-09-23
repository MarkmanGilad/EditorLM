import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject as initializeProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { enqueueAutomaticSourceExtraction, resumeAutomaticSourceWork } from "../src/sources/automaticSourceExtraction.js";
import { publicError } from "../src/shared/publicError.js";

test("initialization registers pre-existing PDFs and a repeated scan preserves their records", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-existing-pdfs-"));
  try {
    await mkdir(join(root, "sources"));
    const sources = ["sources/claim.pdf", "sources/medical.pdf"];
    for (const source of sources) await writeFile(join(root, source), "%PDF-1.4\nsynthetic registration-only fixture");
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const before = await readSourceRegistry(root);
    for (const source of sources) {
      assert.ok(before.sources[source]?.sourceId);
      assert.equal(before.sources[source]?.currentVersion, "v1");
      assert.equal(before.sources[source]?.extractionRequest, undefined);
      assert.equal(before.sources[source]?.lastProcessed?.canonicalTextSha256, null);
    }
    await processExistingBasicTextSources(root);
    assert.deepEqual((await readSourceRegistry(root)).sources, before.sources);
    for (const source of sources) assert.equal(await readFile(join(root, source), "utf8"), "%PDF-1.4\nsynthetic registration-only fixture");
    // The normal trusted-host resume path schedules pre-existing PDFs just like newly added files.
    assert.equal(await resumeAutomaticSourceWork(root, {
      trustedRoot: () => root, initialized: async () => true,
      resume: async () => { assert.equal(await enqueueAutomaticSourceExtraction(root), 2); },
    }), true);
    const queued = await readSourceRegistry(root);
    for (const source of sources) {
      assert.equal(queued.sources[source]!.extractionRequest?.processor, "ocr");
      assert.equal(queued.sources[source]!.extractionRequest?.mode, "ocr");
      assert.equal(queued.sources[source]!.sourceId, before.sources[source]!.sourceId);
    }
    assert.deepEqual(queued.approvals, before.approvals); // No new embedding authority.
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0); // Repeated registry events do not duplicate work.

  } finally { await rm(root, { recursive: true, force: true }); }
});

test("extraction registers a missed PDF before submitting, without registering another PDF", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-missed-pdf-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    for (const name of ["missed.pdf", "other.pdf"]) await writeFile(join(root, "sources", name), "%PDF-1.4\nfixture");
    const service = new ManagedToolService(root, async () => {});
    let submitted = false;
    // Stop at the real worker boundary: registration must finish before conversion can start.
    (service as any).processingQueue = () => ({ submit: async (source: string) => {
      const registry = await readSourceRegistry(root);
      assert.ok(registry.sources[source]?.sourceId);
      assert.equal(registry.sources["sources/other.pdf"], undefined);
      submitted = true;
      return { status: "queued", source };
    } });
    await service.extractSource("sources/missed.pdf");
    assert.equal(submitted, true);
    await assert.rejects(service.extractSource("sources/absent.pdf"), error => {
      assert.equal(publicError(error, "bridge_error").code, "source_registration_failed");
      return true;
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("registry publication resumes the same processing and embedding path as source watcher registration", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const start = source.indexOf("const wakePublishedSourceWork =");
  const block = source.slice(start, source.indexOf("context.subscriptions.push", start));
  assert.match(block, /source-registry\.json/);
  assert.match(block, /sourceReconciliation\.onReconciled/);
  assert.equal(source.match(/wakePublishedSourceWork\(uri\)/g)?.length, 3);
});
