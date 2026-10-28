import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { installOwnedAsset, rollbackOwnedAssets, commitOwnedAssets } from "../src/capabilities/ownedAssets.js";
import { CapabilityManager } from "../src/capabilities/manager.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
test("asset cleanup leaves an untouched runtime root without a receipt", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-no-asset-receipt-"));
  try {
    await fs.writeFile(join(root, "keep"), "unchanged");
    await rollbackOwnedAssets(root, "a".repeat(64));
    await commitOwnedAssets(root, "a".repeat(64));
    await assert.rejects(fs.access(join(root, ".editorlm")));
    assert.equal(await fs.readFile(join(root, "keep"), "utf8"), "unchanged");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("managed asset rollback restores old bytes and removes only unchanged files created by that operation", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-asset-rollback-"));
  const owner = { packageId: "ocr.fr", version: "1.0.0", sha256: sha("old") };
  const operation = "a".repeat(64);
  try {
    await installOwnedAsset(root, "language", Buffer.from("old"), owner);
    const updated = { ...owner, version: "2.0.0", sha256: sha("new") };
    await installOwnedAsset(root, "language", Buffer.from("new"), updated, false, operation);
    await installOwnedAsset(root, "new-file", Buffer.from("new"), updated, false, operation);
    await rollbackOwnedAssets(root, operation);
    assert.equal(await fs.readFile(join(root, "language"), "utf8"), "old");
    await assert.rejects(fs.access(join(root, "new-file")));
    await rollbackOwnedAssets(root, operation);
    await installOwnedAsset(root, "new-file", Buffer.from("new"), updated, false, operation);
    await fs.writeFile(join(root, "new-file"), "user changed");
    await assert.rejects(rollbackOwnedAssets(root, operation), /rollback_conflict/);
    assert.equal(await fs.readFile(join(root, "new-file"), "utf8"), "user changed");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("asset updates preserve ownership and repair archives changed bytes", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-owned-asset-"));
  const owner = { packageId: "medical.il-disability", version: "1.0.0", sha256: sha("original") };
  try {
    await fs.writeFile(join(root, "unowned"), "original");
    await assert.rejects(installOwnedAsset(root, "unowned", Buffer.from("original"), owner), /asset_unowned/);
    await installOwnedAsset(root, "law/source", Buffer.from("original"), owner);
    await fs.writeFile(join(root, "law/source"), "user edit");
    await assert.rejects(installOwnedAsset(root, "law/source", Buffer.from("original"), owner), /asset_modified/);
    const repaired = await installOwnedAsset(root, "law/source", Buffer.from("original"), owner, true);
    assert.equal(await fs.readFile(repaired.backup!, "utf8"), "user edit");
    assert.equal(await fs.readFile(join(root, "law/source"), "utf8"), "original");
    await installOwnedAsset(root, "law/source", Buffer.from("updated"), { ...owner, version: "2.0.0", sha256: sha("updated") });
    assert.equal(await fs.readFile(join(root, "law/source"), "utf8"), "updated");
    await assert.rejects(installOwnedAsset(root, "law/source", Buffer.from("updated"), { ...owner, packageId: "other.package", sha256: sha("updated") }, true), /asset_collision/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("committed managed assets prune rollback records and backups", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-asset-commit-"));
  const operation = "b".repeat(64);
  try {
    await installOwnedAsset(root, "asset", Buffer.from("old"), { packageId: "test", version: "1.0.0", sha256: sha("old") });
    await installOwnedAsset(root, "asset", Buffer.from("new"), { packageId: "test", version: "2.0.0", sha256: sha("new") }, false, operation);
    assert.equal((await fs.readdir(join(root, ".editorlm", "state", "asset-backups"))).length, 1);
    await commitOwnedAssets(root, operation);
    const receipt = JSON.parse(await fs.readFile(join(root, ".editorlm", "state", "asset-receipts.json"), "utf8"));
    assert.equal(receipt.transactions, undefined);
    await assert.rejects(fs.access(join(root, ".editorlm", "state", "asset-backups")));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("managed asset cleanup refuses a backup path outside its owned state directory", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-asset-path-"));
  const operation = "c".repeat(64);
  const victim = join(root, "user-file.txt");
  try {
    await fs.writeFile(victim, "keep");
    await installOwnedAsset(root, "asset", Buffer.from("old"), { packageId: "test", version: "1.0.0", sha256: sha("old") });
    await installOwnedAsset(root, "asset", Buffer.from("new"), { packageId: "test", version: "2.0.0", sha256: sha("new") }, false, operation);
    const receiptPath = join(root, ".editorlm", "state", "asset-receipts.json");
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"));
    receipt.transactions[operation][0].backup = victim;
    await fs.writeFile(receiptPath, JSON.stringify(receipt));
    await assert.rejects(commitOwnedAssets(root, operation), /capability_asset_path_invalid/);
    assert.equal(await fs.readFile(victim, "utf8"), "keep");
    await fs.writeFile(join(root, "asset"), "old");
    await assert.rejects(rollbackOwnedAssets(root, operation), /capability_asset_path_invalid/);
    assert.equal(await fs.readFile(victim, "utf8"), "keep");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("asset cleanup refuses a backup directory redirected outside the owned root", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-backup-junction-"));
  const operation = "d".repeat(64);
  try {
    await installOwnedAsset(root, "asset", Buffer.from("old"), { packageId: "test", version: "1.0.0", sha256: sha("old") });
    await installOwnedAsset(root, "asset", Buffer.from("new"), { packageId: "test", version: "2.0.0", sha256: sha("new") }, false, operation);
    const backups = join(root, ".editorlm", "state", "asset-backups");
    const moved = join(root, "user-backups");
    await fs.rename(backups, moved);
    await fs.symlink(moved, backups, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(commitOwnedAssets(root, operation), /capability_asset_path_invalid/);
    assert.equal((await fs.readdir(moved)).length, 1);
    await fs.unlink(backups);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("asset publication resumes after bytes were written but the receipt was not committed", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-asset-resume-"));
  const owner = { packageId: "ocr.fr", version: "1.0.0", sha256: sha("French") };
  try {
    await fs.writeFile(join(root, "fra.traineddata"), "French");
    await fs.mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await fs.writeFile(join(root, ".editorlm", "state", "asset-receipts.json"), JSON.stringify({ schemaVersion: 1, assets: {}, pending: { "fra.traineddata": { beforeHash: null, next: owner } } }));
    await installOwnedAsset(root, "fra.traineddata", Buffer.from("French"), owner);
    const receipt = JSON.parse(await fs.readFile(join(root, ".editorlm", "state", "asset-receipts.json"), "utf8"));
    assert.deepEqual(receipt.assets["fra.traineddata"], owner);
    assert.deepEqual(receipt.pending, {});
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("explicit cache repair verifies replacement and retains damaged cache", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-cache-repair-"));
  const release: CapabilityRelease = { schemaVersion: 1, keyId: "test", id: "ocr.fr", version: "1.0.0", category: "ocr-language", minimumClientVersion: "1.4.0", defaultLocale: "en", locales: { en: { title: "French", description: "OCR" } }, targets: [{ os: "win32", arch: "x64" }], dependencies: [], components: [{ type: "ocr-language", handlerVersion: 1, config: { locale: "fr", language: "fra", asset: "fra.traineddata" } }], assets: [{ path: "fra.traineddata", size: 6, sha256: sha("French") }] };
  let downloads = 0;
  let applied = 0;
  const manager = new CapabilityManager({ root, scope: "repair", confirm: async () => true,
    gateway: { resolve: async () => ({ releases: [release], totalBytes: 6 }), authorize: async () => {}, asset: async () => { downloads++; return new Response("French"); } },
    handlers: new Map([["ocr-language@1", { validate: async () => {}, apply: async () => { applied++; return {}; } }]]) });
  try {
    await fs.mkdir(join(root, release.id, release.version), { recursive: true });
    await fs.writeFile(join(root, release.id, release.version, "fra.traineddata"), "broken");
    const refused = await manager.install([{ id: release.id }], "normal-key");
    assert.equal((await manager.settled(refused.operationId)).error, "capability_cache_integrity_invalid");
    assert.equal(downloads, 0);
    const repair = await manager.install([{ id: release.id, version: release.version }], "repair-key", undefined, "repair");
    assert.equal((await manager.settled(repair.operationId)).state, "completed");
    assert.equal(downloads, 1);
    assert.equal(applied, 1);
    const archived = await fs.readdir(join(root, "quarantine"));
    assert.equal(await fs.readFile(join(root, "quarantine", archived[0], "fra.traineddata"), "utf8"), "broken");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
