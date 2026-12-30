import * as fs from "node:fs";
import * as path from "node:path";
import { readTags, tagDatabase, tagToken } from "./store.js";
import { identityName, readProjectIdentity } from "../usage/projectIdentity.js";
import { TagError, type TagState } from "./model.js";

// The project can be restored or replaced without a change to the workspace
// path. Never create an identity here, including on a read of an empty project.
function projectOwner(root: string) {
  const folder = path.join(root, ".editorlm");
  const info = fs.lstatSync(folder, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new TagError("outside_project");
  const directory = [info.dev, info.ino, info.birthtimeNs].join(":");
  const marker = fs.lstatSync(path.join(folder, identityName), { throwIfNoEntry: false });
  if (!marker && fs.lstatSync(path.join(root, tagDatabase), { throwIfNoEntry: false })) throw new TagError("outside_project");
  return { directory, id: marker ? readProjectIdentity(root).id : undefined };
}

// Keep a read-only request tied to the same on-disk project, even while the
// bridge awaits a final entitlement check. Unlike an editor doing a first save,
// a reader cannot create an identity or adopt a new one during the request.
export function pinTagProject(root: string) {
  const owner = projectOwner(root);
  return () => {
    try {
      const current = projectOwner(root);
      return owner.directory === current.directory && owner.id === current.id;
    } catch { return false; }
  };
}

// A per-window projection of the last committed rows. Never shared with agent queries,
// imports, undo, backups or other projects. File and source checks still run independently.
export class TagEditorState {
  private recent?: { data: TagState; fingerprint: string; local?: true };
  private readonly owner: ReturnType<typeof projectOwner>;

  constructor(private readonly root: string) { this.owner = projectOwner(root); }

  sameProject() {
    try {
      const current = projectOwner(this.root);
      if (this.owner.directory !== current.directory || this.owner.id && this.owner.id !== current.id) return false;
      // The first local save may have established the identity in this same empty project.
      this.owner.id ??= current.id;
      return true;
    } catch { return false; }
  }

  private fingerprint() {
    const file = path.join(this.root, tagDatabase);
    const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!info || !info.isFile() || info.nlink !== 1n || fs.existsSync(file + "-journal")) return;
    return [info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.mtimeNs, info.size].join(":");
  }

  // Only a write made by this window has already dispatched a render. A plain
  // read never suppresses a notification for a different window's revision.
  currentLocalWrite() {
    const own = this.recent;
    if (!own?.local) return false;
    try {
      return this.fingerprint() === own.fingerprint && tagToken(this.root) === own.data.token &&
        this.fingerprint() === own.fingerprint;
    } catch { return false; }
  }

  read() {
    if (!this.sameProject()) throw new TagError("outside_project");
    const before = this.fingerprint();
    if (before && this.recent?.fingerprint === before && tagToken(this.root) === this.recent.data.token &&
      this.fingerprint() === before) return this.recent.data;
    this.recent = undefined;
    const data = readTags(this.root, "editor");
    if (before && before === this.fingerprint()) this.recent = { data, fingerprint: before };
    return data;
  }

  // The write transaction has already validated the changed rows and the previous token.
  // Only reuse the in-memory result when the exact committed token is still current.
  saved(edit: TagState, token: string) {
    if (!token || edit.token === token || !this.sameProject()) return;
    this.recent = undefined;
    try {
      const fingerprint = this.fingerprint();
      if (fingerprint && tagToken(this.root) === token && this.fingerprint() === fingerprint) {
        this.recent = { fingerprint, local: true, data: { ...edit, token, revision: edit.revision + 1, canUndo: true, canRedo: false } };
      }
    } catch { /* The next read must check files again. Never fail a completed save. */ }
  }
}
