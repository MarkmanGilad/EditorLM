import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { editorLmProfileName } from "../core/editorLmProfile.js";

/** Restore the shared assistant surface only in the installer's named, independently configured profile. */
export async function configureEditorLmCopilotDefault(storagePath: string, settings: {
  globalValue: boolean | undefined;
  applyToAllProfiles: unknown;
  update: () => PromiseLike<void>;
  migrateExisting?: boolean;
  onConfigured?: () => PromiseLike<void>;
}): Promise<boolean> {
  // Respect an explicit user choice, including re-enabling Copilot later.
  if (settings.globalValue !== undefined && !settings.migrateExisting) return false;
  const shared = settings.applyToAllProfiles;
  if (!Array.isArray(shared) || shared.includes("chat.disableAIFeatures")) return false;
  const globalStorage = dirname(storagePath), profileRoot = dirname(globalStorage);
  if (basename(globalStorage) !== "globalStorage" || basename(dirname(profileRoot)) !== "profiles") return false;
  try {
    const registry = JSON.parse(await readFile(join(dirname(dirname(profileRoot)), "globalStorage", "storage.json"), "utf8"));
    const matches = Array.isArray(registry.userDataProfiles)
      ? registry.userDataProfiles.filter((profile: { location?: string; name?: string }) => profile.location === basename(profileRoot)) : [];
    if (matches.length !== 1 || matches[0].name !== editorLmProfileName || matches[0].useDefaultFlags?.settings) return false;
    if (settings.globalValue !== false) await settings.update();
    await settings.onConfigured?.();
    return settings.globalValue !== false;
  } catch {
    // Unknown profile metadata or locked/policy-managed settings must not block startup.
    return false;
  }
}
