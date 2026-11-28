import * as fs from "node:fs/promises";
import * as path from "node:path";
import { atomicWrite } from "../shared/atomicWrite.js";
import { isTranscriptionProvider, type TranscriptionProviderId } from "./transcriptModel.js";

/** Owner decision 2026-11-28: OpenAI is the initial default; the agent can switch it on the user's request. */
export const initialTranscriptionProvider: TranscriptionProviderId = "openai";

export interface TranscriptionSettings {
  schemaVersion: 1;
  /** Provider for automatic transcription of new recordings. Existing transcripts are not redone. */
  defaultProvider: TranscriptionProviderId;
  /** The provider whose transcript is searched and cited, per source path. */
  activeBySource: Record<string, TranscriptionProviderId>;
}

export function transcriptionSettingsPath(projectRoot: string): string {
  return path.join(projectRoot, ".editorlm", "state", "transcription.json");
}

export async function readTranscriptionSettings(projectRoot: string): Promise<TranscriptionSettings> {
  let raw: string;
  try { raw = await fs.readFile(transcriptionSettingsPath(projectRoot), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, defaultProvider: initialTranscriptionProvider, activeBySource: {} };
    throw error;
  }
  const value = JSON.parse(raw) as Partial<TranscriptionSettings>;
  const active = value?.activeBySource ?? {};
  if (value?.schemaVersion !== 1 || !isTranscriptionProvider(value.defaultProvider) || typeof active !== "object" || Array.isArray(active)
    || Object.values(active).some(provider => !isTranscriptionProvider(provider))) throw new Error("transcription_settings_invalid");
  return { schemaVersion: 1, defaultProvider: value.defaultProvider, activeBySource: { ...active } };
}

async function write(projectRoot: string, settings: TranscriptionSettings): Promise<TranscriptionSettings> {
  await fs.mkdir(path.dirname(transcriptionSettingsPath(projectRoot)), { recursive: true });
  await atomicWrite(transcriptionSettingsPath(projectRoot), `${JSON.stringify(settings, null, 2)}\n`);
  return settings;
}

export async function setDefaultTranscriptionProvider(projectRoot: string, provider: unknown): Promise<TranscriptionSettings> {
  if (!isTranscriptionProvider(provider)) throw new Error("invalid_transcription_provider");
  return write(projectRoot, { ...await readTranscriptionSettings(projectRoot), defaultProvider: provider });
}

/** The active provider of a source: its recorded choice, else the project default. */
export async function activeTranscriptionProvider(projectRoot: string, sourcePath: string): Promise<TranscriptionProviderId> {
  const settings = await readTranscriptionSettings(projectRoot);
  return settings.activeBySource[sourcePath] ?? settings.defaultProvider;
}

export async function setActiveTranscriptionProvider(projectRoot: string, sourcePath: string, provider: TranscriptionProviderId): Promise<TranscriptionSettings> {
  const settings = await readTranscriptionSettings(projectRoot);
  return write(projectRoot, { ...settings, activeBySource: { ...settings.activeBySource, [sourcePath]: provider } });
}
