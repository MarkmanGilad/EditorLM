import * as fs from "node:fs/promises";
import * as path from "node:path";
import { hasExistingEditorLmProject, prepareSetupFolder } from "./setupFolder.js";

// Reuse the flat project list for nested personal folders. Never enumerate a
// project's sources/work, or offer an organizational parent containing projects.
export async function listCloudProjects(documents: string, home: string): Promise<string[]> {
  const names: string[] = [];
  const visit = async (folder: string): Promise<void> => {
    const container = folder === home || folder === documents;
    const shell = await hasExistingEditorLmProject(folder);
    if (shell && !container) { names.push(path.relative(documents, folder)); return; }
    const entries = await fs.readdir(folder, { withFileTypes: true });
    const before = names.length;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const target = path.join(folder, entry.name);
      if (shell && ["sources", "work", "user Skills", "base", "examples", "templates"].includes(entry.name)
        && !await hasExistingEditorLmProject(target)) continue;
      if (target === documents) { await visit(target); continue; }
      try { await prepareSetupFolder(target, [], home, true, home); await visit(target); }
      catch { continue; }
    }
    if (!container && names.length === before) names.push(path.relative(documents, folder));
  };
  await visit(home);
  return names.sort((a, b) => a.localeCompare(b));
}

export function projectRenameTarget(documents: string, name: string): string {
  if (!name.trim() || name !== name.trim() || name.length > 200 || name.startsWith(".")
    || /[\\/\x00-\x1f]/.test(name)) throw Error("project_folder_invalid");
  const target = path.resolve(documents, name);
  if (path.dirname(target) !== path.resolve(documents)) throw Error("project_folder_protected");
  return target;
}
