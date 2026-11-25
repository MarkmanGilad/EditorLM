import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface DesktopFolders { starter?: string; starterIdentity?: string; starterComplete?: boolean; last?: string }
async function usable(folder?: string): Promise<boolean> {
  return Boolean(folder && path.isAbsolute(folder) && await fs.stat(path.join(folder, ".editorlm", "PROJECT_MAP.md")).then(item => item.isFile(), () => false));
}

async function directoryIdentity(folder: string): Promise<string | undefined> {
  const stat = await fs.lstat(folder, {bigint: true}).catch(() => undefined);
  return stat?.isDirectory() ? stat.dev + ":" + stat.ino : undefined;
}
export async function ownsDesktopStarter(folder: string, saved: DesktopFolders): Promise<boolean> {
  return Boolean(saved.starter && path.relative(saved.starter, folder) === "") && Boolean(saved.starterIdentity) && await directoryIdentity(folder) === saved.starterIdentity;
}

/** Only a directory created by this installation may receive unattended starter setup. */
export async function chooseDesktopFolder(documents: string, folders: DesktopFolders): Promise<DesktopFolders & {open: string}> {
  if (await usable(folders.last)) return {...folders, open: folders.last!};
  if (folders.starter && await ownsDesktopStarter(folders.starter, folders)) return {...folders, open: folders.starter!};
  if (!path.isAbsolute(documents)) throw Error("Desktop documents directory is unavailable");
  const parent = path.join(documents, "EditorLM");
  await fs.mkdir(parent, {recursive: true});
  for (let number = 1; ; number++) {
    const folder = path.join(parent, number === 1 ? "My Project" : "My Project " + number);
    try { await fs.mkdir(folder); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
    return {starter: folder, starterIdentity: await directoryIdentity(folder), open: folder};
  }
}
