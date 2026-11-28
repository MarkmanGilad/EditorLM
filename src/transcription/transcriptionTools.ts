import * as fs from "node:fs/promises";
import * as path from "node:path";
import { AudioExtractor, ffmpegRunner } from "./audioExtraction.js";
import type { TranscriptionGateway } from "./provider.js";
import { isTranscriptionProvider, type TranscriptionProviderId } from "./transcriptModel.js";
import { activeTranscriptionProvider, readTranscriptionSettings, setActiveTranscriptionProvider, setDefaultTranscriptionProvider } from "./transcriptionSettings.js";
import { MediaNotTranscribable, TranscriptionDeferred, TranscriptionWorker, type TranscriptionJob, type TranscriptionOutcome } from "./transcriptionWork.js";
import type { TranscriptLocale } from "./visibleTranscript.js";

/**
 * Proposed rates only (tokens per audio minute). They mirror the gateway's proposal and are used
 * for the estimate shown before a comparison; the gateway's approved rate is authoritative.
 * Azure has no approved price, so an Azure transcription is refused until one is set.
 */
export const proposedTokensPerMinute: Record<TranscriptionProviderId, number | null> = { openai: 170, azure: null };
export const providerNames: Record<TranscriptionProviderId, string> = { openai: "OpenAI", azure: "Microsoft Azure" };

export class TranscriptionToolError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface TranscriptionSource {
  projectRoot: string;
  sourcePath: string;
  sourceId: string;
  mediaSha256: string;
  locale: TranscriptLocale;
}

let gateway: TranscriptionGateway | undefined;
let extractorOverride: AudioExtractor | undefined;
/** Set by the extension host; undefined means transcription is not available in this session. */
export function configureTranscription(value: TranscriptionGateway | undefined, extractor?: AudioExtractor): void {
  gateway = value;
  extractorOverride = extractor;
}

/** The bundled LGPL ffmpeg beside the private runtime. It is installed with the managed tools. */
export function managedFfmpegPath(): string {
  const executable = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  if (process.platform === "win32") {
    if (!process.env.LOCALAPPDATA) throw new TranscriptionToolError("transcription_tool_missing", "EditorLM private runtime location is unavailable.");
    return path.join(process.env.LOCALAPPDATA, "EditorLM", "runtime", "ffmpeg", executable);
  }
  if (process.platform === "darwin") return path.join(process.env.HOME ?? "", "Library", "Application Support", "EditorLM", "runtime", "ffmpeg", executable);
  return path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME ?? "", ".local", "share"), "EditorLM", "runtime", "ffmpeg", executable);
}

async function extractor(): Promise<AudioExtractor> {
  if (extractorOverride) return extractorOverride;
  const executable = managedFfmpegPath();
  await fs.access(executable).catch(() => {
    throw new TranscriptionToolError("transcription_tool_missing", "The EditorLM audio tool is not installed. Refresh the project assets.");
  });
  return new AudioExtractor(ffmpegRunner(executable));
}

async function worker(): Promise<TranscriptionWorker> {
  if (!gateway) throw new TranscriptionToolError("transcription_unavailable", "Transcription is not available in this session. Sign in to EditorLM and retry.");
  return new TranscriptionWorker(gateway, await extractor());
}

function provider(value: unknown): TranscriptionProviderId {
  if (!isTranscriptionProvider(value)) throw new TranscriptionToolError("invalid_transcription_provider", "Use openai or azure.");
  return value;
}

function job(source: TranscriptionSource, selected: TranscriptionProviderId, purpose: TranscriptionJob["purpose"], language?: string): TranscriptionJob {
  return { ...source, provider: selected, purpose, ...(language ? { language } : {}) };
}

/** A token estimate from the proposed rate, rounded up for the whole recording as the gateway does. */
export function estimatedTokens(selected: TranscriptionProviderId, durationMs: number): number | null {
  const rate = proposedTokensPerMinute[selected];
  return rate === null ? null : Math.ceil(durationMs * rate / 60_000);
}

function summary(outcome: TranscriptionOutcome) {
  const counts: Record<string, number> = {};
  for (const piece of outcome.transcript.pieces) counts[piece.status] = (counts[piece.status] ?? 0) + 1;
  return {
    provider: outcome.transcript.provider,
    providerName: providerNames[outcome.transcript.provider],
    visibleTranscript: outcome.visiblePath,
    complete: outcome.complete,
    durationMs: outcome.transcript.durationMs,
    audioTrackOnly: outcome.transcript.audioTrackOnly,
    pieces: counts,
    rejectedEdits: outcome.rejectedEdits,
    correctionsForReview: outcome.correctionsForReview,
    ...(outcome.settlementPending ? { settlementPending: true } : {}),
    ...(outcome.previousVersionCopy ? { previousVersionCopy: outcome.previousVersionCopy,
      previousVersionNote: "The transcript of the earlier recording held edits; it was kept aside unchanged and is not evidence." } : {}),
  };
}

async function run(selectedJob: TranscriptionJob) {
  const work = await worker();
  try { return { status: "transcribed", ...summary(await work.advance(selectedJob)) }; }
  catch (error) {
    if (error instanceof TranscriptionDeferred) return { status: "pending", retryAt: new Date(error.retryAt).toISOString() };
    if (error instanceof MediaNotTranscribable) throw new TranscriptionToolError(`media_${error.reason}`,
      error.reason === "no_audio_track" ? "This file has no audio track to transcribe." : "EditorLM could not read this recording.");
    throw error;
  }
}

export async function setDefaultProvider(projectRoot: string, value: unknown) {
  const settings = await setDefaultTranscriptionProvider(projectRoot, provider(value));
  return { defaultProvider: settings.defaultProvider, providerName: providerNames[settings.defaultProvider], note: "Applies to new recordings; existing transcripts are not redone." };
}

export async function transcriptionStatus(projectRoot: string) {
  const settings = await readTranscriptionSettings(projectRoot);
  return { defaultProvider: settings.defaultProvider, providers: Object.entries(providerNames).map(([id, name]) => ({
    id, name, priced: proposedTokensPerMinute[id as TranscriptionProviderId] !== null })) };
}

/**
 * Transcribes with the active provider, or (purpose comparison) with another provider into a separate,
 * unsearched file. A comparison is sent only after the estimate was shown and confirmed.
 */
export async function transcribeSource(source: TranscriptionSource, options: { provider?: unknown; purpose?: unknown; confirmCost?: unknown; language?: string }) {
  const purpose = options.purpose === undefined ? "active" : options.purpose;
  if (purpose !== "active" && purpose !== "comparison") throw new TranscriptionToolError("invalid_transcription_purpose", "Use active or comparison.");
  const active = await activeTranscriptionProvider(source.projectRoot, source.sourcePath);
  const selected = options.provider === undefined ? active : provider(options.provider);
  if (purpose === "active" && selected !== active) {
    throw new TranscriptionToolError("transcription_provider_not_active", "Transcribe with another provider as a comparison, then select it as active if the user prefers it.");
  }
  if (purpose === "comparison" && selected === active) {
    throw new TranscriptionToolError("transcription_comparison_same_provider", "A comparison needs a provider other than the active one.");
  }
  if (purpose === "comparison" && options.confirmCost !== true) {
    const probe = await (await extractor()).probe(path.resolve(source.projectRoot, ...source.sourcePath.split("/"))).catch(() => {
      throw new TranscriptionToolError("media_unreadable_media", "EditorLM could not read this recording.");
    });
    if (!probe.hasAudio) throw new TranscriptionToolError("media_no_audio_track", "This file has no audio track to transcribe.");
    return { status: "confirmation_required", provider: selected, providerName: providerNames[selected], durationMs: probe.durationMs,
      estimatedTokens: estimatedTokens(selected, probe.durationMs),
      note: estimatedTokens(selected, probe.durationMs) === null ? "No price is set for this provider yet; it cannot be used." : "Show this estimate to the user and repeat with confirm_cost true after approval." };
  }
  if (estimatedTokens(selected, 0) === null) {
    throw new TranscriptionToolError("transcription_provider_unpriced", `No price is set for ${providerNames[selected]} transcription yet.`);
  }
  if (purpose === "active") await setActiveTranscriptionProvider(source.projectRoot, source.sourcePath, selected);
  return run(job(source, selected, purpose, options.language));
}

/** Makes a finished comparison transcript the searched and cited one. Nothing is sent again. */
export async function selectActiveTranscript(source: TranscriptionSource, value: unknown) {
  const selected = provider(value);
  const previous = await activeTranscriptionProvider(source.projectRoot, source.sourcePath);
  if (selected === previous) return { status: "unchanged", provider: selected, providerName: providerNames[selected] };
  const work = await worker();
  let outcome;
  try { outcome = await work.promote(job(source, previous, "active"), job(source, selected, "active")); }
  catch (error) {
    if (error instanceof Error && error.message === "transcription_not_available") throw new TranscriptionToolError("transcription_not_available", "Create a comparison transcript with this provider first.");
    if (error instanceof Error && error.message === "transcription_visible_edits_unresolved") throw new TranscriptionToolError("transcription_visible_edits_unresolved", "The visible transcript has edits EditorLM cannot attribute. Resolve them before switching.");
    throw error;
  }
  await setActiveTranscriptionProvider(source.projectRoot, source.sourcePath, selected);
  return { status: "selected", ...summary(outcome) };
}

const offline: TranscriptionGateway = {
  submit: async () => { throw new TranscriptionToolError("transcription_unavailable", "Not connected."); },
  poll: async () => { throw new TranscriptionToolError("transcription_unavailable", "Not connected."); },
  acknowledge: async () => { throw new TranscriptionToolError("transcription_unavailable", "Not connected."); },
};

/** The saved active transcript with the user's current corrections. Sends nothing. */
export async function activeTranscriptOutcome(source: TranscriptionSource): Promise<TranscriptionOutcome | undefined> {
  const selected = await activeTranscriptionProvider(source.projectRoot, source.sourcePath);
  return new TranscriptionWorker(offline, new AudioExtractor(async () => { throw new Error("transcription_tool_missing"); }))
    .publishSaved(job(source, selected, "active"));
}
