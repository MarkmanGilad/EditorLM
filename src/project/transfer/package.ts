/** Project transfer package: one ZIP with a manifest, used for hand-off
 * between accounts and for file export/import. Content hashing covers every
 * packed byte so the recipient can refuse a tampered or truncated package. */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { createReadStream, constants } from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { backup, DatabaseSync } from "node:sqlite";
import { sqliteFilePath } from "../../shared/projectPaths.js";
import { readProjectLayoutVersion } from "../../core/projectLayout.js";
import { registryRelative, safeProjectFile, type RegistryRecord } from "../../sources/sourceRegistry.js";
import { inspectProjectMigration } from "../projectMigrationInspection.js";
import { ZipFormatError, ZipReader, ZipWriter, checkEntryName, type ZipEntry } from "./zip.js";
import { identityName, readProjectIdentity } from "../../usage/projectIdentity.js";
import { hasExistingEditorLmProject } from "../setupFolder.js";
import { TagError } from "../../tagging/model.js";
import { tagLock, tagStoragePath } from "../../tagging/storagePath.js";
import { portableTags, settleStagedTags, tagBackups, tagDatabase, tagToken } from "../../tagging/store.js";

export const transferFormat = "editorlm-project-transfer";
export const transferFormatVersion = 1;
export const manifestEntryName = "editorlm-transfer.json";
export const packageSuffix = ".editorlm-project.zip";
const manifestLimitBytes = 64 * 1024;
export const maximumTransferFiles = 100_000;
export const maximumExpandedBytes = 100 * 1024 ** 3;

/** Paths (POSIX, project-relative) that never travel: temporary and excluded
 * material, managed product components the recipient restores on open, and
 * per-account state or agent credentials. Prefix matches cover subtrees. */
export const excludedPaths: readonly string[] = [
  ".editorlm/tmp", ".editorlm/excluded", ".editorlm/skills/defaults", ".editorlm/tools",
  ".editorlm/state/account-snapshot.json", ".editorlm/state/usage-consent.json", ".editorlm/state/capability-transactions",
  ".codex/auth.json", ".claude/.credentials.json", ".claude/settings.local.json",
  ".editorlm/index.sqlite-wal", ".editorlm/index.sqlite-shm", ".editorlm/state/source-registry.lock",
  tagBackups, tagDatabase + "-journal", tagDatabase + "-wal", tagDatabase + "-shm",
];

const tagSidecars = ["-journal", "-wal", "-shm"].map(suffix => tagDatabase + suffix);
const privateTagPath = (name: string) => name !== tagDatabase && (tagStoragePath(name) || name.toLowerCase().startsWith(tagLock));

export function isExcludedPath(relative: string): boolean {
  return privateTagPath(relative) || excludedPaths.some(excluded => relative === excluded || relative.startsWith(excluded + "/"));
}

// Treat EditorLM's private directory as one project boundary, including an
// otherwise incomplete nested copy containing only a database or old backups.
function checkProjectEntry(relative: string) {
  if (/\/\.editorlm[ .]*(?:\/|$)/i.test(relative))
    throw new TransferPackageError("transfer_nested_project", "The project contains another project's data.");
}

// A saved ZIP in project B would silently travel with B's next transfer. Check
// the selected path and any directory alias, both before staging and at publish.
async function destinationFolder(selected: string, source?: string): Promise<string> {
  const folder = await fs.realpath(selected);
  if (source && (within(await fs.realpath(source), folder) || within(path.resolve(source), path.resolve(selected))))
    throw new TransferPackageError("transfer_target_invalid", "Choose a location outside the project.");
  const checked = new Set<string>();
  const rejected = () => new TransferPackageError("transfer_project_destination", "Choose a folder outside all EditorLM projects.");
  for (const start of [folder, path.resolve(selected)]) {
    for (let dir = start; !checked.has(dir); dir = path.dirname(dir)) {
      checked.add(dir);
      if (path.basename(dir).toLowerCase() === ".editorlm") throw rejected();
      const metadata = path.join(dir, ".editorlm");
      try {
        const info = await fs.lstat(metadata);
        if (info.isSymbolicLink()) throw rejected();
        if (!info.isDirectory()) continue;
        const names = await fs.readdir(metadata);
        if (names.some(name => name.toLowerCase() === identityName || tagStoragePath(".editorlm/" + name)) ||
            await hasExistingEditorLmProject(dir)) throw rejected();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw rejected();
      }
    }
  }
  return folder;
}

function archiveContent(name: string, plain: boolean): boolean {
  const relative = name.replace(/\/$/, "");
  // Reserve a single canonical name for the active database. In particular,
  // a file cannot masquerade as a database directory or a named stream.
  if (/^\.editorlm\/tagging\.sqlite(?:[:/ ]|$)/i.test(name) && name !== tagDatabase)
    throw new TransferPackageError("transfer_tagging_identity", "Invalid tagging database path.");
  if (plain && name === ".editorlm/index.sqlite-wal") return true;
  // A plain folder may need SQLite's rollback journal in isolated staging.
  // A verified EditorLM package never includes a raw journal or a backup.
  if (plain && tagSidecars.includes(name)) return true;
  if (privateTagPath(relative) && !plain) throw new TransferPackageError("transfer_content_mismatch", "Unexpected private tagging data.");
  if (/^\.editorlm\/tagging[ .(_-]/i.test(name) && relative !== tagDatabase && !privateTagPath(relative))
    throw new TransferPackageError("transfer_tagging_invalid", "The archive contains an ambiguous tagging file.");
  if (isExcludedPath(relative)) return false;
  checkProjectEntry(relative);
  return true;
}

export interface TransferManifest {
  format: typeof transferFormat;
  formatVersion: typeof transferFormatVersion;
  projectName: string;
  layoutVersion?: number;
  editorlmVersion: string;
  createdAt: string;
  senderUserId?: string;
  files: number;
  bytes: number;
  excluded: string[];
  contentSha256: string;
}

export class TransferPackageError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

export interface PackProgress { files: number; bytes: number }

export interface PackOptions {
  projectName: string;
  editorlmVersion: string;
  senderUserId?: string;
  /** Recheck the local project and session before publishing a desktop backup. */
  beforePublish?: () => Promise<void>;
  now?: () => Date;
  progress?: (done: PackProgress) => void;
}

interface WalkEntry { relative: string; absolute: string; directory: boolean; size: number; mtime: Date; identity: string }
const fileIdentity = (stat: Awaited<ReturnType<typeof fs.stat>>) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;

const compressibleExtensions = new Set([".md", ".txt", ".json", ".jsonl", ".csv", ".tsv", ".html", ".htm", ".xml", ".sqlite", ".svg", ".log", ".yaml", ".yml", ".toml"]);

/** Deterministic, sorted listing. Symlinks are refused rather than followed. */
async function walkProject(root: string, trackWal = false): Promise<WalkEntry[]> {
  const result: WalkEntry[] = [];
  const visit = async (directory: string, prefix: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (relative === manifestEntryName) throw new TransferPackageError("transfer_manifest_name_reserved", `The project contains a reserved file name: ${manifestEntryName}`);
      if (isExcludedPath(relative) && !(trackWal && relative === ".editorlm/index.sqlite-wal")) continue;
      checkProjectEntry(relative);
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new TransferPackageError("transfer_symlink_unsupported", `Symbolic links cannot be transferred: ${relative}`);
      checkEntryName(relative);
      if (entry.isDirectory()) {
        const before = result.length;
        const stat = await fs.stat(absolute);
        await visit(absolute, relative);
        if (result.length === before) result.push({ relative: `${relative}/`, absolute, directory: true, size: 0, mtime: stat.mtime, identity: fileIdentity(stat) });
      } else if (entry.isFile()) {
        const stat = await fs.stat(absolute);
        result.push({ relative, absolute, directory: false, size: stat.size, mtime: stat.mtime, identity: fileIdentity(stat) });
      } else {
        throw new TransferPackageError("transfer_entry_unsupported", `Unsupported file type: ${relative}`);
      }
    }
  };
  await visit(root, "");
  return result.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0);
}

/** Content identity: sorted entries, each with its own SHA-256. */
class ContentDigest {
  private readonly digest = createHash("sha256");
  directory(name: string): void { this.digest.update(`${name}\n`); }
  file(name: string, sha256: string): void { this.digest.update(`${name}\n${sha256}\n`); }
  hex(): string { return this.digest.digest("hex"); }
}

async function awaitingSavedOcrReview(root: string, record: RegistryRecord): Promise<boolean> {
  const pending = record.ocrPending;
  if (pending?.reviewStatus !== "required" || record.lastAttempt?.outcome !== "review-required") return false;
  for (const relative of [pending.reviewQueuePath, pending.correctionsPath]) {
    if (typeof relative !== "string" || !relative.startsWith(".editorlm/processed/")) return false;
    if (!await safeProjectFile(root, relative).then(() => true, () => false)) return false;
  }
  return true;
}

/** Conditions that make a package misleading right now. */
export async function projectTransferBlockers(root: string): Promise<string[]> {
  const blockers: string[] = [];
  // Lenient raw read: running work is the most actionable message, even when
  // the registry would fail strict validation.
  try {
    const registry = JSON.parse(await fs.readFile(path.join(root, registryRelative), "utf8")) as {
      sources?: Record<string, Record<string, unknown>>; deletedSources?: Record<string, { record: Record<string, unknown> }> };
    const records = [...Object.values(registry.sources ?? {}), ...Object.values(registry.deletedSources ?? {}).map(item => item.record)];
    for (const record of records) {
      if (!record || typeof record !== "object") continue;
      if (record.extractionRequest !== undefined || record.activeOperations && Object.keys(record.activeOperations).length > 0
        || record.ocrPending !== undefined && !await awaitingSavedOcrReview(root, record)) {
        blockers.push("processing_in_progress");
        break;
      }
    }
  } catch { /* Missing or unreadable registry is reported by the inspection below. */ }
  const inspection = await inspectProjectMigration(root);
  if (inspection.state === "recovery_required" || inspection.state === "unsupported") blockers.push("project_recovery_required");
  if (inspection.state === "uninitialized") blockers.push("project_not_initialized");
  return blockers;
}

function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

// Keep the selected folder in its normal form for containment and identity
// checks. Windows mkdtemp otherwise rejects long prefixes before creation.
async function transferDirectory(folder: string, prefix: string) {
  const created = await fs.mkdtemp(path.toNamespacedPath(path.join(folder, prefix)));
  return path.join(folder, path.basename(created));
}

async function snapshotDirectory(root: string): Promise<string> {
  const temp = await fs.realpath(tmpdir());
  if (within(await fs.realpath(root), temp)) throw new TransferPackageError("transfer_target_invalid", "Select a project outside the temporary directory root.");
  return transferDirectory(temp, "editorlm-transfer-snapshot-");
}

function snapshotError(error: unknown): never {
  if (error instanceof TagError && ["changed", "conflict", "busy"].includes(error.code))
    throw new TransferPackageError("transfer_project_changed", "The project changed during packaging.");
  throw new TransferPackageError("transfer_tagging_invalid", "The tagging data could not be verified.");
}

/** Only a fresh database rebuilt from the current rows is allowed into the ZIP. */
async function snapshotTags(root: string, snapshot: string, entries: WalkEntry[]) {
  const position = entries.findIndex(entry => entry.relative === tagDatabase);
  const output = path.join(snapshot, "tagging.sqlite");
  try {
    const token = tagToken(root);
    const available = portableTags(root, output);
    if (!!token !== available || available && position < 0) throw new TagError("changed");
    if (available) {
      const stat = await fs.stat(output);
      entries[position] = { ...entries[position]!, absolute: output, size: stat.size };
    } else if (position >= 0) {
      entries.splice(position, 1);
    }
    return token;
  } catch (error) { snapshotError(error); }
}

export async function estimateProjectSize(root: string): Promise<{ files: number; bytes: number }> {
  const entries = await walkProject(root);
  if (entries.some(entry => entry.relative === tagDatabase)) {
    const snapshot = await snapshotDirectory(root);
    try { await snapshotTags(root, snapshot, entries); }
    finally { await fs.rm(snapshot, { recursive: true, force: true }); }
  }
  return { files: entries.filter(entry => !entry.directory).length, bytes: entries.reduce((total, entry) => total + entry.size, 0) };
}

async function outputIdentity(file: string) {
  const info = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  if (!info) return undefined;
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
    throw new TransferPackageError("transfer_target_invalid", "Choose a regular file outside the project.");
  return fileIdentity(info);
}

async function readLayoutVersion(root: string): Promise<number | undefined> {
  try { return await readProjectLayoutVersion(root); }
  catch { return undefined; }
}

export async function packProject(root: string, destination: string, options: PackOptions): Promise<TransferManifest> {
  const folder = await destinationFolder(path.dirname(destination),root);
  const output = path.join(folder, path.basename(destination));
  const existing = await outputIdentity(output);
  const blockers = await projectTransferBlockers(root);
  if (blockers.length) throw new TransferPackageError(blockers[0]!, "The project is not ready to transfer.");
  // Optimistic snapshot: no long registry lock or pausing unrelated work. Any
  // intervening write, addition, removal or replacement invalidates the archive.
  // SQLite backup includes committed WAL data; WAL/SHM never travel separately.
  const inventory = await walkProject(root, true);
  const entries = inventory.filter(entry => !isExcludedPath(entry.relative.replace(/\/$/, "")));
  const snapshot = await snapshotDirectory(root);
  const content = new ContentDigest();
  const progress: PackProgress = { files: 0, bytes: 0 };
  let writer: ZipWriter | undefined, packaging: string | undefined;
  try {
    const token = await snapshotTags(root, snapshot, entries);
    if (entries.length > maximumTransferFiles || entries.reduce((sum, item) => sum + item.size, 0) > maximumExpandedBytes)
      throw new TransferPackageError("transfer_expansion_limit", "The project exceeds the safe package limits.");
    const index = entries.find(entry => entry.relative === ".editorlm/index.sqlite");
    let indexBackup: string | undefined;
    if (index) {
      indexBackup = path.join(snapshot, "index.sqlite");
      const database = new DatabaseSync(sqliteFilePath(index.absolute), { readOnly: true });
      try { await backup(database, sqliteFilePath(indexBackup)); } finally { database.close(); }
    }
    // Never truncate an existing backup on failure, cancellation or a changed source.
    packaging = await transferDirectory(folder, ".editorlm-export-");
    const archive = path.join(packaging, "project.zip");
    writer = await ZipWriter.create(archive);
    for (const entry of entries) {
      if (entry.directory) {
        await writer.addDirectory(entry.relative, entry.mtime);
        content.directory(entry.relative);
        continue;
      }
      const hash = createHash("sha256");
      const source = entry === index ? indexBackup! : entry.absolute;
      const size = entry === index ? (await fs.stat(source)).size : entry.size;
      if (progress.bytes + size > maximumExpandedBytes)
        throw new TransferPackageError("transfer_expansion_limit", "The project exceeds the safe package limits.");
      await writer.addFile(entry.relative, source, size, entry.mtime, {
        level: compressibleExtensions.has(path.extname(entry.relative).toLowerCase()) ? 6 : 1,
        onData: chunk => { hash.update(chunk); progress.bytes += chunk.length; },
      });
      content.file(entry.relative, hash.digest("hex"));
      progress.files += 1;
      options.progress?.({ ...progress });
    }
    const layoutVersion = await readLayoutVersion(root);
    const manifest: TransferManifest = {
      format: transferFormat, formatVersion: transferFormatVersion, projectName: options.projectName,
      ...(layoutVersion === undefined ? {} : { layoutVersion }),
      editorlmVersion: options.editorlmVersion, createdAt: (options.now ?? (() => new Date()))().toISOString(),
      ...(options.senderUserId ? { senderUserId: options.senderUserId } : {}),
      files: progress.files, bytes: progress.bytes, excluded: [...excludedPaths], contentSha256: content.hex(),
    };
    const manifestFile = path.join(snapshot, "manifest.json");
    const encoded = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
    await fs.writeFile(manifestFile, encoded);
    try { await writer.addFile(manifestEntryName, manifestFile, encoded.length, new Date(manifest.createdAt), { level: 6 }); }
    finally { await fs.rm(manifestFile, { force: true }); }
    await writer.finish();
    if (options.beforePublish) await verifyProjectBackup(archive, manifest);
    const changed = () => new TransferPackageError("transfer_project_changed", "The project changed during packaging. Wait for processing and editing to finish, then retry.");
    if ((await projectTransferBlockers(root)).length > 0) throw changed();
    await options.beforePublish?.();
    const after = await walkProject(root, true);
    if (after.length !== inventory.length || after.some((entry, i) =>
      entry.relative !== inventory[i]!.relative || entry.identity !== inventory[i]!.identity)) throw changed();
    if (existing !== await outputIdentity(output) || await destinationFolder(path.dirname(destination)) !== folder)
      throw new TransferPackageError("transfer_target_invalid", "The destination changed during packaging.");
    let current: string;
    try { current = tagToken(root); } catch (error) { snapshotError(error); }
    if (token !== current) throw changed();
    await fs.rename(archive, output);
    return manifest;
  } catch (error) {
    await writer?.abort();
    throw error;
  } finally {
    try { if (packaging) await fs.rm(packaging, { recursive: true, force: true }); }
    finally { await fs.rm(snapshot, { recursive: true, force: true }); }
  }
}

export function validateTransferManifest(value: unknown): TransferManifest {
  const record = value as Partial<TransferManifest> | null;
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new TransferPackageError("transfer_manifest_invalid", "The package manifest is not an object.");
  if (record.format !== transferFormat) throw new TransferPackageError("transfer_format_unknown", "This file is not an EditorLM project package.");
  if (record.formatVersion !== transferFormatVersion) throw new TransferPackageError("transfer_format_version_unsupported", `Unsupported package version ${String(record.formatVersion)}.`);
  const text = (name: keyof TransferManifest, max: number) => {
    const field = record[name];
    if (typeof field !== "string" || !field.trim() || field.length > max || /[\x00-\x1f]/.test(field)) throw new TransferPackageError("transfer_manifest_invalid", `Manifest field ${name} is invalid.`);
    return field;
  };
  const projectName = text("projectName", 200), editorlmVersion = text("editorlmVersion", 64), createdAt = text("createdAt", 64);
  if (!Number.isFinite(Date.parse(createdAt))) throw new TransferPackageError("transfer_manifest_invalid", "Manifest createdAt is invalid.");
  if (!Number.isSafeInteger(record.files) || record.files! < 0 || !Number.isSafeInteger(record.bytes) || record.bytes! < 0) throw new TransferPackageError("transfer_manifest_invalid", "Manifest counts are invalid.");
  if (record.files! > maximumTransferFiles || record.bytes! > maximumExpandedBytes) throw new TransferPackageError("transfer_expansion_limit", "The package exceeds the safe expansion limits.");
  if (typeof record.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(record.contentSha256)) throw new TransferPackageError("transfer_manifest_invalid", "Manifest content hash is invalid.");
  if (!Array.isArray(record.excluded) || record.excluded.some(item => typeof item !== "string" || item.length > 512)) throw new TransferPackageError("transfer_manifest_invalid", "Manifest exclusions are invalid.");
  if (record.layoutVersion !== undefined && !Number.isSafeInteger(record.layoutVersion)) throw new TransferPackageError("transfer_manifest_invalid", "Manifest layout version is invalid.");
  if (record.senderUserId !== undefined && (typeof record.senderUserId !== "string" || record.senderUserId.length > 64)) throw new TransferPackageError("transfer_manifest_invalid", "Manifest sender is invalid.");
  return {
    format: transferFormat, formatVersion: transferFormatVersion, projectName, editorlmVersion, createdAt,
    ...(record.layoutVersion === undefined ? {} : { layoutVersion: record.layoutVersion }),
    ...(record.senderUserId === undefined ? {} : { senderUserId: record.senderUserId }),
    files: record.files!, bytes: record.bytes!, excluded: [...record.excluded], contentSha256: record.contentSha256,
  };
}

async function manifestFromReader(reader: ZipReader): Promise<TransferManifest> {
  const entry = reader.entries.find(item => item.name === manifestEntryName);
  if (!entry) throw new TransferPackageError("transfer_format_unknown", "This file is not an EditorLM project package.");
  let parsed: unknown;
  try { parsed = JSON.parse((await reader.readBuffer(entry, manifestLimitBytes)).toString("utf8")); }
  catch (error) {
    if (error instanceof ZipFormatError) throw error;
    throw new TransferPackageError("transfer_manifest_invalid", "The package manifest could not be parsed.");
  }
  return validateTransferManifest(parsed);
}

export async function readTransferManifest(file: string): Promise<TransferManifest> {
  const reader = await ZipReader.open(file);
  try { return await manifestFromReader(reader); }
  finally { await reader.close(); }
}

/** A plain folder ZIP has CRC checks, but no sender-generated content manifest. */
export interface FolderZipProject {
  format: "editorlm-folder-zip";
  projectName: string;
  rootPrefix: string;
  files: number;
  bytes: number;
}
export type ProjectArchive = TransferManifest | FolderZipProject;

async function projectArchiveFromReader(reader: ZipReader, file: string): Promise<ProjectArchive> {
  if (reader.entries.some(entry => entry.name === manifestEntryName)) return manifestFromReader(reader);
  const roots = reader.entries.filter(entry => !entry.directory && entry.name.endsWith(registryRelative))
    .map(entry => entry.name.slice(0, -registryRelative.length))
    .filter(prefix => !prefix || prefix.endsWith("/"));
  if (roots.length !== 1) throw new TransferPackageError("transfer_format_unknown", "Choose a ZIP containing one complete EditorLM project, including its hidden .editorlm folder.");
  const rootPrefix = roots[0]!;
  if (reader.entries.some(entry => !entry.name.startsWith(rootPrefix)
    && !(entry.directory && rootPrefix.startsWith(entry.name))))
    throw new TransferPackageError("transfer_format_unknown", "The ZIP contains material outside the selected project.");
  const material = reader.entries.filter(entry => entry.name.startsWith(rootPrefix) && entry.name !== rootPrefix);
  // Inspect this before dropping local backups. A missing live DB is normal for
  // an untagged project, but not when archived snapshots show earlier work.
  if (!material.some(entry => !entry.directory && entry.name === rootPrefix + tagDatabase)
      && material.some(entry => !entry.directory && entry.name.slice(rootPrefix.length).toLowerCase().startsWith(tagBackups + "/") &&
        /\.sqlite(?:$|[.-])/i.test(path.posix.basename(entry.name)))) {
    throw new TransferPackageError("transfer_tagging_missing", "The archive contains tag backups but no active tagging database.");
  }
  const entries = material.filter(entry => archiveContent(entry.name.slice(rootPrefix.length), true));
  const bytes = entries.reduce((sum, entry) => sum + entry.uncompressed, 0);
  if (entries.length > maximumTransferFiles || bytes > maximumExpandedBytes)
    throw new TransferPackageError("transfer_expansion_limit", "The package exceeds the safe expansion limits.");
  return { format: "editorlm-folder-zip", rootPrefix,
    projectName: rootPrefix ? rootPrefix.slice(0, -1).split("/").at(-1)! : path.basename(file).replace(/\.zip$/i, ""),
    files: entries.filter(entry => !entry.directory).length, bytes };
}

/** Local file import only. Account-to-account downloads still require a manifest. */
export async function readProjectArchive(file: string): Promise<ProjectArchive> {
  const reader = await ZipReader.open(file);
  try { return await projectArchiveFromReader(reader, file); }
  finally { await reader.close(); }
}

async function settleImportedIndex(root: string): Promise<void> {
  const index = path.join(root, ".editorlm/index.sqlite");
  const exists = await fs.stat(index).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
  const wal = `${index}-wal`;
  const hasWal = await fs.stat(wal).then(stat => stat.size > 0, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
  if (!exists) {
    if (hasWal) throw new TransferPackageError("transfer_content_mismatch", "The ZIP contains index updates without the index database.");
    return;
  }
  const database = new DatabaseSync(sqliteFilePath(index), { readOnly: true });
  const snapshot = `${index}.import-${randomBytes(4).toString("hex")}`;
  try {
    const checks = database.prepare("PRAGMA quick_check").all();
    if (checks.length !== 1 || Object.values(checks[0]!)[0] !== "ok")
      throw new TransferPackageError("transfer_content_mismatch", "The project index failed integrity checking.");
    // Preserve committed WAL rows from the archive without copying connection
    // state. This runs solely in the new private staging folder.
    if (hasWal) await backup(database, sqliteFilePath(snapshot));
  } finally { database.close(); }
  if (hasWal) await fs.rename(snapshot, index);
  // A backup may retain WAL mode. Finish a self-contained staged database;
  // the normal index runtime chooses its own journal mode when opened later.
  const standalone = new DatabaseSync(sqliteFilePath(index));
  try { standalone.exec("PRAGMA journal_mode=DELETE"); }
  finally { standalone.close(); }
  await fs.rm(wal, { force: true });
  await fs.rm(`${index}-shm`, { force: true });
}

function checkedEntries(reader: ZipReader, manifest: ProjectArchive) {
  const plain = manifest.format === "editorlm-folder-zip";
  const prefix = plain ? manifest.rootPrefix : "";
  const entries = reader.entries.filter(entry => entry.name.startsWith(prefix) && entry.name !== prefix)
    .map(entry => ({ entry, name: entry.name.slice(prefix.length) }))
    .filter(({ name }) => name !== manifestEntryName && archiveContent(name, plain))
    .map(({ entry, name }) => ({ ...entry, name, archiveEntry: entry }));
  const total = entries.reduce((sum, entry) => sum + entry.uncompressed, 0);
  if (entries.length > maximumTransferFiles || total > maximumExpandedBytes)
    throw new TransferPackageError("transfer_expansion_limit", "The package exceeds the safe expansion limits.");
  if (entries.filter(entry => !entry.directory).length !== manifest.files || total !== manifest.bytes)
    throw new TransferPackageError("transfer_content_mismatch", "The package counts do not match its manifest.");
  if (entries.some(item => item.directory && tagStoragePath(item.name)))
    throw new TransferPackageError("transfer_tagging_identity", "Tagging data must be stored in ordinary files.");
  if (!plain && entries.length + 1 !== reader.entries.length)
    throw new TransferPackageError("transfer_content_mismatch", "Unexpected package entries.");
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {entries, total};
}

/** Verify every entry after writing a desktop backup, before replacing a previous one. */
export async function verifyProjectBackup(file: string, expected: TransferManifest): Promise<void> {
  const reader = await ZipReader.open(file);
  try {
    const manifest = await manifestFromReader(reader);
    if (!isDeepStrictEqual(manifest, expected))
      throw new TransferPackageError("transfer_content_mismatch", "The saved manifest differs from the verified source.");
    const {entries} = checkedEntries(reader, manifest);
    const content = new ContentDigest();
    for (const entry of entries) {
      if (entry.directory) { content.directory(entry.name); continue; }
      const hash = createHash("sha256");
      await reader.verify(entry.archiveEntry, chunk => hash.update(chunk));
      content.file(entry.name, hash.digest("hex"));
    }
    if (content.hex() !== expected.contentSha256)
      throw new TransferPackageError("transfer_content_mismatch", "The saved archive differs from the verified source.");
  } finally { await reader.close(); }
}

interface TagRecovery {
  /** Private application storage outside the active project, never a path in the ZIP. */
  directory: string;
  confirmWithoutTags(): Promise<boolean>;
  saved(directory: string): void;
  /** A downloaded archive would otherwise be removed after the transfer finishes. */
  downloadedSha256?: string;
}

type TagMaterial = { name: string; entry: ZipEntry; hash: string };

async function digestFile(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function keepRecovery(reader: ZipReader, archive: string, staging: string, target: string,
    originals: TagMaterial[], recovery: TagRecovery): Promise<void> {
  let folder: string | undefined;
  try {
    const base = path.resolve(recovery.directory);
    if (within(staging, base) || within(target, base)) throw Error();
    await fs.mkdir(base, { recursive: true, mode: 0o700 });
    const parent = await destinationFolder(base);
    if (!(await fs.lstat(base)).isDirectory() || within(await fs.realpath(staging), parent)
        || within(path.join(await fs.realpath(path.dirname(target)), path.basename(target)), parent)) throw Error();
    folder = await transferDirectory(parent, "tagging-");
    for (const {name, entry, hash} of originals) {
      // Re-read the original bytes. SQLite may already have recovered a hot
      // journal inside staging, so a copy from there could lose evidence.
      const output = path.join(folder, path.basename(name));
      await reader.extract(entry, output);
      if (await digestFile(output) !== hash) throw Error();
    }
    if (recovery.downloadedSha256 !== undefined) {
      const copy = path.join(folder, "original" + packageSuffix);
      await fs.copyFile(archive, copy, constants.COPYFILE_EXCL);
      await fs.chmod(copy, 0o600);
      if (await digestFile(copy) !== recovery.downloadedSha256) throw Error();
    }
  } catch {
    if (folder) await fs.rm(folder, { recursive: true, force: true });
    throw new TransferPackageError("transfer_tagging_backup_failed", "The damaged tagging files could not be preserved.");
  }
  recovery.saved(folder);
}

async function settleImportedTags(reader: ZipReader, archive: string, staging: string, target: string,
    originals: TagMaterial[], recovery?: TagRecovery) {
  if (!originals.length) return;
  const foreign = () => new TransferPackageError("transfer_tagging_identity", "Unsafe tagging path or mismatched project identity.");
  try { readProjectIdentity(staging); } catch { throw foreign(); }
  try {
    settleStagedTags(staging);
  } catch (error) {
    if (error instanceof TagError && error.code === "outside_project") throw foreign();
    if (!(error instanceof TagError) || error.code !== "recovery_required" || !recovery)
      throw new TransferPackageError("transfer_tagging_invalid", "The archived tagging data failed verification.");
    if (await recovery.confirmWithoutTags() !== true)
      throw new TransferPackageError("transfer_import_cancelled", "Import cancelled.");
    await keepRecovery(reader, archive, staging, target, originals, recovery);
    for (const name of [tagDatabase, ...tagSidecars]) await fs.rm(path.join(staging, name), { force: true });
  }
  if ((await fs.readdir(path.join(staging, ".editorlm"))).some(file => privateTagPath(".editorlm/" + file)))
    throw new TransferPackageError("transfer_tagging_invalid", "Unexpected private tagging data in staging.");
}

export interface UnpackOptions {
  tagRecovery?: TagRecovery;
  progress?: (done: PackProgress) => void;
  now?: () => Date;
  /** Appended to the project work log after a verified import, when a log exists. */
  logEntry?: { title: string; lines: string[] };
}

/** Restore a package as a new project folder. `target` must not exist; its
 * parent must. Work happens in a sibling staging folder and finishes with
 * one rename, so a failure never leaves a half-written project. */
export async function unpackProject(file: string, target: string, options: UnpackOptions = {}): Promise<TransferManifest> {
  return await unpackArchive(file, target, options, false) as TransferManifest;
}

export async function unpackProjectArchive(file: string, target: string, options: UnpackOptions = {}): Promise<ProjectArchive> {
  return unpackArchive(file, target, options, true);
}

async function unpackArchive(file: string, target: string, options: UnpackOptions, allowFolderZip: boolean): Promise<ProjectArchive> {
  const parent = path.dirname(target);
  if (!(await fs.stat(parent)).isDirectory()) throw new TransferPackageError("transfer_target_invalid", "The destination parent folder does not exist.");
  const exists = await fs.lstat(target).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return false; throw error; });
  if (exists) throw new TransferPackageError("transfer_target_exists", "A folder or file with this name already exists.");
  const folder = await destinationFolder(parent);
  const staging = path.join(folder, `.${path.basename(target)}.importing-${randomBytes(4).toString("hex")}`);
  const reader = await ZipReader.open(file);
  try {
    const manifest = allowFolderZip ? await projectArchiveFromReader(reader, file) : await manifestFromReader(reader);
    const plain = manifest.format === "editorlm-folder-zip";
    const {entries, total} = checkedEntries(reader, manifest);
    const originals: TagMaterial[] = [];
    const space = await fs.statfs(parent);
    if (total + 64 * 1024 * 1024 > space.bavail * space.bsize)
      throw new TransferPackageError("transfer_disk_space", "There is not enough free disk space to import this project.");
    const content = new ContentDigest();
    const progress: PackProgress = { files: 0, bytes: 0 };
    await fs.mkdir(staging, { mode: 0o700 });
    try {
      for (const entry of entries) {
        const destination = path.join(staging, ...entry.name.replace(/\/$/, "").split("/"));
        if (path.relative(staging, destination).startsWith("..")) throw new ZipFormatError("zip_entry_name_invalid", `Unsafe archive entry name: ${entry.name}`);
        if (entry.directory) {
          await fs.mkdir(destination, { recursive: true });
          content.directory(entry.name);
          continue;
        }
        await fs.mkdir(path.dirname(destination), { recursive: true });
        const hash = createHash("sha256");
        await reader.extract(entry.archiveEntry, destination, chunk => { hash.update(chunk); progress.bytes += chunk.length; });
        await fs.utimes(destination, entry.mtime, entry.mtime).catch(() => undefined);
        const digest = hash.digest("hex");
        content.file(entry.name, digest);
        if (entry.name === tagDatabase || tagSidecars.includes(entry.name))
          originals.push({name: entry.name, entry: entry.archiveEntry, hash: digest});
        progress.files += 1;
        options.progress?.({ ...progress });
      }
      if (manifest.format === transferFormat && content.hex() !== manifest.contentSha256)
        throw new TransferPackageError("transfer_content_mismatch", "The package content does not match its manifest.");
      // Resolve the rest of the project first. An invalid manifest, ZIP,
      // registry or index must never enter the optional tag-recovery flow.
      if (plain || originals.length) {
        await settleImportedIndex(staging);
        const blockers = await projectTransferBlockers(staging);
        if (blockers.length) throw new TransferPackageError(blockers[0]!, "The archived project is not ready to import.");
        await settleImportedTags(reader, file, staging, target, originals, options.tagRecovery);
      }
      if (options.logEntry) await appendWorkLog(staging, options.logEntry, (options.now ?? (() => new Date()))());
      if (await destinationFolder(parent) !== folder)
        throw new TransferPackageError("transfer_target_invalid", "The destination changed during import.");
      await fs.rename(staging, path.join(folder, path.basename(target)));
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true });
      throw error;
    }
    return manifest;
  } finally {
    await reader.close();
  }
}

async function appendWorkLog(root: string, entry: { title: string; lines: string[] }, now: Date): Promise<void> {
  const logPath = path.join(root, ".editorlm", "WORK_LOG.md");
  let content: string;
  try { content = await fs.readFile(logPath, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  const stamp = now.toISOString().slice(0, 10);
  const block = `\n### ${stamp} — ${entry.title}\n\n${entry.lines.map(line => `- ${line}`).join("\n")}\n`;
  await fs.writeFile(logPath, content.replace(/\s*$/, "\n") + block, "utf8");
}
