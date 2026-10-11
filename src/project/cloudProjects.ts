import * as fs from "node:fs/promises";
import * as path from "node:path";
import { hasExistingEditorLmProject, prepareSetupFolder } from "./setupFolder.js";

// Only immediate, physical project folders; never offer the library's accidental shell.
export async function listCloudProjects(documents: string, home: string, options: { strict?: boolean } = {}): Promise<string[]> {
  const shell = await hasExistingEditorLmProject(documents);
  const names: string[] = [];
  for (const entry of await fs.readdir(documents, { withFileTypes: true })) {
    // An activity decision must not silently discard an unreadable/linked
    // folder or a hidden project. The interactive picker keeps its old filter.
    if (options.strict && entry.isSymbolicLink()) throw Error("project_inventory_unknown");
    if (!entry.isDirectory() || !options.strict && entry.name.startsWith(".")) continue;
    const target = path.join(documents, entry.name);
    if (shell && ["sources", "work", "user Skills", "base", "examples", "templates"].includes(entry.name)
      && !await hasExistingEditorLmProject(target)) continue;
    try { await prepareSetupFolder(target, [], home, true, documents); }
    catch (error) { if (options.strict) throw error; continue; }
    names.push(entry.name);
  }
  return names.sort((a, b) => a.localeCompare(b));
}

export function projectRenameTarget(documents: string, name: string): string {
  if (!name.trim() || name !== name.trim() || name.length > 200 || name.startsWith(".")
    || /[\\/\x00-\x1f]/.test(name)) throw Error("project_folder_invalid");
  const target = path.resolve(documents, name);
  if (path.dirname(target) !== path.resolve(documents)) throw Error("project_folder_protected");
  return target;
}
