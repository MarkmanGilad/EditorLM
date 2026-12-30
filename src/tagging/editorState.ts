import * as fs from "node:fs";
import * as path from "node:path";
import { readTags, tagDatabase, tagToken } from "./store.js";
import type { TagState } from "./model.js";

// A per-window projection of the last committed rows. Never shared with agent queries,
// imports, undo, backups or other projects. File and source checks still run independently.
export class TagEditorState {
  private recent?: { data: TagState; fingerprint: string; local?: true };
  constructor(private readonly root: string) {}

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
    if (!token || edit.token === token) return;
    this.recent = undefined;
    try {
      const fingerprint = this.fingerprint();
      if (fingerprint && tagToken(this.root) === token && this.fingerprint() === fingerprint) {
        this.recent = { fingerprint, local: true, data: { ...edit, token, revision: edit.revision + 1, canUndo: true, canRedo: false } };
      }
    } catch { /* The next read must check files again. Never fail a completed save. */ }
  }
}
