import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { fileSha256 } from "../src/sources/sourceRegistry.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";

async function fixture(t: any, source: string, text: string) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-linked-images-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-linked-images-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  await initializeTestProject(root);
  await fs.writeFile(path.join(root, source), text);
  await processBasicTextSource(root, source);
  return { root, service: new ManagedToolService(root, async () => { throw new Error("No source opening expected in an inventory read"); }) };
}

test("Markdown image work is per occurrence, read-only, bounded and independent of canonical text readiness", async t => {
  const source = "sources/notes.md", original = "# Findings\nUseful text remains available.\n![first](missing.png)\n![second][photo]\n<img src='https://example.invalid/image.jpg'>\n[photo]: missing.png\n";
  const { root, service } = await fixture(t, source, original);
  const registryPath = path.join(root, ".editorlm/state/source-registry.json");
  const before = await fs.readFile(registryPath);
  const first = await service.getSourceReviewQueue(source, "all", { item_type: "all", limit: 1 });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].completionRequired, true);
  assert.equal(first.items[0].reviewMethod, "source_coverage");
  assert.equal(first.items[0].references[0].value, "missing.png");
  const rest = await service.getSourceReviewQueue(source, "all", { item_type: "all", cursor: first.nextCursor });
  assert.equal(rest.items.length, 2);
  assert.notEqual(first.items[0].elementId, rest.items[0].elementId);
  assert.equal((await service.getSourceReviewQueue(source, "all", { item_type: "page" })).items.length, 0);
  assert.equal((await readSourceText(root, source)).reviewState.pendingVisualItems, 3);
  assert.equal((await loadEmbeddableSources(root, [source]))[0]!.text, original);
  assert.deepEqual(await fs.readFile(registryPath), before);
  assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
});

test("image coverage cannot omit occurrences or substitute alt text; located review preserves text and other open images", async t => {
  const source = "sources/notes.md", original = "# Findings\nCanonical evidence.\n![one](one.png)\n![two](two.png)\n";
  const { root, service } = await fixture(t, source, original);
  const queue = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
  const inventory = (await readSourceRegistry(root)).sources[source]!.lastProcessed.markdownImageInventory;
  const domains = [
    { id: "text", domain: "text", status: "reviewed", scanned: true, presence: "present", capabilities: ["detect", "extract"], basis: "Literal text retained", note: "Text", canonicalRanges: [[1, 4]] },
    { id: "linked-content", domain: "linked-content", status: "pending", scanned: true, presence: "present", capabilities: ["detect"], note: "Images need review" },
    ...inventory.domains,
  ];
  const request: any = { submission_id: "review-one", version: queue.version, location_map_sha256: null,
    scope: { kind: "whole", context: "Controlled test", description: "Image occurrence review" },
    tool: { name: "Controlled visual-review fixture", version: "1" }, domains, results: [] };
  await assert.rejects(service.submitSourceCoverage(source, { ...request, domains: domains.slice(0, -1) }), /every detected image/);
  domains[2] = { ...domains[2], status: "reviewed", basis: "Synthetic controlled image review", canonicalRanges: [[3, 3]] };
  await assert.rejects(service.submitSourceCoverage(source, request), /retained image or page-render evidence/);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVxoAAAAASUVORK5CYII=", "base64");
  await fs.writeFile(path.join(root, "sources/one.png"), png);
  const evidence = ".editorlm/tmp/one-review.png";
  await fs.writeFile(path.join(root, evidence), png);
  request.derivative = { path: evidence, sha256: await fileSha256(path.join(root, evidence)) };
  await assert.rejects(service.submitSourceCoverage(source, request), /own located visual result/);
  request.results = [{ id: "one", domain_id: domains[2].id, source_location: domains[2].sourceLocation,
    location_basis: "Original image occurrence on the recorded source line", text: "Synthetic fixture description of the first image.",
    verification: "Controlled fixture simulates an agent visual decision", limitations: "Test data only" }];
  domains[3] = { ...domains[3], status: "unresolved", note: "Second image unavailable" };
  await service.submitSourceCoverage(source, request);
  const remaining = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
  assert.equal(remaining.items.length, 1);
  assert.equal(remaining.items[0].status, "unresolved");
  assert.equal((await service.getSourceReviewQueue(source, "all", { item_type: "visual", view: "history" })).items.length, 1);
  const read = await readSourceText(root, source);
  assert.match(JSON.stringify(read.lines), /Canonical evidence/);
  assert.match(JSON.stringify(read.lines), /Synthetic fixture description/);
  assert.equal(read.reviewState.pendingVisualItems, 1);
  const published = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
  const oldCanonical = await fs.readFile(path.join(root, published.parsedTextPath!), "utf8");
  const secondRequest = { ...request, submission_id: "review-one-updated", version: read.version,
    location_map_sha256: published.locationMapSha256, domains: published.coverage.domains,
    results: [{ ...request.results[0], text: "Updated first-image reading.\nA second checked line." }] };
  await assert.rejects(service.submitSourceCoverage(source, { ...secondRequest,
    results: [{ ...secondRequest.results[0], source_location: "document" }] }), /detected location/);
  await service.submitSourceCoverage(source, secondRequest);
  const updatedRecord = (await readSourceRegistry(root)).sources[source]!;
  const updated = await fs.readFile(path.join(root, updatedRecord.lastProcessed.parsedTextPath!), "utf8");
  assert.match(updated, /Updated first-image reading/);
  assert.doesNotMatch(updated, /Synthetic fixture description of the first image/);
  assert.equal(updated.split("[Agent alternative result:").length - 1, 1);
  assert.equal(await fs.readFile(path.join(root, published.parsedTextPath!), "utf8"), oldCanonical);
  assert.ok(((await service.submitSourceCoverage(source, secondRequest)) as any).unchanged);
  assert.ok((await service.getSourceReviewQueue(source, "all", { item_type: "visual" })).items.length === 1);
  const updatedMap = JSON.parse(await fs.readFile(path.join(root, updatedRecord.lastProcessed.locationMapPath!), "utf8"));
  const imageEntry = updatedMap.entries.find((entry: any) => entry.provenance?.domain_id === domains[2].id);
  assert.equal(updated.split("\n")[imageEntry.parsedTextLineStart], "Updated first-image reading.");
  const saved = updatedRecord.lastProcessed.derivatives.at(-1);
  assert.deepEqual(saved.imageDomainIds, [domains[2].id]);
  assert.deepEqual(await fs.readFile(path.join(root, saved.path)), png);
  await fs.rm(path.join(root, saved.path));
  const missing = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
  assert.equal(missing.items.length, 2);
  assert.equal(missing.items[0].evidenceUnavailable, true);
  assert.equal((await readSourceText(root, source)).reviewState.pendingVisualItems, 2);
  assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Canonical evidence/);
  assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
});

test("HTML image occurrences use the existing DOM inventory without loading local or remote resources", async t => {
  const source = "sources/page.html";
  const { root, service } = await fixture(t, source, '<p>Usable HTML text</p><img src="missing.png" alt="Label"><img src="https://example.invalid/remote.jpg">');
  await promisify(execFile)("python", ["-B", path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
  const queue = await service.getSourceReviewQueue(source, "all", { item_type: "all" });
  assert.equal(queue.items.length, 2);
  assert.ok(queue.items.every((item: any) => item.status === "pending" && item.completionRequired && item.sourceLocation));
  assert.equal(queue.items[0].references[0].value, "missing.png");
  assert.equal(queue.items[1].references[0].value, "https://example.invalid/remote.jpg");
  assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Usable HTML text/);
});


test("RTF images including nested fallbacks enter the shared mandatory queue without blocking text", async t => {
  const source = "sources/pictures.rtf";
  const original = String.raw`{\rtf1 Before{\pict\pngblip 00}{\*\shppict{\pict\jpegblip 11}}After}`;
  const { root, service } = await fixture(t, source, original);
  await promisify(execFile)("python", ["-B", path.join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
  const queue = await service.getSourceReviewQueue(source, "all", { item_type: "all" });
  assert.equal(queue.items.length, 2);
  assert.ok(queue.items.every((item: any) => item.completionRequired && item.reviewMethod === "source_coverage"));
  assert.equal((await readSourceText(root, source)).reviewState.pendingVisualItems, 2);
  assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Before/);
  const processed = (await readSourceRegistry(root)).sources[source]!.lastProcessed;
  const domains = processed.coverage.domains;
  const request: any = { submission_id: "rtf-first-image", version: queue.version, location_map_sha256: queue.locationMapSha256,
    scope: processed.coverage.scope, tool: { name: "Controlled fixture", version: "1" }, domains, results: [] };
  await assert.rejects(service.submitSourceCoverage(source, { ...request,
    domains: domains.filter((domain: any) => domain.id !== queue.items[1].id) }), /every detected image/);
  const first = domains.find((domain: any) => domain.id === queue.items[0].id);
  first.status = "reviewed"; first.basis = "Controlled test decision, not an actual rendered review";
  await assert.rejects(service.submitSourceCoverage(source, request), /retained image or page-render/);
  await fs.writeFile(path.join(root, ".editorlm/tmp/rtf-image.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVxoAAAAASUVORK5CYII=", "base64"));
  request.derivative = { path: ".editorlm/tmp/rtf-image.png", sha256: await fileSha256(path.join(root, ".editorlm/tmp/rtf-image.png")) };
  request.results = [{ id: "rtf-result", domain_id: first.id, source_location: first.sourceLocation,
    location_basis: "Original RTF byte-addressed occurrence", text: "Controlled image reading", verification: "Synthetic test", limitations: "No rendered inspection claimed" }];
  await service.submitSourceCoverage(source, request);
  const pending = await service.getSourceReviewQueue(source, "all", { item_type: "visual" });
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].id, queue.items[1].id);
  assert.equal((await readSourceText(root, source)).reviewState.pendingVisualItems, 1);
  assert.match((await loadEmbeddableSources(root, [source]))[0]!.text, /Controlled image reading/);
  assert.equal(await fs.readFile(path.join(root, source), "utf8"), original);
});


test("all-review pagination includes optional proposals and mandatory images without duplicates or stale continuation", async t => {
  const source = "sources/proposals.md";
  const { root, service } = await fixture(t, source, "Evidence.\n![one](one.png)\n![two](two.png)\n");
  const initial = await service.getSourceReviewQueue(source, "pending", { item_type: "all", limit: 1 });
  const propose = (finding: string) => service.submitSourceReview(source, { item_type: "proposal", status: "suggested", version: initial.version, context_id: "general", location: "L1", finding });
  await propose("First optional interpretation");
  await propose("Second optional interpretation");
  const before = await fs.readFile(path.join(root, ".editorlm/state/source-registry.json"));
  const items: any[] = [];
  let cursor: string | undefined;
  do {
    const page = await service.getSourceReviewQueue(source, "pending", { item_type: "all", limit: 1, cursor });
    assert.ok(page.items.length <= 1);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
    assert.ok(items.length <= 4);
  } while (cursor);
  assert.equal(items.length, 4);
  assert.equal(items.filter(item => item.itemType === "proposal").length, 2);
  assert.equal(items.filter(item => item.completionRequired).length, 2);
  assert.equal(new Set(items.map(item => item.itemId)).size, 4);
  assert.deepEqual(await fs.readFile(path.join(root, ".editorlm/state/source-registry.json")), before);
  await service.submitSourceReview(source, { item_type: "proposal", status: "declined", version: initial.version, item_id: items[0].itemId, request_quote: "Decline this optional interpretation." });
  const optional = await service.getSourceReviewQueue(source, "pending", { item_type: "all", limit: 50 });
  assert.equal(optional.items.length, 1);
  const required = await service.getSourceReviewQueue(source, "pending", { item_type: "all", limit: 50, cursor: optional.nextCursor });
  assert.equal(required.items.filter((item: any) => item.completionRequired).length, 2);
  const history = await service.getSourceReviewQueue(source, "all", { item_type: "all", view: "history" });
  assert.equal(history.items[0].proposalDecision.status, "declined");
  assert.equal(history.nextCursor, null);
  const first = await service.getSourceReviewQueue(source, "pending", { item_type: "all", limit: 1 });
  await propose("New finding changes pagination");
  await assert.rejects(service.getSourceReviewQueue(source, "pending", { item_type: "all", limit: 1, cursor: first.nextCursor }), /queue changed/);
});
