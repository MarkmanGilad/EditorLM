import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicTextSource, processWatchedSourceChanges } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry, withRegistryLock } from "../src/sources/sourceRegistry.js";
import { resolveSourceIdentity, sourceIdentityInquiry } from "../src/sources/sourceIdentity.js";
import { createHash } from "node:crypto";
import { maximumSourceStabilityAttempts } from "../src/sources/sourceFileStability.js";

async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-watcher-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await initializeTestProject(root);
  const missingSince = new Map<string, number>();
  return { root, missingSince,
    write: (source: string, text: string) => fs.writeFile(path.join(root, source), text),
    batch: (now: number, changes: Array<[string, "upsert" | "remove"]> = []) =>
      processWatchedSourceChanges(root, new Map(changes), { missingSince, now, graceMs: 60_000 }) };
}

test("a directory replacing a registered file preserves its history and the identity of a file moved into it", async t => {
  const f = await fixture(t);
  const directory = "sources/Motion", oldPath = "sources/slides.txt", newPath = directory + "/slides.txt";
  await f.write(directory, "");
  await f.write(oldPath, "Slides with previously registered text.");
  await f.batch(0, [[directory, "upsert"], [oldPath, "upsert"]]);
  const before = (await readSourceRegistry(f.root)).sources;
  await fs.unlink(path.join(f.root, directory));
  await fs.mkdir(path.join(f.root, directory));
  await fs.rename(path.join(f.root, oldPath), path.join(f.root, newPath));
  await f.batch(1000, [[directory, "upsert"]]);
  assert.equal(f.missingSince.get(directory), 1000);
  await f.batch(61000);
  const after = await readSourceRegistry(f.root);
  assert.equal(after.sources[directory], undefined);
  assert.equal(after.deletedSources[before[directory]!.sourceId]!.lastPath, directory);
  assert.equal(after.sources[oldPath], undefined);
  assert.equal(after.sources[newPath]!.sourceId, before[oldPath]!.sourceId);
  assert.equal(after.sources[newPath]!.currentVersion, before[oldPath]!.currentVersion);
  assert.deepEqual(after.unresolvedIdentities, {});
});

test("direct text samples outside the registry lock and retries a save during the quiet window", async t => {
  const f = await fixture(t), source = "sources/settling.txt";
  await f.write(source, "First bytes of an unfinished save.");
  const stability = require("../src/sources/sourceFileStability.js") as typeof import("../src/sources/sourceFileStability.js");
  const observe = stability.observeStableSource;
  let samples = 0;
  const updated = "Final bytes after the editor finished saving.";
  const mocked = t.mock.method(stability, "observeStableSource", async (root: string, file: string, hash: string) => {
    samples++;
    return observe(root, file, hash, async () => {
      await assert.rejects(fs.access(path.join(root, ".editorlm/state/source-registry.lock")), { code: "ENOENT" });
      if (samples === 1) await withRegistryLock(root, () => f.write(source, updated));
      await new Promise(resolve => setTimeout(resolve, stability.sourceStabilitySampleMs));
    });
  });
  try {
    assert.equal((await processBasicTextSource(f.root, source)).outcome, "processed");
    assert.equal(samples, 2);
    // A duplicate watcher event uses metadata, without another quiet-window wait.
    assert.equal((await processBasicTextSource(f.root, source)).outcome, "processed");
    assert.equal(samples, 2);
  } finally { mocked.mock.restore(); }
  const record = (await readSourceRegistry(f.root)).sources[source]!;
  assert.equal(record.sourceSha256, createHash("sha256").update(updated).digest("hex"));
  assert.equal(record.lastProcessed.characterCount, updated.length);
  assert.equal(record.versions[record.currentVersion].domains.extraction.status, "finished");
});

test("direct text retries a save between hashing, inventory reading and publication without publishing mixed versions", async t => {
  for (const changeBeforeRead of [true, false]) {
    const f = await fixture(t), source = "sources/changing.md", target = path.join(f.root, source);
    const original = "Original plain text.";
    const updated = "Updated text with ![Evidence](figure.png).";
    await f.write(source, original);
    const nativeFs = require("node:fs/promises") as typeof fs;
    const read = nativeFs.readFile;
    let changed = false;
    const mocked = t.mock.method(nativeFs, "readFile", async (...args: any[]) => {
      if (String(args[0]) !== target || changed) return (read as any)(...args);
      changed = true;
      if (changeBeforeRead) await f.write(source, updated);
      const result = await (read as any)(...args);
      if (!changeBeforeRead) await f.write(source, updated);
      return result;
    });
    try {
      assert.equal((await processBasicTextSource(f.root, source)).outcome, "processed");
    } finally { mocked.mock.restore(); }
    assert.equal(changed, true);
    const record = (await readSourceRegistry(f.root)).sources[source]!;
    const hash = createHash("sha256").update(updated).digest("hex");
    assert.equal(record.sourceSha256, hash);
    assert.equal(record.lastProcessed.canonicalTextSha256, hash);
    assert.equal(record.lastProcessed.markdownImageInventory.sourceSha256, hash);
    assert.equal(record.lastProcessed.characterCount, updated.length);
    assert.equal(record.versions[record.currentVersion].domains.completion.status, "pending");
    const events = (await fs.readFile(path.join(f.root, ".editorlm/state/processing-log.jsonl"), "utf8"))
      .split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(event => event.relativePath === source);
    assert.equal(events.filter(event => event.outcome === "processed").length, 1);
    assert.equal(events.filter(event => event.outcome === "failed").length, 0);
  }
});

test("continuously changing direct text stops after bounded attempts without claiming canonical publication", async t => {
  const f = await fixture(t), source = "sources/changing.md", target = path.join(f.root, source);
  await f.write(source, "Initial text.");
  const nativeFs = require("node:fs/promises") as typeof fs;
  const read = nativeFs.readFile;
  let reads = 0;
  const mocked = t.mock.method(nativeFs, "readFile", async (...args: any[]) => {
    const result = await (read as any)(...args);
    if (String(args[0]) === target) await f.write(source, `Changed text ${++reads}.`);
    return result;
  });
  try { assert.equal((await processBasicTextSource(f.root, source)).outcome, "failed"); }
  finally { mocked.mock.restore(); }
  assert.equal(reads, maximumSourceStabilityAttempts);
  const record = (await readSourceRegistry(f.root)).sources[source]!;
  assert.equal(record.lastProcessed, undefined);
  assert.equal(record.versions[record.currentVersion].domains.extraction.status, "failed");
  assert.equal((await processBasicTextSource(f.root, source)).outcome, "processed");
  const settled = (await readSourceRegistry(f.root)).sources[source]!;
  assert.equal(settled.versions[settled.currentVersion].domains.extraction.status, "finished");
});

test("new files register while an absent file waits a minute; a temporary replacement preserves identity", async t => {
  const f = await fixture(t), source = "sources/original.txt";
  await f.write(source, "Original text."); await processBasicTextSource(f.root, source);
  const original = (await readSourceRegistry(f.root)).sources[source]!;
  await fs.unlink(path.join(f.root, source));
  await f.batch(1_000, [[source, "remove"]]);
  let registry = await readSourceRegistry(f.root);
  assert.equal(registry.sources[source]!.sourceId, original.sourceId);
  assert.deepEqual(registry.deletedSources, {});
  await f.write("sources/new.txt", "A new independent source.");
  await f.batch(2_000, [["sources/new.txt", "upsert"]]);
  assert.ok((await readSourceRegistry(f.root)).sources["sources/new.txt"]);
  await f.write(source, "Changed text during temporary absence.");
  await f.batch(3_000, [[source, "upsert"]]);
  registry = await readSourceRegistry(f.root);
  assert.equal(registry.sources[source]!.sourceId, original.sourceId);
  assert.equal(registry.sources[source]!.currentVersion, "v2");
  assert.equal(f.missingSince.size, 0);
  assert.deepEqual(registry.unresolvedIdentities, {});
});

test("confirmed absence becomes a tombstone; changed content after the window needs an identity decision", async t => {
  const f = await fixture(t), source = "sources/deleted.txt";
  await f.write(source, "Original text."); await processBasicTextSource(f.root, source);
  const original = (await readSourceRegistry(f.root)).sources[source]!;
  await fs.unlink(path.join(f.root, source)); await f.batch(1_000, [[source, "remove"]]);
  await f.batch(60_999);
  assert.ok((await readSourceRegistry(f.root)).sources[source]);
  await f.batch(61_000);
  let registry = await readSourceRegistry(f.root);
  assert.equal(registry.sources[source], undefined);
  assert.equal(registry.deletedSources[original.sourceId]!.lastPath, source);
  await f.write(source, "Changed after confirmed deletion.");
  const results = await f.batch(62_000, [[source, "upsert"]]);
  registry = await readSourceRegistry(f.root);
  assert.equal(results[0]!.outcome, "identity-unresolved");
  assert.equal(registry.unresolvedIdentities[source]!.reason, "changed_content_after_deletion");
});

test("settled rename preserves identity regardless of event order; a live copy gets a separate identity", async t => {
  for (const reverse of [false, true]) {
    const f = await fixture(t), old = "sources/old.txt", moved = "sources/moved.txt";
    await f.write(old, "Rename this source."); await processBasicTextSource(f.root, old);
    const id = (await readSourceRegistry(f.root)).sources[old]!.sourceId;
    await fs.rename(path.join(f.root, old), path.join(f.root, moved));
    const events: Array<[string, "upsert" | "remove"]> = [[old, "remove"], [moved, "upsert"]];
    await f.batch(1_000, reverse ? events.reverse() : events);
    let registry = await readSourceRegistry(f.root);
    assert.equal(registry.sources[moved]!.sourceId, id);
    assert.equal(registry.sources[old], undefined); assert.equal(f.missingSince.size, 0);
    await fs.copyFile(path.join(f.root, moved), path.join(f.root, "sources/copy.txt"));
    await f.batch(2_000, [["sources/copy.txt", "upsert"]]);
    registry = await readSourceRegistry(f.root);
    assert.notEqual(registry.sources["sources/copy.txt"]!.sourceId, id);
  }
});

test("ambiguous temporary absences remain available to explicit identity resolution", async t => {
  const f = await fixture(t);
  for (const source of ["sources/one.txt", "sources/two.txt"]) {
    await f.write(source, "Identical evidence."); await processBasicTextSource(f.root, source);
  }
  const original = (await readSourceRegistry(f.root)).sources["sources/one.txt"]!;
  await fs.unlink(path.join(f.root, "sources/one.txt")); await fs.unlink(path.join(f.root, "sources/two.txt"));
  await f.write("sources/returned.txt", "Identical evidence.");
  await f.batch(1_000, [["sources/one.txt", "remove"], ["sources/two.txt", "remove"], ["sources/returned.txt", "upsert"]]);
  let registry = await readSourceRegistry(f.root);
  const inquiry = sourceIdentityInquiry(registry, "sources/returned.txt")!;
  assert.equal(inquiry.candidates.length, 2);
  assert.ok(inquiry.candidates.every(candidate => !(candidate as any).unavailable));
  await resolveSourceIdentity(f.root, "sources/returned.txt", { inquiryRevision: inquiry.revision, selectedSourceId: original.sourceId, requestQuote: "This is the first source." });
  registry = await readSourceRegistry(f.root);
  assert.equal(registry.sources["sources/returned.txt"]!.sourceId, original.sourceId);
  assert.equal(registry.sources["sources/one.txt"], undefined);
  assert.ok(registry.sources["sources/two.txt"]);
});

test("watcher detects equal-sized atomic replacements with preserved timestamps", async t => {
  const f = await fixture(t);
  for (const source of ["sources/note.txt", "sources/table.csv", "sources/סריקה.pdf"]) {
    const target = path.join(f.root, source);
    const stamp = new Date(1700000000000);
    await f.write(source, "before");
    await fs.utimes(target, stamp, stamp);
    await f.batch(100, [[source, "upsert"]]);
    const initial = (await readSourceRegistry(f.root)).sources[source]!;
    await fs.writeFile(target + ".part", "after!");
    await fs.utimes(target + ".part", stamp, stamp);
    await fs.rename(target + ".part", target);
    await f.batch(200, [[source, "upsert"]]);
    const current = (await readSourceRegistry(f.root)).sources[source]!;
    assert.equal(current.currentVersion, "v2");
    assert.equal(current.sourceId, initial.sourceId);
    assert.equal(current.sourceSha256, createHash("sha256").update("after!").digest("hex"));
    assert.equal(current.versions.v2.domains.extraction.status, source.endsWith(".txt") ? "finished" : "pending");
  }
});

test("a locked new file cannot block other imports, invent an identity or lose the later retry", async t => {
  const f = await fixture(t), locked = "sources/אבחון.pdf", normal = "sources/table.csv";
  await f.write(locked, "locally locked pdf");
  await f.write(normal, "column\ncontent");
  const registry = require("../src/sources/sourceRegistry.js") as typeof import("../src/sources/sourceRegistry.js");
  const original = registry.fileSha256;
  let attempts = 0;
  const mock = t.mock.method(registry, "fileSha256", async (file:string) => {
    if (file === path.join(f.root, locked)) {
      attempts++;
      throw Object.assign(Error("Locked by sync client"), {code:"EBUSY"});
    }
    return original(file);
  });
  const files = await f.batch(1, [[locked,"upsert"], [normal,"upsert"]]);
  mock.mock.restore();
  assert.equal(attempts, maximumSourceStabilityAttempts);
  assert.equal(files.find(r => r.relativePath === locked)?.temporaryAccessFailure, true);
  const first = await readSourceRegistry(f.root);
  assert.equal(first.sources[locked], undefined);
  assert.ok(first.sources[normal]?.sourceSha256);
  assert.equal((await f.batch(2,[[locked,"upsert"]]))[0]?.outcome, "processed");
  const next = await readSourceRegistry(f.root);
  assert.equal(next.sources[locked]!.currentVersion, "v1");
  assert.deepEqual(first.sources[normal], next.sources[normal]);
});

test("routine registration preserves OCR review outcomes at both metadata fast paths", async t => {
  const f = await fixture(t), source = "sources/scan.pdf";
  await f.write(source, "Controlled metadata-only PDF registration."); await processBasicTextSource(f.root, source);
  for (const outcome of ["review-required", "review-ready"]) {
    const registry = await readSourceRegistry(f.root);
    registry.sources[source]!.lastAttempt = { at: "2026-09-19T00:00:00Z", outcome };
    await saveSourceRegistry(f.root, registry);
    const before = await fs.readFile(path.join(f.root, ".editorlm/state/source-registry.json"), "utf8");
    await f.batch(1_000, [[source, "upsert"]]);
    assert.equal(await fs.readFile(path.join(f.root, ".editorlm/state/source-registry.json"), "utf8"), before);
    await fs.utimes(path.join(f.root, source), new Date(), new Date(Date.now() + 5000));
    await f.batch(2_000, [[source, "upsert"]]);
    assert.equal((await readSourceRegistry(f.root)).sources[source]!.lastAttempt!.outcome, outcome);
  }
});

test("an ordinary save registers only its event path even while another source is temporarily absent", async t => {
  const f = await fixture(t);
  for (const source of ["sources/edited.txt", "sources/unrelated.txt", "sources/absent.txt"]) {
    await f.write(source, "Initial text."); await processBasicTextSource(f.root, source);
  }
  await fs.unlink(path.join(f.root, "sources/absent.txt"));
  await f.batch(1_000, [["sources/absent.txt", "remove"]]);
  const before = (await readSourceRegistry(f.root)).sources["sources/unrelated.txt"];
  await f.write("sources/edited.txt", "Updated text from the announced save.");
  await f.write("sources/unrelated.txt", "Unannounced changed source must await its own event.");
  const results = await f.batch(2_000, [["sources/edited.txt", "upsert"]]);
  assert.deepEqual(results.map(result => result.relativePath), ["sources/edited.txt"]);
  const registry = await readSourceRegistry(f.root);
  assert.equal(registry.sources["sources/edited.txt"]!.currentVersion, "v2");
  // Registry publication may qualify stale completion evidence on other
  // records. It must not register their unannounced bytes or a new version.
  const unrelated = registry.sources["sources/unrelated.txt"]!;
  for (const key of ["sourceId", "sourceSha256", "currentVersion", "lastProcessed", "lastAttempt"] as const) {
    assert.deepEqual(unrelated[key], before![key], `Unannounced source registration changed: ${key}`);
  }
  assert.deepEqual(Object.keys(unrelated.versions), Object.keys(before!.versions));
  assert.equal(f.missingSince.get("sources/absent.txt"), 1_000);
});

test("returned candidate files cancel stale ambiguity and the remaining copy receives its own identity", async t => {
  const f = await fixture(t);
  for (const source of ["sources/one.txt", "sources/two.txt"]) {
    await f.write(source, "Identical evidence."); await processBasicTextSource(f.root, source);
  }
  const original = (await readSourceRegistry(f.root)).sources["sources/one.txt"]!;
  await fs.unlink(path.join(f.root, "sources/one.txt")); await fs.unlink(path.join(f.root, "sources/two.txt"));
  await f.write("sources/copy.txt", "Identical evidence.");
  await f.batch(1_000, [["sources/copy.txt", "upsert"]]);
  const inquiry = sourceIdentityInquiry(await readSourceRegistry(f.root), "sources/copy.txt")!;
  await f.write("sources/one.txt", "Identical evidence."); await f.write("sources/two.txt", "Identical evidence.");
  await assert.rejects(resolveSourceIdentity(f.root, "sources/copy.txt", { inquiryRevision: inquiry.revision, selectedSourceId: original.sourceId, requestQuote: "This is the first source." }), /Candidate source returned/);
  await f.batch(2_000, [["sources/one.txt", "upsert"], ["sources/two.txt", "upsert"], ["sources/copy.txt", "upsert"]]);
  const registry = await readSourceRegistry(f.root);
  assert.deepEqual(registry.unresolvedIdentities, {});
  assert.equal(registry.sources["sources/one.txt"]!.sourceId, original.sourceId);
  assert.notEqual(registry.sources["sources/copy.txt"]!.sourceId, original.sourceId);
});
