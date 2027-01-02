import * as fs from "node:fs/promises";
import * as path from "node:path";
// Read-only and dependency-free beyond Node. The copied MCP runtime has no transcription engine.
export const transcriptionProviders = ["openai", "azure"] as const;
export type TranscriptionProviderId = typeof transcriptionProviders[number];

export function isTranscriptionProvider(value: unknown): value is TranscriptionProviderId {
  return typeof value === "string" && (transcriptionProviders as readonly string[]).includes(value);
}

/** First option offered when no project preference is stored. */
export const initialTranscriptionProvider: TranscriptionProviderId = "openai";

export interface TranscriptionSettings {
  schemaVersion: 1;
  /** First option in the choice for a new request. Never authorizes sending audio. */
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

/** Local choice only. Offering providers never queries the account, registers media or starts work. */
export async function transcriptionProviderChoice(projectRoot: string) {
  const { defaultProvider } = await readTranscriptionSettings(projectRoot);
  return { status: "provider_required", defaultProvider, providers: [defaultProvider, defaultProvider === "azure" ? "openai" : "azure"] };
}
