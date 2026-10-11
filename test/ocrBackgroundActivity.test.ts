import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { durableOcrActivity } from "../src/sources/ocrBackgroundActivity.js";
import { cloudSourceActivity } from "../src/sources/sourceBackgroundActivity.js";

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-ocr-idle-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const jobs = path.join(root, ".editorlm/ocr-jobs"), id = randomUUID();
  const descriptor = {
    binding: { sourceId: "source-fixture", versionId: "v1", sourceSha256: "a".repeat(64) },
    signature: "b".repeat(64), languageSelection: { selectedCodes: ["eng", "heb"], locale: null, mode: "automatic_multilingual" },
    pages: [1], batches: [{ index: 0, pages: [1], payload: "batch-0000.payload", result: "batch-0000.result.json",
      sha256: "c".repeat(64), bytes: 100, contentType: "application/pdf" }],
  };
  const create = async (phase?: string, options: { request?: string; provider?: string; digest?: string } = {}) => {
    const folder = path.join(jobs, options.request ?? randomUUID()); await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "request.json"), JSON.stringify(descriptor));
    if (phase) {
      await fs.writeFile(path.join(folder, "batch-0000.job.json"), JSON.stringify({
        id: options.provider ?? id, phase, failures: 8, retryAt: Date.now() + 300_000,
        ...(["saved", "acknowledged"].includes(phase) ? { resultSha256: options.digest ?? "d".repeat(64) } : {}),
      }));
      if (phase === "acknowledged") await fs.writeFile(path.join(folder, "batch-0000.result.json"), "opaque result bytes");
    }
    return folder;
  };
  return { root, jobs, id, descriptor, create };
}

test("absent OCR storage and unsubmitted descriptors do not invent provider work", async t => {
  const f = await fixture(t);
  assert.equal(await durableOcrActivity(f.root), "idle");
  await f.create();
  assert.equal(await durableOcrActivity(f.root), "idle");
});

for (const phase of ["submitting", "running", "saved"]) {
  test(`persisted ${phase} blocks idle after the local worker has exited`, async t => {
    const f = await fixture(t); await f.create(phase);
    assert.equal(await durableOcrActivity(f.root), "busy");
    // A second call stands in for a new adapter/process: no memory lease or
    // expired retry time is needed to retain the durable provider operation.
    assert.equal(await durableOcrActivity(f.root), "busy");
  });
}

test("acknowledged retry completes matching copied journals in either traversal order", async t => {
  for (const reverse of [false, true]) {
    const f = await fixture(t);
    const first = "10000000-0000-4000-8000-000000000001", second = "20000000-0000-4000-8000-000000000002";
    await f.create(reverse ? "acknowledged" : "running", { request: first });
    await f.create(reverse ? "running" : "acknowledged", { request: second });
    assert.equal(await durableOcrActivity(f.root), "idle");
  }
});

test("another provider job remains busy even when one duplicate was acknowledged", async t => {
  const f = await fixture(t); await f.create("acknowledged");
  await f.create("running", { provider: randomUUID() });
  assert.equal(await durableOcrActivity(f.root), "busy");
});

test("acknowledgment cannot complete a job reused for different source bytes", async t => {
  const f = await fixture(t); await f.create("running");
  f.descriptor.binding.sourceSha256 = "e".repeat(64); await f.create("acknowledged");
  assert.equal(await durableOcrActivity(f.root), "unknown");
});

test("conflicting saved/acknowledged result identities remain unknown", async t => {
  const f = await fixture(t); await f.create("saved");
  await f.create("acknowledged", { digest: "e".repeat(64) });
  assert.equal(await durableOcrActivity(f.root), "unknown");
});

test("missing acknowledged output is not proof of finished work", async t => {
  const f = await fixture(t); const folder = await f.create("acknowledged");
  await fs.unlink(path.join(folder, "batch-0000.result.json"));
  assert.equal(await durableOcrActivity(f.root), "unknown");
});

test("corrupt, oversized or unfamiliar journals fail closed without repair", async t => {
  const f = await fixture(t); const folder = await f.create("running");
  const file = path.join(folder, "batch-0000.job.json");
  for (const content of ["{", " ".repeat(4097), JSON.stringify({ id: f.id, phase: "future-phase", failures: 0, retryAt: 0 })]) {
    await fs.writeFile(file, content);
    assert.equal(await durableOcrActivity(f.root), "unknown");
    assert.equal(await fs.readFile(file, "utf8"), content);
  }
});

test("journal hardlinks and directory junctions cannot authorize idle", async t => {
  const f = await fixture(t); const folder = await f.create("acknowledged");
  const journal = path.join(folder, "batch-0000.job.json");
  const linked = path.join(f.root, "linked.json"); await fs.link(journal, linked);
  assert.equal(await durableOcrActivity(f.root), "unknown");
  await fs.unlink(linked);
  const other = path.join(f.root, "outside"); await fs.mkdir(other);
  await fs.symlink(other, path.join(f.jobs, randomUUID()), process.platform === "win32" ? "junction" : "dir");
  assert.equal(await durableOcrActivity(f.root), "unknown");
});

test("duplicate physical pages and invalid output paths are never treated as idle", async t => {
  const f = await fixture(t); const folder = await f.create("acknowledged");
  f.descriptor.batches[0]!.result = "../../outside.json";
  await fs.writeFile(path.join(folder, "request.json"), JSON.stringify(f.descriptor));
  assert.equal(await durableOcrActivity(f.root), "unknown");
  f.descriptor.batches[0]!.result = "batch-0000.result.json";
  f.descriptor.batches[0]!.pages = [1, 1];
  await fs.writeFile(path.join(folder, "request.json"), JSON.stringify(f.descriptor));
  assert.equal(await durableOcrActivity(f.root), "unknown");
});

test("closed cloud projects retain durable OCR work even with no project currently open", async t => {
  const f = await fixture(t);
  const home = path.join(f.root, "home"), documents = path.join(home, "Documents");
  await fs.mkdir(documents, { recursive: true });
  await f.create("running");
  const project = path.join(documents, "Closed project"); await fs.mkdir(project);
  await fs.rename(path.join(f.root, ".editorlm"), path.join(project, ".editorlm"));
  assert.equal(await cloudSourceActivity(documents, home), "busy");
  const paused = { canStart: () => false };
  assert.equal(await cloudSourceActivity(documents, home, undefined, paused), "busy", "A remote OCR job remains active without funding");
  // The same persisted inventory is read after restart; no remembered root is required.
  assert.equal(await cloudSourceActivity(documents, home), "busy");
});

test("nested and outside-Documents projects retain OCR activity after their editor closes", async t => {
  const f = await fixture(t), home = path.join(f.root, "home"), documents = path.join(home, "Documents");
  await fs.mkdir(documents, { recursive: true });
  await f.create("running");
  let previous = path.join(f.root, ".editorlm");
  for (const root of [path.join(documents, "Cases", "Nested"), path.join(home, "Other projects", "Outside")]) {
    await fs.mkdir(root, { recursive: true });
    const next = path.join(root, ".editorlm"); await fs.rename(previous, next); previous = next;
    assert.equal(await cloudSourceActivity(documents, home), "busy");
    assert.equal(await cloudSourceActivity(documents, home, root), "busy");
  }
});

test("empty cloud folders are idle, while missing or linked libraries are unknown", async t => {
  const f = await fixture(t), home = path.join(f.root, "home"), documents = path.join(home, "Documents");
  assert.equal(await cloudSourceActivity(documents, home), "unknown");
  await fs.mkdir(path.join(documents, "Uninitialized folder"), { recursive: true });
  assert.equal(await cloudSourceActivity(documents, home), "idle");
  const link = path.join(home, "LinkedDocuments");
  await fs.symlink(documents, link, process.platform === "win32" ? "junction" : "dir");
  assert.equal(await cloudSourceActivity(link, home), "unknown");
});

test("hidden projects still count, and linked project folders are unknown", async t => {
  const f = await fixture(t), home = path.join(f.root, "home"), documents = path.join(home, "Documents");
  const hidden = path.join(documents, ".Closed project"); await fs.mkdir(hidden, { recursive: true });
  await f.create("running");
  await fs.rename(path.join(f.root, ".editorlm"), path.join(hidden, ".editorlm"));
  assert.equal(await cloudSourceActivity(documents, home), "busy");
  await fs.rename(path.join(hidden, ".editorlm"), path.join(f.root, ".editorlm"));
  const link = path.join(documents, "Linked project");
  await fs.symlink(hidden, link, process.platform === "win32" ? "junction" : "dir");
  assert.equal(await cloudSourceActivity(documents, home, link), "unknown");
});

test("a queued registry request in a closed project blocks idle without an OCR journal", async t => {
  const f = await fixture(t), home = path.join(f.root, "home"), documents = path.join(home, "Documents");
  const root = path.join(documents, "Closed project");
  const { createHash } = await import("node:crypto");
  const { createSourceLifecycle } = await import("../src/shared/sourceState.js");
  const { emptySourceRegistry, saveSourceRegistry } = await import("../src/sources/sourceRegistry.js");
  const { enqueueSourceProcessingRequest } = await import("../src/sources/sourceProcessingRequests.js");
  await fs.mkdir(path.join(root, "sources"), { recursive: true });
  await fs.writeFile(path.join(root, "sources/a.txt"), "a");
  const digest = createHash("sha256").update("a").digest("hex"), registry = emptySourceRegistry();
  registry.sources["sources/a.txt"] = { ...createSourceLifecycle(digest), sourceSha256: digest, format: "text" };
  await saveSourceRegistry(root, registry, { reconcileProcessing: false });
  await enqueueSourceProcessingRequest(root, "sources/a.txt", { processor: "extract", mode: "ocr", languages: [] });
  assert.equal(await cloudSourceActivity(documents, home), "busy");
  assert.equal(await cloudSourceActivity(documents, home, undefined, { canStart: () => false }), "idle",
    "An unstarted request remains queued but cannot keep an unfunded machine alive");
  let reads = 0;
  assert.equal(await cloudSourceActivity(documents, home, undefined, { canStart: () => ++reads > 1 }), "unknown",
    "A funding transition during metadata observation invalidates idle evidence");
});

test("idle evidence reads metadata only, never source payloads or OCR result contents", async t => {
  const f = await fixture(t); await f.create("acknowledged");
  const nativeFs = createRequire(__filename)("node:fs/promises") as typeof fs, open = nativeFs.open;
  t.mock.method(nativeFs, "open", async (file: Parameters<typeof fs.open>[0], flags: Parameters<typeof fs.open>[1], mode?: number) => {
    assert.ok(!String(file).endsWith(".payload") && !String(file).endsWith(".result.json"));
    return open(file, flags, mode);
  });
  assert.equal(await durableOcrActivity(f.root), "idle");
});

test("a journal changing during observation invalidates idle evidence", async t => {
  const f = await fixture(t); await f.create("acknowledged");
  const nativeFs = createRequire(__filename)("node:fs/promises") as typeof fs, open = nativeFs.open;
  t.mock.method(nativeFs, "open", async (file: Parameters<typeof fs.open>[0], flags: Parameters<typeof fs.open>[1], mode?: number) => {
    const handle = await open(file, flags, mode);
    if (String(file).endsWith(".job.json")) {
      const read = handle.read;
      (handle as any).read = async (...args: any[]) => {
        const result = await Reflect.apply(read, handle, args);
        await fs.writeFile(String(file), "{}");
        return result;
      };
    }
    return handle;
  });
  assert.equal(await durableOcrActivity(f.root), "unknown");
});

test("an accidental library shell cannot hide source work or grant idle", async t => {
  const f = await fixture(t), home = path.join(f.root, "home"), documents = path.join(home, "Documents");
  await fs.mkdir(path.join(documents, ".editorlm"), { recursive: true });
  await fs.writeFile(path.join(documents, ".editorlm/PROJECT_MAP.md"), "preserve this existing marker");
  assert.equal(await cloudSourceActivity(documents, home), "unknown");
  assert.equal(await fs.readFile(path.join(documents, ".editorlm/PROJECT_MAP.md"), "utf8"), "preserve this existing marker");
});
