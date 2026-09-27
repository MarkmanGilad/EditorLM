import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { editorLmProfileName } from "../core/editorLmProfile.js";

export const installationProfileSetting = "editorlm.installationProfileId";

/**
 * globalStorageUri is shared across profiles in VS Code. The installer places
 * the profile id in that profile's own settings; inspect().globalValue supplies
 * the active profile's value, never a workspace override or a default.
 */
export async function isEditorLmOwnedProfile(storagePath: string, applyToAllProfiles: unknown, profileId?: string): Promise<boolean> {
  if (!profileId || !/^[a-zA-Z0-9_-]+$/.test(profileId)) return false;
  if (!Array.isArray(applyToAllProfiles) || applyToAllProfiles.some(key =>
    key === "chat.disableAIFeatures" || key === installationProfileSetting)) return false;
  const globalStorage = dirname(storagePath);
  if (basename(globalStorage) !== "globalStorage") return false;
  try {
    const registry = JSON.parse(await readFile(join(globalStorage, "storage.json"), "utf8"));
    const matches = Array.isArray(registry.userDataProfiles)
      ? registry.userDataProfiles.filter((profile: { location?: string; name?: string }) => profile.location === profileId) : [];
    return matches.length === 1 && matches[0].name === editorLmProfileName && !matches[0].useDefaultFlags?.settings;
  } catch {
    return false;
  }
}

/** Restore the shared assistant surface only in the installer's named, independently configured profile. */
export async function configureEditorLmCopilotDefault(storagePath: string, settings: {
  profileId?: string;
  globalValue: boolean | undefined;
  applyToAllProfiles: unknown;
  update: () => PromiseLike<void>;
  migrateExisting?: boolean;
  onConfigured?: () => PromiseLike<void>;
}): Promise<boolean> {
  // Respect an explicit user choice, including re-enabling Copilot later.
  if (settings.globalValue !== undefined) return false;
  if (!await isEditorLmOwnedProfile(storagePath, settings.applyToAllProfiles, settings.profileId)) return false;
  try {
    if (settings.globalValue !== false) await settings.update();
    await settings.onConfigured?.();
    return settings.globalValue !== false;
  } catch {
    // Locked/policy-managed settings must not block startup.
    return false;
  }
}

export const chatSettingOwnerKey = "editorlm.chatSettingOwner.v1";

/** The value EditorLM last wrote to `chat.disableAIFeatures` in this profile, while no one else has changed it. */
export interface ChatSettingOwner { owned: boolean; value: boolean }

/** A change EditorLM did not make (the value differs from its record) ends EditorLM's ownership. */
export function reconcileChatSettingOwner(owner: ChatSettingOwner | undefined, globalValue: boolean | undefined): ChatSettingOwner | undefined {
  if (!owner?.owned || globalValue === owner.value) return owner;
  return { owned: false, value: owner.value };
}

/**
 * First activation in the installer's profile: apply the shared-surface default
 * and record ownership only when EditorLM itself wrote the value. An explicit
 * value that was already present stays the user's.
 */
export async function initializeEditorLmChatSetting(storagePath: string, settings: {
  profileId?: string;
  globalValue: boolean | undefined;
  applyToAllProfiles: unknown;
  migrateExisting: boolean;
  update: () => PromiseLike<void>;
  markMigrated: () => PromiseLike<void>;
  recordOwner: (owner: ChatSettingOwner) => PromiseLike<void>;
}): Promise<boolean> {
  const wrote = await configureEditorLmCopilotDefault(storagePath, {
    profileId: settings.profileId, globalValue: settings.globalValue, applyToAllProfiles: settings.applyToAllProfiles,
    migrateExisting: settings.migrateExisting, update: settings.update, onConfigured: settings.markMigrated,
  });
  if (wrote) await settings.recordOwner({ owned: true, value: false });
  return wrote;
}

/**
 * After at least one assistant is installed, hide only the built-in Chat tab.
 * With an assistant present, `chat.disableAIFeatures: true` keeps Codex and
 * Claude Code in the secondary side bar (verified natively 23 Sep 2026); with
 * none present it would leave the side bar empty, so it is never applied then.
 * Applied once per profile. An explicit value EditorLM did not write is never
 * replaced; a later user change back to false is respected.
 */
export async function hideChatForInstalledAgents(storagePath: string, settings: {
  agentInstalled: boolean;
  profileId?: string;
  globalValue: boolean | undefined;
  owner: ChatSettingOwner | undefined;
  applyToAllProfiles: unknown;
  alreadyApplied: boolean;
  recordOwner: (owner: ChatSettingOwner) => PromiseLike<void>;
  update: () => PromiseLike<void>;
  onApplied: () => PromiseLike<void>;
}): Promise<boolean> {
  if (!settings.agentInstalled || settings.alreadyApplied) return false;
  const editorLmValue = settings.globalValue === undefined
    || settings.owner?.owned === true && settings.owner.value === settings.globalValue;
  if (settings.globalValue !== true && !editorLmValue) return false;
  if (!await isEditorLmOwnedProfile(storagePath, settings.applyToAllProfiles, settings.profileId)) return false;
  try {
    if (settings.globalValue !== true) {
      // Record first, so the resulting configuration event is recognized as EditorLM's own.
      await settings.recordOwner({ owned: true, value: true });
      await settings.update();
    }
    await settings.onApplied();
    return settings.globalValue !== true;
  } catch {
    // A locked or policy-managed setting must not change the completed installation result.
    return false;
  }
}

/** Restore only the exact disabled value owned by EditorLM. Never override policy/user choices. */
export async function enableChatForSelectedCopilot(settings: {
  globalValue: boolean | undefined;
  effectiveDisabled: boolean;
  owner: ChatSettingOwner | undefined;
  recordOwner: (owner: ChatSettingOwner) => PromiseLike<void>;
  update: () => PromiseLike<void>;
  isDisabled: () => boolean;
}): Promise<boolean> {
  if (!settings.effectiveDisabled) return true;
  if (settings.globalValue !== true || !settings.owner?.owned || settings.owner.value !== true) return false;
  try {
    await settings.recordOwner({ owned: true, value: false });
    await settings.update();
    return !settings.isDisabled();
  } catch {
    await settings.recordOwner(settings.owner);
    return false;
  }
}
