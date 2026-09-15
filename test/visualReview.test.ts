import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import test from "node:test";
import { getVisualReview, submitVisualReview } from "../src/sources/visualReview.js";
import { readSourceRegistry, registryRelative } from "../src/sources/sourceRegistry.js";
import { visualCoverageComplete } from "../src/shared/visualSourceContract.js";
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
    await fs.writeFile(path.join(root, registryRelative), JSON.stringify({ schemaVersion: 1, sources: { [source]: {
      format: "notebook", sourceSha256: sourceHash, lastAttempt: { outcome: "processed" },
      navigation: { complete: true, version: { sourceSha256: sourceHash, canonicalTextSha256: canonicalHash } },
      lastProcessed: { sourceSha256: sourceHash, canonicalTextSha256: canonicalHash, locationMapSha256: mapHash,
        parsedTextPath: `${directory}/parsed-text.txt`, locationMapPath: `${directory}/location-map.json` },
    } } }));
    let queue = await getVisualReview(root, source, undefined, 1);
    assert.equal(queue.pendingCount, 2);
    assert.ok(queue.nextCursor);
    assert.equal((await getVisualReview(root, source, queue.nextCursor)).items[0].unitIndex, 2);
    const first = { version: queue.version, location_map_sha256: queue.locationMapSha256,
      element_id: occurrences[0]!.elementId, status: "reviewed", note: "Read chart", reviewed_text: "Visual-only result: 42", text_origin: "visual_transcription" };
    const published = await submitVisualReview(root, source, first);
    assert.equal(published.pendingCount, 1);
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
    await fs.writeFile(path.join(root, source), "changed");
    await assert.rejects(getVisualReview(root, source), /changed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
