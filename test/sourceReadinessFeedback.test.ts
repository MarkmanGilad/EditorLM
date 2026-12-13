import assert from "node:assert/strict";
import test from "node:test";
import { createSourceLifecycle, publishCanonicalRevision, publishDomainState, sourceRevision } from "../src/shared/sourceState.js";
import { directTextCoverage } from "../src/shared/sourceCoverage.js";
import { emptySourceRegistry, type RegistryRecord } from "../src/sources/sourceRegistry.js";
import { sourceFeedback as projectFeedback, summarizeSourceFeedback, projectSourceFeedback, sourceFeedbackTooltip,
  type ObservedSourceStats } from "../src/sources/sourceReadinessFeedback.js";
import * as panel from "../src/ui/panel.js";

const a = "a".repeat(64), b = "b".repeat(64), c = "c".repeat(64);
const stats = { size: 100, mtimeMs: 1000 };
const indexFor = (source: string, record: RegistryRecord) => ({ sourcePath: source, sourceRevision: sourceRevision(record as any), complete: true });
const sourceFeedback = (source: string, record?: RegistryRecord, observed?: ObservedSourceStats) => projectFeedback(source, record, observed,
  false, record ? indexFor(source, record) : undefined);
function fixture(): RegistryRecord {
  const record: RegistryRecord = { ...createSourceLifecycle(a), sourceSha256: a, format: "text",
    lastProcessed: { sourceSha256: a, canonicalTextSha256: b, sourceModifiedAtMs: 1000, sourceSizeBytes: 100,
      characterCount: 50, coverage: directTextCoverage("text", a, b, null) } };
  publishCanonicalRevision(record as any, sourceRevision(record as any), { canonicalTextSha256: b,
    locationMapSha256: null, locationsSha256: null, parsedTextPath: "sources/test.txt" }, { status: "not_required", note: "" });
  publishDomainState(record as any, sourceRevision(record as any), "embedding", { status: "finished", note: "" });
  return record;
}
function pdf(): RegistryRecord {
  const record = fixture();
  record.format = "pdf";
  const p = record.lastProcessed;
  p.locationMapSha256 = c; p.pdfInventoryVersion = 4;
  record.versions.v1.locationMapSha256 = c;
  p.visualCoverage = { sourceSha256: a, canonicalTextSha256: b, locationMapSha256: c,
    inventoryScanComplete: true, occurrenceCount: 0, resolvedCount: 0, pendingCount: 0, unresolvedCount: 0 };
  p.coverage = { schemaVersion: 1, adapter: "pdf:5", sourceSha256: a, canonicalTextSha256: b, locationMapSha256: c,
    scope: { kind: "whole", context: "test", description: "test" }, tool: { name: "test", version: "1" },
    domains: ["text", "appearance", "attachments"].map(id => ({ id, domain: id, status: "reviewed", scanned: true,
      presence: "absent", capabilities: ["detect"], basis: "test", note: "test" })) };
  return record;
}

test("five native dot colors distinguish waiting, embedding, visual checks, finished and failed", () => {
  assert.equal(sourceFeedback("sources/new.pdf").color, "gray");
  const record = fixture(), revision = sourceRevision(record as any);
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "green");
  publishDomainState(record as any, revision, "embedding", { status: "pending", note: "Awaiting index" });
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "blue");
  publishDomainState(record as any, revision, "embedding", { status: "processing", note: "Embedding" });
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "blue");
  publishDomainState(record as any, revision, "embedding", { status: "failed", note: "quote stage" });
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "red");
  publishDomainState(record as any, revision, "extraction", { status: "processing", note: "OCR" });
  publishDomainState(record as any, revision, "embedding", { status: "pending", note: "" });
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "gray", "An OCR replacement cannot claim text is ready");
});

test("OCR mandatory pages remain orange despite zero visual items or current embedding", () => {
  const record = pdf();
  record.lastProcessed.ocrReviewPendingCount = 11;
  record.lastProcessed.ocrUnresolvedCount = 3;
  record.lastProcessed.ocrRequiredReviewCount = 14;
  record.lastProcessed.ocrReviewStatus = "required";
  record.versions.v1.domains.completion = { status: "pending", note: "OCR review" };
  let feedback = sourceFeedback("sources/test.pdf", record, stats);
  assert.equal(feedback.color, "orange"); assert.equal(feedback.embedded, true);
  assert.equal(feedback.ocrPages, 14); assert.equal(feedback.visualItems, 0);
  assert.match(sourceFeedbackTooltip(feedback, true), /14/);
  record.versions.v1.domains.embedding.status = "pending";
  feedback = sourceFeedback("sources/test.pdf", record, stats);
  assert.equal(feedback.color, "orange", "Mandatory review has priority over pending embedding");
  record.versions.v1.domains.embedding.status = "failed";
  assert.equal(sourceFeedback("sources/test.pdf", record, stats).color, "red");
});

test("incomplete PDF inventory, optional suggestions and other coverage never manufacture completed review", () => {
  const record = pdf();
  assert.equal(sourceFeedback("sources/test.pdf", record, stats).color, "green");
  record.lastProcessed.visualCoverage.inventoryScanComplete = false;
  record.versions.v1.domains.completion.status = "pending";
  record.lastProcessed.coverage.domains[1].reviewSuggestions = [{ reason: "Optional" }];
  const feedback = sourceFeedback("sources/test.pdf", record, stats);
  assert.equal(feedback.color, "gray"); assert.equal(feedback.visualItems, null);
  assert.equal(feedback.visualReview, false, "Optional suggestions are not mandatory review");
  assert.match(sourceFeedbackTooltip(feedback, false), /inventory incomplete/);
  const html = fixture(); html.format = "html";
  html.versions.v1.domains.completion.status = "pending";
  html.lastProcessed.coverage.domains.push({ id: "external", domain: "external-content", status: "pending", presence: "unknown" });
  assert.equal(sourceFeedback("sources/test.html", html, stats).color, "gray");
});

test("source changes, wrong canonical binding, relocation and empty text remove readiness without modifying records", () => {
  const record = fixture(), original = JSON.stringify(record);
  assert.equal(sourceFeedback("sources/test.txt", record, { ...stats, size: 101 }).color, "gray");
  assert.equal(JSON.stringify(record), original);
  record.observedSourceSha256 = c;
  assert.equal(sourceFeedback("sources/test.txt", record, stats).embedded, false);
  delete record.observedSourceSha256;
  record.lastProcessed.canonicalTextSha256 = c;
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "gray");
  record.lastProcessed.canonicalTextSha256 = b;
  record.relocationRecovery = { canonical: true };
  assert.equal(sourceFeedback("sources/test.txt", record, stats).color, "gray");
  delete record.relocationRecovery; record.lastProcessed.characterCount = 0;
  assert.equal(sourceFeedback("sources/test.txt", record, stats).textAvailable, false);
});

test("early extraction failure is red and unsupported intake cannot keep a notification batch running forever", () => {
  const record: RegistryRecord = { ...createSourceLifecycle(a), sourceSha256: a };
  record.versions.v1.domains.extraction = { status: "failed", note: "Registration or extraction failure" };
  assert.equal(sourceFeedback("sources/test.pdf", record, stats).color, "red");
  assert.equal(sourceFeedback("sources/test.unknown").automaticPending, false);
});

test("one projection provides overlapping panel counts; reserved and managed sources do not inflate evidence totals", () => {
  const registry = emptySourceRegistry();
  registry.sources["sources/ready.txt"] = fixture();
  const review = pdf(); review.lastProcessed.ocrReviewPendingCount = 4;
  review.versions.v1.domains.completion.status = "pending";
  registry.sources["sources/review.pdf"] = review;
  const system = fixture(); system.managedSourceIdentity = { packageId: "medical.il-disability", packageVersion: "1", sourceVersion: "1", sha256: a };
  registry.sources["sources/regulations/DisabilityStatue.html"] = system;
  const paths = [...Object.keys(registry.sources), "sources/new.pdf", "sources/templates/template.pdf", "sources/excluded/private.pdf", "work/draft.md"];
  const index = new Map(Object.entries(registry.sources).map(([source, record]) => [source, indexFor(source, record)]));
  const feedback = projectSourceFeedback(registry, paths, 2, new Map(paths.map(source => [source, stats])), index);
  const summary = summarizeSourceFeedback(feedback.values());
  assert.equal(summary.total, 3); assert.equal(summary.textAvailable, 2); assert.equal(summary.embedded, 2);
  assert.equal(summary.visualReview, 1); assert.equal(summary.ocrPages, 4); assert.equal(summary.processing, 1);
  assert.equal(feedback.has("work/draft.md"), false);
  const state: panel.EditorLmPanelState = { initialized: true, interfaceLocale: "he", sourceFeedback: summary };
  const layout = panel.getPanelLayoutKey(state, 0);
  assert.match(panel.getEditorLmPanelHtml(state), /הספירות חופפות/);
  assert.equal(panel.getPanelData(state).texts["sourceReady-textAvailable"], "2");
  state.sourceFeedback = { ...summary, textAvailable: 1, unavailable: true };
  assert.equal(panel.getPanelLayoutKey(state, 0), layout, "Live feedback must not replace the HTML");
  assert.equal(panel.getPanelData(state).texts["sourceReady-textAvailable"], "—", "Read errors must not publish zero/ready counters");
  assert.match(panel.getPanelData(state).texts.sourceReadySummary, /לא ניתן לקרוא/);
});

test("missing, partial and stale indexed revisions cannot be green or counted as current embedding", () => {
  const record = fixture(), source = "sources/test.txt";
  assert.equal(projectFeedback(source, record, stats).color, "blue");
  const indexed = indexFor(source, record);
  indexed.complete = false;
  assert.equal(projectFeedback(source, record, stats, false, indexed).embedded, false);
  indexed.complete = true; indexed.sourceRevision.canonicalRevision++;
  assert.equal(projectFeedback(source, record, stats, false, indexed).embedded, false);
  indexed.sourceRevision = sourceRevision(record as any);
  assert.equal(projectFeedback(source, record, stats, false, indexed).color, "green");
});


test("only unreadable Office packages get same-name repair advice, never raw local errors", () => {
  const record = fixture(), revision = sourceRevision(record as any);
  publishDomainState(record as any, revision, "extraction", { status: "failed", note: "File is not a zip file" });
  for (const extension of ["docx", "XLSX", "pptx"]) {
    const feedback = sourceFeedback("sources/קובץ." + extension, record, stats);
    assert.equal(feedback.errors?.[0]?.code, "source_office_unreadable");
    assert.match(sourceFeedbackTooltip(feedback, true), /באותו שם.*אוטומטית/);
    assert.match(sourceFeedbackTooltip(feedback, false), /same name.*automatically/);
  }
  assert.equal(sourceFeedback("sources/example.pdf", record, stats).errors?.[0]?.code, "unknown_error");
  publishDomainState(record as any, revision, "extraction", { status: "failed", note: "File is not a zip file /private" });
  const unknown = sourceFeedbackTooltip(sourceFeedback("sources/example.docx", record, stats), false);
  assert.doesNotMatch(unknown, /private|same name|zip file/);
});

test("hover ends with actionable OCR and budget diagnostics, never raw private errors", () => {
  const record = fixture(), revision = sourceRevision(record as any);
  publishDomainState(record as any, revision, "extraction", { status: "failed", note: "azure_ocr_allowance_required" });
  const diagnostic = {stage:"quote",code:"allowance_exhausted",errorType:"Error",attempt:1,automaticRetry:false};
  publishDomainState(record as any, revision, "embedding", { status: "pending", note: "Waiting for budget.\nEmbedding diagnostic: " + JSON.stringify(diagnostic) });
  const feedback = sourceFeedback("sources/test.txt", record, stats);
  const he = sourceFeedbackTooltip(feedback, true), en = sourceFeedbackTooltip(feedback, false);
  assert.match(he, /פירוט השגיאה:[\s\S]*מכסת עמודים[\s\S]*יתרת הטוקנים/);
  assert.match(en, /Error details:[\s\S]*page allowance[\s\S]*token allowance/);
  assert.ok(he.endsWith("(allowance_exhausted)"));
  publishDomainState(record as any, revision, "extraction", {status: "failed",
    note: "EPERM: operation not permitted, rename 'private.tmp' -> 'private-folder/batch-0000.job.json'"});
  const rename = sourceFeedbackTooltip(sourceFeedback("sources/test.txt", record, stats), true);
  assert.match(rename, /שינוי שם.*EPERM/); assert.doesNotMatch(rename, /private/);
  assert.equal(sourceFeedback("sources/test.txt", record, {...stats,size:101}).errors, undefined);
  publishDomainState(record as any, revision, "extraction", { status: "finished", note: "" });
  publishDomainState(record as any, revision, "embedding", { status: "failed", note: "private token secret https://private.invalid/document" });
  const unknown = sourceFeedbackTooltip(sourceFeedback("sources/test.txt", record, stats), true);
  assert.match(unknown, /תקלה טכנית/);assert.doesNotMatch(unknown, /secret|private.invalid/);
  publishDomainState(record as any, revision, "embedding", { status: "finished", note: "" });
  assert.equal(sourceFeedback("sources/test.txt", record, stats).errors, undefined);
});

test("any authenticated managed source is green without embedding or visual work; copies remain ordinary", () => {
  const source = "sources/laws/other-law.html", record = pdf();
  record.managedSourceIdentity = { packageId: "legal.other-laws", packageVersion: "2", sourceVersion: "2", sha256: a, sourcePaths: [source] };
  record.lastProcessed.visualCoverage.pendingCount = 2;
  const row = projectFeedback(source, record, stats);
  assert.equal(row.color, "green"); assert.equal(row.system, true); assert.equal(row.embedded, false);
  assert.equal(row.embedding, "not_required"); assert.equal(row.visualReview, false);
  assert.match(sourceFeedbackTooltip(row, false), /no embedding or source review/);
  assert.equal(projectFeedback("sources/copy.html", record, stats).system, false);
  record.observedSourceSha256 = c;
  assert.equal(projectFeedback(source, record, stats).system, false);
});
