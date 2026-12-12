import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface SetupFolderChoice { path?: string; parent?: string; name?: string }

/** A settings record alone cannot certify a usable desktop project. */
export async function hasDesktopProjectShell(root: string): Promise<boolean> {
  const entries = [["sources", true], ["work", true], ["AGENTS.md", false],
    [".editorlm/PROJECT_MAP.md", false], [".editorlm/PROJECT_SETTINGS.md", false]] as const;
  const checks = await Promise.all(entries.map(async ([name, directory]) => {
    try {
      const stat = await fs.lstat(path.join(root, name));
      return directory ? stat.isDirectory() : stat.isFile() && stat.size > 0;
    } catch (error) {
      if (["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    }
  }));
  return checks.every(Boolean);
}

/** Existing EditorLM data belongs to the selected project, not to onboarding. */
export async function hasExistingEditorLmProject(root: string): Promise<boolean> {
  for (const marker of ["PROJECT_MAP.md", "PROJECT_SETTINGS.md", "state/capabilities.json", "state/source-registry.json"]) {
    try { await fs.lstat(path.join(root, ".editorlm", marker)); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return false;
}

/** Validate a deliberate folder selection; never change existing contents. */
export async function prepareSetupFolder(value: unknown, protectedPaths: string[], home: string, existingSelection = false, allowedRoot?: string, exclusiveCreation = false): Promise<string> {
  if (typeof value !== "string" || !value.trim() || value.length > 1024 || /[\x00-\x1f]/.test(value)) throw Error("project_folder_invalid");
  const target = path.resolve(value.trim());
  if (!path.isAbsolute(value.trim()) || /^[\\/]{2}/.test(value.trim())) throw Error("project_folder_invalid");
  const inside = (base: string, candidate: string) => {
    const relative = path.relative(base, candidate);
    return relative === "" || !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
  };
  let allowed: string | undefined;
  if (allowedRoot) {
    if (!(await fs.lstat(allowedRoot)).isDirectory()) throw Error("project_folder_protected");
    allowed = await fs.realpath(allowedRoot);
    const relative = path.relative(path.resolve(allowedRoot), target);
    if (!relative || !inside(path.resolve(allowedRoot), target)
      || relative.split(path.sep).some(part => part.startsWith("."))) throw Error("project_folder_protected");
    // Check every existing ancestor, not just the final directory. A symlink
    // inside the personal volume must never expose another account or runtime.
    let cursor = path.resolve(allowedRoot);
    for (const segment of relative.split(path.sep)) {
      if (cursor !== path.resolve(allowedRoot) && cursor !== path.join(home, "Documents")
        && await hasExistingEditorLmProject(cursor)) throw Error("project_folder_protected");
      cursor = path.join(cursor, segment);
      try {
        const stat = await fs.lstat(cursor);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error("project_folder_protected");
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
  }
  const forbidden = (candidate: string) => candidate === path.parse(candidate).root
    || inside(candidate, path.resolve(home))
    || Boolean(allowed && (!inside(allowed, candidate) || candidate === allowed))
    || Boolean(allowedRoot && path.resolve(allowedRoot) === path.resolve(home) && candidate === path.join(home, "Documents"))
    || protectedPaths.some(base => inside(path.resolve(base), candidate) || inside(candidate, path.resolve(base)));
  if (forbidden(target)) throw Error("project_folder_protected");
  let ancestor = target;
  while (true) {
    try {
      const stat = await fs.lstat(ancestor);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error("project_folder_invalid");
      const real = await fs.realpath(ancestor);
      const resolved = path.resolve(real, path.relative(ancestor, target));
      if (forbidden(resolved)) throw Error("project_folder_protected");
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) throw Error("project_folder_invalid");
      ancestor = parent;
    }
  }
  if (existingSelection) {
    if (!(await fs.stat(target)).isDirectory()) throw Error("project_folder_invalid");
    return target;
  }
  if (exclusiveCreation) {
    // Atomic creation: never reuse even an empty existing folder.
    await fs.mkdir(target);
    return target;
  }
  try { if ((await fs.readdir(target)).length) throw Error("project_folder_not_empty"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  await fs.mkdir(target, { recursive: true });
  return target;
}


export function cloudDocumentsRoot(platform: string, browser: boolean, home: string): string | undefined {
  return platform === "linux" && browser && home === "/srv/editorlm/user" ? path.join(home, "Documents") : undefined;
}

/** Cloud projects live exclusively below Documents. */
export function cloudProjectRoot(platform: string, browser: boolean, home: string): string | undefined {
  return cloudDocumentsRoot(platform, browser, home);
}
