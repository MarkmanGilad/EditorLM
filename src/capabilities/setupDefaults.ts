import { initialProviderIds } from "../core/agentHosts.js";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { readProjectSettings, type EditorLmProjectSettings } from "../core/projectSettings.js";
import { setupOcrLanguages, validateOcrLanguages } from "../core/languages.js";
import { readProjectCapabilitiesOptional, type ProjectCapabilities } from "./projectState.js";
import { CapabilityContractError, type CapabilityRelease } from "./contracts.js";
import { readPartialSetup } from "./partialSetup.js";

/** The managed desktop and cloud editions both use Azure OCR. */
export function usesCloudOcr(): boolean {
  return process.platform === "linux" || Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE);
}

/** Saving unrelated settings never changes source-language hints. */
export function setupRecognitionLanguages(existing: string[] | undefined, selected: string[]): string[] {
  if (existing) return validateOcrLanguages(existing);
  return process.env.EDITORLM_DESKTOP_SESSION_FILE ? ["auto"] : setupOcrLanguages(undefined, selected);
}

export interface CapabilitySetupDefaults {
  ids: string[];
  firstRun: boolean;
  conversation?: string;
  artifact?: string;
  ocrLanguages?: string[];
  maintenance: boolean;
  revision: string;
  incompleteSetup?: boolean;
}

async function hasInitializedProjectShell(project: string): Promise<boolean> {
  for (const marker of [join(".editorlm", "PROJECT_MAP.md"), join(".editorlm", "PROJECT_SETTINGS.md")]) {
    try {
      await fs.lstat(join(project, marker));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return false;
}

/** Missing capability state is the expected starting point for a new project. */
export async function readCapabilitySetupDefaults(project: string, accountSubject: string): Promise<CapabilitySetupDefaults> {
  let state: ProjectCapabilities | undefined;
  let settings: EditorLmProjectSettings | undefined;
  let incompleteSetup = false;
  try {
    const [loadedState, loadedSettings, initialized] = await Promise.all([
      readProjectCapabilitiesOptional(project),
      readProjectSettings(project),
      hasInitializedProjectShell(project),
    ]);
    if (!loadedState && initialized) {
      if (!await readPartialSetup(project)) throw new CapabilityContractError("capability_state_repair_required");
      incompleteSetup = true;
    }
    state = loadedState;
    settings = loadedSettings;
  } catch (error) {
    if (error instanceof Error && ["project_language_unsupported", "ocr_languages_invalid", "project_settings_invalid"].includes(error.message)) {
      throw new CapabilityContractError(error.message);
    }
    throw new CapabilityContractError("capability_state_repair_required");
  }
  const revision = createHash("sha256")
    .update(JSON.stringify([accountSubject, project, state ?? null, settings ?? null]))
    .digest("hex");
  return {
    firstRun: !state,
    ids: state ? [...new Set([...Object.keys(state.enabled), ...state.hosts.map(host => `provider.${host}`)])] : initialProviderIds(),
    conversation: settings?.conversation,
    artifact: settings?.artifact,
    ocrLanguages: settings?.ocrLanguages,
    maintenance: Boolean(state && Object.keys(state.enabled).length > 0 && !state.pendingReload),
    revision,
    ...(incompleteSetup ? { incompleteSetup: true } : {}),
  };
}

/** Load local defaults before requesting the catalog so a missing first-run state cannot block setup. */
export async function loadCapabilitySetupModel(
  project: string,
  accountSubject: string,
  loadCatalog: () => Promise<CapabilityRelease[]>,
  onLocalDefaults?: (defaults: CapabilitySetupDefaults) => void,
): Promise<{ defaults: CapabilitySetupDefaults; catalog: CapabilityRelease[] }> {
  const defaults = await readCapabilitySetupDefaults(project, accountSubject);
  onLocalDefaults?.(defaults);
  const catalog = (await loadCatalog()).filter(release => !usesCloudOcr() || release.category !== "ocr-language");
  defaults.ids = [...new Set([...defaults.ids, ...catalog.filter(release => release.category === "ocr-language"
    && release.components.some(component => defaults.ocrLanguages?.includes(component.config?.language ?? ""))).map(release => release.id)])];
  if (!catalog.some(release => release.category === "provider")) {
    throw new CapabilityContractError(process.platform === "linux" ? "capability_platform_unavailable" : "capability_catalog_unavailable");
  }
  return { defaults, catalog };
}
