import * as fs from "node:fs/promises";
import * as path from "node:path";
import { withRegistryLock } from "../sources/sourceRegistry.js";
import { atomicWrite } from "../shared/atomicWrite.js";
import { isTranscriptionProvider, type TranscriptionProviderId, type TranscriptionSettings, transcriptionSettingsPath, readTranscriptionSettings } from "../shared/transcriptionChoice.js";
export { initialTranscriptionProvider, readTranscriptionSettings, transcriptionProviderChoice, transcriptionSettingsPath, type TranscriptionSettings } from "../shared/transcriptionChoice.js";

async function write(projectRoot: string, settings: TranscriptionSettings): Promise<TranscriptionSettings> {
  await fs.mkdir(path.dirname(transcriptionSettingsPath(projectRoot)), { recursive: true });
  await atomicWrite(transcriptionSettingsPath(projectRoot), `${JSON.stringify(settings, null, 2)}\n`);
  return settings;
}

export async function setDefaultTranscriptionProvider(projectRoot: string, provider: unknown, expected?: TranscriptionProviderId): Promise<TranscriptionSettings> {
  if (!isTranscriptionProvider(provider)) throw new Error("invalid_transcription_provider");
  return withRegistryLock(projectRoot, async () => {
    const settings = await readTranscriptionSettings(projectRoot);
    if (expected !== undefined && settings.defaultProvider !== expected) throw new Error("transcription_preference_changed");
    return write(projectRoot, { ...settings, defaultProvider: provider });
  });
}

/** The active provider of a source: its recorded choice, else the project default. */
export async function activeTranscriptionProvider(projectRoot: string, sourcePath: string): Promise<TranscriptionProviderId> {
  const settings = await readTranscriptionSettings(projectRoot);
  return settings.activeBySource[sourcePath] ?? settings.defaultProvider;
}

export async function setActiveTranscriptionProvider(projectRoot: string, sourcePath: string, provider: TranscriptionProviderId): Promise<TranscriptionSettings> {
  if (!isTranscriptionProvider(provider)) throw new Error("invalid_transcription_provider");
  return withRegistryLock(projectRoot, async () => {
    const settings = await readTranscriptionSettings(projectRoot);
    if (settings.activeBySource[sourcePath] === provider) return settings;
    return write(projectRoot, { ...settings, activeBySource: { ...settings.activeBySource, [sourcePath]: provider } });
  });
}
