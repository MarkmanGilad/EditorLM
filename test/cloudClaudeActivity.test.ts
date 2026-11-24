import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import * as path from "node:path";

async function fixture() {
  let extension: any = { isActive: true, packageJSON: { version: "2.1.331" } };
  let now = 0, calls = 0;
  let respond = (nonce: string, _request?: any): any => ({ schemaVersion: 1, nonce, state: "idle", processes: [{ pid: 123, start: "456" }] });
  const localRequire = createRequire(__filename), exports: any = {};
  const vscode = { extensions: { getExtension: (name: string) => {
    assert.equal(name, "anthropic.claude-code"); return extension;
  } }, commands: { executeCommand: async (name: string, request: { nonce: string }) => {
    calls++; assert.ok(["_editorlm.cloudIdle.claude", "_editorlm.cloudIdle.claudeHold"].includes(name)); return respond(request.nonce, request);
  } } };
  runInNewContext(await readFile(path.resolve(__dirname, "../src/integrations/cloudClaudeActivity.js"), "utf8"), {
    exports, setTimeout, clearTimeout, require: (name: string) => name === "vscode" ? vscode
      : name === "node:perf_hooks" ? { performance: { now: () => now } } : localRequire(name),
  });
  return { read: async (hold?: any) => JSON.parse(JSON.stringify(await exports.cloudClaudeActivity(hold))),
    setExtension: (value: unknown) => { extension = value; }, setResponse: (value: typeof respond) => { respond = value; },
    advance: (ms = 1900) => { now += ms; }, get calls() { return calls; } };
}

test("native hold receipts are bounded, challenge-bound and discounted by request time", async () => {
  const f = await fixture(), holdId = "a".repeat(64);
  f.setResponse((nonce, request) => {
    assert.equal(request.action, "prepare"); assert.equal(request.holdId, holdId); f.advance(20);
    return { schemaVersion: 1, nonce, state: "idle", processes: [], holdId, remainingMs: 14000, fenceReady: true };
  });
  assert.deepEqual(await f.read({ action: "prepare", holdId }), { state: "idle", processes: [], version: "2.1.331", holdId, remainingMs: 13980, fenced: true });
  for (const change of [{ remainingMs: 15001 }, { holdId: null, remainingMs: 1 }, { remainingMs: 0.5 }, { holdId: "bad" }]) {
    f.setResponse(nonce => ({ schemaVersion: 1, nonce, state: "idle", processes: [], holdId, remainingMs: 14000, fenceReady: true, ...change }));
    assert.equal((await f.read({ action: "status", holdId })).state, "unknown");
  }
});

test("native Claude response requires a fresh challenge and exact bounded process evidence", async () => {
  const f = await fixture();
  assert.deepEqual(await f.read(), { state: "idle", processes: [{ pid: 123, start: "456" }], version: "2.1.331" });
  for (const change of [
    (r: any) => { r.nonce = "stale"; }, (r: any) => { r.schemaVersion = 2; },
    (r: any) => { r.content = "unexpected"; }, (r: any) => { r.state = "running"; },
    (r: any) => { r.processes[0].start = ""; }, (r: any) => { r.processes[0].pid = 1; },
    (r: any) => { r.processes.push(r.processes[0]); },
    (r: any) => { r.processes = Array.from({ length: 257 }, (_, i) => ({ pid: i + 2, start: "1" })); },
    (r: any) => { r.processes[0].command = "private"; }, (r: any) => { r.state = "busy"; },
  ]) {
    f.setResponse(nonce => { const r = { schemaVersion: 1, nonce, state: "idle", processes: [{ pid: 123, start: "456" }] }; change(r); return r; });
    assert.deepEqual(await f.read(), { state: "unknown", processes: [] });
  }
  f.setResponse(nonce => ({ schemaVersion: 1, nonce, state: "busy", processes: [] }));
  assert.deepEqual(await f.read(), { state: "busy", processes: [], version: "2.1.331" });
});

test("inactive native extension is never activated and unpinned active versions fail closed", async () => {
  const f = await fixture();
  for (const value of [undefined, { isActive: false, packageJSON: { version: "2.1.331" } }]) {
    f.setExtension(value); assert.deepEqual(await f.read(), { state: "idle", processes: [] });
  }
  f.setExtension({ isActive: true, packageJSON: { version: "2.1.295" } });
  assert.equal((await f.read()).state, "unknown"); assert.equal(f.calls, 0);
});

test("missing adapters, reload during request and late replies cannot authorize idle", async () => {
  const f = await fixture();
  f.setResponse(() => { throw Error("command unavailable"); });
  assert.equal((await f.read()).state, "unknown");
  f.setResponse(nonce => { f.advance(); return { schemaVersion: 1, nonce, state: "idle", processes: [] }; });
  assert.equal((await f.read()).state, "unknown");
  f.setResponse(nonce => { f.setExtension(undefined); return { schemaVersion: 1, nonce, state: "idle", processes: [] }; });
  assert.equal((await f.read()).state, "unknown");
});

test("unanswered native requests time out", { timeout: 5000 }, async () => {
  const f = await fixture(); f.setResponse(() => new Promise(() => {}));
  assert.deepEqual(await f.read(), { state: "unknown", processes: [] });
});
