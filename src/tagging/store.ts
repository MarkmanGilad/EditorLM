import * as fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { migrationActive } from "../project/projectMigrationInspection.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { tagLock } from "./storagePath.js";
import { checkScratch, finishScratch, pendingScratch, reserveScratch, settleScratch } from "./publication.js";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sqliteFilePath } from "../shared/projectPaths.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ensureProjectIdentity, readProjectIdentity } from "../usage/projectIdentity.js";
import { emptyState, TagError, validId, type Change, type Entity, type Passage, type TagState } from "./model.js";
import { checkEntity, identity, initialize, integrity, readRows, writeRows } from "./schema.js";

export const tagDatabase = ".editorlm/tagging.sqlite";
export const tagBackups = ".editorlm/tagging-backups";
const historyBytes = 50 * 1024 ** 2;
const day = 86400000;
const backupName = /^(\d{13})-([a-f0-9-]{36})\.sqlite$/;
const observed = new Map<string, { fileId: string; revision: number; token: string }>();

function failure(error: unknown): never {
  if (error instanceof TagError) throw error;
  const code = (error as { errcode?: number }).errcode;
  if (code !== undefined && [5, 6].includes(code & 255)) throw new TagError("busy");
  if (code !== undefined && (code & 255) === 13 || (error as NodeJS.ErrnoException).code === "ENOSPC")
    throw new TagError("disk_full");
  if (["EACCES", "EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new TagError("busy");
  throw new TagError("recovery_required");
}

function fileInfo(file: string, directory = false) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!info) return;
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n)) throw new TagError("outside_project");
  return info;
}

function inspect(root: string) {
  const dir = path.join(root, ".editorlm");
  if (!fileInfo(dir, true)) throw new TagError("outside_project");
  const file = path.join(root, tagDatabase);
  const files = fs.readdirSync(dir);
  const suspicious = files.some(f => /^tagging[ .(_-]/i.test(f)
    && !["tagging.sqlite", "tagging.sqlite-journal", "tagging-backups"].includes(f));
  if (suspicious) throw new TagError("conflict");
  const info = fileInfo(file);
  const journal = fileInfo(file + "-journal");
  const backups = fileInfo(path.join(root, tagBackups), true);
  if (!info && (journal || backups || observed.has(file)) || info && info.size === 0n && !journal) throw new TagError("recovery_required");
  const fileId = info && [info.dev, info.ino, info.birthtimeNs].join(":");
  if (observed.has(file) && observed.get(file)?.fileId !== fileId) throw new TagError("conflict");
  return { file, fileId };
}

function connect(file: string, readOnly: boolean) {
  const db = new DatabaseSync(sqliteFilePath(file), { readOnly });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=250");
    if (!readOnly) db.exec("PRAGMA synchronous=FULL; PRAGMA secure_delete=ON");
    if (db.prepare(readOnly ? "PRAGMA journal_mode" : "PRAGMA journal_mode=DELETE").get()?.journal_mode !== "delete"
        || !db.prepare("PRAGMA foreign_keys").get()?.foreign_keys) throw new TagError("recovery_required");
    return db;
  } catch (error) { db.close(); failure(error); }
}

function remember(file: string, fileId: string, meta: Pick<TagState, "revision" | "token">) {
  const old = observed.get(file);
  if (old && (old.fileId !== fileId || old.revision > meta.revision || old.revision === meta.revision && old.token !== meta.token))
    throw new TagError("conflict");
  observed.set(file, { fileId, revision: meta.revision, token: meta.token });
}

function load(file: string, project: string, readOnly: boolean) {
  const db = connect(file, readOnly);
  try {
    db.exec("BEGIN");
    integrity(db, project);
    const result = readRows(db, project);
    db.exec("COMMIT");
    return result;
  } finally { db.close(); }
}

/** No file creation on reads. Only a trusted editor can let SQLite recover a hot rollback journal. */
export function readTags(root: string, mode: "readOnly" | "editor" = "readOnly"): TagState {
  try {
    const { file, fileId } = inspect(root);
    if (!fileId) return emptyState();
    const recover = mode === "editor" && !!fileInfo(file + "-journal");
    if (recover) requireWritable(root);
    const result = load(file, readProjectIdentity(root).id, !recover);
    if (inspect(root).fileId !== fileId) throw new TagError("conflict");
    remember(file, fileId, result);
    return result;
  } catch (error) { failure(error); }
}

export function tagToken(root: string): string {
  try {
    const { file, fileId } = inspect(root);
    if (!fileId) return "";
    const db = connect(file, true);
    try {
      const state = identity(db, readProjectIdentity(root).id);
      remember(file, fileId, state);
      return state.token;
    } finally { db.close(); }
  } catch (error) { failure(error); }
}

function transaction<T>(db: DatabaseSync, run: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* SQLite can automatically roll back. */ }
    throw error;
  }
}

function pruneHistory(db: DatabaseSync, now: number) {
  let bytes = 0, count = 0;
  for (const row of db.prepare("SELECT id,created,length(CAST(changes AS BLOB)) AS size FROM history ORDER BY id DESC").all()) {
    bytes += Number(row.size); count++;
    if (bytes > historyBytes || count > 500 || Number(row.created) < now - 30 * day) {
      db.prepare("DELETE FROM history WHERE id<=?").run(row.id!);
      break;
    }
  }
}

function historyChanges(raw: string): Change[] {
  const edits = JSON.parse(raw) as Change[];
  if (!Array.isArray(edits) || !edits.length) throw new TagError("recovery_required");
  for (const edit of edits) {
    if (!["documents", "tags", "passages"].includes(edit.table) || !validId(edit.id)
      || !edit.before && !edit.after) throw new TagError("recovery_required");
    for (const value of [edit.before, edit.after]) if (value) {
      if (edit.id !== value.id) throw new TagError("recovery_required");
      checkEntity(edit.table, value);
    }
  }
  return edits;
}

function byTag(a: { tagId: string }, b: { tagId: string }) { return a.tagId.localeCompare(b.tagId); }
function comparable(row?: Entity) {
  return row && "links" in row ? { ...row, links: [...row.links].sort(byTag) } : row;
}

/** A verified relocation is not a user edit. Undo a link or note on the current anchor. */
function projected(current?: Entity, expected?: Entity, value?: Entity) {
  if (isDeepStrictEqual(comparable(current), comparable(expected))) return value;
  if (current && expected && "links" in current && "links" in expected && current.id === expected.id) {
    if (!("anchor" in current) && !("anchor" in expected) && isDeepStrictEqual([...current.links].sort(byTag), [...expected.links].sort(byTag))) {
      if (!value) return;
      if ("links" in value && !("anchor" in value)) return { ...current, links: value.links };
    }
    if ("anchor" in current && "anchor" in expected) {
      const authored = ({ anchor, review, ...user }: Passage) => ({ ...user, links: [...user.links].sort(byTag) });
      if (isDeepStrictEqual(authored(current), authored(expected))) {
        if (!value) return;
        if ("anchor" in value) {
          if (value.review !== expected.review || !isDeepStrictEqual(value.anchor, expected.anchor)) return value;
          const { review, ...other } = value;
          return { ...other, anchor: current.anchor, ...(current.review ? { review: true as const } : {}) };
        }
      }
    }
  }
  throw new TagError("conflict");
}

function reverse(db: DatabaseSync, project: string, redo: boolean) {
  const row = db.prepare("SELECT id,changes FROM history WHERE applied=? ORDER BY id " + (redo ? "ASC" : "DESC") + " LIMIT 1").get(redo ? 0 : 1);
  if (!row) throw new TagError("changed");
  const data = readRows(db, project);
  const edits = historyChanges(String(row.changes));
  const result = edits.map(({ id, table, before, after }) => {
    const expected = redo ? before : after, value = redo ? after : before;
    const current = data[table].get(id);
    return { table, id, before: current, after: projected(current, expected, value) };
  });
  writeRows(db, result);
  db.prepare("UPDATE history SET applied=? WHERE id=?").run(redo ? 1 : 0, row.id!);
}

type Action = Change[] | "undo" | "redo";
function commit(root: string, token: string, action: Action, automatic: boolean, confirm?: () => void) {
  const { file, fileId } = inspect(root);
  if (!fileId && token || !fileId && !Array.isArray(action)) throw new TagError("changed");
  const project = fileId ? readProjectIdentity(root).id : ensureProjectIdentity(root).id;
  const nextToken = randomUUID();
  let initial = !fileId ? reserveScratch(root, project, path.join(path.dirname(file), ".new-tags-" + nextToken), nextToken) : undefined;
  let connection: DatabaseSync | undefined;
  try {
    const db = connection = connect(initial?.file ?? file, false);
    const result = transaction(db, () => {
      if (!fileId) initialize(db, project);
      const meta = identity(db, project, !fileId);
      if (meta.token !== token) throw new TagError("changed");
      if (fileId) remember(file, fileId, meta);
      if (Array.isArray(action)) {
        const json = JSON.stringify(action);
        if (Buffer.byteLength(json) > historyBytes) throw new TagError("too_large");
        writeRows(db, action);
        if (!automatic) {
          db.exec("DELETE FROM history WHERE applied=0");
          db.prepare("INSERT INTO history(created,applied,actor,changes) VALUES(?,1,'user',?)").run(Date.now(), json);
          pruneHistory(db, Date.now());
        }
      } else reverse(db, project, action === "redo");
      const next = { revision: meta.revision + 1, token: nextToken };
      db.prepare("UPDATE metadata SET revision=?,token=? WHERE id=1").run(next.revision, next.token);
      if (fileId && inspect(root).fileId !== fileId) throw new TagError("conflict");
      confirm?.();
      return next;
    });
    if (initial) {
      db.close();
      checkScratch(initial);
      fs.linkSync(initial.file, file);
      finishScratch(initial, file);
      initial = undefined;
    }
    const after = inspect(root);
    if (!after.fileId || fileId && after.fileId !== fileId) throw new TagError("conflict");
    remember(file, after.fileId, result);
    return result.token;
  } finally {
    if (connection?.isOpen) connection.close();
    if (initial) finishScratch(initial, file);
  }
}

function checkRootForLock(root: string) {
  if (!fileInfo(root, true) || !fileInfo(path.join(root, ".editorlm"), true)) throw new TagError("outside_project");
  const lock = path.join(root, tagLock);
  fileInfo(lock);
  fileInfo(lock + ".recovery");
  return lock;
}

function requireWritable(root: string) {
  if (fs.lstatSync(path.join(root, migrationActive), { throwIfNoEntry: false })) throw new TagError("busy");
}

async function ownWrites<T>(root: string, run: () => Promise<T>, upgrading = false) {
  if (!upgrading) requireWritable(root);
  const lock = checkRootForLock(root);
  for (let i = 0; ; i++) {
    let handle;
    try { handle = await acquireOwnedFileLock(lock, "local-tagging"); }
    catch (error) {
      if ((error as Error).message !== "editorlm_registration_busy") throw error;
      if (!upgrading || i >= 120) throw new TagError("busy");
      await delay(50);
      continue;
    }
    try {
      if (!upgrading) {
        requireWritable(root);
        settleScratch(root, path.join(root, tagDatabase), pendingScratch(root, path.join(root, tagBackups)),
          (file, project, token, initial) => {
            const state = load(file, project, true);
            if (state.token !== token || initial && state.revision !== 1) throw new TagError("conflict");
          });
      }
      return await run();
    } finally { await handle.release(); }
  }
}

/** The existing project upgrade already owns its active marker. Drain writers, then check the intact DB. */
export async function settleTagsBeforeUpgrade(root: string) {
  if (!fileInfo(path.join(root, migrationActive))) throw new TagError("busy");
  await queue.get(root);
  return ownWrites(root, async () => { readTags(root); }, true);
}

const queue = new Map<string, Promise<void>>();

// Always settles, including on failure. Only for coalescing database notifications.
export function pendingTagWrite(root: string) { return queue.get(root); }

function serialize<T>(root: string, task: () => Promise<T>): Promise<T> {
  const before = queue.get(root) ?? Promise.resolve();
  const next = before.then(() => ownWrites(root, task)).catch(failure);
  const done = next.then(() => undefined, () => undefined);
  queue.set(root, done);
  void done.then(() => { if (queue.get(root) === done) queue.delete(root); });
  return next;
}

/** The trusted Desktop session can finish a dead writer's first publication.
 * Ordinary opens skip the lock entirely. Agent and other read-only callers never enter here. */
export async function recoverTagPublication(root: string): Promise<void> {
  if (!pendingScratch(root, path.join(root, tagBackups)).length) return;
  await serialize(root, async () => {});
}

interface WriteOptions {
  bulk?: boolean;
  automatic?: boolean;
  // Final source/selection check after any queued operation and backup, before opening a write transaction.
  validate?: () => Promise<void>;
  // File identity check only. The callback must be synchronous and cannot perform UI work.
  confirm?: () => void;
}

export function writeTags(root: string, token: string, action: Action, options: WriteOptions = {}): Promise<string> {
  return serialize(root, async () => {
    if (tagToken(root) !== token) throw new TagError("changed");
    if (Array.isArray(action) && !action.length) return token;
    if (token && options.bulk) await saveBackup(root, token);
    await options.validate?.();
    return commit(root, token, action, !!options.automatic, options.confirm);
  });
}

export interface TagBackup { name: string; size: number; created: number }
function backupPath(root: string, name: string) {
  if (!backupName.test(name)) throw new TagError("invalid");
  return path.join(root, tagBackups, name);
}
function checkedBackup(root: string, name: string) {
  const file = backupPath(root, name);
  if (!fileInfo(path.join(root, tagBackups), true) || !fileInfo(file)) throw new TagError("missing");
  return load(file, readProjectIdentity(root).id, true);
}

export function availableBackups(root: string): TagBackup[] {
  const dir = path.join(root, tagBackups);
  if (!fileInfo(path.join(root, ".editorlm"), true) || !fileInfo(dir, true)) return [];
  const backups: TagBackup[] = [];
  for (const name of fs.readdirSync(dir)) {
    const found = backupName.exec(name);
    if (!found) continue;
    try {
      checkedBackup(root, name);
      backups.push({ name, created: Number(found[1]), size: fs.statSync(backupPath(root, name)).size });
    } catch { /* Preserve unreadable copies. Never offer them for restore. */ }
  }
  return backups.sort((a, b) => b.created - a.created);
}

function trimBackups(root: string, latest?: string) {
  // An invalid, unknown or externally modified copy is never deleted.
  const list = availableBackups(root).sort((a, b) => Number(b.name === latest) - Number(a.name === latest));
  let bytes = 0;
  for (const [i, entry] of list.entries()) {
    bytes += entry.size;
    if (i > 0 && (i >= 3 || bytes > 250 * 1024 ** 2 || entry.created < Date.now() - 7 * day))
      fs.unlinkSync(backupPath(root, entry.name));
  }
}

async function saveBackup(root: string, token: string) {
  const { file, fileId } = inspect(root);
  if (!fileId) throw new TagError("missing");
  const dir = path.join(root, tagBackups);
  if (!fileInfo(dir, true)) fs.mkdirSync(dir, { mode: 0o700 });
  const db = connect(file, true);
  const name = Date.now() + "-" + randomUUID() + ".sqlite";
  const output = backupPath(root, name);
  let stage: ReturnType<typeof reserveScratch> | undefined;
  try {
    const project = readProjectIdentity(root).id;
    if (identity(db, project).token !== token) throw new TagError("changed");
    stage = reserveScratch(root, project, output + ".tmp", token);
    // SQLite takes one consistent, compact snapshot without copying deleted pages.
    // No file copy of a live database, and no backup callback waiting on an idle host.
    db.prepare("VACUUM INTO ?").run(sqliteFilePath(stage.file));
    checkScratch(stage);
    const state = load(stage.file, project, true);
    if (state.token !== token || tagToken(root) !== token) throw new TagError("changed");
    checkScratch(stage);
    if (fileInfo(output)) throw new TagError("conflict");
    fs.renameSync(stage.file, output);
    trimBackups(root, name);
  } finally {
    db.close();
    if (stage) finishScratch(stage);
  }
}

export function backupTags(root: string, token: string) {
  return serialize(root, () => saveBackup(root, token));
}

export function maintainTags(root: string) {
  return serialize(root, async () => {
    if (!readTags(root, "editor").token) return;
    const db = connect(path.join(root, tagDatabase), false);
    try {
      transaction(db, () => {
        integrity(db, readProjectIdentity(root).id);
        pruneHistory(db, Date.now());
        trimBackups(root);
      });
    } finally { db.close(); }
  });
}

function changesFor(data: TagState): Change[] {
  const changes: Change[] = [];
  for (const table of ["documents", "tags", "passages"] as const)
    for (const [id, after] of data[table]) changes.push({ id, after, table });
  return changes;
}

/** Rebuild from live entities into a new DB. Deleted content, free pages, history and backups don't travel. */
function writeStandalone(output: string, project: string, state: TagState) {
  fs.closeSync(fs.openSync(output, "wx", 0o600));
  const db = connect(output, false);
  try {
    transaction(db, () => {
      initialize(db, project);
      writeRows(db, changesFor(state));
      db.prepare("UPDATE metadata SET revision=?,token=?").run(state.revision, state.token);
      integrity(db, project);
    });
  } finally { db.close(); }
}

export function portableTags(root: string, output: string): boolean {
  const state = readTags(root);
  if (!state.token) return false;
  writeStandalone(output, readProjectIdentity(root).id, state);
  if (tagToken(root) !== state.token) throw new TagError("changed");
  return true;
}

/** Only for the verified import's private, unpublished staging folder. Never operate on the source archive. */
export function settleStagedTags(root: string) {
  const state = readTags(root, "editor");
  if (!state.token) return;
  const file = path.join(root, tagDatabase);
  const copy = file + "." + randomUUID() + ".tmp";
  writeStandalone(copy, readProjectIdentity(root).id, state);
  observed.delete(file);
  fs.renameSync(copy, file);
  const journal = file + "-journal";
  if (fileInfo(journal)) fs.unlinkSync(journal);
  if (fileInfo(path.join(root, tagBackups), true)) throw new TagError("conflict");
  const clean = readTags(root);
  observed.delete(file);
  if (clean.token !== state.token || clean.canUndo || clean.canRedo) throw new TagError("recovery_required");
}

/** Explicit, confirmed restore. Preserve the existing database and sidecars together, even if unreadable. */
export function restoreTags(root: string, name: string, expected: string | undefined) {
  return serialize(root, async () => {
    const snapshot = checkedBackup(root, name);
    const file = path.join(root, tagDatabase);
    let current: TagState | undefined;
    try { current = readTags(root, "editor"); }
    catch (error) {
      if (!(error instanceof TagError) || error.code !== "recovery_required") throw error;
    }
    if (current?.token !== expected) throw new TagError("changed");
    const id = readProjectIdentity(root).id;
    const recovery = path.join(root, tagBackups, "restore-" + randomUUID());
    fs.mkdirSync(recovery, { mode: 0o700 });
    const copy = path.join(recovery, "validated.sqlite");
    const token = randomUUID();
    writeStandalone(copy, id, { ...snapshot, token, revision: Math.max(snapshot.revision, current?.revision ?? 0) + 1 });
    if (load(copy, id, true).token !== token) throw new TagError("recovery_required");
    const keep = [file, file + "-journal"].filter(p => fileInfo(p));
    const moved: string[] = [];
    try {
      for (const p of keep) {
        fs.renameSync(p, path.join(recovery, path.basename(p)));
        moved.push(p);
      }
      fs.renameSync(copy, file);
    } catch (error) {
      for (const p of moved.reverse()) if (!fileInfo(p)) fs.renameSync(path.join(recovery, path.basename(p)), p);
      throw error;
    }
    observed.delete(file);
    if (readTags(root, "editor").token !== token) throw new TagError("recovery_required");
    return recovery;
  });
}

export type PurgeTarget = { all: true } | { passage: string } | { document: string };
function selected(target: PurgeTarget, table: Change["table"], id: string, value?: Entity) {
  if ("all" in target) return true;
  if ("passage" in target) return table === "passages" && id === target.passage;
  return table === "documents" && id === target.document || table === "passages" && (value as Passage)?.documentId === target.document;
}

function affectedHistory(db: DatabaseSync, target: PurgeTarget) {
  const ids: number[] = [];
  for (const row of db.prepare("SELECT id,changes FROM history").all()) {
    if (historyChanges(String(row.changes)).some(c => selected(target, c.table, c.id, c.before ?? c.after))) ids.push(Number(row.id));
  }
  return ids;
}

function affected(state: TagState, target: PurgeTarget) {
  const removals: Change[] = [];
  for (const table of ["passages", "documents", "tags"] as const) for (const [id, before] of state[table]) {
    if (selected(target, table, id, before)) removals.push({ id, table, before });
  }
  return removals;
}

export function purgePreview(root: string, target: PurgeTarget) {
  const data = readTags(root, "editor");
  if (!data.token) throw new TagError("missing");
  const db = connect(path.join(root, tagDatabase), true);
  const backups: string[] = [];
  try {
    const dir = path.join(root, tagBackups);
    for (const name of fileInfo(dir, true) ? fs.readdirSync(dir) : []) {
      if (!backupName.test(name)) continue;
      const copy = checkedBackup(root, name);
      const saved = connect(backupPath(root, name), true);
      try {
        if ("all" in target || affected(copy, target).length || affectedHistory(saved, target).length) backups.push(name);
      } finally { saved.close(); }
    }
    return { token: data.token, records: affected(data, target).length, history: affectedHistory(db, target).length, backups: backups.sort() };
  } finally { db.close(); }
}

export function purgeTags(root: string, target: PurgeTarget, preview: ReturnType<typeof purgePreview>) {
  return serialize(root, async () => {
    if (!isDeepStrictEqual(purgePreview(root, target), preview)) throw new TagError("changed");
    const data = readTags(root, "editor");
    const file = path.join(root, tagDatabase);
    const db = connect(file, false);
    try {
      transaction(db, () => {
        if (identity(db, readProjectIdentity(root).id).token !== preview.token) throw new TagError("changed");
        for (const id of affectedHistory(db, target)) db.prepare("DELETE FROM history WHERE id=?").run(id);
        writeRows(db, affected(data, target));
        db.prepare("UPDATE metadata SET revision=revision+1, token=?").run(randomUUID());
      });
      db.exec("VACUUM");
    } finally { db.close(); }
    const retained: string[] = [];
    for (const name of preview.backups) {
      try { checkedBackup(root, name); fs.unlinkSync(backupPath(root, name)); }
      catch { retained.push(name); }
    }
    // An abandoned, unverifiable staging file may still contain a private note.
    // Report the location without inspecting it or exposing arbitrary filenames.
    for (const file of pendingScratch(root, path.join(root, tagBackups), false))
      retained.push(path.relative(root, file).split(path.sep).join("/"));
    return { retained };
  });
}
