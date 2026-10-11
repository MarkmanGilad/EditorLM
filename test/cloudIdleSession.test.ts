import assert from "node:assert/strict";
import test from "node:test";
import { CloudIdleSession, type IdleWorkState, type IdleAgentProcess, type IdleAgentProvider } from "../src/core/cloudIdleSession.js";

const policy = { revision: 7, warningMs: 30 * 60_000, disconnectMs: 45 * 60_000 };
const challenge = "a".repeat(64), holdId = "b".repeat(64);
function fixture() {
  let now = 0, dirty = false, saves = 0, background: IdleWorkState = "idle";
  let continueWorking = () => {};
  const warnings: number[] = [];
  const env = {
    now: () => now, dirty: () => dirty, background: async () => background,
    funding: () => ({ state: "funded" }),
    ownerStop: (_request: string) => false,
    agents: async (_id?: string) => ({ state: "idle" as IdleWorkState, processes: [] as IdleAgentProcess[], fenceProviders: [] as IdleAgentProvider[] }),
    acquireInput: async (_id: string) => 15000, releaseInput: async (_id: string) => {},
    disconnect: async (_id: string) => true,
    save: async () => { saves++; dirty = false; return true; },
    warn: (remaining: number, resume: () => void) => { warnings.push(remaining); continueWorking = resume; },
    warnUsage: (_minutes: number, _resume: () => void) => {},
  };
  const session = new CloudIdleSession("credits-new-azure:test", env);
  const call = (method: string, overrides = {}) => session.dispatch("cloud_idle_" + method,
    { challenge, policy, ...(["prepare", "cancel", "disconnect"].includes(method) ? { holdId } : {}), ...overrides });
  return { session, env, call, warnings, resume: () => continueWorking(), saves: () => saves,
    at: (value: number) => { now = value; }, dirty: (value: boolean) => { dirty = value; }, work: (value: IdleWorkState) => { background = value; } };
}
async function warned(f: ReturnType<typeof fixture>) {
  f.at(policy.warningMs); assert.equal((await f.call("warn")).warningShown, true);
  f.at(policy.disconnectMs);
}

test("a whole-workspace usage warning rechecks local work, deduplicates receipts and never saves or disconnects", async () => {
  const f = fixture(), shown: number[] = []; let resume = () => {};
  f.env.warnUsage = (minutes, action) => { shown.push(minutes); resume = action; };
  await f.call("status"); f.at(3600000); f.dirty(true);
  const usage = { episode: "c".repeat(64), revision: 4, intervalMs: 3600000, bucket: 1, idleForMs: 3600000 };
  assert.equal((await f.call("usage_warning", { usage })).accepted, true);
  assert.equal((await f.call("usage_warning", { usage })).accepted, true);
  assert.deepEqual(shown, [60]); assert.equal(f.saves(), 0);
  const status = await f.call("status");
  assert.equal(status.dirty, true); assert.equal(status.prepared, false); assert.equal(status.warningShown, false);
  f.at(7200000);
  assert.equal((await f.call("usage_warning", { usage: { ...usage, bucket: 2, idleForMs: 7200000 } })).accepted, true);
  assert.deepEqual(shown, [60, 120]);
  resume(); assert.equal((await f.call("usage_warning", { usage })).accepted, false);
});

test("usage warning rejects malformed scope, busy work, changed idle policy and disposed sessions", async () => {
  const usage = { episode: "c".repeat(64), revision: 4, intervalMs: 60000, bucket: 1, idleForMs: 60000 };
  for (const state of ["busy", "unknown"] as const) {
    const f = fixture(); await f.call("status"); f.at(60000); f.work(state);
    assert.equal((await f.call("usage_warning", { usage })).accepted, false);
  }
  const f = fixture(); await f.call("status"); f.at(60000);
  assert.equal((await f.call("usage_warning", { usage, policy: { ...policy, revision: policy.revision + 1 } })).accepted, false);
  for (const changes of [{ bucket: true }, { bucket: 2 }, { idleForMs: 59999 }, { revision: 0 }, { episode: "bad" }, { private: true }]) {
    await assert.rejects(f.call("usage_warning", { usage: { ...usage, ...changes } }), /cloud_idle_request_invalid/);
  }
  await assert.rejects(f.call("usage_warning", { usage, reason: "funding" }), /cloud_idle_request_invalid/);
  f.session.dispose(); assert.equal((await f.call("usage_warning", { usage })).accepted, false);
});

test("funding drain saves immediately without claiming idle time or an idle warning", async () => {
  const f = fixture(); f.env.funding = () => ({ state: "draining" }); f.dirty(true);
  const ready = await f.call("prepare", { reason: "funding" });
  assert.equal(ready.reason, "funding"); assert.equal(ready.prepared, true);
  assert.equal(ready.idleForMs, 0); assert.equal(ready.warningShown, false);
  assert.equal(f.saves(), 1); assert.deepEqual(f.warnings, []);
  assert.equal((await f.call("disconnect")).requested, false, "idle request cannot reuse a funding hold");
  await f.call("prepare", { reason: "funding" });
  assert.equal((await f.call("disconnect", { reason: "funding" })).requested, true);
});

test("owner consent bypasses only the idle timer and binds every receipt to the request", async () => {
  const f = fixture(), ownerRequest = "c".repeat(64), reason = { reason: "owner", ownerRequest };
  f.env.ownerStop = id => id === ownerRequest; f.dirty(true);
  const ready = await f.call("prepare", reason);
  assert.equal(ready.prepared, true); assert.equal(ready.reason, "owner"); assert.equal(ready.ownerRequest, ownerRequest);
  assert.equal(ready.warningShown, false); assert.equal(ready.idleForMs, 0); assert.equal(f.saves(), 1);
  assert.equal((await f.call("agents", { ...reason, holdId })).state, "idle");
  assert.equal((await f.call("disconnect", reason)).requested, true);
  await assert.rejects(f.call("prepare", { ...reason, ownerRequest: "d".repeat(64) }), /cloud_owner_stop_unavailable/);
  await assert.rejects(f.call("prepare", { reason: "owner" }), /cloud_idle_request_invalid/);
  await assert.rejects(f.call("prepare", { reason: "funding", ownerRequest }), /cloud_idle_request_invalid/);
});

test("owner requests retain background, unsaved work, input and agent guards", async () => {
  const reason = { reason: "owner", ownerRequest: "c".repeat(64) };
  for (const mode of ["busy", "unknown", "save", "activity", "expired", "work"]) {
    const f = fixture(); f.env.ownerStop = () => true;
    if (mode === "busy" || mode === "unknown") f.work(mode);
    if (mode === "save") f.env.save = async () => false;
    if (mode === "activity") f.env.save = async () => { f.session.activity(); return true; };
    if (mode === "expired") f.env.save = async () => { f.at(15000); return true; };
    if (mode === "work") f.session.beginWork();
    assert.equal((await f.call("prepare", reason)).prepared, false, mode);
    assert.equal((await f.call("disconnect", reason)).requested, false, mode);
  }
  const f = fixture(); f.env.ownerStop = () => true;
  await f.call("prepare", reason);
  assert.equal((await f.call("disconnect")).requested, false, "An automatic request cannot reuse an owner hold");
});

test("revoked owner consent across asynchronous boundaries cancels without claiming a stop", async () => {
  const reason = { reason: "owner", ownerRequest: "c".repeat(64) };
  for (const at of ["background", "acquire", "save", "agents", "disconnect"]) {
    const f = fixture(); let valid = true, saves = 0; f.env.ownerStop = () => valid;
    f.env.save = async () => { saves++; if (at === "save") valid = false; return true; };
    if (at === "background") f.env.background = async () => { valid = false; return "idle"; };
    if (at === "acquire") f.env.acquireInput = async () => { valid = false; return 15000; };
    const ready = await f.call("prepare", reason);
    if (["background", "acquire", "save"].includes(at)) {
      assert.equal(ready.prepared, false, at);
      if (at !== "save") assert.equal(saves, 0, at);
    } else if (at === "agents") {
      f.env.agents = async () => { valid = false; return { state: "idle", processes: [], fenceProviders: [] }; };
      assert.equal((await f.call("agents", { ...reason, holdId })).state, "unknown");
    } else {
      f.env.disconnect = async () => { valid = false; return true; };
      assert.equal((await f.call("disconnect", reason)).requested, false);
    }
  }
});

test("funding drain requires current verified denial and still refuses busy or unknown work", async () => {
  const f = fixture();
  for (const state of ["funded", "grace", "unknown"]) {
    f.env.funding = () => ({ state });
    await assert.rejects(f.call("prepare", { reason: "funding" }), /cloud_funding_drain_unavailable/);
  }
  f.env.funding = () => { throw Error("unreadable"); };
  await assert.rejects(f.call("prepare", { reason: "funding" }), /cloud_funding_drain_unavailable/);
  assert.equal(f.saves(), 0);
  f.env.funding = () => ({ state: "draining" });
  for (const state of ["busy", "unknown"] as const) {
    f.work(state); assert.equal((await f.call("prepare", { reason: "funding" })).prepared, false);
  }
  f.work("idle"); const finish = f.session.beginWork();
  assert.equal((await f.call("prepare", { reason: "funding" })).prepared, false);
  finish(); assert.equal((await f.call("prepare", { reason: "funding" })).prepared, true);
});

test("funding changes during save or disconnect invalidate the drain without claiming successful stop", async () => {
  for (const during of ["save", "disconnect"]) {
    const f = fixture(); let state = "draining"; f.env.funding = () => ({ state });
    let releases = 0; f.env.releaseInput = async () => { releases++; };
    if (during === "save") f.env.save = async () => { state = "funded"; return true; };
    else f.env.disconnect = async () => { state = "unknown"; return true; };
    const ready = await f.call("prepare", { reason: "funding" });
    if (during === "save") assert.equal(ready.prepared, false);
    else assert.equal((await f.call("disconnect", { reason: "funding" })).requested, false);
    assert.ok(releases > 0);
  }
});

test("funding drain retains save failure and user-activity cancellation safeguards", async () => {
  for (const failure of ["save", "activity", "expired"]) {
    const f = fixture(); f.env.funding = () => ({ state: "draining" });
    f.env.save = async () => {
      if (failure === "activity") f.session.activity();
      if (failure === "expired") f.at(15000);
      return failure !== "save";
    };
    assert.equal((await f.call("prepare", { reason: "funding" })).prepared, false);
    assert.equal((await f.call("disconnect", { reason: "funding" })).requested, false);
  }
});

test("root agent attribution contains only native identity and a current matching hold", async () => {
  const f = fixture(), process: IdleAgentProcess = { provider: "claude", version: "2.1.292", pid: 123, start: "456" };
  f.env.agents = async id => { assert.ok(id === undefined || id === holdId); return { state: "idle", processes: [process], fenceProviders: id ? ["claude"] : [] }; };
  assert.deepEqual((await f.call("agents")).processes, [process]);
  assert.equal((await f.call("agents", { holdId })).state, "unknown");
  await warned(f); await f.call("prepare");
  const held = await f.call("agents", { holdId });
  assert.equal(held.scope, "editor-agents"); assert.equal(held.holdId, holdId);
  assert.equal(held.holdRemainingMs, 15000); assert.deepEqual(held.processes, [process]);
  assert.equal((await f.call("agents", { holdId: "c".repeat(64) })).state, "unknown");
  f.env.agents = async id => { f.session.activity(); return { state: "idle", processes: [process], fenceProviders: id ? ["claude"] : [] }; };
  const raced = await f.call("agents", { holdId });
  assert.equal(raced.state, "unknown"); assert.deepEqual(raced.processes, []);
  assert.equal(raced.holdId, null); assert.equal(raced.holdRemainingMs, 0);
});

test("malformed or missing native identity cannot cross the root metadata boundary", async () => {
  const f = fixture(), process: IdleAgentProcess = { provider: "claude", version: "2.1.292", pid: 123, start: "456" };
  for (const processes of [[{ ...process, path: "/tmp/untrusted" }], [process, process],
    [{ ...process, start: "" }], [{ ...process, pid: 1 }], Array.from({ length: 65 }, (_, i) => ({ ...process, pid: i + 2 }))]) {
    f.env.agents = async () => ({ state: "idle", processes, fenceProviders: [] });
    assert.equal((await f.call("agents")).state, "unknown");
  }
  f.env.agents = async () => { throw Error("unavailable"); };
  assert.equal((await f.call("agents")).state, "unknown");
});

test("native editor warning is at 30 minutes and save preparation at 45 total", async () => {
  const f = fixture();
  f.at(policy.warningMs - 1); await f.call("warn"); assert.deepEqual(f.warnings, []);
  f.at(policy.warningMs); const warning = await f.call("warn");
  assert.equal(warning.idleForMs, policy.warningMs); assert.deepEqual(f.warnings, [15 * 60_000]);
  await f.call("warn"); assert.equal(f.warnings.length, 1);
  f.at(policy.disconnectMs - 1); assert.equal((await f.call("prepare")).prepared, false);
  f.at(policy.disconnectMs); f.dirty(true);
  const ready = await f.call("prepare");
  assert.equal(ready.prepared, true); assert.equal(ready.dirty, false); assert.equal(f.saves(), 1);
  assert.equal(ready.idleForMs, policy.disconnectMs); assert.equal(ready.holdRemainingMs, 15_000);
  assert.equal(ready.scope, "editor"); assert.equal(ready.challenge, challenge);
  assert.deepEqual(Object.keys(ready).sort(), ["background", "challenge", "deploymentId", "dirty", "holdId", "holdRemainingMs", "idleForMs", "policy", "prepared", "schemaVersion", "scope", "sequence", "warningShown"]);
  assert.equal((await f.call("prepare")).prepared, true); assert.equal(f.saves(), 1);
});

test("editor activity and Keep working cancel the old warning", async () => {
  for (const resume of [false, true]) {
    const f = fixture(); await warned(f);
    if (resume) f.resume(); else f.session.activity();
    const state = await f.call("prepare");
    assert.equal(state.prepared, false); assert.equal(state.warningShown, false);
    assert.equal(state.idleForMs, 0); assert.equal(f.saves(), 0);
  }
});

test("busy, unknown, invalid and failing background checks all prevent disconnect evidence", async () => {
  for (const state of ["busy", "unknown", "invalid", "throw"]) {
    const f = fixture(); await warned(f);
    f.env.background = async () => { if (state === "throw") throw Error("metadata unavailable"); return state as IdleWorkState; };
    const result = await f.call("prepare");
    assert.equal(result.prepared, false); assert.equal(result.warningShown, false); assert.equal(f.saves(), 0);
    f.env.background = async () => "idle";
    assert.equal((await f.call("prepare")).prepared, false);
  }
});

test("managed work remains busy until its final completion, then restarts idle timing", async () => {
  const f = fixture(); await warned(f);
  const done = f.session.beginWork();
  f.at(policy.disconnectMs * 2); assert.equal((await f.call("status")).background, "busy");
  done(); done();
  assert.equal((await f.call("status")).idleForMs, 0);
  assert.equal((await f.call("prepare")).prepared, false);
});

test("save failure, retained dirty state and edits during save never yield a prepared receipt", async () => {
  for (const mode of ["false", "throw", "dirty", "edit", "timeout", "queued"]) {
    const f = fixture(); await warned(f); f.dirty(true);
    f.env.save = async () => {
      if (mode === "throw") throw Error("save failed");
      if (mode === "false") return false;
      if (mode !== "dirty") f.dirty(false);
      if (mode === "edit") f.session.activity();
      if (mode === "timeout") f.at(policy.disconnectMs + 15_000);
      if (mode === "queued") f.work("busy");
      return true;
    };
    const result = await f.call("prepare");
    assert.equal(result.prepared, false, mode);
    assert.equal(result.holdId, null, mode);
  }
});

test("handshake blocks new managed work, and activity, cancellation or expiry releases it", async () => {
  for (const mode of ["activity", "cancel", "expiry"]) {
    const f = fixture(); await warned(f); await f.call("prepare");
    assert.throws(() => f.session.beginWork(), /cloud_idle_preparing/);
    if (mode === "activity") f.session.activity();
    if (mode === "cancel") await f.call("cancel");
    if (mode === "expiry") f.at(policy.disconnectMs + 15_000);
    const finish = f.session.beginWork(); finish();
    assert.equal((await f.call("status")).prepared, false);
  }
});

test("a second hold cannot reuse or cancel another preparation", async () => {
  const f = fixture(); await warned(f); await f.call("prepare");
  assert.equal((await f.call("prepare", { holdId: "c".repeat(64) })).prepared, false);
  await f.call("cancel", { holdId: "c".repeat(64) });
  assert.equal((await f.call("prepare")).prepared, true); assert.equal(f.saves(), 1);
});

test("a missing or late warning cannot authorize immediate disconnect", async () => {
  const f = fixture(); f.at(policy.disconnectMs);
  assert.equal((await f.call("prepare")).prepared, false);
  const late = await f.call("warn");
  assert.equal(late.warningShown, false); assert.equal(late.idleForMs, 0);
  assert.deepEqual(f.warnings, []); assert.equal(f.saves(), 0);
});

test("policy is explicit and version-bound, with no hard-coded duration fallback", async () => {
  const f = fixture(); await warned(f);
  assert.equal((await f.call("prepare", { policy: { ...policy, revision: 8 } })).prepared, false);
  for (const params of [{ challenge }, { challenge, policy: {} }, { challenge, policy, files: [] },
    { challenge, policy: { ...policy, warningMs: 0 } }, { challenge, policy: { ...policy, disconnectMs: policy.warningMs } },
    { challenge, policy: { ...policy, revision: true } }, { challenge: "bad", policy }]) {
    await assert.rejects(f.session.dispatch("cloud_idle_status", params), /cloud_idle_request_invalid/);
  }
  const short = fixture(), selected = { revision: 9, warningMs: 10, disconnectMs: 20 };
  short.at(10); await short.call("warn", { policy: selected });
  short.at(20); assert.equal((await short.call("prepare", { policy: selected })).prepared, true);
});

test("a new policy starts a prospective idle interval and cannot shorten its warning window", async () => {
  const f = fixture(), selected = { revision: 8, warningMs: 20 * 60_000, disconnectMs: 35 * 60_000 };
  await f.call("status");
  const changedAt = 34 * 60_000;
  f.at(changedAt);
  const changed = await f.call("warn", { policy: selected });
  assert.equal(changed.idleForMs, 0); assert.equal(changed.warningShown, false);
  assert.deepEqual(f.warnings, []);
  f.at(changedAt + selected.warningMs);
  assert.equal((await f.call("warn", { policy: selected })).warningShown, true);
  assert.deepEqual(f.warnings, [15 * 60_000]);
  f.at(changedAt + selected.disconnectMs - 1);
  assert.equal((await f.call("prepare", { policy: selected })).prepared, false);
  f.at(changedAt + selected.disconnectMs);
  assert.equal((await f.call("prepare", { policy: selected })).prepared, true);
});

test("activity racing a slow metadata read invalidates its idle observation", async () => {
  const f = fixture(); await warned(f);
  f.env.background = async () => { f.session.activity(); return "idle"; };
  assert.equal((await f.call("prepare")).prepared, false); assert.equal(f.saves(), 0);
});

test("clock reversal and disposal cannot supply idle permission", async () => {
  const f = fixture(); await warned(f); f.at(0);
  await assert.rejects(f.call("prepare"), /cloud_idle_clock_invalid/);
  const stopped = fixture(); await warned(stopped); stopped.session.dispose();
  const state = await stopped.call("prepare"); assert.equal(state.background, "unknown"); assert.equal(state.prepared, false);
});


test("failed or invalid native input holds never invoke save or grant preparation", async () => {
  for (const value of [0, -1, 15001, NaN, 1.5, "throw"]) {
    const f = fixture(); await warned(f); const releases: string[] = [];
    f.env.acquireInput = async () => { if (typeof value !== "number") throw Error("browser unavailable"); return value; };
    f.env.releaseInput = async id => { releases.push(id); };
    const receipt = await f.call("prepare");
    assert.equal(receipt.prepared, false); assert.equal(receipt.holdId, null); assert.equal(f.saves(), 0);
    assert.ok(releases.includes(holdId), "Even ambiguous browser acquire is released");
  }
});

test("activity or cancellation racing native input acquisition releases late success without saving", async () => {
  for (const mode of ["activity", "cancel", "dispose"]) {
    const f = fixture(); await warned(f); const releases: string[] = [];
    let acquired!: (remaining: number) => void;
    f.env.acquireInput = () => new Promise(resolve => { acquired = resolve; });
    f.env.releaseInput = async id => { releases.push(id); };
    const preparing = f.call("prepare");
    while (!acquired) await Promise.resolve();
    if (mode === "activity") f.session.activity();
    if (mode === "cancel") await f.call("cancel");
    if (mode === "dispose") f.session.dispose();
    assert.ok(releases.includes(holdId));
    acquired(15000);
    assert.equal((await preparing).prepared, false); assert.equal(f.saves(), 0);
    assert.ok(releases.length >= 2, "Late acquire is released again after settling");
  }
});

test("root receipt lifetime cannot exceed the remaining native input lease", async () => {
  const f = fixture(); await warned(f);
  f.env.acquireInput = async () => 4000;
  const receipt = await f.call("prepare"); assert.equal(receipt.prepared, true); assert.equal(receipt.holdRemainingMs, 4000);
  f.at(policy.disconnectMs + 4000);
  const expired = await f.call("status");
  assert.equal(expired.prepared, false); assert.equal(expired.holdId, null); assert.equal(expired.holdRemainingMs, 0);
});


test("disconnect requires the same saved current hold and rechecks all background work", async () => {
  for (const mode of ["ready", "unprepared", "foreign", "activity", "dirty", "busy", "expiry", "policy"]) {
    const f = fixture(); await warned(f); let disconnects = 0;
    f.env.disconnect = async id => { assert.equal(id, holdId); disconnects++; return true; };
    if (mode !== "unprepared") await f.call("prepare");
    if (mode === "activity") f.session.activity();
    if (mode === "dirty") f.dirty(true);
    if (mode === "busy") f.work("busy");
    if (mode === "expiry") f.at(policy.disconnectMs + 15000);
    const fields = mode === "foreign" ? { holdId: "c".repeat(64) } : mode === "policy" ? { policy: { ...policy, revision: 9 } } : {};
    const receipt = await f.call("disconnect", fields);
    assert.equal(receipt.scope, "editor-disconnect"); assert.equal(receipt.requested, mode === "ready", mode);
    assert.equal(disconnects, mode === "ready" ? 1 : 0, mode);
    assert.equal("prepared" in receipt, false, "A navigation request is not an idle or stopped receipt");
  }
});

test("a failed or lost native disconnect reply releases input and cannot report requested success", async () => {
  for (const throws of [true, false]) {
    const f = fixture(); await warned(f); await f.call("prepare"); let released = false;
    f.env.releaseInput = async () => { released = true; };
    f.env.disconnect = async () => { if (throws) throw Error("browser connection closed"); return false; };
    assert.equal((await f.call("disconnect")).requested, false); assert.equal(released, true);
    assert.equal((await f.call("status")).prepared, false);
  }
});
