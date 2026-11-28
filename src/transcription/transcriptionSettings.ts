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
}

export function transcriptionSettingsPath(projectRoot: string): string {
  return path.join(projectRoot, ".editorlm", "state", "transcription.json");
}

export async function readTranscriptionSettings(projectRoot: string): Promise<TranscriptionSettings> {
  let raw: string;
  try { raw = await fs.readFile(transcriptionSettingsPath(projectRoot), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, defaultProvider: initialTranscriptionProvider };
    throw error;
  }
  const value = JSON.parse(raw) as Partial<TranscriptionSettings>;
  if (value?.schemaVersion !== 1 || !isTranscriptionProvider(value.defaultProvider)) throw new Error("transcription_settings_invalid");
  return { schemaVersion: 1, defaultProvider: value.defaultProvider };
}

export async function setDefaultTranscriptionProvider(projectRoot: string, provider: unknown): Promise<TranscriptionSettings> {
  if (!isTranscriptionProvider(provider)) throw new Error("invalid_transcription_provider");
  const settings: TranscriptionSettings = { schemaVersion: 1, defaultProvider: provider };
  await fs.mkdir(path.dirname(transcriptionSettingsPath(projectRoot)), { recursive: true });
  await atomicWrite(transcriptionSettingsPath(projectRoot), `${JSON.stringify(settings, null, 2)}\n`);
  return settings;
}
