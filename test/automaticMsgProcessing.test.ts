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
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { SourceEmbeddingMaintenance } from "../src/embedding/sourceEmbeddingMaintenance.js";
import { chunkSource } from "../src/embedding/chunker.js";

const run = promisify(execFile);
const runtime = process.env.EDITORLM_TEST_PYTHON ?? (process.platform === "win32"
  ? path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe")
  : path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME ?? "", ".local/share"), "EditorLM/runtime/python-3.12.10/bin/python3"));
const converter = path.resolve("resources/project-shell/tools/msg-converter.cjs");

test("automatic MSG routing keeps reserved sources and unrelated opaque files out of conversion", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-msg-queue-"));
  try {
    await initializeTestProject(root);
    for (const source of ["sources/message.MSG", "sources/unknown.bin", "sources/starter/email.msg", "sources/~$busy.msg"]) {
      await fs.mkdir(path.dirname(path.join(root, source)), { recursive: true });
      await fs.writeFile(path.join(root, source), "synthetic registration fixture");
    }
    await processExistingBasicTextSources(root);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 1);
    const records = (await readSourceRegistry(root)).sources;
    assert.equal(records["sources/message.MSG"]!.extractionRequest.processor, "convert_msg");
    assert.equal(records["sources/unknown.bin"]!.extractionRequest, undefined);
    assert.equal(records["sources/starter/email.msg"], undefined);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
    const service = new ManagedToolService(root, async () => {});
    (service as any).processingQueue = () => ({ submit: async (_source: string, input: any) => input });
    assert.equal((await service.extractSource("sources/message.MSG") as any).processor, "convert_msg");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("bundled MSG parser keeps Hebrew, duplicate attachment names, bytes and CID image links", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-msg-parser-"));
  try {
    for (const fixture of ["basic", "inline", "nested"]) {
      const output = path.join(root, fixture);
      await run(process.execPath, [converter, path.resolve(`test/fixtures/email-${fixture}.msg`), output, "הודעה.msg"]);
      const markdown = await fs.readFile(path.join(output, "email.md"), "utf8");
      assert.match(markdown, /בדיקת מייל/);
      assert.match(markdown, /sender@example.invalid/);
      assert.match(markdown, /הודעה.msg/);
      const attachments = await fs.readdir(path.join(output, "attachments"));
      assert.ok(attachments.every(name => !/[\\/]/.test(name)));
      if (fixture === "basic") {
        assert.match(markdown, /Amount -125\.75; rate 17\.5%/);
        assert.equal(attachments.length, 2);
        assert.notEqual(attachments[0], attachments[1]);
        assert.equal(await fs.readFile(path.join(output, "attachments", attachments[0]!), "utf8"), "תוכן צרופה ראשונה\n17.5%");
        assert.equal(await fs.readFile(path.join(output, "attachments", attachments[1]!), "utf8"), "Second attachment -125.75");
      } else if (fixture === "inline") {
        assert.match(markdown, /שלום עולם/);
        assert.match(markdown, /!\[תמונה\]\(attachments\/0001-image.png\)/);
        assert.ok((await fs.readFile(path.join(output, "attachments", attachments[0]!))).subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")));
      }
    }
    const bad = path.join(root, "invalid.msg"); await fs.writeFile(bad, "not an Outlook message");
    await assert.rejects(run(process.execPath, [converter, bad, path.join(root, "invalid"), "invalid.msg"]));
    assert.equal(await fs.access(path.join(root, "invalid")).then(() => true, () => false), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("MSG conversion protects originals, fencing, output conflicts and interrupted publication", async t => {
  if (!await fs.access(runtime).then(() => true, () => false)) { t.skip("Installed Python runtime required"); return; }
  await run(runtime, ["-B", "test/msg_conversion_test.py"], { timeout: 60_000 });
});

test("inline MSG images keep ordinary visual review and OCR while the body is embeddable", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-msg-images-"));
  try {
    await initializeTestProject(root);
    const output = path.join(root, "sources/message.msg-export");
    await run(process.execPath, [converter, path.resolve("test/fixtures/email-inline.msg"), output, "message.msg"]);
    await fs.writeFile(path.join(output, "attachments/0002-unknown.bin"), "unsupported attachment");
    await processExistingBasicTextSources(root);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 1);
    const records = (await readSourceRegistry(root)).sources;
    const body = records["sources/message.msg-export/email.md"]!;
    assert.equal(body.versions[body.currentVersion].domains.completion.status, "pending");
    assert.equal(records["sources/message.msg-export/attachments/0001-image.png"]!.extractionRequest.processor, "ocr");
    assert.equal(records["sources/message.msg-export/attachments/0002-unknown.bin"]!.extractionRequest, undefined);
    const sources = await loadEmbeddableSources(root);
    assert.deepEqual(sources.map(item => item.relativePath), ["sources/message.msg-export/email.md"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const fixture of ["basic", "nested"]) test(`${fixture} MSG flows through ordinary source processing and embedding without viewer or watcher delivery`, async t => {
  if (!await fs.access(runtime).then(() => true, () => false)) { t.skip("Installed Python runtime required"); return; }
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-msg-live-"));
  const source = "sources/מייל.MSG";
  const expectedCount = fixture === "basic" ? 3 : 4;
  try {
    await initializeTestProject(root);
    const original = await fs.readFile(`test/fixtures/email-${fixture}.msg`);
    await fs.writeFile(path.join(root, source), original);
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw Error("No viewer required"); });
    await service.resumeSourceProcessing();
    const deadline = Date.now() + 45_000;
    for (;;) {
      const records = Object.values((await readSourceRegistry(root)).sources);
      const failed = records.find(record => record.versions[record.currentVersion].domains.extraction.status === "failed");
      if (failed) assert.fail(failed.lastAttempt?.error || JSON.stringify(failed.versions[failed.currentVersion].domains.extraction));
      if (records.length === expectedCount && records.every(record => !record.extractionRequest && !record.activeOperations?.extraction && record.lastProcessed?.canonicalTextSha256)) break;
      assert.ok(Date.now() < deadline, "MSG automatic processing did not settle");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const sources = await loadEmbeddableSources(root);
    assert.equal(sources.length, expectedCount);
    for (const item of sources) {
      assert.ok(item.relativePath.startsWith("sources/מייל.msg-export/"));
      const chunks = chunkSource(item);
      assert.ok(chunks.length > 0);
      assert.ok(chunks.every(chunk => chunk.sourcePath === item.relativePath
        && chunk.lineStart >= 1 && chunk.lineEnd >= chunk.lineStart));
    }
    assert.ok(sources.some(item => item.text.includes("תוכן צרופה ראשונה")));
    assert.equal(await fs.access(path.join(root, source)).then(() => true, () => false), false);
    const archive = path.join(root, ".editorlm/excluded/msg-originals");
    const receipts = await Promise.all((await fs.readdir(archive)).map(async key => JSON.parse(await fs.readFile(path.join(archive, key, "conversion.json"), "utf8"))));
    const own = receipts.find(row => row.source === source);
    assert.ok(own);
    assert.deepEqual(await fs.readFile(path.join(root, own.archive)), original);
    const embedded: string[] = [];
    const coordinator = new SourceEmbeddingMaintenance(root, async () => true, async selected => {
      assert.equal((await loadEmbeddableSources(root, [selected])).length, 1);
      embedded.push(selected); return { status: "finished" };
    });
    try { await coordinator.wake(); await coordinator.wake(); }
    finally { coordinator.dispose(); }
    assert.deepEqual(embedded.sort(), sources.map(item => item.relativePath).sort());
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
  } finally {
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
});
