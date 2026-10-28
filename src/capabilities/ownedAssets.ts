import * as fs from "node:fs/promises";
import { join, dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { atomicReplace } from "../shared/atomicReplace.js";
import { requireContract, validateAssetPath } from "./contracts.js";

/** Refuse symlinks at every managed ancestor, including the scoped root. */
export async function safeAssetTarget(root: string, relative: string): Promise<string> {
  validateAssetPath(relative);
  let current = root;
  for (const part of ["", ...relative.split("/").slice(0, -1)]) {
    if (part) current = join(current, part);
    await fs.mkdir(current, { recursive: true });
    const stat = await fs.lstat(current);
    requireContract(stat.isDirectory() && !stat.isSymbolicLink(), "capability_asset_path_invalid");
  }
  const target = join(root, ...relative.split("/"));
  const stat = await fs.lstat(target).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  requireContract(!stat || stat.isFile() && !stat.isSymbolicLink(), "capability_asset_path_invalid");
  return target;
}

interface AssetOwner { packageId: string; version: string; sha256: string }
interface AssetChange { path: string; before?: AssetOwner; beforeHash: string | null; after: AssetOwner; backup?: string }
interface Receipt { schemaVersion: 1; assets: Record<string, AssetOwner>; pending?: Record<string, { beforeHash: string | null; next: AssetOwner }>; transactions?: Record<string, AssetChange[]> }
const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const receiptRelativePath = ".editorlm/state/asset-receipts.json";
const backupRelativeDirectory = ".editorlm/state/asset-backups";

/** Cleanup must not create state inside an untouched (possibly read-only) asset root. */
async function existingReceiptPath(root: string): Promise<string | undefined> {
  let current = root;
  for (const part of ["", ".editorlm", "state"]) {
    if (part) current = join(current, part);
    const stat = await fs.lstat(current).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    if (!stat) return undefined;
    requireContract(stat.isDirectory() && !stat.isSymbolicLink(), "capability_asset_path_invalid");
  }
  const target = join(root, ...receiptRelativePath.split("/"));
  const stat = await fs.lstat(target).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  if (!stat) return undefined;
  requireContract(stat.isFile() && !stat.isSymbolicLink(), "capability_asset_path_invalid");
  return target;
}

async function requireOwnedBackupPath(root: string, backup: string): Promise<{ name: string; path: string }> {
  const name = backup.split(/[\\/]/).pop() ?? "";
  const expected = join(root, ...backupRelativeDirectory.split("/"), name);
  requireContract(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(name) && backup === expected, "capability_asset_path_invalid");
  return { name, path: await safeAssetTarget(root, `${backupRelativeDirectory}/${name}`) };
}

/** Receipt-owned updates only. Explicit repair archives modified owned bytes;
 * unowned files are never adopted, overwritten, or deleted. */
export async function installOwnedAsset(root: string, relative: string, bytes: Buffer,
  owner: { packageId: string; version: string; sha256: string }, repair = false, operationId?: string): Promise<{ backup?: string }> {
  requireContract(operationId === undefined || /^[a-f0-9]{64}$/.test(operationId), "capability_operation_invalid");
  requireContract(hash(bytes) === owner.sha256, "capability_assets_invalid");
  const target = await safeAssetTarget(root, relative);
  const receiptPath = await safeAssetTarget(root, receiptRelativePath);
  let receipt: Receipt = { schemaVersion: 1, assets: {} };
  try { receipt = JSON.parse(await fs.readFile(receiptPath, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  requireContract(receipt.schemaVersion === 1 && receipt.assets && typeof receipt.assets === "object" && !Array.isArray(receipt.assets), "capability_asset_receipt_invalid");
  const prior = await fs.readFile(target).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  const pending = receipt.pending?.[relative];
  if (pending) {
    const currentHash = prior ? hash(prior) : null;
    requireContract(currentHash === pending.next.sha256 || currentHash === pending.beforeHash, "capability_asset_recovery_conflict");
    if (currentHash === pending.next.sha256) receipt.assets[relative] = pending.next;
    delete receipt.pending![relative];
    await atomicReplace(receiptPath, JSON.stringify(receipt));
  }
  const previous = receipt.assets[relative];
  if (previous) requireContract(previous.packageId === owner.packageId && /^[a-f0-9]{64}$/.test(previous.sha256), "capability_asset_collision");
  if (prior) {
    requireContract(previous, "capability_asset_unowned");
    requireContract(hash(prior) === previous.sha256 || repair, "capability_asset_modified");
  }
  let backup: string | undefined;
  if (prior && hash(prior) !== owner.sha256) {
    backup = await safeAssetTarget(root, `${backupRelativeDirectory}/${randomUUID()}`);
    await fs.copyFile(target, backup, 1); // COPYFILE_EXCL; archive before replacing anything.
  }
  // Binary-safe atomic publication, with no live-file truncation.
  const temporary = join(dirname(target), `.editorlm-asset-${randomUUID()}.tmp`);
  try {
    if (operationId && (!prior || hash(prior) !== owner.sha256)) {
      receipt.transactions ??= {};
      receipt.transactions[operationId] ??= [];
      receipt.transactions[operationId].push({ path: relative, before: previous, beforeHash: prior ? hash(prior) : null, after: owner, backup });
    }
    receipt.pending ??= {};
    receipt.pending[relative] = { beforeHash: prior ? hash(prior) : null, next: owner };
    await atomicReplace(receiptPath, JSON.stringify(receipt));
    if (!prior || hash(prior) !== owner.sha256) {
      await fs.writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
      const latest = await fs.readFile(target).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
      requireContract(prior === undefined ? latest === undefined : latest !== undefined && hash(latest) === hash(prior), "capability_asset_concurrent_edit");
      await fs.rename(temporary, target);
    }
    receipt.assets[relative] = owner;
    delete receipt.pending[relative];
    await atomicReplace(receiptPath, JSON.stringify(receipt));
  } finally { await fs.rm(temporary, { force: true }); }
  return { backup };
}

export async function rollbackOwnedAssets(root: string, operationId: string): Promise<void> {
  const receiptPath = await existingReceiptPath(root);
  if (!receiptPath) return;
  const text = await fs.readFile(receiptPath, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  if (!text) return;
  const receipt: Receipt = JSON.parse(text);
  requireContract(receipt.schemaVersion === 1 && receipt.assets, "capability_asset_receipt_invalid");
  const changes = receipt.transactions?.[operationId] ?? [];
  for (const change of [...changes].reverse()) {
    const target = await safeAssetTarget(root, change.path);
    const current = await fs.readFile(target).catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    const currentHash = current ? hash(current) : null;
    requireContract(currentHash === change.beforeHash || currentHash === change.after.sha256, "capability_asset_rollback_conflict");
    if (currentHash !== change.beforeHash) {
      if (change.backup) {
        // Backups must be this module's direct, generated files in the same root.
        const { name } = await requireOwnedBackupPath(root, change.backup);
        const backup = await safeAssetTarget(root, `${backupRelativeDirectory}/${name}`);
        const bytes = await fs.readFile(backup);
        requireContract(hash(bytes) === change.beforeHash, "capability_asset_rollback_conflict");
        const temporary = `${target}.${randomUUID()}.tmp`;
        try { await fs.writeFile(temporary, bytes, { flag: "wx", mode: 0o600 }); await fs.rename(temporary, target); }
        finally { await fs.rm(temporary, { force: true }); }
      } else {
        requireContract(change.beforeHash === null, "capability_asset_rollback_conflict");
        await fs.unlink(target); // Only the newly created, hash-matching managed file.
      }
    }
    if (change.before) receipt.assets[change.path] = change.before;
    else delete receipt.assets[change.path];
    if (receipt.pending) delete receipt.pending[change.path];
    receipt.transactions![operationId].pop();
    if (change.backup) await fs.rm((await requireOwnedBackupPath(root, change.backup)).path, { force: true });
    await atomicReplace(receiptPath, JSON.stringify(receipt));
  }
  if (receipt.transactions) {
    delete receipt.transactions[operationId];
    if (!Object.keys(receipt.transactions).length) delete receipt.transactions;
    await atomicReplace(receiptPath, JSON.stringify(receipt));
  }
}

/** Commit has already been recorded by the manager; rollback bytes are no longer needed. */
export async function commitOwnedAssets(root: string, operationId: string): Promise<void> {
  const receiptPath = await existingReceiptPath(root);
  if (!receiptPath) return;
  const text = await fs.readFile(receiptPath, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
  if (!text) return;
  const receipt: Receipt = JSON.parse(text);
  requireContract(receipt.schemaVersion === 1 && receipt.assets, "capability_asset_receipt_invalid");
  for (const change of receipt.transactions?.[operationId] ?? []) {
    if (change.backup) await fs.rm((await requireOwnedBackupPath(root, change.backup)).path, { force: true });
  }
  if (receipt.transactions) {
    delete receipt.transactions[operationId];
    if (!Object.keys(receipt.transactions).length) delete receipt.transactions;
  }
  await atomicReplace(receiptPath, JSON.stringify(receipt));
  await fs.rmdir(join(root, ...backupRelativeDirectory.split("/"))).catch(error => { if (!["ENOENT", "ENOTEMPTY"].includes(error.code)) throw error; });
}
