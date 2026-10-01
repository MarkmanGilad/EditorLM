import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { parseProjectSettingsMarkdown } from "../core/projectSettings.js";

/** Settings alone are unfinished setup, not evidence of installed capabilities.
 * Never use this path to reset a project containing other EditorLM records.
 */
export async function readPartialSetup(project: string) {
  const directory = join(project, ".editorlm");
  try {
    if ((await fs.lstat(directory)).isSymbolicLink()) return undefined;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    if (entries.length !== 1 || entries[0].name !== "PROJECT_SETTINGS.md" || !entries[0].isFile()) return undefined;
    const content = await fs.readFile(join(directory, "PROJECT_SETTINGS.md"), "utf8");
    // Older formats have a separate, explicit project-upgrade path.
    if (!/^editorlm_project_settings: 2\r?$/m.test(content)) return undefined;
    const settings = parseProjectSettingsMarkdown(content);
    if (!settings) return undefined;
    return { settings, settingsSha256: createHash("sha256").update(content).digest("hex") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
