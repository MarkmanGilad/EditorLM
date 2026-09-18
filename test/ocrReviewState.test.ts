import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ManagedToolService } from "../src/tools/managedToolService.js";

async function fixture(action: (f: { root: string; ocr: string; corrections: string; service: ManagedToolService }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "editorlm-review-state-"));
  const ocr = join(root, ".editorlm/processed/fixture/ocr");
  try {
    await mkdir(ocr, { recursive: true });
    await mkdir(join(root, "sources"));
    await mkdir(join(root, ".editorlm/state"));
    await writeFile(join(root, "sources/test.pdf"), "source bytes");
    await writeFile(join(root, ".editorlm/state/source-registry.json"), JSON.stringify({ schemaVersion: 1, sources: { "sources/test.pdf": { format: "pdf", sourceSha256: createHash("sha256").update("source bytes").digest("hex"), ocrPending: { reviewQueuePath: ".editorlm/processed/fixture/ocr/review-queue.json" } } } }));
    await writeFile(join(ocr, "manifest.json"), JSON.stringify({ sourcePath: "sources/test.pdf", sourceFingerprint: createHash("sha256").update("source bytes").digest("hex"), pages: [{ page: 1, mode: "ocr" }, { page: 2, mode: "agent-vision" }] }));
    await writeFile(join(ocr, "review-queue.json"), JSON.stringify({ sourcePath: "sources/test.pdf", items: [{ id: "page-0001", page: 1 }, { id: "page-0002", page: 2 }] }));
    await action({ root, ocr, corrections: join(ocr, "corrections.jsonl"), service: new ManagedToolService(root, async () => {}) });
  } finally { await rm(root, { recursive: true, force: true }); }
}
const source = "sources/test.pdf";

test("both correction readers reject invalid text origins without hiding review work", async () => fixture(async f => {
  const script = "import sys,runpy,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); m=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py')); print(json.dumps(m['read_corrections'](Path(sys.argv[2]))))";
  const readPython = () => promisify(execFile)("python", ["-c", script, resolve("resources/project-shell/tools"), f.corrections]);
  for (const itemId of ["page-0001", "page-0002"]) {
    for (const status of ["confirmed", "corrected", "unresolved"]) {
      for (const textOrigin of ["original_verified", "user_supplied_unverified", "unknown", null, [], {}]) {
        const row = { itemId, status, textOrigin, reviewedText: "Complete text", note: "Missing words" };
        const content = JSON.stringify(row) + "\n";
        await writeFile(f.corrections, content);
        const valid = textOrigin === "original_verified" || textOrigin === "user_supplied_unverified" && status === "corrected";
        if (valid) {
          await f.service.getSourceReviewQueue(source);
          assert.equal(JSON.parse((await readPython()).stdout)[itemId].textOrigin, textOrigin);
        } else {
          await assert.rejects(f.service.getSourceReviewQueue(source), { code: "invalid_ocr_state", message: /invalid text origin/ });
          await assert.rejects(readPython(), /invalid text origin/);
        }
        assert.equal(await readFile(f.corrections, "utf8"), content);
      }
    }
  }
}));

test("queue filters are a disjoint work union, exclude completed history and retain version identity", async () => fixture(async f => {
  const manifestPath = join(f.ocr, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.pages.push({ page: 3, mode: "ocr" });
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(f.ocr, "review-queue.json"), JSON.stringify({ sourcePath: source,
    items: [1, 2, 3].map(page => ({ id: `page-000${page}`, page })) }));
  await f.service.submitSourcePageReview(source, "page-0002", "unresolved", "Readable portion", "Missing words");
  await f.service.submitSourcePageReview(source, "page-0003", "corrected", "Complete third page");
  const pending = await f.service.getSourceReviewQueue(source);
  const unresolved = await f.service.getSourceReviewQueue(source, "unresolved");
  const all = await f.service.getSourceReviewQueue(source, "all");
  assert.deepEqual(pending.items.map((i: any) => i.itemId), ["page-0001"]);
  assert.deepEqual(unresolved.items.map((i: any) => [i.itemId, i.mode, i.status, i.hasReviewedText]),
    [["page-0002", "agent-vision", "unresolved", true]]);
  assert.deepEqual(all.items.map((i: any) => i.itemId), ["page-0001", "page-0002"]);
  assert.equal(all.source, source);
  assert.equal(all.version.sourceSha256, manifest.sourceFingerprint);
  assert.match(all.version.reviewRevision, /^[a-f0-9]{64}$/);
  assert.deepEqual(pending.version, unresolved.version);
  for (const item_type of ["page", "visual", "all"]) {
    for (const status of ["pending", "unresolved", "all"]) {
      const result = await f.service.getSourceReviewQueue(source, status, { item_type });
      assert.equal(result.items.length, item_type === "visual" ? 0 : status === "all" ? 2 : 1);
    }
  }
  const first = await f.service.getSourceReviewQueue(source, "all", { limit: 1 });
  assert.ok(first.nextCursor);
  assert.equal((await f.service.getSourceReviewQueue(source, "all", { limit: 1, cursor: first.nextCursor })).items[0].itemId, "page-0002");
  const history = await f.service.getSourceReviewQueue(source, "pending", { view: "history" });
  assert.deepEqual(history.items.map((i: any) => i.itemId), ["page-0003"]);
  await f.service.submitSourcePageReview(source, "page-0002", "corrected", "Complete second page");
  await assert.rejects(f.service.getSourceReviewQueue(source, "all", { cursor: first.nextCursor }), /queue changed/);
  assert.deepEqual((await f.service.getSourceReviewQueue(source, "all")).items.map((i: any) => i.itemId), ["page-0001"]);
  await assert.rejects(f.service.getSourceReviewQueue(source, "history"), /pending, unresolved or all/);
}));

test("review submission is mode-aware and rejected vision confirmation does not write", async () => fixture(async f => {
  await f.service.submitSourceReview(source, { item_id: "page-0001", status: "confirmed" });
  const before = await readFile(f.corrections, "utf8");
  await assert.rejects(f.service.submitSourcePageReview(source, "page-0002", "confirmed"), /Agent-vision requires/);
  assert.equal(await readFile(f.corrections, "utf8"), before);
  for (const mixed of [{ items: [] }, { element_id: "foreign" }, { operation: "complete_source_review" }]) {
    await assert.rejects(f.service.submitSourceReview(source, { item_id: "page-0002", status: "corrected", reviewed_text: "Complete", ...mixed }), /Invalid review submission/);
    assert.equal(await readFile(f.corrections, "utf8"), before);
  }
  const queue = await f.service.getSourceReviewQueue(source) as any;
  assert.deepEqual(queue.items.map((i: any) => i.id), ["page-0002"]);
  await f.service.submitSourcePageReview(source, "page-0002", "corrected", "Complete page transcription");
  assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 0);
}));

for (const status of ["corrected", "unresolved"] as const) {
  test(`legacy vision confirmed can be repaired as ${status} in both readers`, async () => fixture(async f => {
    const old = JSON.stringify({ itemId: "page-0002", status: "confirmed" }) + "\n";
    await writeFile(f.corrections, old);
    assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 2);
    await f.service.submitSourcePageReview(source, "page-0002", status, "Readable page", status === "unresolved" ? "Missing words" : undefined);
    assert.ok((await readFile(f.corrections, "utf8")).startsWith(old));
    assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 1);
    assert.equal((await f.service.getSourceUnresolvedPages(source)).items.length, status === "unresolved" ? 1 : 0);
    const script = "import sys,runpy,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); m=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py')); print(json.dumps(m['read_corrections'](Path(sys.argv[2]))))";
    const result = await promisify(execFile)("python", ["-c", script, resolve("resources/project-shell/tools"), f.corrections]);
    assert.equal(JSON.parse(result.stdout)["page-0002"].status, status);
  }));
}

test("unknown identity, malformed corrections, stale source and mismatched queue fail explicitly", async () => fixture(async f => {
  await writeFile(f.corrections, JSON.stringify({ itemId: "page-9999", status: "unresolved", note: "Unknown" }) + "\n");
  await assert.rejects(f.service.getSourceUnresolvedPages(source), /Invalid OCR correction/);
  await writeFile(f.corrections, "not json\n");
  await assert.rejects(f.service.getSourceReviewQueue(source), /OCR review state is invalid/);
  await writeFile(f.corrections, "");
  await writeFile(join(f.ocr, "review-queue.json"), JSON.stringify({ sourcePath: source, items: [{ id: "page-0002", page: 1 }] }));
  await assert.rejects(f.service.getSourceReviewQueue(source), /identity is invalid/);
  await writeFile(join(f.root, source), "changed source");
  await assert.rejects(f.service.getSourceReviewQueue(source), /source changed/);
}));

test("concurrent submissions serialize without duplicate correction history", async () => fixture(async f => {
  const attempts = await Promise.allSettled([
    f.service.submitSourcePageReview(source, "page-0002", "corrected", "First transcription"),
    f.service.submitSourcePageReview(source, "page-0002", "corrected", "Second transcription"),
  ]);
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await readFile(f.corrections, "utf8")).trim().split("\n").length, 1);
  assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 1);
}));

test("Python OCR and TypeScript review use the same cross-process lock", async () => fixture(async f => {
  const lockRoot = join(f.root, ".editorlm/ocr-review-locks", createHash("sha256").update(source).digest("hex"));
  const ready = join(f.root, "lock-ready");
  const release = join(f.root, "lock-release");
  const script = [
    "import sys,time",
    "from pathlib import Path",
    "sys.path.insert(0,sys.argv[1])",
    "from registry_state import registry_lock",
    "with registry_lock(Path(sys.argv[2])):",
    "    Path(sys.argv[3]).write_text('ready')",
    "    deadline=time.monotonic()+5",
    "    while not Path(sys.argv[4]).exists() and time.monotonic()<deadline: time.sleep(0.01)",
  ].join("\n");
  const process = promisify(execFile)("python", ["-c", script, resolve("resources/project-shell/tools"), lockRoot, ready, release]);
  try {
    const deadline = Date.now() + 3000;
    while (await readFile(ready, "utf8").catch(() => "") !== "ready") {
      assert.ok(Date.now() < deadline, "Python acquired the shared lock");
      await new Promise(r => setTimeout(r, 10));
    }
    let finished = false;
    const read = f.service.getSourceReviewQueue(source).then(v => { finished = true; return v; });
    await new Promise(r => setTimeout(r, 60));
    assert.equal(finished, false);
    await writeFile(release, "release");
    assert.equal((await read as any).items.length, 2);
  } finally {
    await writeFile(release, "release");
    await process;
  }
}));
