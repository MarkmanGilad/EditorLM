import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FundingWorkAdmission, StorageWorkAdmission, type AutomaticWorkAdmission } from "../src/core/automaticWorkAdmission.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { processBasicTextSource, processExistingBasicTextSources, processWatchedSourceChanges,
  processBasicSourcePath, sourceRegistrationNeedsRetry } from "../src/sources/basicProcessing.js";

async function fixture() {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-registration-funding-"));
  await fs.mkdir(join(root, "sources"));
  await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
  await fs.writeFile(join(root, "sources/a.txt"), "First synthetic source.\n");
  await fs.writeFile(join(root, "sources/b.txt"), "Second synthetic source.\n");
  return root;
}
const denied: AutomaticWorkAdmission = { canStart: () => false, begin: () => undefined };
const allowed: AutomaticWorkAdmission = { canStart: () => true, begin: () => () => {} };

test("every registration entry defers without modifying the registry and a funded full scan resumes current bytes", async () => {
  const root = await fixture();
  try {
    await processExistingBasicTextSources(root, undefined, allowed);
    const registryPath = join(root, ".editorlm/state/source-registry.json");
    const before = await fs.readFile(registryPath, "utf8");
    const originalId = (await readSourceRegistry(root)).sources["sources/a.txt"]!.sourceId;
    await fs.writeFile(join(root, "sources/a.txt"), "Changed while funding unavailable.\n");
    assert.equal((await processBasicTextSource(root, "sources/a.txt", undefined, denied)).outcome, "deferred");
    for (const results of [await processExistingBasicTextSources(root, undefined, denied),
      await processBasicSourcePath(root, "sources", undefined, denied),
      await processWatchedSourceChanges(root, new Map([["sources/a.txt", "upsert"]]),
        { missingSince: new Map(), now: Date.now(), graceMs: 60_000 }, undefined, denied)])
      assert.ok(results.length && results.every(result => result.outcome === "deferred"));
    assert.equal(await fs.readFile(registryPath, "utf8"), before);
    assert.equal(sourceRegistrationNeedsRetry(root), true);
    const resumed = await processExistingBasicTextSources(root, undefined, allowed);
    assert.ok(resumed.every(result => result.outcome === "processed"));
    assert.equal(sourceRegistrationNeedsRetry(root), false);
    const after = (await readSourceRegistry(root)).sources["sources/a.txt"]!;
    assert.equal(after.sourceId, originalId);
    assert.equal(after.currentVersion, "v2");
    assert.equal(after.lastProcessed?.kind, "text-validated");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a denied initial scan does not create registration records or read source contents", async () => {
  const root = await fixture();
  try {
    // If admission fails, even an unavailable sources directory is not inspected.
    await fs.rename(join(root, "sources"), join(root, "unavailable-sources"));
    assert.equal((await processExistingBasicTextSources(root, undefined, denied))[0]!.outcome, "deferred");
    assert.deepEqual((await readSourceRegistry(root)).sources, {});
    await fs.rename(join(root, "unavailable-sources"), join(root, "sources"));
    await processExistingBasicTextSources(root, undefined, allowed);
    assert.equal(Object.keys((await readSourceRegistry(root)).sources).length, 2);
    assert.equal(sourceRegistrationNeedsRetry(root), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const gateKind of ["funding", "storage"]) test(`${gateKind} limit between files preserves the published first source and defers the next, with no failure record`, async () => {
  const root = await fixture(); let active = 0, enforceLoss = true;
  const state = () => {
    let completed = false;
    try { completed = JSON.parse(readFileSync(join(root, ".editorlm/state/source-registry.json"), "utf8"))
      .sources["sources/a.txt"]?.lastProcessed?.kind === "text-validated"; } catch {}
    return { state: enforceLoss && completed ? "draining" : "funded" };
  };
  const funded = new FundingWorkAdmission(gateKind==="funding"?state:()=>({state:"funded"}), () => { active++; return () => { active--; }; });
  const gate = gateKind==="storage"?new StorageWorkAdmission(funded,()=>({state:state().state==="funded"?"available":"full"})):funded;
  try {
    const results = await processExistingBasicTextSources(root, undefined, gate);
    assert.equal(active, 0);
    assert.deepEqual(results.map(result => [result.relativePath, result.outcome]),
      [["sources/a.txt", "processed"], ["sources/b.txt", "deferred"]]);
    assert.equal((await readSourceRegistry(root)).sources["sources/b.txt"], undefined);
    assert.equal(sourceRegistrationNeedsRetry(root), true);
    enforceLoss = false;
    await processExistingBasicTextSources(root, undefined, gate);
    assert.equal(sourceRegistrationNeedsRetry(root), false);
    assert.equal((await readSourceRegistry(root)).sources["sources/b.txt"]!.lastAttempt?.outcome, "processed");
    assert.equal(active, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("an admitted source retains its native fence through publication even if funding then ends", async () => {
  const root = await fixture(); let active = 0, state = "funded", publishedAtRelease = false;
  const gate: AutomaticWorkAdmission = {
    begin() { active++; return () => {
      publishedAtRelease = JSON.parse(readFileSync(join(root, ".editorlm/state/source-registry.json"), "utf8"))
        .sources["sources/a.txt"].lastProcessed.kind === "text-validated";
      active--;
    }; },
    canStart() { assert.equal(active, 1); state = "draining"; return true; },
  };
  try {
    assert.equal((await processBasicTextSource(root, "sources/a.txt", undefined, gate)).outcome, "processed");
    assert.equal(state, "draining"); assert.equal(active, 0); assert.equal(publishedAtRelease, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a scan releases its fence on error and cannot erase a concurrent deferred registration", async () => {
  const root = await fixture(); let active = 0;
  try {
    const broken: AutomaticWorkAdmission = {
      begin() { active++; return () => { active--; }; },
      canStart() { throw Error("synthetic grant read failure"); },
    };
    await assert.rejects(processExistingBasicTextSources(root, undefined, broken), /synthetic grant read failure/);
    assert.equal(active, 0);
    let concurrent: Promise<unknown> | undefined;
    const gate: AutomaticWorkAdmission = { begin: () => () => {}, canStart() {
      concurrent ??= processBasicTextSource(root, "sources/a.txt", undefined, denied);
      return true;
    } };
    const results = await processExistingBasicTextSources(root, undefined, gate);
    await concurrent;
    assert.ok(results.every(result => result.outcome === "processed"));
    assert.equal(sourceRegistrationNeedsRetry(root), true);
    await processExistingBasicTextSources(root, undefined, allowed);
    assert.equal(sourceRegistrationNeedsRetry(root), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("native stop preparation defers a funded registration, then a scan reconciles current rename and removal", async () => {
  const root = await fixture(); let stopping = false;
  const gate = new FundingWorkAdmission(() => ({ state: "funded" }), () => stopping ? undefined : () => {});
  try {
    await processExistingBasicTextSources(root, undefined, gate);
    const before = await readSourceRegistry(root), id = before.sources["sources/a.txt"]!.sourceId;
    await fs.rename(join(root, "sources/a.txt"), join(root, "sources/renamed.txt"));
    await fs.unlink(join(root, "sources/b.txt"));
    stopping = true;
    await processWatchedSourceChanges(root, new Map([["sources/a.txt", "remove"], ["sources/renamed.txt", "upsert"]]),
      { missingSince: new Map(), now: Date.now(), graceMs: 60_000 }, undefined, gate);
    assert.deepEqual((await readSourceRegistry(root)).sources, before.sources);
    assert.equal(sourceRegistrationNeedsRetry(root), true);
    stopping = false;
    await processExistingBasicTextSources(root, undefined, gate);
    const after = await readSourceRegistry(root);
    assert.equal(after.sources["sources/renamed.txt"]!.sourceId, id);
    assert.equal(after.sources["sources/a.txt"], undefined);
    assert.equal(after.sources["sources/b.txt"], undefined);
    assert.equal(sourceRegistrationNeedsRetry(root), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("overlapping scans cannot clear a newer retry after the original retry has already completed", async t => {
  const root = await fixture();
  const stability = require("../src/sources/sourceFileStability.js") as typeof import("../src/sources/sourceFileStability.js");
  const original = stability.observeStableSource;
  let release!: () => void, entered!: () => void, first = true;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  let outer: Promise<unknown> | undefined;
  try {
    await processExistingBasicTextSources(root, undefined, allowed);
    await processBasicTextSource(root, "sources/a.txt", undefined, denied);
    await fs.writeFile(join(root, "sources/a.txt"), "A new synthetic revision for overlapping scans.\n");
    t.mock.method(stability, "observeStableSource", async (...args: Parameters<typeof original>) => {
      if (first) { first = false; entered(); await waiting; }
      return original(...args);
    });
    outer = processExistingBasicTextSources(root, undefined, allowed);
    await started;
    await processExistingBasicTextSources(root, undefined, allowed);
    assert.equal(sourceRegistrationNeedsRetry(root), false);
    await processBasicTextSource(root, "sources/a.txt", undefined, denied);
    release(); await outer;
    assert.equal(sourceRegistrationNeedsRetry(root), true);
    await processExistingBasicTextSources(root, undefined, allowed);
    assert.equal(sourceRegistrationNeedsRetry(root), false);
  } finally {
    release(); await outer;
    await fs.rm(root, { recursive: true, force: true });
  }
});
