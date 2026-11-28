import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { hash, validTime } from "./usageRecords.js";

export interface ProjectIdentity { version: 1; id: string; createdAt: string; origin: string; directory: string }
export interface LocationWindow { root: string; from: string; until?: string; lastSeen: string; directory?: string }
export const identityName = "project-identity.json";
export function locationHash(root: string): string {
  const normalized = path.resolve(root);
  return hash(process.platform === "win32" ? normalized.toLowerCase() : normalized);
}

/** Local, immutable identity travels with the project; never infer an identity from its path. */
export function ensureProjectIdentity(root: string): ProjectIdentity {
  const dir = path.join(root, ".editorlm"), file = path.join(dir, identityName);
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Unsafe project identity directory.");
  if (!fs.existsSync(file)) {
    const identity: ProjectIdentity = { version: 1, id: randomUUID(), createdAt: new Date().toISOString(), origin: locationHash(root),
      directory: hash(`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`) };
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, "wx", 0o600);
      fs.writeFileSync(fd, JSON.stringify(identity) + "\n");
      fs.fsyncSync(fd);
    } catch (error: any) { if (error.code !== "EEXIST") throw error; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return readProjectIdentity(root);
}

export function readProjectIdentity(root: string): ProjectIdentity {
  const file = path.join(root, ".editorlm", identityName);
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw Error("Unsafe project identity file.");
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (value?.version !== 1 || typeof value.id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.id)
    || !validTime(value.createdAt) || !/^[a-f0-9]{64}$/.test(value.origin) || !/^[a-f0-9]{64}$/.test(value.directory)) throw Error("Invalid project identity.");
  return value;
}

/** Close a departed location at the last observation, not the later discovery of a move. */
export function observeLocation(locations: LocationWindow[], identity: ProjectIdentity, root: string, now: string, directory?: string): boolean {
  const current = locationHash(root), active = locations.find(l => !l.until);
  if (active?.root === current && active.directory === directory) { if (Date.parse(now) > Date.parse(active.lastSeen)) active.lastSeen = now; return false; }
  if (active) active.until = active.lastSeen;
  locations.push({ root: current, from: !locations.length && current === identity.origin && directory === identity.directory ? identity.createdAt : now, lastSeen: now, directory });
  return true;
}

/** Upgrade an already initialized project, not a moved/restored or freshly initialized one.
 * The UUID creation time is not the project creation time. Use the original folder's
 * birth time only when the project map AND usage ledger predate the UUID in this instance.
 */
export function migrateLegacyHistoryStart(root: string, identity: ProjectIdentity, locations: LocationWindow[]): string | undefined {
  const first = locations[0];
  if (locations.length !== 1 || !first || first.until || first.from !== identity.createdAt
    || first.root !== identity.origin || locationHash(root) !== identity.origin || first.directory !== identity.directory) return;
  try {
    const folder = fs.lstatSync(root), internal = fs.lstatSync(path.join(root, ".editorlm")), map = fs.lstatSync(path.join(root, ".editorlm", "PROJECT_MAP.md"));
    const ledger = fs.lstatSync(path.join(root, ".editorlm", "usage.sqlite"));
    if (!folder.isDirectory() || !internal.isDirectory() || !map.isFile() || !ledger.isFile()
      || folder.isSymbolicLink() || internal.isSymbolicLink() || map.isSymbolicLink() || ledger.isSymbolicLink()
      || hash(`${internal.dev}:${internal.ino}:${internal.birthtimeMs}`) !== identity.directory) return;
    const birth = folder.birthtimeMs, internalBirth = internal.birthtimeMs, mapBirth = map.birthtimeMs, ledgerBirth = ledger.birthtimeMs, added = Date.parse(identity.createdAt);
    // Missing, inconsistent or restored timestamps are not grounds for expanding attribution.
    if (![birth, internalBirth, mapBirth, ledgerBirth].every(n => Number.isFinite(n) && n > 0)
      || birth > internalBirth || internalBirth > mapBirth || mapBirth > ledgerBirth || ledgerBirth >= added || Math.ceil(birth) >= added) return;
    const from = new Date(Math.ceil(birth)).toISOString();
    first.from = from;
    return from;
  } catch { return; } // Keep the existing conservative boundary when evidence is unavailable.
}

/** Only hashed directory identifiers and observed time windows are used; no transcript content. */
export function locationWindows(cwd: unknown, locations: LocationWindow[]): LocationWindow[] {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return [];
  let directory = path.resolve(cwd);
  while (true) {
    const matches = locations.filter(l => l.root === locationHash(directory));
    if (matches.length) return matches;
    const parent = path.dirname(directory);
    if (parent === directory) return [];
    directory = parent;
  }
}
