import * as fs from "node:fs/promises";
import * as path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

/** Convert only at the SQLite boundary. Keep room for journal sidecars.
 * Project identities, source links and stored relative paths never change. */
export function sqliteFilePath(file: string): string {
  return process.platform === "win32" && file.length >= 240 ? path.toNamespacedPath(file) : file;
}

type DirectoryIndex = Map<string, string[]>;
const operation = new AsyncLocalStorage<Map<string, Promise<DirectoryIndex>>>();

/** Share directory listings only within one read operation, including concurrent lookups. */
export function withProjectPathCache<T>(action: () => Promise<T>): Promise<T> {
  return operation.getStore() ? action() : operation.run(new Map(), action);
}

async function directoryIndex(directory: string): Promise<DirectoryIndex> {
  const cache = operation.getStore();
  let pending = cache?.get(directory);
  if (!pending) {
    pending = fs.readdir(directory).then(names => {
      const index: DirectoryIndex = new Map();
      for (const name of names) {
        const key = name.normalize("NFC");
        const matches = index.get(key) ?? [];
        matches.push(name); index.set(key, matches);
      }
      return index;
    });
    cache?.set(directory, pending);
  }
  return pending;
}

// Logical names are NFC; keep the physical spelling and reject normalization collisions.
export async function existingProjectPath(root: string, relative: string): Promise<string> {
  if (!relative || path.isAbsolute(relative) || relative.includes("\\") || relative.split("/").some(p => !p || p === "." || p === "..")) throw new Error("Invalid project-relative path.");
  const base = await fs.realpath(root);
  let current = base;
  for (const part of relative.normalize("NFC").split("/")) {
    let physical = part;
    // Kelvin sign normalizes to ASCII K, so K still needs a collision check.
    if (/[^\x00-\x7f]/.test(part) || part.includes("K")) {
      const matches = (await directoryIndex(current)).get(part) ?? [];
      if (matches.length > 1) throw new Error("Unicode path collision; distinct files cannot share one NFC identity.");
      if (!matches.length) throw Object.assign(new Error(`Project path does not exist: ${relative}`), { code: "ENOENT" });
      physical = matches[0]!;
    }
    current = await fs.realpath(path.join(current, physical));
    const inside = path.relative(base, current);
    if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) throw new Error("Path must remain inside the project.");
  }
  return current;
}
