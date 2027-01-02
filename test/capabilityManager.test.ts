import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir, readFile, utimes } from "node:fs/promises";
import { spawn } from "node:child_process";
import { readInstalledState } from "../src/capabilities/state.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { createRequire } from "node:module";
import { CapabilityManager, type CapabilitySetupSelection } from "../src/capabilities/manager.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";

const release: CapabilityRelease = { schemaVersion: 1, keyId: "test", id: "package.test", version: "1.0.0", category: "expertise",
  minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "Test", description: "Test" } },
  targets: [{ os: "win32", arch: "x64" }], dependencies: [], components: [{ type: "managed-data", handlerVersion: 1 }], assets: [] };

test("reopening an interrupted desktop setup rechecks its scoped consent without opening the general confirmation", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-starter-retry-"));
  let ready = false, confirmations = 0;
  const options = { root, scope: "starter-owner-project", confirm: async () => { throw Error("unexpected_general_confirmation"); },
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => { if (!ready) throw Error("catalog_unavailable"); }, apply: async () => ({}) }]]) };
  const confirm = async () => { confirmations++; return true; };
  const start = (manager: CapabilityManager) => manager.install([{ id: release.id }], "starter-retry", undefined, undefined, undefined, confirm, true);
  try {
    const first = new CapabilityManager(options);
    const operation = await start(first);
    assert.equal((await first.settled(operation.operationId)).state, "failed");
    assert.equal(confirmations, 0);
    ready = true;
    const reopened = new CapabilityManager(options);
    const retried = await start(reopened);
    assert.equal(retried.operationId, operation.operationId);
    assert.equal((await reopened.settled(retried.operationId)).state, "completed");
    assert.equal(confirmations, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed starter settings are read-only, account/project/key scoped and never override explicit requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-failed-setup-defaults-"));
  try {
    let ready = false, resolutions = 0, confirmations = 0;
    const options = { root, scope: JSON.stringify(["profile", "account", "folder"]),
      confirm: async () => { confirmations++; return true; },
      gateway: {
        resolve: async () => { resolutions++; return { releases: [release], totalBytes: 0 }; },
        authorize: async () => {}, asset: async () => assert.fail("unexpected asset"),
      },
      handlers: new Map([["managed-data@1", { validate: async () => { if (!ready) throw Error("catalog_unavailable"); }, apply: async () => ({}) }]]) };
    const key = "desktop-first-project-v1";
    const manager = new CapabilityManager(options);
    const settings: CapabilitySetupSelection["settings"] = { conversation: "Arabic", artifact: "Spanish", ocrLanguages: ["auto"] };
    const selection = { settings, hosts: [] };
    const ids = [release.id], requests = [{ id: release.id }];
    const { operationId } = await manager.install(requests, key, selection);
    assert.equal((await manager.settled(operationId)).state, "failed");
    const before = await readFile(join(root, "transactions", operationId + ".json"), "utf8");
    const recovered = await manager.failedSetupSettings(operationId, key, ids, []);
    assert.deepEqual(recovered, settings);
    recovered!.conversation = "English";
    assert.deepEqual(await manager.failedSetupSettings(operationId, key, ids, []), settings);
    for (const scope of [["profile", "other", "folder"], ["profile", "account", "other"], ["other", "account", "folder"]]) {
      const other = new CapabilityManager({ ...options, scope: JSON.stringify(scope) });
      assert.equal(await other.failedSetupSettings(operationId, key, ids, []), undefined);
    }
    assert.equal(await manager.failedSetupSettings(operationId, key + "-new", ids, []), undefined);
    assert.equal(await manager.failedSetupSettings(operationId, key, ["package.other"], []), undefined);
    assert.equal(await manager.failedSetupSettings(operationId, key, ids, ["codex"]), undefined);
    assert.equal(await readFile(join(root, "transactions", operationId + ".json"), "utf8"), before);
    const journal = join(root, "transactions", operationId + ".json");
    for (const state of ["awaiting_confirmation", "downloading", "verifying", "applying"]) {
      await writeFile(journal, JSON.stringify({ ...JSON.parse(before), state }));
      assert.deepEqual(await manager.failedSetupSettings(operationId, key, ids, []), settings, state);
    }
    for (const state of ["completed", "cancelled", "awaiting_host_reload"]) {
      await writeFile(journal, JSON.stringify({ ...JSON.parse(before), state }));
      assert.equal(await manager.failedSetupSettings(operationId, key, ids, []), undefined, state);
    }
    await writeFile(journal,before);
    assert.equal(resolutions, 1);
    assert.equal(confirmations, 0);
    await assert.rejects(manager.install(requests, key, { hosts: [], settings: recovered! }, undefined, undefined, undefined, true),
      /capability_idempotency_conflict/);
    assert.equal(confirmations, 0);
    ready = true;
    await manager.install(requests, key, selection, undefined, undefined, undefined, true);
    assert.equal((await manager.settled(operationId)).state, "completed");
    assert.equal(confirmations, 1);
    assert.equal(await manager.failedSetupSettings(operationId, key, ids, []), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("retry requests fresh confirmation for missing acknowledgements despite an unchanged plan", async () => {
  for (const accept of [true, false]) {
    const root = await mkdtemp(join(tmpdir(), "editorlm-renew-consent-"));
    let confirmations = 0, applications = 0, missing = false, fail = true;
    let decide!: (value: boolean) => void;
    const decision = new Promise<boolean>(resolve => { decide = resolve; });
    const options = { root, scope: "fixture",
      confirm: async () => { confirmations++; return confirmations === 1 ? true : decision; },
      requiresConfirmation: async () => missing,
      gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
      handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { applications++; if (fail) throw Error("interrupted"); return {}; } }]]) };
    try {
      const manager = new CapabilityManager(options);
      const operation = await manager.install([{ id: release.id }], "fresh-consent");
      const failed = await manager.settled(operation.operationId);
      assert.equal(failed.state, "failed");
      assert.ok(failed.approvalDigest);
      // Existing approval is reused while acknowledgements remain present.
      await manager.resume(operation.operationId);
      await manager.settled(operation.operationId);
      assert.equal(confirmations, 1);
      assert.equal(applications, 2);
      fail = false; missing = true;
      const restarted = new CapabilityManager(options);
      assert.equal((await restarted.resume(operation.operationId)).state, "awaiting_confirmation");
      // No apply may occur before the fresh trusted-UI decision resolves.
      await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(confirmations, 2);
      assert.equal(applications, 2);
      decide(accept);
      assert.equal((await restarted.settled(operation.operationId)).state, accept ? "completed" : "cancelled");
      assert.equal(applications, accept ? 3 : 2);
    } finally { decide(false); await rm(root, { recursive: true, force: true }); }
  }
});

test("retry preserves the original actionable failure when recovery still cannot finish", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-retry-diagnostic-"));
  const manager = new CapabilityManager({ root, scope: "fixture", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { throw Error("codex_mcp_ownership_conflict"); },
      rollback: async () => { throw Error("private recovery detail"); } }]]) });
  try {
    const operation = await manager.install([{ id: release.id }], "diagnostic");
    assert.equal((await manager.settled(operation.operationId)).error, "codex_mcp_ownership_conflict");
    for (let attempt = 0; attempt < 2; attempt++) {
      await manager.resume(operation.operationId);
      const result = await manager.settled(operation.operationId);
      assert.equal(result.error, "codex_mcp_ownership_conflict");
      assert.ok(result.externalEffects?.includes("managed-rollback-requires-repair"));
      assert.doesNotMatch(JSON.stringify(result), /private recovery detail/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("concurrent recovery never steals a live replacement lock or repeats effects", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-concurrent-recovery-"));
  let applied = 0;
  const options = { root, scope: "account", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { applied++; return {}; } }]]) };
  try {
    const initial = new CapabilityManager({ ...options, confirm: async () => false });
    const operation = await initial.install([{ id: release.id }], "recovery-race");
    const cancelled = await initial.settled(operation.operationId);
    await writeFile(join(root, "transactions", `${operation.operationId}.json`), JSON.stringify({ ...cancelled, state: "downloading" }));
    const deadPid = await new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true });
      child.once("error", reject);
      child.once("exit", () => resolve(child.pid!));
    });
    const lock = join(root, "installation.lock");
    await mkdir(lock);
    await writeFile(join(lock, "owner.json"), JSON.stringify({ pid: deadPid, operationId: operation.operationId }));
    const managers = [new CapabilityManager(options), new CapabilityManager(options)];
    const results = await Promise.allSettled(managers.map(manager => manager.resume(operation.operationId)));
    assert.ok(results.some(result => result.status === "fulfilled"));
    for (const manager of managers) await manager.settled(operation.operationId);
    assert.equal((await managers[0].status(operation.operationId)).state, "completed");
    assert.equal(applied, 1);
    // A live owner's marker survives a new recovery attempt unchanged.
    await writeFile(join(root, "transactions", `${operation.operationId}.json`), JSON.stringify({ ...cancelled, state: "downloading" }));
    await mkdir(lock);
    const marker = JSON.stringify({ pid: process.pid, operationId: operation.operationId });
    await writeFile(join(lock, "owner.json"), marker);
    await assert.rejects(new CapabilityManager(options).resume(operation.operationId), /installation_busy/);
    assert.equal(await readFile(join(lock, "owner.json"), "utf8"), marker);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("resume refuses a fresh ownerless installation lock and reclaims it only after the publication grace period", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-ownerless-recovery-"));
  const options = { root, scope: "account", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => ({}) }]]) };
  try {
    const initial = new CapabilityManager({ ...options, confirm: async () => false });
    const operation = await initial.install([{ id: release.id }], "ownerless-recovery");
    const cancelled = await initial.settled(operation.operationId);
    await writeFile(join(root, "transactions", `${operation.operationId}.json`), JSON.stringify({ ...cancelled, state: "downloading" }));
    const lock = join(root, "installation.lock");
    await mkdir(lock);
    await assert.rejects(new CapabilityManager(options).resume(operation.operationId), /installation_busy/);
    const old = new Date(Date.now() - 5_000);
    await utimes(lock, old, old);
    const recovered = new CapabilityManager(options);
    await recovered.resume(operation.operationId);
    assert.equal((await recovered.settled(operation.operationId)).state, "completed");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("resume after installed-state commit does not repeat or roll back handler effects", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-commit-recovery-"));
  let applied = 0;
  let rolledBack = 0;
  const options = { root, scope: "account", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { applied++; return {}; }, rollback: async () => { rolledBack++; } }]]) };
  try {
    const manager = new CapabilityManager(options);
    const operation = await manager.install([{ id: release.id }], "commit-recovery");
    const done = await manager.settled(operation.operationId);
    assert.equal(done.state, "completed");
    await writeFile(join(root, "transactions", `${done.operationId}.json`), JSON.stringify({ ...done, state: "applying" }));
    const restarted = new CapabilityManager(options);
    await restarted.resume(done.operationId);
    assert.equal((await restarted.settled(done.operationId)).state, "completed");
    assert.equal(applied, 1);
    assert.equal(rolledBack, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("partial provider commit survives a lost journal write and a dead owner's lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-partial-recovery-"));
  const hosts = ["codex", "claude-code"] as const;
  const providers: CapabilityRelease[] = hosts.map(host => ({ ...release, id: `provider.${host}`, category: "provider", components: [{ type: "provider", handlerVersion: 1, config: { host } }] }));
  const calls: string[] = [];
  let fail = true;
  const options = { root, scope: "recovery", confirm: async () => true,
    gateway: { resolve: async (ids: { id: string }[]) => ({ releases: providers.filter(item => ids.some(request => request.id === item.id)), totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["provider@1", { validate: async () => {}, apply: async (item: CapabilityRelease) => { calls.push(item.id); return item.id === "provider.claude-code" && fail ? { pendingProvider: "claude-code" as const, restartRequired: true } : { restartRequired: true }; }, rollback: async () => assert.fail("Must not roll back a committed host") }]]) };
  try {
    const manager = new CapabilityManager(options);
    const operation = await manager.install(providers.map(item => ({ id: item.id })), "partial-recovery");
    const done = await manager.settled(operation.operationId);
    assert.equal(done.state, "failed");
    await writeFile(join(root, "transactions", `${done.operationId}.json`), JSON.stringify({ ...done, state: "applying", pendingProviders: undefined }));
    const deadPid = await new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true });
      child.once("error", reject);
      child.once("exit", () => resolve(child.pid!));
    });
    await mkdir(join(root, "installation.lock"));
    await writeFile(join(root, "installation.lock", "owner.json"), JSON.stringify({ pid: deadPid, operationId: done.operationId }));
    fail = false;
    const restarted = new CapabilityManager(options);
    const retry = await restarted.resume(done.operationId);
    assert.notEqual(retry.operationId, done.operationId);
    assert.equal((await restarted.settled(retry.operationId)).state, "awaiting_host_reload");
    assert.deepEqual(calls, ["provider.codex", "provider.claude-code", "provider.claude-code"]);
    assert.deepEqual(Object.values((await readInstalledState(root)).profiles)[0].pendingProviders, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("capability manager returns before confirmation and cancellation makes no installation", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-manager-"));
  let confirm!: (value: boolean) => void;
  const decision = new Promise<boolean>(resolve => { confirm = resolve; });
  let applied = false;
  const manager = new CapabilityManager({ root, scope: "profile/account/project", confirm: async () => decision,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { applied = true; return {}; } }]]) });
  try {
    const operation = await manager.install([{ id: release.id }], "request-key");
    assert.equal(operation.state, "awaiting_confirmation");
    confirm(false);
    assert.equal((await manager.settled(operation.operationId)).state, "cancelled");
    assert.equal(applied, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("readiness completion waits for the terminal journal writer to release its lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-reload-cleanup-"));
  let unlock!: () => void, published!: () => void, verified = false;
  const cleanup = new Promise<void>(resolve => { unlock = resolve; });
  const terminal = new Promise<void>(resolve => { published = resolve; });
  const manager = new CapabilityManager({ root, scope: "account", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => ({ restartRequired: true }) }]]) });
  // Hold execute between its durable terminal journal and finally cleanup.
  const save = (manager as any).save.bind(manager);
  (manager as any).save = async (operation: any) => {
    await save(operation);
    if (operation.state === "awaiting_host_reload") { published(); await cleanup; }
  };
  let id: string | undefined;
  try {
    id = (await manager.install([{ id: release.id }], "reload-cleanup")).operationId;
    await terminal;
    const completion = manager.completeReload(id, async () => { verified = true; });
    void completion.catch(() => {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(verified, false);
    unlock();
    await completion;
    assert.equal(verified, true);
    assert.equal((await manager.status(id)).state, "completed");
  } finally {
    unlock();
    if (id) await manager.settled(id);
    await rm(root, { recursive: true, force: true });
  }
});

test("adding a data package does not reapply an installed core dependency or request reload", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-data-dependency-"));
  const core = { ...release, id: "editorlm.core", category: "core" as const };
  const data = { ...release, id: "package.language", dependencies: [{ id: core.id, version: core.version }] };
  const calls: string[] = [];
  const manager = new CapabilityManager({ root, scope: "account", confirm: async () => true,
    gateway: { resolve: async requested => ({ releases: requested[0].id === core.id ? [core] : [core, data], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async item => { calls.push(item.id); return { restartRequired: item.id === core.id }; } }]]) });
  try {
    const first = await manager.install([{ id: core.id }], "core-install");
    await manager.settled(first.operationId);
    await manager.completeReload(first.operationId, async () => {});
    const next = await manager.install([{ id: data.id }], "data-install");
    assert.equal((await manager.settled(next.operationId)).state, "completed");
    assert.deepEqual(calls, [core.id, data.id]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("capability manager binds idempotency to scope and reports host reload without repeating handlers", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-manager-"));
  let applied = 0;
  const options = { root, scope: "account-a", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { applied++; return { restartRequired: true, externalEffects: ["test host configured"] }; } }]]) };
  const manager = new CapabilityManager(options);
  try {
    const operation = await manager.install([{ id: release.id }], "request-key");
    const complete = await manager.settled(operation.operationId);
    assert.equal(complete.state, "awaiting_host_reload");
    assert.deepEqual(complete.externalEffects, ["test host configured"]);
    await manager.install([{ id: release.id }], "request-key");
    assert.equal(applied, 1);
    await assert.rejects(manager.install([{ id: "package.other" }], "request-key"), /idempotency_conflict/);
    await assert.rejects(new CapabilityManager({ ...options, scope: "account-b" }).status(operation.operationId), /scope_mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("capability manager rejects unsupported handlers before confirmation", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-manager-"));
  let confirmed = false;
  const manager = new CapabilityManager({ root, scope: "account", confirm: async () => { confirmed = true; return true; },
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() }, handlers: new Map() });
  try {
    const operation = await manager.install([{ id: release.id }], "request-key");
    assert.equal((await manager.settled(operation.operationId)).error, "capability_handler_unsupported");
    assert.equal(confirmed, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed handler preserves the prior installed version and does not publish the new pointer", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-manager-"));
  let selected = release;
  let fail = false;
  const manager = new CapabilityManager({ root, scope: "account", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [selected], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { if (fail) throw Error("private diagnostic"); return {}; } }]]) });
  try {
    const first = await manager.install([{ id: release.id }], "first-key");
    assert.equal((await manager.settled(first.operationId)).state, "completed");
    selected = { ...release, version: "2.0.0" };
    fail = true;
    const next = await manager.install([{ id: release.id }], "second-key");
    assert.equal((await manager.settled(next.operationId)).error, "capability_installation_failed");
    const state = await readInstalledState(root);
    assert.equal(Object.values(state.profiles)[0].releases[0].version, "1.0.0");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("newer installed-state schema is preserved and blocks installation before confirmation", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-manager-"));
  let confirmed = false;
  const manager = new CapabilityManager({ root, scope: "account", confirm: async () => { confirmed = true; return true; },
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 0 }), authorize: async () => {}, asset: async () => new Response() }, handlers: new Map() });
  try {
    await writeFile(join(root, "installed.json"), JSON.stringify({ schemaVersion: 99, profiles: {} }));
    const operation = await manager.install([{ id: release.id }], "request-key");
    assert.equal((await manager.settled(operation.operationId)).error, "capability_state_schema_unsupported");
    assert.equal(confirmed, false);
    await assert.rejects(readInstalledState(root), /schema_unsupported/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("retry requested after a failed journal waits for the previous lock cleanup", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-retry-cleanup-"));
  const lock = join(root, "installation.lock");
  const mutableFs = createRequire(__filename)("node:fs/promises") as typeof import("node:fs/promises");
  const originalRm = mutableFs.rm;
  let unlock!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { unlock = resolve; });
  const cleaning = new Promise<void>(resolve => { entered = resolve; });
  let hold = true, resolutions = 0, applied = 0;
  const cleanup = mock.method(mutableFs, "rm", async (...args: Parameters<typeof rm>) => {
    if (String(args[0]) === lock && hold) { hold = false; entered(); await gate; }
    return originalRm(...args);
  });
  const manager = new CapabilityManager({ root, scope: "fixture", confirm: async () => true,
    gateway: { resolve: async () => {
      if (++resolutions === 1) throw Error("capability_skill_declaration_mismatch");
      return { releases: [release], totalBytes: 0 };
    }, authorize: async () => {}, asset: async () => new Response() },
    handlers: new Map([["managed-data@1", { validate: async () => {}, apply: async () => { applied++; return {}; } }]]) });
  let id: string | undefined;
  try {
    const operation = await manager.install([{ id: release.id }], "retry-cleanup");
    id = operation.operationId;
    await cleaning;
    assert.equal((await manager.status(id)).state, "failed");
    const retry = manager.resume(id);
    await new Promise(resolve => setTimeout(resolve, 30));
    unlock();
    await retry;
    assert.equal((await manager.settled(id)).state, "completed");
    assert.equal(resolutions, 2);
    assert.equal(applied, 1);
  } finally {
    unlock();
    if (id) await manager.settled(id).catch(() => {});
    cleanup.mock.restore();
    await rm(root, { recursive: true, force: true });
  }
});
