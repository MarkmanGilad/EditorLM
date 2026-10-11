import { fixtureSourceBinding } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { renderedMcpResult, dispatchRenderedRequest, renderedToolArguments } from "../src/tools/renderedSourcePage.js";
import { installRenderFixture, renderPython } from "./renderFixtures.js";

test("real Python source renderer contract and image geometry", async () => {
  const result = await promisify(execFile)(renderPython, ["-B", "test/rendered_source_page_test.py"], { timeout: 120_000, maxBuffer: 2_000_000 });
  assert.match(result.stderr, /OK/);
});

test("viewing arguments cannot override bridge operation or invoke OCR", () => {
  assert.throws(() => renderedToolArguments({ source: "sources/a.pdf", page: 1, operation: "start_source_ocr" }), { code: "invalid_tool_request" });
  assert.deepEqual(renderedToolArguments({ workspace_root: "project", source: "sources/a.pdf", page: 1, mode: "review" }), { source: "sources/a.pdf", page: 1, mode: "review" });
  assert.throws(() => renderedToolArguments({ view_kind: "sheet", source: "sources/a.pdf", page_start: 1, page_end: 10, mode: "review" }), { code: "invalid_tool_request" });
});

test("MCP image transfer limit includes serialized metadata and rejects oversized responses", () => {
  const image = { imageBase64: "", imageId: "fixture", source: "sources/test.pdf", sourceSha256: "a".repeat(64), page: 1, mimeType: "image/png" as const };
  const overhead = Buffer.byteLength(JSON.stringify(renderedMcpResult({ images: [image] })));
  const exact = { ...image, imageBase64: "a".repeat(10_000_000 - overhead) };
  assert.equal(Buffer.byteLength(JSON.stringify(renderedMcpResult({ images: [exact] }))), 10_000_000);
  assert.throws(() => renderedMcpResult({ images: [{ ...exact, imageBase64: exact.imageBase64 + "a" }] }),
    { code: "render_payload_limit", publicMessage: true });
  assert.throws(() => renderedMcpResult({ images: [{ ...image, label: "א".repeat(2_500_000) }] }),
    { code: "render_payload_limit", publicMessage: true });
});

test("unified view dispatch strips its selector and rejects mixed requests before rendering", async () => {
  const calls: unknown[][] = [];
  const service = {
    getRenderedPage: async (...args: [string, number | undefined, Record<string, unknown>]) => { calls.push(args); return { images: [] }; },
    getSourceContactSheet: async (...args: [string, number, number, Record<string, unknown>]) => { calls.push(args); return { images: [] }; },
  };
  const base = { operation: "get_rendered_source_page", source: "sources/a.pdf" };
  await dispatchRenderedRequest(service, { ...base, page: 2, mode: "review" });
  await dispatchRenderedRequest(service, { ...base, view_kind: "page", asset_id: `asset-${"a".repeat(64)}`, source_sha256: "b".repeat(64) });
  await dispatchRenderedRequest(service, { ...base, view_kind: "sheet", page_start: 1, page_end: 3, source_sha256: "b".repeat(64) });
  assert.deepEqual(calls, [
    [base.source, 2, { mode: "review" }],
    [base.source, undefined, { asset_id: `asset-${"a".repeat(64)}`, source_sha256: "b".repeat(64) }],
    [base.source, 1, 3, { source_sha256: "b".repeat(64) }],
  ]);
  for (const invalid of [
    { view_kind: "other", page: 1 }, { page: 1, page_start: 1 },
    { view_kind: "sheet", page_start: 1, page_end: 3, page: 1 },
    { view_kind: "sheet", page_start: 1, page_end: 3, asset_id: `asset-${"a".repeat(64)}` },
    { view_kind: "sheet", page_start: 1, page_end: 3, crop: {} },
    { view_kind: "sheet", page_start: 1 },
    { page: 1, asset_id: `asset-${"a".repeat(64)}` },
  ]) assert.throws(() => dispatchRenderedRequest(service, { ...base, ...invalid }));
  assert.equal(calls.length, 3);
});

test("retained review viewing binds one Office occurrence and its source/map versions", async () => {
  const calls: unknown[][] = [];
  const service = {
    getRenderedPage: async (...args: [string, number | undefined, Record<string, unknown>]) => { calls.push(args); return { images: [] }; },
    getSourceContactSheet: async () => { throw new Error("Not a contact sheet"); },
  };
  const request = { operation: "get_rendered_source_page", source: "sources/a.docx", mode: "review",
    review_element_id: `docx-${"a".repeat(64)}`, source_sha256: "b".repeat(64), location_map_sha256: "c".repeat(64) };
  await dispatchRenderedRequest(service, request);
  await dispatchRenderedRequest(service, { ...request, page: 2 });
  assert.equal(calls[0]![1], undefined);
  assert.equal(calls[1]![1], 2);
  for (const change of [{ mode: "current" }, { mode: undefined }, { source_sha256: undefined },
    { location_map_sha256: undefined }, { asset_id: `asset-${"a".repeat(64)}` }, { page: 0 }, { view_kind: "sheet", page_start: 1, page_end: 2 }]) {
    assert.throws(() => dispatchRenderedRequest(service, { ...request, ...change }));
  }
  assert.equal(calls.length, 2);
});

test("managed render launch, lease release and MCP image pairs", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-render-bridge-"));
  try {
    await installRenderFixture(root);
    await promisify(execFile)(renderPython, ["-B", "-c", [
      "import sys,json,hashlib; from pathlib import Path; from PIL import Image",
      "r=Path(sys.argv[1]); (r/'sources').mkdir(); (r/'.editorlm/state').mkdir()",
      "p=r/'sources/test.png'; Image.new('RGB',(300,200),'red').save(p)",
    ].join(";"), root]);
    await processBasicTextSource(root, "sources/test.png");
    const service = new ManagedToolService(root, async () => { throw new Error("Must not open viewer"); });
    const result = await dispatchRenderedRequest(service, { operation: "get_rendered_source_page", source: "sources/test.png", page: 1, crops: [{ left: 0, top: 0, right: .6, bottom: 1 }, { left: .4, top: 0, right: 1, bottom: 1 }] });
    assert.equal(result.images.length, 2);
    const response = renderedMcpResult(result);
    assert.deepEqual(response.content.map(c => c.type), ["text", "image", "text", "image"]);
    assert.equal(response.structuredContent.images[0].source, "sources/test.png");
    assert.ok(Buffer.byteLength(JSON.stringify(response)) < 10_000_000);
    assert.deepEqual(await fs.readdir(path.join(root, ".editorlm/tmp/render/.leases")), []);
    const sheet = await dispatchRenderedRequest(service, { operation: "get_rendered_source_page", view_kind: "sheet", source: "sources/test.png", page_start: 1, page_end: 1 });
    assert.equal(sheet.images[0].mimeType, "image/jpeg");
    await assert.rejects(service.getRenderedPage("sources/test.png", 1, { rotation: 42 }), { code: "invalid_render_request" });
    const ocr = path.join(root, ".editorlm/processed/test/ocr");
    await fs.mkdir(ocr, { recursive: true });
    const registryPath = path.join(root, ".editorlm/state/source-registry.json");
    const registry = JSON.parse(await fs.readFile(registryPath, "utf8"));
    registry.sources["sources/test.png"].lastProcessed = { ocrManifestPath: ".editorlm/processed/test/ocr/manifest.json" };
    await fs.writeFile(registryPath, JSON.stringify(registry));
    await fs.writeFile(path.join(ocr, "manifest.json"), JSON.stringify({ sourceBinding: await fixtureSourceBinding(root, "sources/test.png"), sourcePath: "sources/test.png", sourceFingerprint: result.images[0].sourceSha256,
      pages: [{ page: 1, imagePath: ".editorlm/processed/test/ocr/missing.png" }] }));
    await assert.rejects(service.getRenderedPage("sources/test.png", 1), { code: "rendered_page_not_found", message: /^The OCR snapshot is unavailable\. Do not substitute the current source\. Local diagnostic: \.editorlm\/\.logs\/errors\.log \(error ID [a-f0-9-]+\)\.$/ });
    const binding = await fixtureSourceBinding(root, "sources/test.png");
    const deferred = JSON.stringify({ sourceBinding: binding, sourcePath: "sources/test.png", sourceFingerprint: result.images[0].sourceSha256,
      pages: [{ page: 1, mode: "ocr", rotationApplied: 90, reviewImage: { kind: "source-page", version: 1,
        sourceBinding: binding, page: 1, rotationApplied: 90, canvas: { width: 300, height: 200, basis: "image-exif-frame" } } }] });
    await fs.writeFile(path.join(ocr, "manifest.json"), deferred);
    const lazy = await dispatchRenderedRequest(service, { operation: "get_rendered_source_page", source: "sources/test.png", page: 1, mode: "review" });
    assert.deepEqual(renderedMcpResult(lazy).content.map(c => c.type), ["text", "image"]);
    assert.equal(lazy.images[0].origin, "ocr_source_page");
    assert.equal(lazy.images[0].width, 200);
    assert.ok(Buffer.from(lazy.images[0].imageBase64, "base64").byteLength > 0);
    const repeated = await service.getRenderedPage("sources/test.png", 1, { mode: "review" });
    assert.equal(repeated.images[0].imageId, lazy.images[0].imageId);
    assert.equal(await fs.readFile(path.join(ocr, "manifest.json"), "utf8"), deferred);
    await fs.unlink(path.join(ocr, "manifest.json"));
    await assert.rejects(service.getRenderedPage("sources/test.png", 1), { code: "invalid_ocr_state", message: /^The registered OCR manifest is unavailable\. Restore the OCR state; do not substitute the current source\. Local diagnostic: \.editorlm\/\.logs\/errors\.log \(error ID [a-f0-9-]+\)\.$/ });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
