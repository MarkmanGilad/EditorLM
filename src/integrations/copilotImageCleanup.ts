import * as fs from "node:fs/promises";
import { join } from "node:path";
import { atomicReplace } from "../shared/atomicReplace.js";
import { acquireOwnedFileLock } from "../shared/ownedFileLock.js";
import { copilotImageTransportEdit } from "./copilotImageTransport.js";

/** Standalone uninstall: remove only our unchanged marked block, never user values. */
export async function removeOwnedCopilotImageTransport(project: string): Promise<void> {
  const directory = join(project, ".vscode"), file = join(directory, "settings.json");
  try {
    for (const target of [project, directory, file]) {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || (target === file ? !stat.isFile() : !stat.isDirectory())) {
        throw Error("copilot_image_transport_settings_unsafe");
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const lock = await acquireOwnedFileLock(join(directory, "editorlm-image-transport.lock"), "copilot-image-cleanup");
  try {
    const text = await fs.readFile(file, "utf8");
    const edit = copilotImageTransportEdit(text, {
      selected: false, copilotVersion: undefined, explicitValue: false, inheritedExplicitValue: false,
    });
    if (edit.changed) await atomicReplace(file, edit.text);
  } finally { await lock.release(); }
}
