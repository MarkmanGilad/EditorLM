import { submitFixturePageReview, fixtureSourceBinding } from "./projectFixture.js";
import { advanceSourceVersion, createSourceLifecycle } from "../src/shared/sourceState.js";
import { emptySourceRegistry, readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../src/sources/sourceRegistry.js";
import { reconcileSourceIdentities } from "../src/sources/sourceIdentity.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, rename, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ManagedToolService } from "../src/tools/managedToolService.js";

async function fixture(action: (f: { root: string; ocr: string; corrections: string; service: ManagedToolService }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "editorlm-document-review-state-"));
  const ocr = join(root, ".editorlm/processed/fixture/ocr");
  try {
    await mkdir(ocr, { recursive: true });
    await mkdir(join(root, "sources"));
    await mkdir(join(root, ".editorlm/state"));
    await writeFile(join(root, "sources/test.pdf"), "source bytes");
    await writeFile(join(root, ".editorlm/state/source-registry.json"), JSON.stringify({ ...emptySourceRegistry(), sources: { "sources/test.pdf": { ...createSourceLifecycle(createHash("sha256").update("source bytes").digest("hex")), format: "pdf", sourceSha256: createHash("sha256").update("source bytes").digest("hex"), ocrPending: { reviewQueuePath: ".editorlm/processed/fixture/ocr/review-queue.json" } } } }));
    const binding = await fixtureSourceBinding(root, "sources/test.pdf");
    await writeFile(join(ocr, "manifest.json"), JSON.stringify({ sourceBinding: binding, sourcePath: "sources/test.pdf", sourceFingerprint: createHash("sha256").update("source bytes").digest("hex"), pages: [{ page: 1, mode: "ocr" }, { page: 2, mode: "agent-vision" }] }));
    await writeFile(join(ocr, "review-queue.json"), JSON.stringify({ sourceBinding: binding, sourcePath: "sources/test.pdf", items: [{ id: "page-0001", page: 1 }, { id: "page-0002", page: 2 }] }));
    await action({ root, ocr, corrections: join(ocr, "corrections.jsonl"), service: new ManagedToolService(root, async () => {}) });
  } finally { await rm(root, { recursive: true, force: true }); }
}
const source = "sources/test.pdf";

test("page queue labels agent-initiated unresolved decisions and corrected history", async () => fixture(async f => {
  const manifestPath = join(f.ocr, "manifest.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.pages.push({ page: 3, mode: "ocr" });
  await writeFile(manifestPath, JSON.stringify(manifest));
  let version = (await f.service.getSourceReviewQueue(source)).version;
  const first = await f.service.submitSourcePageReview(source, "page-0003", "unresolved", undefined, "Unreadable amount", undefined, version);
  const unresolved = await f.service.getSourceReviewQueue(source, "unresolved");
  assert.equal(unresolved.items.length, 1);
  assert.equal(unresolved.items[0].agentInitiated, true);
  assert.equal(unresolved.items[0].decisionHash, first.decisionHash);
  version = unresolved.version;
  const next = await f.service.submitSourcePageReview(source, "page-0003", "corrected", "Complete verified text", "Amount verified visually", undefined, version);
  assert.equal((await f.service.getSourceReviewQueue(source, "unresolved")).items.length, 0);
  const history = await f.service.getSourceReviewQueue(source, "all", { view: "history" });
  assert.equal(history.items.length, 1);
  assert.equal(history.items[0].agentInitiated, true);
  assert.equal(history.items[0].decisionHash, next.decisionHash);
  assert.equal((await f.service.getSourceReviewQueue(source)).items.length, 2);
}));

test("off-queue corrections and superseding chains preserve exact evidence across both readers", async () => fixture(async f => {
  const manifestPath = join(f.ocr, "manifest.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.pages.push({ page: 3, mode: "ocr" }, { page: 4, mode: "selectable" });
  await writeFile(manifestPath, JSON.stringify(manifest));
  const version = (await f.service.getSourceReviewQueue(source)).version;
  const request = { version, item_id: "page-0003", status: "corrected", reviewed_text: "תיקון מלא", note: "OCR omitted a word" };
  for (const item_id of ["page-3", "page-9999", "page-0004"]) await assert.rejects(f.service.submitSourceReview(source, { ...request, item_id }), { code: "review_item_not_found" });
  await assert.rejects(f.service.submitSourceReview(source, { ...request, status: "confirmed" }), { code: "invalid_review" });
  await assert.rejects(f.service.submitSourceReview(source, { ...request, note: undefined }), { code: "invalid_review" });
  const first = await f.service.submitSourceReview(source, request) as any;
  const firstBytes = await readFile(f.corrections, "utf8");
  assert.equal(first.decisionHash, createHash("sha256").update(firstBytes.trimEnd()).digest("hex"));
  assert.equal(JSON.parse(firstBytes).agentInitiated, true);
  const next = await f.service.submitSourceReview(source, { ...request, reviewed_text: "תיקון שני מלא", supersedes: first.decisionHash }) as any;
  await assert.rejects(f.service.submitSourceReview(source, { ...request, supersedes: first.decisionHash }), { code: "review_decision_stale" });
  await assert.rejects(f.service.submitSourceReview(source, request), (e: any) => e.code === "review_already_submitted" && e.message.includes(next.decisionHash));
  assert.ok((await readFile(f.corrections, "utf8")).startsWith(firstBytes));
  // CRLF terminators are not part of a decision hash.
  await writeFile(f.corrections, (await readFile(f.corrections, "utf8")).replace(/\n/g, "\r\n"));
  assert.equal((await f.service.getSourceReviewQueue(source)).items.length, 2);
  const script = "import sys,runpy,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); m=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py')); print(json.dumps(m['read_corrections'](Path(sys.argv[2]))))";
  const python = JSON.parse((await promisify(execFile)("python", ["-B", "-c", script, resolve("resources/project-shell/tools"), f.corrections])).stdout);
  assert.equal(python["page-0003"].decisionHash, next.decisionHash);
  assert.equal(python["page-0003"]._rawLines.length, 2);
  const before = await readFile(f.corrections);
  await assert.rejects(f.service.submitSourceReview(source, { ...request, item_type: "visual", supersedes: next.decisionHash }), /Invalid review submission/);
  await assert.rejects(f.service.submitSourceReview(source, { ...request, item_type: "proposal", supersedes: next.decisionHash }), /Invalid review submission/);
  assert.deepEqual(await readFile(f.corrections), before);
  await rename(join(f.root, source), join(f.root, "sources/renamed.pdf"));
  await reconcileSourceIdentities(f.root, ["sources/renamed.pdf"]);
  const movedQueue = await f.service.getSourceReviewQueue("sources/renamed.pdf");
  assert.equal(movedQueue.items.length, 2);
  await f.service.submitSourceReview("sources/renamed.pdf", { ...request, version: movedQueue.version, supersedes: next.decisionHash });
  // Restore only the current source path for the independent user-origin assertion below.
  await rename(join(f.root, "sources/renamed.pdf"), join(f.root, source));
  await reconcileSourceIdentities(f.root, [source]);
  request.version = (await f.service.getSourceReviewQueue(source)).version;
  await f.service.submitSourceReview(source, { ...request, item_id: "page-0001", text_origin: "user_supplied_unverified" });
  await assert.rejects(f.service.submitSourceReview(source, { ...request, item_id: "page-0001" }), { code: "review_decision_user_supplied" });
}));

test("review budgets clamp, incomplete completion is read-only, and invalid revisions are distinct", async () => fixture(async f => {
  for (const limit of [50, 51, 100]) {
    const page = await f.service.getSourceReviewQueue(source, "all", { limit });
    assert.deepEqual(page.appliedLimits, limit === 50 ? undefined : { limit: 50 });
  }
  for (const limit of [0, 1.5]) await assert.rejects(f.service.getSourceReviewQueue(source, "all", { limit }), /limit/);
  const version = (await f.service.getSourceReviewQueue(source)).version;
  for (const [reviewRevision, code] of [[undefined, "review_revision_missing"], [4, "review_revision_missing"], ["bad", "invalid_review_version"], ["0".repeat(64), "stale_ocr_state"]]) {
    await assert.rejects(f.service.submitSourcePageReview(source, "page-0001", "confirmed", undefined, undefined, undefined, { ...version, reviewRevision }), { code });
  }
  const registryPath = join(f.root, ".editorlm/state/source-registry.json"), before = await readFile(registryPath);
  await assert.rejects(f.service.completeSourceReview(source), (e: any) => e.code === "ocr_review_incomplete" && /page-0001, page-0002/.test(e.message));
  assert.deepEqual(await readFile(registryPath), before);
  await assert.rejects(readFile(f.corrections), { code: "ENOENT" });
}));

test("unprepared OCR distinguishes active extraction or completion, failure, and no start", async () => fixture(async f => {
  const registryPath = join(f.root, ".editorlm/state/source-registry.json"), registry = JSON.parse(await readFile(registryPath, "utf8"));
  const record = registry.sources[source]; delete record.ocrPending;
  const save = () => writeFile(registryPath, JSON.stringify(registry));
  await save(); await assert.rejects(f.service.getSourceReviewQueue(source), { code: "ocr_not_started" });
  record.lastAttempt = { at: new Date().toISOString(), outcome: "failed", error: "fixture" };
  await save(); await assert.rejects(f.service.getSourceReviewQueue(source), { code: "ocr_failed" });
  for (const domain of ["extraction", "completion"]) {
    const now = new Date().toISOString();
    record.activeOperations = { [domain]: { sourceId: record.sourceId, versionId: record.currentVersion, sourceSha256: record.sourceSha256,
      canonicalRevision: 0, operationId: "fixture", ownerId: "fixture", ownerPid: process.pid, startedAt: now, heartbeatAt: now } };
    await save(); await assert.rejects(f.service.getSourceReviewQueue(source), { code: "ocr_in_progress" });
  }
}));

test("both correction readers reject invalid text origins without hiding review work", async () => fixture(async f => {
  const script = "import sys,runpy,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); m=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py')); print(json.dumps(m['read_corrections'](Path(sys.argv[2]))))";
  const readPython = () => promisify(execFile)("python", ["-c", script, resolve("resources/project-shell/tools"), f.corrections]);
  for (const itemId of ["page-0001", "page-0002"]) {
    for (const status of ["confirmed", "corrected", "unresolved"]) {
      for (const textOrigin of ["original_verified", "user_supplied_unverified", "unknown", null, [], {}]) {
        const row = { sourceBinding: await fixtureSourceBinding(f.root, source), itemId, status, textOrigin, reviewedText: "Complete text", note: "Missing words" };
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
  await writeFile(join(f.ocr, "review-queue.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(f.root, source), sourcePath: source,
    items: [1, 2, 3].map(page => ({ id: `page-000${page}`, page })) }));
  await submitFixturePageReview(f.service, source, "page-0002", "unresolved", "Readable portion", "Missing words");
  await submitFixturePageReview(f.service, source, "page-0003", "corrected", "Complete third page");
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
  await submitFixturePageReview(f.service, source, "page-0002", "corrected", "Complete second page");
  await assert.rejects(f.service.getSourceReviewQueue(source, "all", { cursor: first.nextCursor }), /queue changed/);
  assert.deepEqual((await f.service.getSourceReviewQueue(source, "all")).items.map((i: any) => i.itemId), ["page-0001"]);
  await assert.rejects(f.service.getSourceReviewQueue(source, "history"), /pending, unresolved or all/);
}));

test("review submission is mode-aware and rejected vision confirmation does not write", async () => fixture(async f => {
  await f.service.submitSourceReview(source, { version: (await f.service.getSourceReviewQueue(source)).version, item_id: "page-0001", status: "confirmed" });
  const before = await readFile(f.corrections, "utf8");
  await assert.rejects(submitFixturePageReview(f.service, source, "page-0002", "confirmed"), /Agent-vision requires/);
  assert.equal(await readFile(f.corrections, "utf8"), before);
  for (const mixed of [{ items: [] }, { element_id: "foreign" }, { operation: "complete_source_review" }]) {
    await assert.rejects(f.service.submitSourceReview(source, { item_id: "page-0002", status: "corrected", reviewed_text: "Complete", ...mixed }), /Invalid review submission/);
    assert.equal(await readFile(f.corrections, "utf8"), before);
  }
  const queue = await f.service.getSourceReviewQueue(source) as any;
  assert.deepEqual(queue.items.map((i: any) => i.id), ["page-0002"]);
  await submitFixturePageReview(f.service, source, "page-0002", "corrected", "Complete page transcription");
  assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 0);
}));

for (const status of ["corrected", "unresolved"] as const) {
  test(`legacy vision confirmed can be repaired as ${status} in both readers`, async () => fixture(async f => {
    const old = JSON.stringify({ sourceBinding: await fixtureSourceBinding(f.root, source), itemId: "page-0002", status: "confirmed" }) + "\n";
    await writeFile(f.corrections, old);
    assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 2);
    await submitFixturePageReview(f.service, source, "page-0002", status, "Readable page", status === "unresolved" ? "Missing words" : undefined);
    assert.ok((await readFile(f.corrections, "utf8")).startsWith(old));
    assert.equal((await f.service.getSourceReviewQueue(source) as any).items.length, 1);
    assert.equal((await f.service.getSourceUnresolvedPages(source)).items.length, status === "unresolved" ? 1 : 0);
    const script = "import sys,runpy,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); m=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py')); print(json.dumps(m['read_corrections'](Path(sys.argv[2]))))";
    const result = await promisify(execFile)("python", ["-c", script, resolve("resources/project-shell/tools"), f.corrections]);
    assert.equal(JSON.parse(result.stdout)["page-0002"].status, status);
  }));
}

test("unknown identity, malformed corrections, stale source and mismatched queue fail explicitly", async () => fixture(async f => {
  await writeFile(f.corrections, JSON.stringify({ sourceBinding: await fixtureSourceBinding(f.root, source), itemId: "page-9999", status: "unresolved", note: "Unknown" }) + "\n");
  await assert.rejects(f.service.getSourceUnresolvedPages(source), /Invalid OCR correction/);
  await writeFile(f.corrections, "not json\n");
  await assert.rejects(f.service.getSourceReviewQueue(source), /OCR review state is invalid/);
  await writeFile(f.corrections, "");
  await writeFile(join(f.ocr, "review-queue.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(f.root, source), sourcePath: source, items: [{ id: "page-0002", page: 1 }] }));
  await assert.rejects(f.service.getSourceReviewQueue(source), /identity is invalid/);
  await writeFile(join(f.root, source), "changed source");
  await assert.rejects(f.service.getSourceReviewQueue(source), /source changed/);
}));

test("concurrent submissions serialize without duplicate correction history", async () => fixture(async f => {
  const attempts = await Promise.allSettled([
    submitFixturePageReview(f.service, source, "page-0002", "corrected", "First transcription"),
    submitFixturePageReview(f.service, source, "page-0002", "corrected", "Second transcription"),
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


test("old OCR review cannot cross an identity replacement or a return to identical bytes in a later version", async () => fixture(async f => {
  const registryPath = join(f.root, ".editorlm/state/source-registry.json");
  const original = await readFile(registryPath, "utf8");
  const version = (await f.service.getSourceReviewQueue(source)).version;
  const python = `import sys,runpy,json
from pathlib import Path
sys.path.insert(0,sys.argv[1]);m=runpy.run_path(str(Path(sys.argv[1])/'ocr-source.py'))
root=Path(sys.argv[2]);source=sys.argv[3]
m['complete_review'](root,source,root/source,json.loads((root/'.editorlm/state/source-registry.json').read_text()))`;
  for (const change of ["identity", "version"] as const) {
    const registry = JSON.parse(original), record = registry.sources[source];
    if (change === "identity") Object.assign(record, createSourceLifecycle(record.sourceSha256));
    else { advanceSourceVersion(record, "0".repeat(64)); advanceSourceVersion(record, record.sourceSha256); }
    const changed = JSON.stringify(registry);
    await writeFile(registryPath, changed);
    await assert.rejects(f.service.getSourceReviewQueue(source), /identity or content version changed/);
    await assert.rejects(f.service.submitSourcePageReview(source, "page-0001", "confirmed", undefined, undefined, undefined, version), /identity or content version changed/);
    await assert.rejects(promisify(execFile)("python", ["-B", "-c", python, resolve("resources/project-shell/tools"), f.root, source]), /identity or content version changed/);
    assert.equal(await readFile(registryPath, "utf8"), changed);
    await assert.rejects(readFile(f.corrections), { code: "ENOENT" });
  }
}));

test("page submission requires the exact current queue generation and preserves state on stale requests", async () => fixture(async f => {
  const original = (await f.service.getSourceReviewQueue(source)).version;
  const target = join(f.ocr, "manifest.json"), manifest = JSON.parse(await readFile(target, "utf8"));
  manifest.createdAt = "2026-09-19T13:00:00Z";
  await writeFile(target, JSON.stringify(manifest));
  await assert.rejects(f.service.submitSourcePageReview(source, "page-0001", "confirmed", undefined, undefined, undefined, original), /review version changed/);
  await assert.rejects(f.service.submitSourcePageReview(source, "page-0001", "confirmed"), { code: "review_revision_missing" });
  await assert.rejects(readFile(f.corrections), { code: "ENOENT" });
  const current = (await f.service.getSourceReviewQueue(source)).version;
  await f.service.submitSourcePageReview(source, "page-0001", "confirmed", undefined, undefined, undefined, current);
  const saved = JSON.parse((await readFile(f.corrections, "utf8")).trim());
  assert.deepEqual(saved.sourceBinding, await fixtureSourceBinding(f.root, source));
}));

test("OCR rename preserves the review decisions and old artifacts with a freshly bound queue", async () => fixture(async f => {
  await submitFixturePageReview(f.service, source, "page-0001", "confirmed");
  const before = (await f.service.getSourceReviewQueue(source, "all")).version;
  const snapshots = await Promise.all(["manifest.json", "review-queue.json", "corrections.jsonl"].map(name => readFile(join(f.ocr, name))));
  const moved = "sources/renamed.pdf";
  await rename(join(f.root, source), join(f.root, moved));
  await reconcileSourceIdentities(f.root, [moved]);
  const queue = await f.service.getSourceReviewQueue(moved, "all");
  assert.equal(queue.version.sourceId, before.sourceId);
  assert.equal(queue.version.canonicalRevision, before.canonicalRevision);
  assert.notEqual(queue.version.reviewRevision, before.reviewRevision);
  const history = await f.service.getSourceReviewQueue(moved, "all", { view: "history" });
  assert.equal(history.items.find((item: any) => item.itemId === "page-0001")!.status, "confirmed");
  await assert.rejects(f.service.submitSourcePageReview(moved, "page-0002", "corrected", "Reviewed page", undefined, "original_verified", before), /review version changed/);
  await submitFixturePageReview(f.service, moved, "page-0002", "corrected", "Reviewed page");
  assert.deepEqual(await Promise.all(["manifest.json", "review-queue.json", "corrections.jsonl"].map(name => readFile(join(f.ocr, name)))), snapshots);
  assert.equal((await readSourceRegistry(f.root)).sources[source], undefined);
}));

test("a missing OCR queue during relocation keeps valid canonical text usable and completion pending", async () => fixture(async f => {
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  const canonical = ".editorlm/processed/fixture/canonical.md", mapPath = ".editorlm/processed/fixture/locations.json";
  await writeFile(join(f.root, canonical), "Usable transcription.\n");
  const binding = await fixtureSourceBinding(f.root, source);
  const map = JSON.stringify({ schemaVersion: 4, format: "pdf", pageCount: 2, sourcePath: source, sourceSha256: binding.sourceSha256,
    canonicalTextSha256: digest("Usable transcription.\n"), entries: [{ sourceLocation: "page[1]", pageNumber: 1, parsedTextLineStart: 1, parsedTextLineEnd: 1 }] });
  await writeFile(join(f.root, mapPath), map);
  await withRegistryLock(f.root, async () => {
    const registry = await readSourceRegistry(f.root);
    registry.sources[source]!.lastProcessed = { sourceSha256: binding.sourceSha256, canonicalTextSha256: digest("Usable transcription.\n"), parsedTextPath: canonical, locationMapPath: mapPath, locationMapSha256: digest(map), ocrReviewStatus: "pending", ocrRequiredReviewCount: 2 };
    await saveSourceRegistry(f.root, registry);
  });
  await unlink(join(f.ocr, "review-queue.json"));
  const moved = "sources/renamed.pdf";
  await rename(join(f.root, source), join(f.root, moved));
  await reconcileSourceIdentities(f.root, [moved]);
  const record = (await readSourceRegistry(f.root)).sources[moved]!;
  assert.equal(record.sourceId, binding.sourceId);
  assert.equal(record.relocationRecovery.canonical, false);
  assert.equal(record.relocationRecovery.ocr, true);
  assert.equal(record.versions.v1.domains.completion.status, "pending");
  assert.equal((await inspectCanonicalTextReadiness(f.root, moved)).usableText, true);
  assert.equal(await readFile(join(f.root, canonical), "utf8"), "Usable transcription.\n");
}));
