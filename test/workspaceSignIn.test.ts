import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { WorkspaceSignIn } from "../src/gateway/workspaceSignIn.js";

function fixture() {
  let now = 100_000, accepted = 0, failures = 0, opened = 0;
  let reply = async () => Response.json({ token: "synthetic" });
  let release!: () => void;
  let startBody: any, pollBody: any;
  const attempts: string[] = [];
  const flow = new WorkspaceSignIn({
    now: () => now,
    request: async (path, body) => {
      attempts.push(path);
      if (path === "start") { startBody = body; return Response.json({ url: "fixture" }); }
      pollBody = body; return reply();
    },
    open: async (_url, state) => { assert.equal(state, startBody.state); opened++; return true; },
    opened: code => assert.equal(code, startBody.state.slice(0, 8).toUpperCase()),
    wait: () => new Promise<void>(resolve => { release = resolve; }),
    accept: async (_value, current) => { if (current()) accepted++; },
    failed: () => { failures++; },
  });
  return { flow, attempts, tick: async () => { release(); await setImmediate(); }, advance: () => { now += 901_000; },
    reply: (next: typeof reply) => { reply = next; },
    get accepted() { return accepted; }, get failures() { return failures; }, get opened() { return opened; },
    get startBody() { return startBody; }, get pollBody() { return pollBody; } };
}

test("workspace sign-in collects an approved response with the initiating PKCE proof", async () => {
  const f = fixture(); await f.flow.start("en");
  assert.equal(f.opened, 1); assert.equal(f.accepted, 0);
  assert.equal(f.startBody.verifier, undefined);
  f.reply(async () => new Response(null, { status: 202 })); await f.tick();
  assert.equal(f.accepted, 0);
  assert.equal(createHash("sha256").update(f.pollBody.verifier).digest("base64url"), f.startBody.challenge);
  f.reply(async () => Response.json({ token: "synthetic" })); await f.tick();
  assert.equal(f.accepted, 1); assert.equal(f.failures, 0);
});

test("sign-out or disposal cannot store a late session reply", async () => {
  const f = fixture(); let finish!: (r: Response) => void;
  f.reply(() => new Promise(resolve => { finish = resolve; }));
  await f.flow.start("en"); await f.tick(); f.flow.cancel();
  finish(Response.json({ token: "synthetic" })); await setImmediate();
  assert.equal(f.accepted, 0); assert.equal(f.failures, 0);
});

test("expired attempts stop without another request; rapid repeats are rejected", async () => {
  const f = fixture(); await f.flow.start("en");
  await assert.rejects(f.flow.start("en"), /one minute/);
  f.advance(); await f.tick();
  assert.deepEqual(f.attempts, ["start"]); assert.equal(f.accepted, 0); assert.equal(f.failures, 1);
});

test("uncertain redemption and oversized responses do not retry or accept", async () => {
  for (const result of [() => Promise.reject(Error("network")),
    async () => new Response("x".repeat(65537)), async () => new Response(null, { status: 410 })]) {
    const f = fixture(); f.reply(result); await f.flow.start("en"); await f.tick();
    assert.deepEqual(f.attempts, ["start", "poll"]);
    assert.equal(f.accepted, 0); assert.equal(f.failures, 1);
  }
});
