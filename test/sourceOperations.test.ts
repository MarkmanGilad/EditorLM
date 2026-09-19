import assert from "node:assert/strict";
import test from "node:test";
import { advanceSourceVersion, createSourceLifecycle, sourceRevision, validSourceLifecycle } from "../src/shared/sourceState.js";
import { assertSourceOperation, claimSourceOperation, heartbeatSourceOperation, releaseSourceOperation, validActiveSourceOperations } from "../src/shared/sourceOperations.js";
const owner = { ownerId: "window-one", ownerPid: process.pid };
const now = "2026-09-19T12:00:00Z";
const record = () => createSourceLifecycle("a".repeat(64));

test("canonical writers share one slot, while embedding can own its separate domain", () => {
  const source = record(), revision = sourceRevision(source);
  const run = claimSourceOperation(source, revision, "extraction", owner, now)!;
  assert.ok(run);
  assert.equal(claimSourceOperation(source, revision, "extraction", owner, now), undefined);
  assert.equal(claimSourceOperation(source, revision, "completion", owner, now), undefined);
  assert.ok(claimSourceOperation(source, revision, "embedding", owner, now));
  assert.ok(validSourceLifecycle(source));
  run.ownerId = "modified returned copy";
  assert.equal(source.activeOperations!.extraction!.ownerId, owner.ownerId);
});

test("old owners cannot publish, heartbeat or release the replacement operation", () => {
  const source = record(), revision = sourceRevision(source);
  const old = claimSourceOperation(source, revision, "extraction", owner, now)!;
  assert.equal(releaseSourceOperation(source, "extraction", old), true);
  const current = claimSourceOperation(source, revision, "extraction", owner, now)!;
  assert.notEqual(current.operationId, old.operationId);
  assert.throws(() => assertSourceOperation(source, "extraction", old), /ownership changed/);
  assert.throws(() => heartbeatSourceOperation(source, "extraction", old), /ownership changed/);
  assert.equal(releaseSourceOperation(source, "extraction", old), false);
  assertSourceOperation(source, "extraction", current);
});

test("source replacement fences the old run even if identical bytes later return", () => {
  const source = record();
  const old = claimSourceOperation(source, sourceRevision(source), "extraction", owner, now)!;
  advanceSourceVersion(source, "b".repeat(64));
  advanceSourceVersion(source, "a".repeat(64));
  assert.throws(() => assertSourceOperation(source, "extraction", old), /revision changed/);
  assert.equal(claimSourceOperation(source, sourceRevision(source), "extraction", owner, now), undefined);
  const domains = structuredClone(source.versions[source.currentVersion]!.domains);
  assert.equal(releaseSourceOperation(source, "extraction", old), true);
  assert.deepEqual(source.versions[source.currentVersion]!.domains, domains);
});

test("canonical publication fences prior operations; elapsed time alone never steals ownership", () => {
  const source = record();
  const run = claimSourceOperation(source, sourceRevision(source), "extraction", owner, now)!;
  assert.equal(claimSourceOperation(source, sourceRevision(source), "extraction", owner, "2030-01-01T00:00:00Z"), undefined);
  heartbeatSourceOperation(source, "extraction", run, "2026-09-19T12:01:00Z");
  assert.throws(() => heartbeatSourceOperation(source, "extraction", run, now), /heartbeat/);
  source.versions.v1!.canonicalRevision++;
  assert.throws(() => assertSourceOperation(source, "extraction", run), /revision changed/);
  assert.equal(releaseSourceOperation(source, "extraction", run), true);
});

test("registry rejects damaged operation metadata instead of discarding ownership", () => {
  const source = record();
  const run = claimSourceOperation(source, sourceRevision(source), "extraction", owner, now)!;
  for (const invalid of [{ ...run, ownerPid: 0 }, { ...run, heartbeatAt: "invalid" }, { ...run, approval: true }, { ...run, operationId: "" }]) {
    assert.equal(validActiveSourceOperations({ extraction: invalid }), false);
    assert.equal(validSourceLifecycle({ ...source, activeOperations: { extraction: invalid } }), false);
  }
  assert.equal(validActiveSourceOperations({ unknown: run }), false);
});

test("Python validates the same operation and rejects the same superseded writer", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const source = record();
  const run = claimSourceOperation(source, sourceRevision(source), "extraction", owner, now)!;
  const script = `import sys,json
sys.path.insert(0,'resources/project-shell/tools')
from source_state import *
data=json.loads(sys.argv[1]);r=data['record'];op=data['operation']
assert valid_source_lifecycle(r)
assert_source_operation(r,'extraction',op)
for key,value in [('ownerPid',0),('heartbeatAt','invalid'),('operationId','')]:
    assert not valid_active_source_operations({'extraction':dict(op,**{key:value})})
r['activeOperations']['extraction']['operationId']='replacement'
try:
    assert_source_operation(r,'extraction',op)
except ValueError:
    print('fenced')
else:
    raise AssertionError('old owner accepted')`;
  const result = await promisify(execFile)("python", ["-B", "-c", script, JSON.stringify({ record: source, operation: run })]);
  assert.equal(result.stdout.trim(), "fenced");
});
