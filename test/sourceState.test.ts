import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { advanceSourceVersion, assertSourceRevision, createSourceLifecycle, fingerprintCanonicalLocations,
  maintenanceApprovals, publishCanonicalRevision, publishDomainState, sourceRevision, validSourceApproval, validSourceLifecycle, type SourceApproval } from "../src/shared/sourceState.js";

const a = "a".repeat(64), b = "b".repeat(64), c = "c".repeat(64);
const entries = [{ sourceLocation: "עמוד[1]", parsedTextLineStart: 1, parsedTextLineEnd: 3, pageNumber: 1, visualReviewStatus: "pending" }];
const publication = { canonicalTextSha256: b, locationMapSha256: c, locationsSha256: fingerprintCanonicalLocations(entries),
  parsedTextPath: ".editorlm/processed/fixture/text.txt", locationMapPath: ".editorlm/processed/fixture/map.json" };
const pending = { status: "pending" as const, note: "One mandatory image remains." };

test("source identity is independent of path/content, and returning content never reuses a version", () => {
  const record = createSourceLifecycle(a);
  assert.notEqual(createSourceLifecycle(a).sourceId, record.sourceId);
  const identity = record.sourceId;
  assert.equal(advanceSourceVersion(record, a), false);
  assert.equal(advanceSourceVersion(record, b), true);
  assert.equal(record.currentVersion, "v2");
  assert.equal(advanceSourceVersion(record, a), true);
  assert.equal(record.currentVersion, "v3");
  assert.equal(record.sourceId, identity);
  assert.deepEqual(Object.keys(record.versions), ["v1", "v2", "v3"]);
});

test("canonical publication changes only its owned domains and metadata alone preserves revision and finished work", () => {
  const record = createSourceLifecycle(a);
  const first = sourceRevision(record);
  assert.equal(publishCanonicalRevision(record, first, publication, pending), true);
  const current = sourceRevision(record);
  assert.equal(current.canonicalRevision, 1);
  for (const domain of ["summary", "embedding"] as const) publishDomainState(record, current, domain, { status: "finished", note: "Committed" });
  const locations = fingerprintCanonicalLocations([{ ...entries[0], visualReviewStatus: "confirmed", reviewNote: "Checked" }]);
  assert.equal(locations, publication.locationsSha256);
  assert.equal(publishCanonicalRevision(record, current, { ...publication, locationMapSha256: a }, { status: "finished", note: "Image reviewed" }), false);
  assert.equal(sourceRevision(record).canonicalRevision, 1);
  assert.equal(record.versions.v1!.domains.summary.status, "finished");
  assert.equal(record.versions.v1!.domains.embedding.status, "finished");
  const moved = fingerprintCanonicalLocations([{ ...entries[0], sourceLocation: "עמוד[2]", pageNumber: 2 }]);
  assert.equal(publishCanonicalRevision(record, current, { ...publication, locationsSha256: moved }, pending), true);
  assert.equal(sourceRevision(record).canonicalRevision, 2);
  assert.equal(record.versions.v1!.domains.summary.status, "pending");
  assert.equal(record.versions.v1!.domains.embedding.status, "pending");
  assert.equal(record.versions.v1!.domains.completion.status, "pending");
  const before = JSON.stringify(record);
  assert.throws(() => publishCanonicalRevision(record, first, publication, pending), /publication rejected/);
  assert.equal(JSON.stringify(record), before);
});

test("approval references preserve exact scopes and never infer consent from state or notes", () => {
  const record = createSourceLifecycle(a, true);
  const approval: SourceApproval = { sourceId: record.sourceId, domains: ["completion"], scope: { kind: "source_locations", versionId: "v1", locations: ["page[3]"] },
    contexts: [], maintainOnUpdate: true, approvedAt: "2026-09-19T12:00:00Z", requestQuote: "Inspect page three and keep that scope maintained." };
  assert.equal(validSourceApproval({ ...approval, requestQuote: "" }), false);
  assert.deepEqual(maintenanceApprovals(record, { approved: approval }, "completion"), []);
  record.maintenance.approvalRefs.completion = ["approved"];
  assert.equal(maintenanceApprovals(record, { approved: approval }, "completion")[0]!.requiresScopeMapping, false);
  const old = sourceRevision(record);
  advanceSourceVersion(record, b, true);
  assert.equal(record.versions.v2!.domains.summary.status, "not_required");
  assert.equal(maintenanceApprovals(record, { approved: approval }, "completion")[0]!.requiresScopeMapping, true);
  assert.deepEqual(maintenanceApprovals(record, { approved: { ...approval, sourceId: "other" } }, "completion"), []);
  assert.deepEqual(maintenanceApprovals(record, { approved: { ...approval, maintainOnUpdate: false } }, "completion"), []);
  assert.deepEqual(maintenanceApprovals(record, {}, "completion"), []);
  assert.throws(() => assertSourceRevision(record, old), /publication rejected/);
});

test("Python and TypeScript apply the same source and canonical revision transitions", async () => {
  const record = createSourceLifecycle(a, false, "controlled-source-id");
  record.ocrLanguageSelection = ["eng", "heb"];
  const initial = structuredClone(record);
  const invalidLanguages = [null, "eng", [], ["eng", "eng"], ["English"], [{}]];
  for (const languages of invalidLanguages) assert.equal(validSourceLifecycle({ ...initial, ocrLanguageSelection: languages }), false);
  publishCanonicalRevision(record, sourceRevision(record), publication, pending);
  publishDomainState(record, sourceRevision(record), "summary", { status: "finished", note: "Committed" });
  publishCanonicalRevision(record, sourceRevision(record), { ...publication, locationMapSha256: a }, pending);
  publishCanonicalRevision(record, sourceRevision(record), publication, pending, true);
  assert.equal(sourceRevision(record).canonicalRevision, 2);
  assert.equal(record.versions.v1!.domains.summary.status, "pending");
  advanceSourceVersion(record, b);
  const script = `import sys,json
sys.path.insert(0,'resources/project-shell/tools')
from source_state import *
data=json.loads(sys.argv[1]);r=data['initial'];p=data['publication']
assert valid_source_lifecycle(r)
for languages in data['invalidLanguages']:
    assert not valid_source_lifecycle(dict(r,ocrLanguageSelection=languages))
assert fingerprint_canonical_locations(data['entries']) == p['locationsSha256']
publish_canonical_revision(r,source_revision(r),p,data['pending'])
publish_domain_state(r,source_revision(r),'summary',{'status':'finished','note':'Committed'})
publish_canonical_revision(r,source_revision(r),dict(p,locationMapSha256='a'*64),data['pending'])
publish_canonical_revision(r,source_revision(r),p,data['pending'],renew_revision=True)
advance_source_version(r,'b'*64)
print(json.dumps(r))`;
  const result = await promisify(execFile)("python", ["-B", "-c", script, JSON.stringify({ initial, publication, entries, pending, invalidLanguages })]);
  assert.deepEqual(JSON.parse(result.stdout), record);
});


test("conversation handoff derives pending maintenance without broadening scopes or reviving completed work", async () => {
  const { agentMaintenanceTasks } = await import("../src/shared/sourceState.js");
  const record = createSourceLifecycle(a);
  const whole: SourceApproval = { sourceId: record.sourceId, domains: ["summary"], scope: { kind: "whole_source" },
    contexts: [], maintainOnUpdate: true, approvedAt: "2026-09-19T12:00:00Z", requestQuote: "Keep this source summary current." };
  const bounded: SourceApproval = { ...whole, domains: ["completion"], scope: { kind: "source_locations", versionId: "v1", locations: ["page[3]"] } };
  record.maintenance.approvalRefs = { summary: ["whole", "missing"], completion: ["bounded", "once"] };
  const approvals = { whole, bounded, once: { ...bounded, maintainOnUpdate: false } };
  publishDomainState(record, sourceRevision(record), "summary", { status: "pending", note: "Selected summary is pending." });
  assert.deepEqual(agentMaintenanceTasks(record, approvals), [
    { domain: "completion", approvalId: "bounded", nextAction: "read_approved_scope" },
    { domain: "summary", approvalId: "whole", nextAction: "read_approved_scope" },
  ]);
  advanceSourceVersion(record, b);
  publishDomainState(record, sourceRevision(record), "summary", { status: "pending", note: "Selected summary is pending." });
  const before = JSON.stringify(record);
  assert.deepEqual(agentMaintenanceTasks(record, approvals), [
    { domain: "completion", approvalId: "bounded", nextAction: "propose_scope_mapping" },
    { domain: "summary", approvalId: "whole", nextAction: "read_approved_scope" },
  ]);
  assert.equal(JSON.stringify(record), before);
  publishDomainState(record, sourceRevision(record), "summary", { status: "finished", note: "Selected summary is current" });
  publishDomainState(record, sourceRevision(record), "completion", { status: "finished", note: "Reviewed" });
  assert.deepEqual(agentMaintenanceTasks(record, approvals), []);
});
