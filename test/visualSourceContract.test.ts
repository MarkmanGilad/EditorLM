import { publishFixtureCoverage } from "./coverageFixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { notebookOutputLimits, validVisualMap, visualCoverageComplete } from "../src/shared/visualSourceContract.js";
import { getSourceFormat, isDirectTextSourcePath, isSupportedSourcePath } from "../src/shared/sourceFormats.js";
import { validPageBounds } from "../src/shared/locationMap.js";
import { registeredComplete } from "../src/sources/sourceRegistry.js";

test("PDF visual completion requires a current inventory even with a renewed coverage adapter", () => {
  const digest = "a".repeat(64);
  const processed = { sourceSha256: digest, canonicalTextSha256: digest, locationMapSha256: digest,
    coverage: { adapter: "pdf:5" },
    visualCoverage: { sourceSha256: digest, canonicalTextSha256: digest, locationMapSha256: digest,
      occurrenceCount: 1, resolvedCount: 1, pendingCount: 0, unresolvedCount: 0 } };
  const records = [undefined, 0, 1, "3", true, 3].map(pdfInventoryVersion => ({ format: "pdf", sourceSha256: digest,
    lastProcessed: { ...processed, pdfInventoryVersion } }));
  const expected = [false, false, false, false, false, true];
  assert.deepEqual(records.map(record => visualCoverageComplete(record)), expected);
  const script = "import json,sys;sys.path.insert(0,'resources/project-shell/tools');from visual_source_contract import visual_coverage_complete;print(json.dumps([visual_coverage_complete(r) for r in json.loads(sys.argv[1])]))";
  assert.deepEqual(JSON.parse(execFileSync("python", ["-c", script, JSON.stringify(records)], { encoding: "utf8" })), expected);
});

test("notebooks register as converted sources, never raw JSON evidence", () => {
  assert.equal(getSourceFormat("sources/book.IPYNB"), "notebook");
  assert.equal(isSupportedSourcePath("sources/book.IPYNB"), true);
  assert.equal(isDirectTextSourcePath("sources/book.IPYNB"), false);
  assert.equal(isDirectTextSourcePath("sources/ordinary.json"), true);
});

test("typed visual maps reject foreign paths and out-of-range units", () => {
  const sha256 = "a".repeat(64);
  const place = { sourceLocation: "cell[1]/output[1]", unitKind: "cell", unitIndex: 1, outputIndex: 1, elementId: "cell[1]/output[1]" };
  const map = { schemaVersion: 5, format: "notebook", cellCount: 1,
    entries: [{ ...place, parsedTextLineStart: 1, parsedTextLineEnd: 2 }],
    visualAssets: [{ id: `asset-${sha256}`, sha256, mimeType: "image/png", path: `images/${sha256}.png`, sizeBytes: 10, occurrences: [place] }] };
  assert.equal(validVisualMap(map), true);
  assert.equal(validPageBounds(map), true);
  for (const mutate of [
    (m: any) => m.entries[0].unitIndex = 2,
    (m: any) => m.visualAssets[0].path = "../../elsewhere.png",
    (m: any) => m.visualAssets.push(structuredClone(m.visualAssets[0])),
    (m: any) => m.visualAssets[0].occurrences.push(structuredClone(place)),
    (m: any) => m.visualAssets[0].mimeType = "text/html",
  ]) {
    const bad = structuredClone(map); mutate(bad);
    assert.equal(validVisualMap(bad), false);
  }
});

test("legacy PPTX complete flags cannot pass the writing or embedding readiness gate", () => {
  const sourceSha256 = "a".repeat(64), canonicalTextSha256 = "b".repeat(64), locationMapSha256 = "c".repeat(64);
  const record: any = { format: "pptx", sourceSha256, lastAttempt: { outcome: "processed" },
    lastProcessed: { canonicalTextSha256, locationMapSha256 }, navigation: { complete: true, description: "slides", context: "general",
      summaryKind: "combined", generalSummaryPath: "summary.md", summaryHashes: { "summary.md": "d".repeat(64) },
      version: { sourceSha256, canonicalTextSha256 } } };
  assert.equal(registeredComplete(record), false);
  record.lastProcessed.visualCoverage = { sourceSha256, canonicalTextSha256, locationMapSha256,
    occurrenceCount: 1, resolvedCount: 0, pendingCount: 1, unresolvedCount: 0 };
  assert.equal(registeredComplete(record), false);
  Object.assign(record.lastProcessed.visualCoverage, { resolvedCount: 1, pendingCount: 0 });
  assert.equal(registeredComplete(record), false); // Visual counts alone are not a cross-format attestation.
  publishFixtureCoverage(record);
  assert.equal(registeredComplete(record), true); // Limited rendering does not override current resolved coverage.
  record.format = "notebook";
  publishFixtureCoverage(record);
  assert.equal(registeredComplete(record), true); // Embedding is intentionally not a prerequisite.
  record.lastProcessed.visualCoverage.sourceSha256 = "e".repeat(64);
  assert.equal(registeredComplete(record), false);
  assert.equal(visualCoverageComplete({ format: "pdf" }), false); // Legacy PDF records require current inventory.
});

test("notebook limits are optional, bounded and reject unknown fields", () => {
  assert.equal(notebookOutputLimits().max_output_lines, 2000);
  assert.equal(notebookOutputLimits({ max_output_lines: 10000 }).max_output_lines, 10000);
  for (const v of [null, [], { unknown: 2 }, { max_output_lines: true }, { max_output_bytes: 0 }, { max_total_output_bytes: 999999999 }]) {
    assert.throws(() => notebookOutputLimits(v));
  }
});

test("unsupported notebook output is a pathless unresolved candidate", () => {
  const digest = "a".repeat(64);
  const place = { unitKind: "cell", unitIndex: 1, elementId: "cell[1]/output[1]", sourceLocation: "cell[1]/output[1]" };
  const asset: any = { id: `asset-${digest}`, sha256: digest, mimeType: "application/json", renderOnly: true, sizeBytes: 10,
    occurrences: [{ ...place, review: { status: "unresolved", note: "Unsupported representation" } }] };
  const map = { schemaVersion: 5, format: "notebook", cellCount: 1, entries: [], visualAssets: [asset] };
  assert.equal(validVisualMap(map), true);
  asset.path = "images/unknown.json";
  assert.equal(validVisualMap(map), false);
});
