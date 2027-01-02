import * as fs from "node:fs/promises";
import * as path from "node:path";
import { AudioExtractor, ffmpegRunner } from "./audioExtraction.js";
import { readSourceRegistry, safeProjectFile, fileSha256 } from "../sources/sourceRegistry.js";
import { cancelPendingTranscriptions as cancelRequests, runTranscriptionRequest, pinTranscriptionAccess, withRecordingLock, type RequestControl, type RequestDecisions, type TranscriptionHooks } from "./transcriptionRequests.js";
export type { TranscriptionHooks } from "./transcriptionRequests.js";
import { TranscriptionGatewayError, type TranscriptionGateway, type TranscriptionUploadGuard } from "./provider.js";
import { isTranscriptionProvider, type Transcript, type TranscriptionProviderId } from "./transcriptModel.js";
import { activeTranscriptionProvider, transcriptionProviderChoice, readTranscriptionSettings, setActiveTranscriptionProvider, setDefaultTranscriptionProvider } from "./transcriptionSettings.js";
import { hasRemotePiece, MediaNotTranscribable, TranscriptionDeferred, TranscriptionWorker, recordingId, transcriptionDirectory, type TranscriptionJob, type TranscriptionOutcome } from "./transcriptionWork.js";
import type { TranscriptLocale } from "./visibleTranscript.js";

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

/** Capture the account before any asynchronous source registration or project validation. */
export function transcriptionAuthorization(control: RequestControl) {
  return pinTranscriptionAccess(hooks, control);
}

export async function isCurrentTranscriptionSource(request: Pick<TranscriptionSource, "projectRoot" | "sourcePath" | "sourceId" | "mediaSha256">): Promise<boolean> {
  try {
    const { projectRoot, sourcePath } = request;
    const current = (await readSourceRegistry(projectRoot)).sources[sourcePath];
    return current?.sourceId === request.sourceId && current.sourceSha256 === request.mediaSha256
      && await fileSha256(await safeProjectFile(projectRoot, sourcePath)) === request.mediaSha256;
  } catch { return false; }
}

let hooks: TranscriptionHooks = {};
let gateway: TranscriptionGateway | undefined;
let extractorOverride: AudioExtractor | undefined;
/** Set by the extension host; undefined means transcription is not available in this session. */
export function configureTranscription(value: TranscriptionGateway | undefined, extractor?: AudioExtractor, session: TranscriptionHooks = {}): void {
  cancelPendingTranscriptions();
  hooks = session;
  gateway = value;
  extractorOverride = extractor;
}

/** The bundled LGPL ffmpeg beside the private runtime. It is installed with the managed tools. */
export function managedFfmpegPath(): string {
  const executable = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  if (process.env.EDITORLM_DESKTOP_RUNTIME && process.env.EDITORLM_DESKTOP_SESSION_FILE) {
    return path.join(process.env.EDITORLM_DESKTOP_RUNTIME, "ffmpeg", executable);
  }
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

export function estimatedCredits(rate: string, durationMs: number): string {
  if (!/^[1-9][0-9]{0,17}$/.test(rate) || !Number.isSafeInteger(durationMs) || durationMs < 0) {
    throw new TranscriptionToolError("transcription_quote_invalid", "Invalid duration or transcription rate.");
  }
  const units = (BigInt(rate) * BigInt(durationMs) + 59999n) / 60000n;
  const fraction = (units % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (units / 1000000n).toString() + (fraction ? "." + fraction : "");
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

export async function setDefaultProvider(projectRoot: string, value: unknown, stillCurrent?: () => Promise<boolean>) {
  const settings = await setDefaultTranscriptionProvider(projectRoot, provider(value), undefined, stillCurrent).catch(error => {
    if (error instanceof Error && ["transcription_preference_changed", "stale_write"].includes(error.message))
      throw new TranscriptionToolError("transcription_preference_changed", "The project or authorization changed. Request the current order again.");
    throw error;
  });
  return { defaultProvider: settings.defaultProvider, providerName: providerNames[settings.defaultProvider], note: "Suggested first for new requests. The user chooses each time. Existing transcripts stay unchanged." };
}

export async function transcriptionStatus(projectRoot: string) {
  const settings = await readTranscriptionSettings(projectRoot);
  const rates = await gateway?.creditRates?.();
  return { defaultProvider: settings.defaultProvider, providers: Object.entries(providerNames).map(([id, name]) => ({
    id, name, microcreditsPerMinute: rates?.[id as TranscriptionProviderId] ?? null, priced: rates?.[id as TranscriptionProviderId] != null })) };
}

/** A saved selection alone is not a transcript. Older clients saved it before admission. */
async function recordedProvider(source: TranscriptionSource): Promise<TranscriptionProviderId | undefined> {
  const { projectRoot, sourcePath } = source;
  const record = (await readSourceRegistry(projectRoot)).sources[sourcePath];
  const published = record?.lastProcessed;
  if (published?.sourceSha256 === source.mediaSha256 && published.transcription) return published.transcription.provider;
  const pinned = (await readTranscriptionSettings(projectRoot)).activeBySource[sourcePath];
  if (pinned && await hasSavedRecording(source, pinned)) return pinned;
  // Cancellation may have interrupted an admitted upload before the first result was pinned.
  for (const candidate of ["openai", "azure"] as const) {
    if (candidate !== pinned && await hasSavedRecording(source, candidate)) return candidate;
  }
  return undefined;
}

async function hasSavedRecording(source: TranscriptionSource, provider: TranscriptionProviderId): Promise<boolean> {
  const directory = transcriptionDirectory(source.projectRoot, recordingId({ ...source, provider }));
  const saved = await fs.readFile(path.join(directory, "transcript.json"), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!saved) return false;
  const transcript = JSON.parse(saved) as Transcript;
  if (transcript.sourceId !== source.sourceId || transcript.mediaSha256 !== source.mediaSha256 || transcript.provider !== provider)
    throw new TranscriptionToolError("transcription_request_invalid", "The saved recording does not match this source.");
  return transcript.pieces.some(p => p.status !== "pending" && p.status !== "failed")
    || await hasRemotePiece(directory);
}

const estimates = new Map<string, { key: string; expires: number }>();

export function cancelPendingTranscriptions(): void {
  estimates.clear();
  cancelRequests();
}

async function comparisonQuote(request: TranscriptionJob, gateway: TranscriptionGateway, confirmed: boolean, signal: AbortSignal, decisions: RequestDecisions) {
  const rate = (await gateway.creditRates?.(signal))?.[request.provider];
  signal.throwIfAborted();
  if (!rate && confirmed) throw new TranscriptionToolError("transcription_provider_unpriced", "No price is set for this provider yet.");
  const slot = path.resolve(request.projectRoot, request.sourcePath);
  const key = JSON.stringify([recordingId(request), request.language, rate, hooks.accountRevision?.()]);
  const prior = estimates.get(slot);
  if (confirmed && decisions.approvedQuote === key) return;
  if (confirmed && prior?.key === key && prior.expires > Date.now()) {
    estimates.delete(slot);
    decisions.approvedQuote = key;
    return;
  }
  const probe = await (await extractor()).probe(slot, signal).catch(() => {
    throw new TranscriptionToolError("media_unreadable_media", "EditorLM could not read this recording.");
  });
  signal.throwIfAborted();
  if (!probe.hasAudio) throw new TranscriptionToolError("media_no_audio_track", "This file has no audio track to transcribe.");
  const estimated = rate ? estimatedCredits(rate, probe.durationMs) : null;
  if (rate) estimates.set(slot, { key, expires: Date.now() + 10 * 60_000 });
  return { status: "confirmation_required", provider: request.provider, providerName: providerNames[request.provider],
    durationMs: probe.durationMs, estimatedTokens: null, estimatedCredits: estimated,
    note: !rate ? "No price is set for this provider yet; it cannot be used." : "Show this estimate to the user and repeat with confirm_cost true only after approval." };
}

type TranscriptionReply = Record<string, unknown>;
type TranscriptionOptions = RequestControl & { provider?: unknown; purpose?: unknown; confirmCost?: unknown; language?: string };

/** One workspace, immutable recording and provider. No switch or comparison is implicit. */
export async function transcribeSource(source: TranscriptionSource, options: TranscriptionOptions,
  publish?: (result: TranscriptionReply) => Promise<TranscriptionReply>): Promise<TranscriptionReply> {
  const purpose = options.purpose === undefined ? "active" : options.purpose;
  if (purpose !== "active" && purpose !== "comparison") throw new TranscriptionToolError("invalid_transcription_purpose", "Use active or comparison.");
  if (options.confirmCost !== undefined && (typeof options.confirmCost !== "boolean" || purpose !== "comparison"))
    throw new TranscriptionToolError("invalid_transcription_confirmation", "Only a comparison takes an explicit cost confirmation.");
  if (options.provider === undefined) return transcriptionProviderChoice(source.projectRoot);
  const selected = provider(options.provider);
  const request = job(source, selected, purpose, options.language);
  const session = gateway;
  if (!session) throw new TranscriptionToolError("transcription_unavailable", "Sign in to EditorLM and retry.");
  const permissions = hooks;
  const confirmed = options.confirmCost === true;
  const changed = { status: "failed", code: "transcription_source_changed", complete: false };
  const reply = await runTranscriptionRequest(request, confirmed, options, permissions, async (signal, check, decisions) => {
    const cancelled = { status: "cancelled", complete: false };
    const current = async () => {
      await check();
      if (!await isCurrentTranscriptionSource(source)) return false;
      await check();
      return true;
    };
    const pinned = await recordedProvider(source);
    if (purpose === "active" && pinned && selected !== pinned) {
      return { status: "comparison_required", activeProvider: pinned, provider: selected, providerName: providerNames[selected],
        note: "Keep the active transcript. If the user wants this alternative, request a comparison estimate first." };
    }
    if (purpose === "comparison" && (!pinned || selected === pinned))
      throw new TranscriptionToolError("transcription_comparison_same_provider", "A comparison needs an existing active transcript from another provider.");
    const original = await safeProjectFile(source.projectRoot, source.sourcePath);
    const before = await fs.stat(original);
    if (!await current()) return cancelled;
    if (purpose === "comparison") {
      const quote = await comparisonQuote(request, session, confirmed, signal, decisions);
      if (quote) return quote;
    }
    const beforeUpload = async () => {
      const now = await fs.stat(original);
      if (before.size !== now.size || before.mtimeMs !== now.mtimeMs || before.ctimeMs !== now.ctimeMs || before.ino !== now.ino)
        throw new TranscriptionToolError("transcription_source_changed", "Check the recording before retrying.");
      await check();
    };
    const guarded: TranscriptionGateway = {
      poll: async id => { await check(); return session.poll(id, signal); },
      acknowledge: async (id, digest) => { await check(); return session.acknowledge(id, digest, signal); },
      submit: async (piece, _signal, markRemote) => {
        const admitted: TranscriptionUploadGuard = async stage => {
          await beforeUpload();
          if (stage === "check") return;
          await markRemote?.(stage);
          await beforeUpload();
        };
        await beforeUpload();
        try { return await session.submit(piece, signal, admitted); }
        catch (error) {
          if (!(error instanceof TranscriptionGatewayError) || error.code !== "transcription_consent_required"
              || decisions.askedForConsent || !permissions.requestConsent) throw error;
          decisions.askedForConsent = true;
          await check();
          const { projectRoot, sourcePath, sourceId, mediaSha256 } = source;
          const consentSignal = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]);
          const authorized = async () => {
            try { await check(); return !consentSignal.aborted; } catch { return false; }
          };
          const granted = await permissions.requestConsent({ projectRoot, sourcePath, sourceId, mediaSha256,
            provider: selected, signal: consentSignal, authorized }).catch(() => false);
          await check();
          if (granted !== true || consentSignal.aborted) throw error;
          if (!await current()) throw new TranscriptionToolError("transcription_source_changed", "Check the recording before retrying.");
          // The UI cannot admit audio. Repeat the normal server admission with this exact job and provider.
          return session.submit(piece, signal, admitted);
        }
      },
    };
    try {
      const beforePublish = async () => {
        if (!await current()) throw new TranscriptionToolError("transcript_stale", "Check the recording before retrying.");
      };
      const onFirstSaved = purpose === "active" && !pinned ? async () => {
        if (!await current()) return;
        await setActiveTranscriptionProvider(source.projectRoot, source.sourcePath, selected);
      } : undefined;
      const outcome = await new TranscriptionWorker(guarded, await extractor())
        .advance(request, signal, onFirstSaved, beforePublish, decisions.rejectedAudio);
      await check();
      const firstFailure = outcome.transcript.pieces.find(p => p.status === "failed");
      const hasText = outcome.transcript.segments.length > 0;
      const status = !hasText ? (firstFailure ? "failed" : "no_speech") : outcome.complete ? "transcribed" : "partial";
      const result = { status, ...summary(outcome), ...(firstFailure ? { code: firstFailure.failureReason } : {}) };
      if (purpose === "comparison" || !hasText) return await current() ? result : changed;
      const other = selected === "openai" ? "azure" : "openai";
      // Only suggest a genuinely new alternative. An unreadable history is not evidence of absence.
      const alreadyTried = await hasSavedRecording(source, other).catch(() => true);
      await check();
      await setActiveTranscriptionProvider(source.projectRoot, source.sourcePath, selected);
      await check();
      const publication = await publish?.(result);
      return await current() ? { ...result, ...(!alreadyTried ? { alternativeProvider: other } : {}), ...publication } : changed;
    } catch (error) {
      await check();
      if (error instanceof Error && "code" in error && error.code === "transcript_stale") return changed;
      if (error instanceof TranscriptionDeferred) {
        if (!await current()) return changed;
        if (purpose === "active" && await hasSavedRecording(source, selected))
          await setActiveTranscriptionProvider(source.projectRoot, source.sourcePath, selected);
        return { status: "pending", retryAt: new Date(error.retryAt).toISOString() };
      }
      if (error instanceof TranscriptionGatewayError && error.code === "transcription_consent_required") {
        return { status: "consent_required", code: error.code, provider: selected, providerName: providerNames[selected],
          source: source.sourcePath, complete: false, note: "Only the user can allow this provider in the EditorLM account. Do not retry or switch automatically." };
      }
      if (error instanceof TranscriptionToolError && error.code === "transcription_source_changed") return cancelled;
      if (error instanceof MediaNotTranscribable) throw new TranscriptionToolError("media_" + error.reason,
        error.reason === "no_audio_track" ? "This file has no audio track to transcribe." : "EditorLM could not read this recording.");
      throw error;
    }
  });
  // A completed reply may have been waiting for its consumer after an earlier pending response.
  if (options.resumeId && ["transcribed", "partial", "no_speech", "confirmation_required"].includes(String(reply.status))
      && !await isCurrentTranscriptionSource(source)) return changed;
  return reply;
}

/** Makes a finished comparison transcript the searched and cited one. Nothing is sent again. */
export async function selectActiveTranscript(source: TranscriptionSource, value: unknown) {
  return withRecordingLock(source, () => promoteTranscript(source, provider(value)));
}

async function promoteTranscript(source: TranscriptionSource, selected: TranscriptionProviderId) {
  const previous = await recordedProvider(source);
  if (!previous) throw new TranscriptionToolError("transcription_not_available", "Create a comparison transcript with this provider first.");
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
