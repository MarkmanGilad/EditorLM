import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { existingProjectPath } from "./projectPaths.js";
import { projectDataPath } from "./sourceFormats.js";

// A metadata directory is private even in an incomplete copy. Recognizable
// project markers also exclude neighboring documents in the nested project.
const marker = /^(?:PROJECT_MAP\.md|PROJECT_SETTINGS\.md|project-identity\.json|state\/(?:capabilities|source-registry)\.json)$/i;

export function nestedRootFromMarker(relative: string): string | undefined {
  const match = /^(.+?)\/\.editorlm[ .]*\/(.+)$/i.exec(relative);
  return match && marker.test(match[2]!) ? match[1] : undefined;
}

export function inNestedRoot(relative: string, roots: ReadonlySet<string>): boolean {
  if (!roots.size) return false;
  for (let i = relative.indexOf("/"); i >= 0; i = relative.indexOf("/", i + 1)) {
    if (roots.has(relative.slice(0, i))) return true;
  }
  return false;
}

const gone = (e: unknown) => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "");

/** Inspect names only. The ordinary recursive scan already has the directory listing. */
export async function nestedProjectFolder(folder: string, entries?: readonly Dirent[]): Promise<boolean> {
  // Direct lookups and scans must agree on case-sensitive volumes. On
  // Windows use the usual case-insensitive lookup without listing the corpus.
  const candidates = entries ? entries.filter(e => projectDataPath(e.name)).map(e => e.name)
    : process.platform === "win32" ? [".editorlm"] : (await fs.readdir(folder)).filter(projectDataPath);
  for (const name of candidates) {
    const location = path.join(folder, name);
    try {
      const stat = await fs.lstat(location);
      if (stat.isSymbolicLink()) return true;
      if (!stat.isDirectory()) continue;
      const files = await fs.readdir(location, {withFileTypes:true});
      if (files.some(entry => marker.test(entry.name))) return true;
      for (const state of files) {
        if (state.name.toLowerCase() !== "state") continue;
        if (state.isSymbolicLink()) return true;
        if (state.isDirectory() && (await fs.readdir(path.join(location, state.name))).some(file => marker.test("state/" + file))) return true;
      }
    } catch (error) {
      if (!gone(error)) return true; // An unreadable private directory cannot establish ownership.
    }
  }
  return false;
}

/** Use a new instance per operation, never across file events. */
export class ProjectBoundary {
  private readonly parents = new Map<string, Promise<boolean>>();
  private base?: Promise<string>;
  constructor(private readonly root: string) {}

  private async excludesDirectory(relative: string): Promise<boolean> {
    const base = await (this.base ??= fs.realpath(this.root));
    const physical = await existingProjectPath(base, relative);
    // A junction can point straight into another project's work or metadata
    // directory, skipping the ancestor that contains its project marker.
    if (path.relative(path.join(base, relative).normalize("NFC"), physical.normalize("NFC"))) return true;
    return nestedProjectFolder(physical);
  }

  async excludes(relative: string): Promise<boolean> {
    if (projectDataPath(relative)) return true;
    const parts = relative.normalize("NFC").split("/");
    if (parts.some(p => !p || p === "." || p === ".." || /[\\\0]/.test(p))) return true;
    let dir = "";
    for (const part of parts.slice(0, -1)) {
      dir = dir ? dir + "/" + part : part;
      let pending = this.parents.get(dir);
      if (!pending) {
        pending = this.excludesDirectory(dir)
          .catch(error => { if (gone(error)) return false; throw error; });
        this.parents.set(dir, pending);
      }
      if (await pending) return true;
    }
    return false;
  }
}
