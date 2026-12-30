import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { compactReadingWarnings, pdfTableContext, readingOrderWarnings, projectPdfReview, validPdfPageInventory, validPdfAppearanceDecision, pdfInventoryNeedsContinuation, type PdfAppearanceDecision } from "../src/shared/pdfReview.js";

async function inventory() {
  const result = await promisify(execFile)("python", ["-B", "-c", `import sys,tempfile,json
sys.path[:0]=['test','resources/project-shell/tools']
from pdf_visual_probe import build_fixture
from pdf_source import inventory_pdf
with tempfile.TemporaryDirectory() as directory:
 print(json.dumps(inventory_pdf(build_fixture(directory))))`]);
  return JSON.parse(result.stdout);
}

test("partial scan candidates retain unknown coverage without adding image review or waiving OCR", async () => {
  const output = await promisify(execFile)("python", ["-B", "-c", `import sys,tempfile,json
sys.path[:0]=['test','resources/project-shell/tools']
from pdf_targeted_review_test import fixture
from pdf_source import inventory_pdf
with tempfile.TemporaryDirectory() as directory:
 print(json.dumps(inventory_pdf(fixture(directory,b'q 560 0 0 730 20 30 cm /I Do Q '+b'0 0 m '*20),operation_limit=8)))`]);
  const value = JSON.parse(output.stdout);
  assert.equal(validPdfPageInventory(value, value.sourceSha256), true);
  const row = projectPdfReview(value, new Set([1]), {})[0]!;
  assert.equal(row.hasReviewItem, false);
  assert.equal(row.inventoryStatus, "partial");
  const ocr = { sourceSha256: value.sourceSha256, pages: [{ page: 1, mode: "ocr", ocrReviewReasons: ["low-confidence-rate"] }],
    queued: new Set(["page-0001"]), corrections: new Map<string, any>() };
  assert.equal(projectPdfReview(value, new Set([1]), {}, ocr)[0]!.status, "pending");
  for (const mutate of [
    (v: any) => v.pages[0].scanPage = true,
    (v: any) => v.pages[0].scanCandidateEvidence.baseElementId = "foreign",
    (v: any) => v.images[0].visiblePolygon = [[20, 30], [30, 30], [30, 40], [20, 40]],
    (v: any) => v.images[0].regionStatus = "unknown",
  ]) {
    const invalid = structuredClone(value); mutate(invalid);
    assert.equal(validPdfPageInventory(invalid, invalid.sourceSha256), false);
  }
});

test("PDF scan evidence binds a unique base and all stencil occurrences to the physical page", async () => {
  const result = await promisify(execFile)("python", ["-B", "-c", `import sys,tempfile,json
sys.path[:0]=['test','resources/project-shell/tools']
from pdf_multilayer_scan_test import multilayer_fixture
from pdf_source import inventory_pdf
with tempfile.TemporaryDirectory() as directory:
 print(json.dumps(inventory_pdf(multilayer_fixture(directory))))`]);
  const value = JSON.parse(result.stdout);
  assert.equal(validPdfPageInventory(value, value.sourceSha256), true);
  for (const mutate of [
    (v: any) => delete v.pages[0].scanEvidence,
    (v: any) => v.pages[0].scanEvidence.maskElementIds.pop(),
    (v: any) => v.pages[0].scanEvidence.maskElementIds.push(v.pages[0].scanEvidence.baseElementId),
    (v: any) => v.images[1].imageMaskStatus = "false",
    (v: any) => v.images[1].pageNumber = 2,
    (v: any) => v.images[1].visiblePolygon[0] = [-100, -100],
    (v: any) => v.images[0].visiblePolygon = [[20, 30], [30, 30], [30, 40], [20, 40]],
    (v: any) => v.images.push(v.images[1]),
  ]) {
    const invalid = structuredClone(value); mutate(invalid);
    assert.equal(validPdfPageInventory(invalid, invalid.sourceSha256), false);
  }
});

test("PDF queue projection keeps one row per physical page and separates OCR from appearance", async () => {
  const value = await inventory(), original = structuredClone(value);
  assert.equal(validPdfPageInventory(value, value.sourceSha256), true);
  const ocr = { sourceSha256: value.sourceSha256, pages: [{ page: 1, mode: "selectable" }, { page: 2, mode: "ocr", ocrReviewReasons: ["low-confidence-rate"] }, { page: 3, mode: "agent-vision" }],
    queued: new Set(["page-0002", "page-0003"]), corrections: new Map<string, any>([["page-0002", { status: "confirmed" }], ["page-0003", { status: "confirmed" }]]) };
  const rows = projectPdfReview(value, new Set([1, 2]), {}, ocr);
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map(row => row.itemId)).size, 3);
  assert.deepEqual(rows.map(row => row.transcription.status), ["published", "reviewed", "pending"]);
  assert.ok(rows.every(row => row.appearance.status === "pending" && row.status === "pending"));
  assert.deepEqual(value, original);
  ocr.corrections.set("page-0003", { status: "corrected", reviewedText: "Scanned evidence 42" });
  assert.equal(projectPdfReview(value, new Set([1, 2]), {}, ocr)[2]!.transcription.status, "reviewed");
  assert.equal(projectPdfReview(value, new Set([1, 2]), {}, ocr)[2]!.appearance.status, "pending");
});

test("PDF appearance reuse requires the same source, physical page and whole-page basis", async () => {
  const value = await inventory(), page = value.pages[0];
  const decision: PdfAppearanceDecision = { sourceSha256: value.sourceSha256, elementId: page.elementId, pageNumber: 1,
    status: "reviewed", reviewScope: "whole_physical_page", basis: "Inspected original page including chart and surrounding text",
    note: "Chart interpretation published separately from selectable text", text: "Bars show 12 and 7.", textOrigin: "visual_description" };
  assert.equal(validPdfAppearanceDecision(decision, page, value.sourceSha256), true);
  for (const change of [{ basis: "" }, { sourceSha256: "a".repeat(64) }, { pageNumber: 2 }, { reviewScope: "crop" }, { text: "" }, { crop: { left: 0 } }]) {
    assert.equal(validPdfAppearanceDecision({ ...decision, ...change }, page, value.sourceSha256), false);
  }
  assert.equal(validPdfAppearanceDecision(decision, value.pages[1], value.sourceSha256), false);
  assert.equal(validPdfAppearanceDecision({ ...decision, status: "deferred", basis: undefined,
    reviewScope: undefined, text: undefined, textOrigin: undefined }, page, value.sourceSha256), false,
    "deferral cannot waive a mandatory image");
  const rows = projectPdfReview(value, new Set([1, 2]), { [page.elementId]: decision });
  assert.equal(rows[0]!.status, "resolved");
  assert.equal(rows[1]!.appearance.status, "pending");
  assert.equal(rows[2]!.transcription.status, "requires_processing");
});

test("PDF obligations retain unresolved notes while pending work remains visible", async () => {
  const value = await inventory(), page = value.pages[2];
  const decision: PdfAppearanceDecision = { sourceSha256: value.sourceSha256, elementId: page.elementId, pageNumber: 3,
    status: "unresolved", note: "Cannot interpret an obscured value" };
  let rows = projectPdfReview(value, new Set([1, 2]), { [page.elementId]: decision });
  assert.equal(rows[2]!.status, "pending");
  assert.equal(rows[2]!.appearance.decision?.note, decision.note);
  rows = projectPdfReview(value, new Set([1, 2, 3]), { [page.elementId]: decision });
  assert.equal(rows[2]!.status, "unresolved");
  const waiver: PdfAppearanceDecision = { ...decision, status: "not_material", basis: "Full page inspected; no material graphics", reviewScope: "whole_physical_page" };
  assert.equal(projectPdfReview(value, new Set([1, 2, 3]), { [page.elementId]: waiver })[2]!.status, "resolved");
});

test("PDF projection rejects missing, duplicated, foreign or mismatched physical identities", async () => {
  const value = await inventory();
  for (const change of [
    { pageCount: 2 }, { pages: [value.pages[0], value.pages[0], value.pages[2]] },
    { pages: value.pages.map((page: any, i: number) => i ? page : { ...page, elementId: value.pages[1].elementId }) },
  ]) assert.equal(validPdfPageInventory({ ...value, ...change }, value.sourceSha256), false);
  assert.throws(() => projectPdfReview(value, new Set([4]), {}), /Invalid PDF/);
  assert.throws(() => projectPdfReview(value, new Set(), { foreign: {} as any }), /Invalid PDF/);
  const ocr = { sourceSha256: value.sourceSha256, pages: [1, 2, 3].map(page => ({ page, mode: "ocr", ocrReviewReasons: ["low-confidence-rate"] })),
    queued: new Set(["page-0001", "page-0002", "page-0003"]), corrections: new Map<string, any>() };
  assert.throws(() => projectPdfReview(value, new Set(), {}, { ...ocr, sourceSha256: "a".repeat(64) }), /Invalid PDF/);
  assert.throws(() => projectPdfReview(value, new Set(), {}, { ...ocr, queued: new Set(["page-0001", "page-0002"]) }), /Invalid PDF/);
  assert.throws(() => projectPdfReview(value, new Set(), {}, { ...ocr, corrections: new Map([["page-0004", { status: "confirmed" }]]) }), /Invalid PDF/);
});

test("complete v3 remains readable while v4 unknown pages never certify absence or add agent work", async () => {
  const value = await inventory();
  assert.equal(pdfInventoryNeedsContinuation(value), false);
  assert.equal(pdfInventoryNeedsContinuation({ ...value, gaps: [{ reason: "attachment_scan_time_limit" }] }), true);
  const legacy = structuredClone(value);
  legacy.inventoryVersion = 3;
  delete legacy.scanStatus;
  for (const page of legacy.pages) { delete page.scanStatus; delete page.operationsSeen; delete page.vectorPresence; }
  assert.equal(validPdfPageInventory(legacy, legacy.sourceSha256), true);
  assert.equal(validPdfPageInventory({ ...legacy, scanComplete: false }, legacy.sourceSha256), false);
  const unknown = structuredClone(value);
  unknown.scanStatus = "not_started"; unknown.scanComplete = false; unknown.images = [];
  for (const page of unknown.pages) Object.assign(page, { scanStatus: "not_started", operationsSeen: 0,
    vectorPaintOperations: 0, textShowingOperations: 0, imageCount: 0, vectorPresence: "unknown",
    vectorReviewSuggested: false, appearanceRequired: false, appearanceStatus: "not_required", appearanceBasis: "inventory_incomplete" });
  assert.equal(validPdfPageInventory(unknown, unknown.sourceSha256), true);
  assert.ok(projectPdfReview(unknown, new Set([1, 2, 3]), {}).every(row => !row.hasReviewItem && row.inventoryStatus === "not_started"));
  for (const mutate of [
    (v: any) => v.scanComplete = true,
    (v: any) => v.pages[0].appearanceBasis = "no_visual_components_detected",
    (v: any) => v.pages[0].vectorPresence = "absent",
    (v: any) => v.pages[0].operationsSeen = 1,
  ]) {
    const invalid = structuredClone(unknown); mutate(invalid);
    assert.equal(validPdfPageInventory(invalid, invalid.sourceSha256), false);
  }
});

test("Azure handwriting OCR remains reviewable and unknown reasons return a precise public error", async () => {
  const value = await inventory();
  const ocr = { sourceSha256: value.sourceSha256,
    pages: value.pages.map((p: any) => ({page: p.pageNumber, mode: "ocr", ocrReviewReasons: p.pageNumber === 2 ? ["azure-handwriting-low-confidence"] : []})),
    queued: new Set(["page-0002"]), corrections: new Map<string, any>() };
  const rows = projectPdfReview(value, new Set(value.pages.map((p: any) => p.pageNumber)), {}, ocr);
  assert.equal(rows[1]!.transcription.status, "pending");
  assert.deepEqual(rows[1]!.transcription.reviewReasons, ["azure-handwriting-low-confidence"]);
  ocr.pages[1].ocrReviewReasons = ["future-reason"];
  const { publicError } = await import("../src/shared/publicError.js");
  assert.throws(() => projectPdfReview(value, new Set([1,2,3]), {}, ocr), (error: unknown) => {
    const failure = publicError(error, "bridge_error");
    assert.equal(failure.code, "pdf_review_state_invalid");
    assert.match(failure.message, /Page 2.*future-reason/);
    assert.match(failure.message, /producer and review reader/);
    return true;
  });
});

function tableEntry() {
  const lines = ["earlier page", "💡 Results west east units north 17 kg", "18"];
  const row = lines[1]!;
  const cell = (role: string, r: number, column: number, text: string) =>
    ({ role, row: r, column, line: 1, startColumn: row.indexOf(text)+1, length: text.length });
  const cells = [
    { ...cell("column-header", 1, 2, "Results"), columnSpan: 2 },
    cell("column-header", 2, 2, "west"), cell("column-header", 2, 3, "east"),
    cell("column-header", 1, 4, "units"), { ...cell("row-header", 3, 1, "north"), rowSpan: 2 },
    { ...cell("unit", 3, 4, "kg"), rowSpan: 2 },
    { ...cell("value", 3, 3, "17"), headers: [0, 2], rowHeader: 4, unitCell: 5, unit: "kg" },
    { ...cell("value", 4, 2, "18"), line: 2, startColumn: 1, headers: [0, 1], rowHeader: 4, unitCell: 5, unit: "kg" },
  ];
  return { lines, cells, entry: { pageNumber: 2, parsedTextLineStart: 2, parsedTextLineEnd: 3,
    pdfTextExtraction: { version: 2, tables: [{ cells }] } } };
}

test("table details use the selected published UTF-16 ranges and support wrapped labels and unit columns", () => {
  const { lines, entry } = tableEntry();
  const result = pdfTableContext([entry], lines, () => true);
  assert.deepEqual(result.tableCells, [
    { pageNumber: 2, table: 1, row: 3, column: 3, value: "17", headers: ["Results", "east"],
      line: 2, startColumn: lines[1]!.indexOf("17")+1, rowHeader: "north", unit: "kg" },
    { pageNumber: 2, table: 1, row: 4, column: 2, value: "18", headers: ["Results", "west"],
      line: 3, startColumn: 1, rowHeader: "north", unit: "kg" },
  ]);
  assert.deepEqual(pdfTableContext([entry], lines, n => n === 3).tableCells, result.tableCells!.slice(1));
  assert.deepEqual(pdfTableContext([entry], lines, () => true, 1, "east").tableCells, result.tableCells!.slice(0, 1));
  assert.equal(pdfTableContext([entry], lines, () => true, 1).tableCellsTruncated, true);
  assert.deepEqual(pdfTableContext([entry], lines, () => false), {});
});

test("a malformed, ambiguous or out-of-scope cell reference cannot attach a correct-looking but wrong heading", () => {
  for (const overrides of [{ headers: [0, 1] }, { headers: [2, 0] }, { headers: [0, -1] },
    { rowHeader: 3 }, { unitCell: 6 }, { unit: "lb" }, { unit: undefined }, { reason: "table_unit_uncertain" },
    { startColumn: 2, length: 1 }, { length: 99 }, { row: 5 }, { rowSpan: 2 }, { column: 2 }]) {
    const { lines, entry, cells } = tableEntry();
    Object.assign(cells[6]!, overrides);
    assert.deepEqual(pdfTableContext([entry], lines, n => n === 2), {}, JSON.stringify(overrides));
  }
  const { lines, entry } = tableEntry();
  entry.pdfTextExtraction.version = 1;
  assert.deepEqual(pdfTableContext([entry], lines, () => true), {});
});

test("dense uncertainty warnings keep page and reason boundaries and cover every affected line", () => {
  const warnings = readingOrderWarnings({ pageNumber: 7, parsedTextLineStart: 22, parsedTextLineEnd: 49,
    pdfTextExtraction: { warnings: Array.from({ length: 20 }, (_, i) =>
      ({ line: i + 1, startColumn: 3, length: 2, reason: "table_column_uncertain" })) } });
  assert.equal(warnings[0]!.startColumn, 3);
  assert.deepEqual(compactReadingWarnings([...warnings, { ...warnings[0]!, reason: "table_unit_uncertain" },
    { ...warnings[0]!, pageNumber: 8 }]), [
    { pageNumber: 7, lineStart: 22, lineEnd: 41, reason: "table_column_uncertain" },
    { pageNumber: 7, lineStart: 22, lineEnd: 22, reason: "table_unit_uncertain" },
    { pageNumber: 8, lineStart: 22, lineEnd: 22, reason: "table_column_uncertain" },
  ]);
});

test("two amounts printed in a single cell retain their respective suffixes, never a shared unit", () => {
  const { entry, cells, lines } = tableEntry();
  const composite = "125.3 אלף 2.7%";
  lines[2] = composite;
  const parts = [{ length: 9, unit: "אלף" }, { length: 4, unit: "%" }];
  Object.assign(cells[7]!, { unit: undefined, unitCell: undefined, length: composite.length, measurements: parts });
  const read = () => pdfTableContext([entry], lines, n => n === 3).tableCells?.[0];
  assert.equal(read()?.value, composite);
  assert.equal(read()?.unit, undefined);
  assert.deepEqual(read()?.measurements, [{ value: "125.3 אלף", unit: "אלף" }, { value: "2.7%", unit: "%" }]);
  parts[0]!.unit = "%";
  assert.equal(read(), undefined);
});
