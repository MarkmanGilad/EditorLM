import * as fs from "node:fs/promises";
import * as path from "node:path";
import { hasExistingEditorLmProject } from "./setupFolder.js";

export interface FolderBranch {
  path: string; name: string; canSelect: boolean; canCreate: boolean; canDelete: boolean;
  children: { path: string; name: string }[];
}
const validName = (value: unknown): value is string => typeof value === "string" && value.length > 0
  && value.length <= 200 && value === value.trim() && !value.startsWith(".") && !/[\\/\x00-\x1f]/.test(value);

/** Folder selection only: never reads project documents or follows links. */
export async function inspectSetupLocation(root: string, value: unknown, existing: boolean): Promise<FolderBranch> {
  if (typeof value !== "string" || value.length > 1024 || !path.isAbsolute(value) || value !== path.resolve(value)) throw Error("project_folder_invalid");
  const relative = path.relative(root, value);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)
    || relative && !relative.split(path.sep).every(validName)) throw Error("project_folder_protected");
  let cursor = root;
  for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
    if (part) {
      if (cursor !== root && await hasExistingEditorLmProject(cursor)) throw Error("project_folder_protected");
      cursor = path.join(cursor, part);
    }
    const stat = await fs.lstat(cursor);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("project_folder_protected");
  }
  const container = value === root;
  const shell = await hasExistingEditorLmProject(value);
  const canCreate = container || !shell;
  const children: FolderBranch["children"] = [];
  const entries = await fs.readdir(value, { withFileTypes: true });
  if (canCreate) for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !validName(entry.name)) continue;
    const child = path.join(value, entry.name);
    if (shell && container && ["sources", "work", "user Skills", "base", "examples", "templates"].includes(entry.name)
      && !await hasExistingEditorLmProject(child)) continue;
    children.push({ path: child, name: entry.name });
  }
  children.sort((a, b) => a.name.localeCompare(b.name));
  return { path: value, name: path.basename(value), children, canCreate, canDelete: !container && !shell && entries.length === 0,
    canSelect: existing ? !container : canCreate };
}

/** rmdir is atomic and refuses even hidden files; never delete recursively. */
export async function deleteSetupLocation(root: string, value: unknown): Promise<string> {
  const branch = await inspectSetupLocation(root, value, false);
  if (!branch.canDelete) throw Error("project_folder_not_empty");
  await fs.rmdir(branch.path);
  return path.dirname(branch.path);
}

export async function setupLocationBranches(root: string, value: unknown, existing: boolean): Promise<FolderBranch[]> {
  const selected = await inspectSetupLocation(root, value, existing);
  const result = [selected];
  let cursor = selected.path;
  while (cursor !== root) {
    cursor = path.dirname(cursor);
    result.unshift(await inspectSetupLocation(root, cursor, existing));
  }
  return result;
}

export async function createSetupLocation(root: string, parent: unknown, name: unknown, existing: boolean): Promise<string> {
  if (!validName(name)) throw Error("project_folder_invalid");
  const branch = await inspectSetupLocation(root, parent, existing);
  if (!branch.canCreate) throw Error("project_folder_protected");
  const target = path.join(branch.path, name);
  // Exclusive mkdir: an existing file, directory or link is never reused.
  await fs.mkdir(target);
  await inspectSetupLocation(root, target, existing);
  return target;
}
