import { createSourceLifecycle } from "../src/shared/sourceState.js";
import assert from "node:assert/strict";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import test from "node:test";
import { getVisualReview, submitVisualReview } from "../src/sources/visualReview.js";
import { readSourceRegistry, registryRelative, emptySourceRegistry } from "../src/sources/sourceRegistry.js";
import { visualCoverageComplete } from "../src/shared/visualSourceContract.js";
import { submitSourceCoverage } from "../src/sources/sourceCoverage.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

test("visual review publishes immutable typed evidence, preserves per-occurrence gaps and rejects stale replay", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-visual-review-"));
  try {
    const source = "sources/test.ipynb", directory = ".editorlm/processed/test", text = "# Cell 1\n[image: images/x.png]\n";
    const sourceHash = hash("notebook"), canonicalHash = hash(text), assetHash = "a".repeat(64);
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, directory), { recursive: true });
    await fs.mkdir(path.join(root, ".editorlm/state"));
    await fs.writeFile(path.join(root, ".editorlm/state/project-settings.json"), '{"layoutVersion":2}');
    await fs.writeFile(path.join(root, source), "notebook");
    const occurrences = [1, 2].map(n => ({ unitKind: "cell", unitIndex: n, elementId: `cell[${n}]/output[1]`, sourceLocation: `cell[${n}]/output[1]`, outputIndex: 1 }));
    const map = { schemaVersion: 5, format: "notebook", cellCount: 2, sourcePath: source, sourceSha256: sourceHash, canonicalTextSha256: canonicalHash,
      entries: [{ ...occurrences[0], parsedTextLineStart: 1, parsedTextLineEnd: 2 }],
      visualAssets: [{ id: `asset-${assetHash}`, sha256: assetHash, mimeType: "image/png", path: `images/${assetHash}.png`, sizeBytes: 10, occurrences }] };
    const mapText = JSON.stringify(map), mapHash = hash(mapText);
    await fs.writeFile(path.join(root, directory, "parsed-text.txt"), text);
    await fs.writeFile(path.join(root, directory, "location-map.json"), mapText);
    await fs.writeFile(path.join(root, registryRelative), JSON.stringify({ ...emptySourceRegistry(), sources: { [source]: {
      ...createSourceLifecycle(sourceHash), format: "notebook", sourceSha256: sourceHash, lastAttempt: { outcome: "processed" },
      navigation: { complete: true, version: { sourceSha256: sourceHash, canonicalTextSha256: canonicalHash } },
      lastProcessed: { sourceSha256: sourceHash, canonicalTextSha256: canonicalHash, locationMapSha256: mapHash,
        parsedTextPath: `${directory}/parsed-text.txt`, locationMapPath: `${directory}/location-map.json` },
    } } }));
    let queue = await getVisualReview(root, source, undefined, 1);
    const adapter = new ManagedToolService(root, async () => {});
    const paged = await adapter.getSourceReviewQueue(source, "pending", { item_type: "visual", limit: 1 });
    assert.ok(paged.nextCursor);
    assert.equal((await adapter.getSourceReviewQueue(source, "pending", { item_type: "visual", cursor: paged.nextCursor })).items[0].unitIndex, 2);
    await assert.rejects(adapter.getSourceReviewQueue(source, "unresolved", { item_type: "visual", cursor: paged.nextCursor }), /queue changed/);
    assert.equal(queue.pendingCount, 2);
    assert.ok(queue.nextCursor);
    assert.equal((await getVisualReview(root, source, queue.nextCursor)).items[0].unitIndex, 2);
    const first = { version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: occurrences[0]!.elementId, status: "reviewed", note: "Read chart", reviewed_text: "Visual-only result: 42", text_origin: "visual_transcription" };
    const { acquireRegisteredSourceOperation, finishRegisteredSourceOperation } = await import("../src/sources/sourceOperationRegistry.js");
    const { sourceRevision } = await import("../src/shared/sourceState.js");
    const heldRecord = (await readSourceRegistry(root)).sources[source]!;
    const owner = (await acquireRegisteredSourceOperation(root, source, sourceRevision(heldRecord as any), "extraction",
      { ownerId: "visual-review-race", ownerPid: process.pid }))!;
    const originalMap = await fs.readFile(path.join(root, directory, "location-map.json"));
    const originalRegistry = await fs.readFile(path.join(root, registryRelative));
    await assert.rejects(submitVisualReview(root, source, first), /canonical writer is active/);
    assert.deepEqual(await fs.readFile(path.join(root, directory, "location-map.json")), originalMap);
    assert.deepEqual(await fs.readFile(path.join(root, registryRelative)), originalRegistry);
    await finishRegisteredSourceOperation(root, "extraction", owner);
    const published = await submitVisualReview(root, source, first);
    await assert.rejects(adapter.getSourceReviewQueue(source, "pending", { item_type: "visual", cursor: paged.nextCursor }), /queue changed/);
    assert.equal(published.pendingCount, 1);
    const service = new ManagedToolService(root, async () => {});
    for (const item_type of ["page", "visual", "all"]) {
      for (const status of ["pending", "unresolved", "all"]) {
        const filtered = await service.getSourceReviewQueue(source, status, { item_type });
        assert.equal(filtered.items.length, item_type === "page" || status === "unresolved" ? 0 : 1);
      }
    }
    const history = await service.getSourceReviewQueue(source, "pending", { item_type: "visual", view: "history" });
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].itemId, occurrences[0]!.elementId);
    assert.equal(history.items[0].status, "reviewed");
    await assert.rejects(submitVisualReview(root, source, first), /version changed/);
    await assert.rejects(getVisualReview(root, source, queue.nextCursor), /queue changed/);
    let record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.navigation!.stale, true);
    assert.equal(visualCoverageComplete(record), false);
    assert.equal(await fs.readFile(path.join(root, directory, "parsed-text.txt"), "utf8"), text);
    const canonical = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
    assert.match(canonical, /Agent visual transcription: cell\[1\]\/output\[1\]/);
    assert.match(canonical, /Visual-only result: 42/);
    const resultMap = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.locationMapPath), "utf8"));
    const entry = resultMap.entries.at(-1);
    assert.equal(entry.textOrigin, "visual_transcription");
    assert.equal(canonical.split("\n")[entry.parsedTextLineEnd - 1], "Visual-only result: 42");
    queue = await getVisualReview(root, source);
    const repeat = await submitVisualReview(root, source, { ...first, version: queue.version, location_map_sha256: queue.locationMapSha256 });
    assert.ok("unchanged" in repeat && repeat.unchanged);
    const item = { element_id: occurrences[1]!.elementId, status: "not_material", note: "Decorative in its cell." };
    const request = { version: queue.version, location_map_sha256: queue.locationMapSha256 };
    const before = JSON.stringify(await readSourceRegistry(root));
    for (const items of [[], [item, item], [item, { ...item, element_id: "foreign" }]]) {
      await assert.rejects(submitVisualReview(root, source, { ...request, items }));
      assert.equal(JSON.stringify(await readSourceRegistry(root)), before);
    }
    const filesBefore = await fs.readdir(path.join(root, directory));
    const complete = await submitVisualReview(root, source, { ...request, items: [
      { element_id: occurrences[0]!.elementId, status: "reviewed", note: first.note, reviewed_text: first.reviewed_text, text_origin: first.text_origin }, item] });
    const filesAfter = await fs.readdir(path.join(root, directory));
    assert.equal(filesAfter.length - filesBefore.length, 2); // one atomic publication for the whole batch
    assert.equal(complete.pendingCount, 0);
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(visualCoverageComplete(record), true);
    assert.equal(complete.version.canonicalTextSha256, published.version.canonicalTextSha256);
    await submitSourceCoverage(root, source, {
      submission_id: "alternative", version: complete.version, location_map_sha256: complete.locationMapSha256,
      scope: { kind: "whole", context: "Fixture", description: "Whole fixture" }, tool: { name: "Fixture reader", version: "1" },
      domains: ["text", "visuals"].map(domain => ({ id: domain, domain, scanned: true, status: "reviewed", presence: "present", capabilities: ["detect", "extract"], basis: "Fixture inspected", note: "Full fixture", canonicalRanges: [[1, 1]] })),
      results: [{ id: "extra", domain_id: "text", source_location: "document", location_basis: "Only document identity is known",
        text: "Additional alternative content", verification: "Fixture checked", limitations: "No cell location" }],
    });
    queue = await getVisualReview(root, source);
    await submitVisualReview(root, source, { version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: occurrences[1]!.elementId, status: "reviewed", note: "Now inspected", reviewed_text: "Second visual result", text_origin: "visual_description" });
    record = (await readSourceRegistry(root)).sources[source]!;
    const combined = await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8");
    assert.equal((combined.match(/Additional alternative content/g) ?? []).length, 1);
    assert.equal((combined.match(/Visual-only result: 42/g) ?? []).length, 1);
    assert.match(combined, /Second visual result/);
    await fs.writeFile(path.join(root, source), "changed");
    await assert.rejects(getVisualReview(root, source), /changed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const count of [1, 40, 50]) test(`unified visual submission accepts ${count} and rejects invalid batches atomically`, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-visual-batch-"));
  try {
    const source = "sources/batch.ipynb", directory = ".editorlm/processed/batch", text = "# Cell 1\n";
    const sourceSha256 = hash("notebook"), canonicalTextSha256 = hash(text), assetHash = "a".repeat(64);
    await fs.mkdir(path.join(root, "sources"));
    await fs.mkdir(path.join(root, directory), { recursive: true });
    await fs.mkdir(path.join(root, ".editorlm/state"));
    await fs.writeFile(path.join(root, ".editorlm/state/project-settings.json"), '{"layoutVersion":2}');
    await fs.writeFile(path.join(root, source), "notebook");
    const occurrences = Array.from({ length: 51 }, (_, index) => ({ unitKind: "cell", unitIndex: index + 1,
      elementId: `cell[${index + 1}]/output[1]`, sourceLocation: `cell[${index + 1}]/output[1]`, outputIndex: 1 }));
    const map = { schemaVersion: 5, format: "notebook", cellCount: 51, sourcePath: source, sourceSha256, canonicalTextSha256,
      entries: [{ ...occurrences[0], parsedTextLineStart: 1, parsedTextLineEnd: 1 }],
      visualAssets: [{ id: `asset-${assetHash}`, sha256: assetHash, mimeType: "image/png", path: `images/${assetHash}.png`, sizeBytes: 10, occurrences }] };
    const mapText = JSON.stringify(map);
    await fs.writeFile(path.join(root, directory, "parsed-text.txt"), text);
    await fs.writeFile(path.join(root, directory, "location-map.json"), mapText);
    await fs.writeFile(path.join(root, registryRelative), JSON.stringify({ ...emptySourceRegistry(), sources: { [source]: {
      ...createSourceLifecycle(sourceSha256), format: "notebook", sourceSha256, lastAttempt: { outcome: "processed" },
      lastProcessed: { sourceSha256, canonicalTextSha256, locationMapSha256: hash(mapText),
        parsedTextPath: `${directory}/parsed-text.txt`, locationMapPath: `${directory}/location-map.json` },
    } } }));
    const service = new ManagedToolService(root, async () => {});
    const queue = await service.getSourceReviewQueue(source, "all", { item_type: "visual", limit: 50 });
    const base = { item_type: "visual", version: queue.version, location_map_sha256: queue.locationMapSha256 };
    const items = occurrences.map(item => ({ element_id: item.elementId, status: "reviewed", note: "Inspected",
      reviewed_text: `Evidence ${item.unitIndex}`, text_origin: "visual_description" }));
    const before = await fs.readFile(path.join(root, registryRelative), "utf8");
    const files = await fs.readdir(path.join(root, directory));
    for (const bad of [items, [items[0], items[0]], [items[0], { ...items[1], element_id: "foreign" }],
      [items[0], { ...items[1], source: "sources/other.ipynb" }]]) {
      await assert.rejects(service.submitSourceReview(source, { ...base, items: bad }));
      assert.equal(await fs.readFile(path.join(root, registryRelative), "utf8"), before);
      assert.deepEqual(await fs.readdir(path.join(root, directory)), files);
    }
    await service.submitSourceReview(source, { ...base, items: items.slice(0, count) });
    const remaining = await service.getSourceReviewQueue(source, "all", { item_type: "visual", limit: 50 });
    assert.equal(remaining.pendingCount, 51 - count);
    const history = await service.getSourceReviewQueue(source, "all", { item_type: "visual", view: "history", limit: 50 });
    assert.equal(history.items.length, count);
    const saved = await fs.readFile(path.join(root, registryRelative), "utf8");
    await assert.rejects(service.submitSourceReview(source, { ...base, items: [items[count]] }), /version changed/);
    assert.equal(await fs.readFile(path.join(root, registryRelative), "utf8"), saved);
    for (const failure of ["write", "source-change"]) {
      const native = require("node:fs/promises");
      const write = native.writeFile;
      const spy = t.mock.method(native, "writeFile", async (target: any, data: any, options: any) => {
        if (/location-map\.[a-f0-9-]+\.json$/.test(String(target))) {
          if (failure === "write") throw new Error("injected publication failure");
          await write(path.join(root, source), "changed during publication");
        }
        return write(target, data, options);
      });
      try {
        await assert.rejects(service.submitSourceReview(source, { item_type: "visual", version: remaining.version,
          location_map_sha256: remaining.locationMapSha256, items: [items[count]] }), /publication failure|changed during visual publication/);
        assert.equal(await fs.readFile(path.join(root, registryRelative), "utf8"), saved);
      } finally { spy.mock.restore(); await fs.writeFile(path.join(root, source), "notebook"); }
    }
    await service.submitSourceReview(source, { item_type: "visual", version: remaining.version,
      location_map_sha256: remaining.locationMapSha256, element_id: items[count]!.element_id,
      status: "unresolved", note: "Needs a clearer view" });
    const gap = await service.getSourceReviewQueue(source, "unresolved", { item_type: "visual" });
    assert.equal(gap.items.length, 1);
    await service.submitSourceReview(source, { item_type: "visual", version: gap.version,
      location_map_sha256: gap.locationMapSha256, ...items[count] });
    const repaired = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
    assert.equal(repaired.unresolvedCount, 0);
    assert.equal(repaired.resolvedCount, count + 1, "other valid reviews remain resolved");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
