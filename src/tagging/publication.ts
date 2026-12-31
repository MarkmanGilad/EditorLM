import * as fs from "node:fs";
import * as path from "node:path";
import { readProjectIdentity } from "../usage/projectIdentity.js";
import { sha, TagError, validHash, validId } from "./model.js";
import { tagLock } from "./storagePath.js";

const first = /^\.new-tags-([a-f0-9-]{36})$/;
const snapshot = /^\d{13}-([a-f0-9-]{36})\.sqlite\.tmp$/;
const stat = (name: string) => fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
const key = (info: fs.BigIntStats) => [info.dev, info.ino, info.birthtimeNs].join(":");
function directory(name: string) {
  const info = stat(name);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new TagError("outside_project");
  return key(info);
}

function single(name: string) {
  const info = stat(name);
  return info?.isFile() && info.nlink === 1n ? info : undefined;
}

function writer(root: string, project: string, file: string) {
  const folder = path.join(root, ".editorlm"), parent = path.dirname(file);
  const pattern = parent === folder ? first : parent === path.join(folder, "tagging-backups") ? snapshot : undefined;
  if (!validId(pattern?.exec(path.basename(file))?.[1])) throw new TagError("outside_project");
  directory(root);
  const meta = directory(folder);
  const lock = path.join(root, tagLock), info = single(lock);
  if (!info || info.size > 512n) throw new TagError("busy");
  const owner = JSON.parse(fs.readFileSync(lock, "utf8"));
  if (owner.pid !== process.pid || owner.operation !== "local-tagging") throw new TagError("busy");
  if (readProjectIdentity(root).id !== project) throw new TagError("outside_project");
  return sha(JSON.stringify([project, meta, directory(path.dirname(file)), path.basename(file)]));
}

// Neither a matching name nor a copied receipt suffices. Bind both file identities
// to this project and directory. A receipt left alone after publication can be
// checked independently. It holds neither document text nor database records.
interface Scratch { root: string; project: string; file: string; token: string; proof: string }
function proof(context: string, marker: string, token: string, data: string) {
  return token + ":" + data + ":" + sha(JSON.stringify([context, marker, token, data]));
}

function receipt(root: string, project: string, file: string): Scratch | undefined {
  const context = writer(root, project, file);
  const marker = file + ".owner", info = single(marker);
  if (info?.size !== 166n) return;
  const fd = fs.openSync(marker, "r");
  try {
    if (key(fs.fstatSync(fd, { bigint: true })) !== key(info)) return;
    const stored = fs.readFileSync(fd, "utf8"), [token, data] = stored.split(":");
    if (!validId(token) || !validHash(data) || stored !== proof(context, key(info), token, data)) return;
    return { root, project, file, token, proof: stored };
  } finally { fs.closeSync(fd); }
}

// VACUUM INTO accepts a new empty file. Write the receipt before any user data.
// If reservation itself fails, the only authority is the exclusive file handles.
export function reserveScratch(root: string, project: string, file: string, token: string): Scratch {
  const context = writer(root, project, file);
  const created = new Map<string, string>();
  function create(name: string) {
    const fd = fs.openSync(name, "wx", 0o600);
    try {
      created.set(name, key(fs.fstatSync(fd, { bigint: true })));
      return fd;
    } catch (error) { fs.closeSync(fd); throw error; }
  }
  const marker = file + ".owner";
  try {
    fs.closeSync(create(file));
    const fd = create(marker);
    try {
      const stored = proof(context, created.get(marker)!, token, sha(created.get(file)!));
      fs.writeFileSync(fd, stored);
      fs.fsyncSync(fd);
      const stage = { root, project, file, token, proof: stored };
      checkScratch(stage);
      return stage;
    } finally { fs.closeSync(fd); }
  } catch (error) {
    for (const [name, expected] of created) {
      try {
        if (writer(root, project, file) !== context) continue;
        const info = single(name);
        if (info && key(info) === expected && (name === marker || !info.size)) fs.unlinkSync(name);
      } catch { /* Never remove a changed path or mask the original storage error. */ }
    }
    throw error;
  }
}

export function checkScratch(stage: Scratch, main?: string) {
  const { root, project, file } = stage;
  if (receipt(root, project, file)?.proof !== stage.proof) throw new TagError("outside_project");
  const info = stat(file);
  if (!info?.isFile() || sha(key(info)) !== stage.proof.split(":")[1]) throw new TagError("outside_project");
  if (info.nlink !== 1n) {
    const other = main === path.join(root, ".editorlm", "tagging.sqlite") && first.test(path.basename(file)) && stat(main);
    if (!other || info.nlink !== 2n || !other.isFile() || other.nlink !== 2n || key(info) !== key(other))
      throw new TagError("outside_project");
  }
}

export function finishScratch(stage: Scratch, main?: string) {
  const { root, project, file } = stage;
  writer(root, project, file);
  if (stat(file)) {
    checkScratch(stage, main);
    fs.unlinkSync(file);
  }
  if (receipt(root, project, file)?.proof === stage.proof) fs.unlinkSync(file + ".owner");
}

export function pendingScratch(root: string, backupDir: string, includeReceipts = true) {
  const files = new Set<string>();
  const folder = path.join(root, ".editorlm");
  if (backupDir !== path.join(folder, "tagging-backups")) throw new TagError("outside_project");
  directory(root);
  directory(folder);
  for (const [dir, pattern] of [[folder, first], [backupDir, snapshot]] as const) {
    if (!stat(dir)) continue;
    directory(dir);
    for (const entry of fs.readdirSync(dir)) {
      const name = includeReceipts && entry.endsWith(".owner") ? entry.slice(0, -6) : entry;
      const match = pattern.exec(includeReceipts ? name : name.replace(/-(journal|wal|shm)$/, ""));
      if (match && validId(match[1])) files.add(path.join(dir, name));
    }
  }
  return [...files];
}

/** Only under the existing write lock. An interrupted, unpublished scratch file
 * cannot become a live database. Never clean on a read-only or agent lookup. */
export function settleScratch(root: string, main: string, files: string[],
    verify: (file: string, project: string, token: string, initial: boolean) => void) {
  if (!files.length) return;
  let project: string;
  try { project = readProjectIdentity(root).id; }
  catch { return; } // Never create an identity just to inspect unknown files.
  for (const file of files) {
    try {
      const initial = first.exec(path.basename(file));
      const stage = receipt(root, project, file);
      if (!stage || initial && stage.token !== initial[1]) continue;
      const info = stat(file);
      if (!info) { finishScratch(stage); continue; }
      const paired = initial && info.nlink === 2n ? main : undefined;
      checkScratch(stage, paired);
      if ([file, ...(paired ? [paired] : [])].some(f => ["-journal", "-wal", "-shm"].some(s => stat(f + s)))) continue;
      if (info.size || paired) verify(file, project, stage.token, !!initial);
      finishScratch(stage, paired);
    } catch { /* Preserve unknown or incomplete data. Purge reports any leftovers. */ }
  }
}
