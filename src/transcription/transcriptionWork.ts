import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { AudioExtractor, extractedMediaType, silenceThresholdDb } from "./audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway } from "./provider.js";
import { planSegments, providerSegmentation } from "./segmentation.js";
import {
  canonicalTranscript, piecesToSend, plannedTranscript, rebaseCorrections, withPieceResult,
  type CanonicalTranscript, type CorrectionForReview, type ProviderResult, type TextCorrections, type Transcript, type TranscriptionProviderId,
} from "./transcriptModel.js";
import {
  comparisonTranscriptPath, markerMatches, readRecordingMarker, readVisibleTranscriptEdits, renderVisibleTranscript, visibleTranscriptPath,
  type RecordingMarker, type RejectedEdit, type TranscriptLocale,
} from "./visibleTranscript.js";

export class TranscriptionDeferred extends Error {
  readonly code = "transcription_pending";
  constructor(readonly retryAt: number) { super("Transcription is waiting; the saved work will resume."); }
}

export class MediaNotTranscribable extends Error {
  constructor(readonly reason: "no_audio_track" | "unreadable_media") { super(reason); }
}

export interface TranscriptionJob {
  projectRoot: string;
  /** Path under sources/, using forward slashes. */
  sourcePath: string;
  sourceId: string;
  mediaSha256: string;
  provider: TranscriptionProviderId;
  /** The active transcript is searched and cited; a comparison transcript is only shown. */
  purpose: "active" | "comparison";
  language?: string;
  locale: TranscriptLocale;
}

export interface TranscriptionOutcome {
  transcript: Transcript;
  corrections: TextCorrections;
  canonical: CanonicalTranscript;
  visiblePath: string;
  /** Edits in the visible file that could not be attributed; the file is then left untouched. */
  rejectedEdits: RejectedEdit[];
  /** Earlier corrections that could not be carried onto this transcript. */
  correctionsForReview: CorrectionForReview[];
  complete: boolean;
  /** Saved results the gateway has not yet confirmed; they are settled again on the next run. */
  settlementPending: boolean;
  /** A visible file from another recording version that held edits EditorLM kept aside, not applied. */
  previousVersionCopy?: string;
}

type PieceJournal = {
  jobId: string; phase: "submitting" | "saved" | "acknowledged" | "acknowledge_refused"; resultSha256?: string; failures: number; retryAt: number;
  /** False only while this job has never reached the audio transport or been found by a poll. */
  remotePossible?: boolean;
  /** Retries of the settlement only; the result itself is already saved. */
  settleFailures?: number; settleRetryAt?: number; settleFailure?: string;
};
type RemoteEvidence = (stage?: "check" | "dispatch" | "existing") => Promise<void>;
type SavedResult = { result: ProviderResult; resultSha256: string; maxVolumeDb?: number | null };

const sha = (value: string | Buffer | Uint8Array) => createHash("sha256").update(value).digest("hex");

/** A UUID-shaped identifier derived from stable inputs, so a crash before journaling reuses the same job. */
export function derivedId(...parts: string[]): string {
  const hex = sha(parts.join("\0"));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${"89ab"[parseInt(hex[16]!, 16) % 4]}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * One recording per source, media version and provider. Purpose only decides where it is shown,
 * so promoting a comparison to the active transcript never sends or charges the audio again.
 */
export function recordingId(job: Pick<TranscriptionJob, "sourceId" | "mediaSha256" | "provider">): string {
  return derivedId("editorlm-recording-v1", job.sourceId, job.mediaSha256, job.provider);
}

export function transcriptionDirectory(projectRoot: string, recording: string): string {
  if (!/^[a-f0-9-]{36}$/.test(recording)) throw new Error("transcription_request_invalid");
  return path.join(projectRoot, ".editorlm", "transcription-jobs", recording);
}

async function atomicWrite(target: string, content: string | Buffer, beforeReplace?: () => Promise<void>): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  const file = await fs.open(temporary, "wx", 0o600);
  try { await file.writeFile(content); await file.sync(); }
  finally { await file.close(); }
  try {
    await beforeReplace?.();
    await fs.rename(temporary, target);
    if (process.platform !== "win32") {
      const directory = await fs.open(path.dirname(target), "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(file, "utf8")) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

/** A retry timestamp alone does not establish that any audio left this project. */
export async function hasRemotePiece(directory: string): Promise<boolean> {
  for (const name of await fs.readdir(directory)) {
    if (!/^piece-\d{5}\.json$/.test(name)) continue;
    const journal = await readJson<PieceJournal>(path.join(directory, name));
    // A lost transport response or an older journal without this evidence remains protected.
    if (journal && (journal.phase !== "submitting" || journal.remotePossible !== false)) return true;
  }
  return false;
}

function inside(root: string, relative: string): string {
  const target = path.resolve(root, ...relative.split("/"));
  if (path.relative(path.resolve(root), target).startsWith("..")) throw new Error("transcription_path_invalid");
  return target;
}

function visibleStateFile(directory: string, visiblePath: string): string {
  return path.join(directory, `visible-${sha(visiblePath).slice(0, 16)}.json`);
}

export class TranscriptionWorker {
  constructor(private readonly gateway: TranscriptionGateway, private readonly extractor: AudioExtractor, private readonly now = () => Date.now()) {}

  /**
   * One bounded advance per wake: plan the recording, send every missing piece, save each
   * result durably before acknowledging it, then publish the transcript. Re-entrant after any crash.
   */
  async advance(job: TranscriptionJob, signal?: AbortSignal, onFirstSaved?: () => Promise<void>,
    beforePublish?: () => Promise<void>, rejectedAudio?: Set<number>): Promise<TranscriptionOutcome> {
    const recording = recordingId(job);
    const directory = transcriptionDirectory(job.projectRoot, recording);
    const media = inside(job.projectRoot, job.sourcePath);
    const transcriptFile = path.join(directory, "transcript.json");
    let transcript = await readJson<Transcript>(transcriptFile);
    if (!transcript) {
      const probe = await this.extractor.probe(media, signal).catch(() => { throw new MediaNotTranscribable("unreadable_media"); });
      if (!probe.hasAudio) throw new MediaNotTranscribable("no_audio_track");
      if (probe.durationMs <= 0) throw new MediaNotTranscribable("unreadable_media");
      const silences = await this.extractor.silences(media, signal).catch(() => { throw new MediaNotTranscribable("unreadable_media"); });
      transcript = plannedTranscript({ provider: job.provider, sourcePath: job.sourcePath, sourceId: job.sourceId, mediaSha256: job.mediaSha256,
        durationMs: probe.durationMs, audioTrackOnly: probe.hasVideo }, planSegments(probe.durationMs, silences, providerSegmentation[job.provider]));
      await atomicWrite(transcriptFile, JSON.stringify(transcript));
    }
    if (transcript.mediaSha256 !== job.mediaSha256 || transcript.provider !== job.provider || transcript.sourceId !== job.sourceId) {
      throw new Error("transcription_request_invalid");
    }
    let deferred: TranscriptionDeferred | undefined;
    for (const piece of piecesToSend(transcript)) {
      signal?.throwIfAborted();
      // A pre-registration refusal leaves no remote job to poll. Do not send it again
      // just because another piece is still running in this same request.
      if (rejectedAudio?.has(piece.index)) continue;
      const journalFile = path.join(directory, `piece-${String(piece.index).padStart(5, "0")}.json`);
      const resultFile = path.join(directory, `piece-${String(piece.index).padStart(5, "0")}.result.json`);
      const journal = await readJson<PieceJournal>(journalFile)
        ?? { jobId: derivedId("editorlm-piece-v1", recording, String(piece.index), String(piece.startMs), String(piece.endMs)), phase: "submitting" as const, remotePossible: false, failures: 0, retryAt: 0 };
      if (journal.retryAt > this.now()) { deferred ??= new TranscriptionDeferred(journal.retryAt); continue; }
      let unresolvedBefore = journal.remotePossible !== false;
      let dispatched = false;
      try {
        if (journal.phase === "submitting") {
          // Persist uncertainty immediately before transport. A cancelled or interrupted PUT
          // must be recovered by this same job id, even in a different extension host.
          const markRemote: RemoteEvidence = async stage => {
            if (stage === "check") return;
            if (stage === "existing") unresolvedBefore = true;
            else dispatched = true;
            if (journal.remotePossible !== false) return;
            journal.remotePossible = true;
            await atomicWrite(journalFile, JSON.stringify(journal));
          };
          const response = await this.recoverOrSubmit(job, recording, journal.jobId, media, piece, directory, markRemote, signal);
          journal.remotePossible = true;
          if (response.status !== "succeeded") {
            journal.retryAt = this.now() + 5_000;
            await atomicWrite(journalFile, JSON.stringify(journal));
            deferred ??= new TranscriptionDeferred(journal.retryAt);
            continue;
          }
          const empty = !response.result.phrases.some(phrase => phrase.text.trim());
          const level = empty ? await this.extractor.maxVolume(media, piece, signal) : undefined;
          const saved: SavedResult = { result: response.result, resultSha256: response.resultSha256, maxVolumeDb: level === undefined ? undefined : Number.isFinite(level) ? level : null };
          await atomicWrite(resultFile, JSON.stringify(saved));
          Object.assign(journal, { phase: "saved", resultSha256: response.resultSha256, failures: 0, retryAt: 0 });
          await atomicWrite(journalFile, JSON.stringify(journal));
        }
        const saved = await readJson<SavedResult>(resultFile);
        if (!saved || saved.resultSha256 !== journal.resultSha256) throw new Error("transcription_result_invalid");
        const maxVolumeDb = saved.maxVolumeDb === null ? -Infinity : saved.maxVolumeDb;
        transcript = withPieceResult(transcript, piece.index, { result: saved.result, level: { maxVolumeDb }, silenceThresholdDb });
        await atomicWrite(transcriptFile, JSON.stringify(transcript));
        // A later piece may hit revoked consent. Keep the first saved result tied to this provider.
        await onFirstSaved?.();
        onFirstSaved = undefined;
      } catch (error) {
        if (!(error instanceof TranscriptionGatewayError)) throw error;
        signal?.throwIfAborted();
        if (error.code === "transcription_consent_required") {
          // No admission. Do not start another piece or publish a failed placeholder as user text.
          await this.settle(directory, signal);
          throw error;
        }
        if (!error.retryable) {
          if (error.code === "transcription_audio_rejected") {
            // A failed GET settles this job. A rejected PUT may have failed validation
            // before looking up an earlier upload, so preserve any prior uncertainty.
            journal.remotePossible = dispatched && unresolvedBefore;
            await atomicWrite(journalFile, JSON.stringify(journal));
            rejectedAudio?.add(piece.index);
          }
          transcript = withPieceResult(transcript, piece.index, { failure: error.code });
          await atomicWrite(transcriptFile, JSON.stringify(transcript));
          continue;
        }
        journal.failures++;
        journal.retryAt = this.now() + Math.max(error.retryAfterMs, Math.min(300_000, 5_000 * 2 ** Math.min(journal.failures, 6)));
        await atomicWrite(journalFile, JSON.stringify(journal));
        if (journal.failures >= 8) {
          transcript = withPieceResult(transcript, piece.index, { failure: "transcription_retry_exhausted" });
          await atomicWrite(transcriptFile, JSON.stringify(transcript));
          continue;
        }
        deferred ??= new TranscriptionDeferred(journal.retryAt);
      }
    }
    // Results are durable in the workspace: only now is the gateway asked to settle and delete them.
    // This runs for every saved piece, including ones settled unsuccessfully on an earlier run.
    const settleRetryAt = await this.settle(directory, signal);
    if (deferred && transcript.pieces.every(piece => piece.status === "pending")) throw deferred;
    const outcome = { ...await this.publish(job, directory, transcript, beforePublish), settlementPending: settleRetryAt !== undefined };
    if (deferred && !outcome.complete) throw deferred;
    return outcome;
  }

  /**
   * Confirms every saved but unconfirmed result to the gateway, from the local journal. Returns the
   * earliest retry time while any remain, so the caller wakes again; a definite refusal is recorded
   * and not repeated, and never changes the saved transcript.
   */
  private async settle(directory: string, signal?: AbortSignal): Promise<number | undefined> {
    let retryAt: number | undefined;
    for (const name of (await fs.readdir(directory)).filter(entry => /^piece-\d{5}\.json$/.test(entry)).sort()) {
      signal?.throwIfAborted();
      const journalFile = path.join(directory, name);
      const journal = await readJson<PieceJournal>(journalFile);
      if (journal?.phase !== "saved" || !journal.resultSha256) continue;
      if ((journal.settleRetryAt ?? 0) > this.now()) { retryAt = Math.min(retryAt ?? Infinity, journal.settleRetryAt!); continue; }
      try {
        await this.gateway.acknowledge(journal.jobId, journal.resultSha256, signal);
        Object.assign(journal, { phase: "acknowledged", settleFailures: 0, settleRetryAt: 0 });
      } catch (error) {
        if (!(error instanceof TranscriptionGatewayError)) throw error;
        if (!error.retryable) Object.assign(journal, { phase: "acknowledge_refused", settleFailure: error.code });
        else {
          journal.settleFailures = (journal.settleFailures ?? 0) + 1;
          journal.settleRetryAt = this.now() + Math.max(error.retryAfterMs, Math.min(300_000, 5_000 * 2 ** Math.min(journal.settleFailures, 6)));
          retryAt = Math.min(retryAt ?? Infinity, journal.settleRetryAt);
        }
      }
      await atomicWrite(journalFile, JSON.stringify(journal));
    }
    return retryAt;
  }

  private async recoverOrSubmit(job: TranscriptionJob, recording: string, jobId: string, media: string,
    piece: { index: number; startMs: number; endMs: number }, directory: string, markRemote: RemoteEvidence, signal?: AbortSignal) {
    // A result retained after a lost answer is recovered without sending audio again.
    try {
      // A running job already owns the upload. Only an explicit recoverable absence permits another submit.
      return await this.gateway.poll(jobId, signal);
    } catch (error) {
      if (!(error instanceof TranscriptionGatewayError)) throw error;
      if (!["transcription_request_not_found", "transcription_result_expired", "transcription_submission_unknown"].includes(error.code)) throw error;
      if (error.code !== "transcription_request_not_found") await markRemote("existing");
    }
    const output = path.join(directory, `piece-${String(piece.index).padStart(5, "0")}.${randomUUID()}.flac`);
    try {
      await this.extractor.extractPiece(media, piece, output, signal).catch(() => { throw new MediaNotTranscribable("unreadable_media"); });
      const bytes = await fs.readFile(output);
      return await this.gateway.submit({ jobId, recordingId: recording, provider: job.provider, bytes, sha256: sha(bytes),
        mediaType: extractedMediaType, durationMs: piece.endMs - piece.startMs, ...(job.language ? { language: job.language } : {}) }, signal, markRemote);
    } finally { await fs.unlink(output).catch(() => {}); }
  }

  /**
   * Absorbs the user's edits from the visible file, then writes it again only when doing so
   * cannot lose an edit. Comparison transcripts are written but never read back as corrections.
   * Edits are read only from a file that names this exact recording version and provider.
   */
  private async publish(job: TranscriptionJob, directory: string, transcript: Transcript,
    beforePublish?: () => Promise<void>, replacing?: string): Promise<Omit<TranscriptionOutcome, "settlementPending">> {
    const visiblePath = job.purpose === "active" ? visibleTranscriptPath(job.sourcePath) : comparisonTranscriptPath(job.sourcePath, job.provider);
    const visibleFile = inside(job.projectRoot, visiblePath);
    const stateFile = visibleStateFile(directory, visiblePath);
    const correctionsFile = path.join(directory, "corrections.json");
    const state = await readJson<{ renderedSha256: string }>(stateFile);
    let corrections = await readJson<TextCorrections>(correctionsFile) ?? { mediaSha256: transcript.mediaSha256, provider: transcript.provider, bySegment: {} };
    let rejected: RejectedEdit[] = [];
    let previousVersionCopy: string | undefined;
    // Check the original identity after settlement, before touching any visible transcript.
    // Read the editor's latest version only after this potentially lengthy source check.
    await beforePublish?.();
    const readVisible = () => fs.readFile(visibleFile, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    const current = await readVisible();
    // A promotion may replace only the previous provider's already absorbed text.
    // The check before rename below also protects edits saved while writing the new file.
    if (replacing !== undefined && current !== replacing) throw new Error("transcription_visible_edits_unresolved");
    const userEdited = replacing === undefined && current !== undefined && (!state || sha(current) !== state.renderedSha256);
    if (job.purpose === "active" && current !== undefined && userEdited) {
      const marker = readRecordingMarker(current);
      if (markerMatches(marker, transcript)) {
        const edits = readVisibleTranscriptEdits(current, transcript, corrections, job.locale, state?.renderedSha256);
        rejected = edits.rejected;
        // Keep the last rendered corrections for language checks on retry. Edits stay in the visible file.
        if (!rejected.some(edit => edit.kind === "not_editable")) {
          corrections = edits.corrections;
          await atomicWrite(correctionsFile, JSON.stringify(corrections));
        }
      } else {
        // The file belongs to another recording version (or provider). Its lines are never read as
        // corrections of this one: they go back to their own version, or are kept aside unchanged.
        previousVersionCopy = await this.releaseForeignVisible(job, visiblePath, current, marker);
      }
    }
    const rendered = renderVisibleTranscript(transcript, corrections, job.locale, { comparison: job.purpose === "comparison" });
    // Active: edits were absorbed into corrections, so re-rendering keeps them. Comparison: never
    // overwrite a file the user changed, because its edits are not read back.
    if (!rejected.length && !(job.purpose === "comparison" && userEdited)) {
      if (current !== rendered) await atomicWrite(visibleFile, rendered, async () => {
        if (await readVisible() !== current) throw new Error("transcription_visible_edits_unresolved");
      });
      await atomicWrite(stateFile, JSON.stringify({ renderedSha256: sha(rendered) }));
    }
    const pending = transcript.pieces.some(piece => piece.status === "pending" || piece.status === "failed" || piece.status === "unclear_audio");
    return { transcript, corrections, canonical: canonicalTranscript(transcript, corrections), visiblePath, rejectedEdits: rejected,
      correctionsForReview: [], complete: !pending, ...(previousVersionCopy ? { previousVersionCopy } : {}) };
  }

  /**
   * A visible file made from another version. If it is unchanged since EditorLM wrote it, nothing is
   * lost by replacing it. If its own version's saved transcript accepts every edit, the edits are
   * recorded there. Otherwise the file is copied aside beside it, so no wording is lost or misattributed.
   */
  private async releaseForeignVisible(job: TranscriptionJob, visiblePath: string, content: string, marker: RecordingMarker | undefined): Promise<string | undefined> {
    if (marker && marker.sourceId === job.sourceId) {
      const ownDirectory = transcriptionDirectory(job.projectRoot, recordingId(marker));
      const ownState = await readJson<{ renderedSha256: string }>(visibleStateFile(ownDirectory, visiblePath));
      if (ownState?.renderedSha256 === sha(content)) return undefined;
      const ownTranscript = await readJson<Transcript>(path.join(ownDirectory, "transcript.json"));
      if (ownTranscript && markerMatches(marker, ownTranscript)) {
        const ownCorrectionsFile = path.join(ownDirectory, "corrections.json");
        const edits = readVisibleTranscriptEdits(content, ownTranscript, await readJson<TextCorrections>(ownCorrectionsFile),
          job.locale, ownState?.renderedSha256);
        if (!edits.rejected.length) {
          await atomicWrite(ownCorrectionsFile, JSON.stringify(edits.corrections));
          await atomicWrite(visibleStateFile(ownDirectory, visiblePath), JSON.stringify({ renderedSha256: sha(content) }));
          return undefined;
        }
      }
    }
    const label = marker ? marker.mediaSha256.slice(0, 8) : "unknown";
    const base = visiblePath.replace(/\.md$/, "");
    for (let attempt = 1; attempt < 1000; attempt++) {
      const candidate = `${base}.previous-${label}${attempt === 1 ? "" : `-${attempt}`}.md`;
      try { await fs.access(inside(job.projectRoot, candidate)); }
      catch {
        await atomicWrite(inside(job.projectRoot, candidate), content);
        return candidate;
      }
    }
    throw new Error("transcription_previous_copy_unavailable");
  }

  /** Publishes saved work without sending anything, for example to absorb the user's edits. */
  async publishSaved(job: TranscriptionJob): Promise<TranscriptionOutcome | undefined> {
    const directory = transcriptionDirectory(job.projectRoot, recordingId(job));
    const transcript = await readJson<Transcript>(path.join(directory, "transcript.json"));
    if (!transcript) return undefined;
    if (transcript.mediaSha256 !== job.mediaSha256 || transcript.provider !== job.provider || transcript.sourceId !== job.sourceId) throw new Error("transcription_request_invalid");
    return { ...await this.publish(job, directory, transcript), settlementPending: await this.unsettled(directory) };
  }

  private async unsettled(directory: string): Promise<boolean> {
    for (const name of (await fs.readdir(directory)).filter(entry => /^piece-\d{5}\.json$/.test(entry))) {
      if ((await readJson<PieceJournal>(path.join(directory, name)))?.phase === "saved") return true;
    }
    return false;
  }

  /**
   * Makes another provider's saved transcript the active one. The current visible file's edits are
   * absorbed first; corrections that cannot be carried exactly are returned for review, never guessed.
   */
  async promote(previous: TranscriptionJob | undefined, next: TranscriptionJob): Promise<TranscriptionOutcome & { review: CorrectionForReview[] }> {
    if (next.purpose !== "active") throw new Error("transcription_request_invalid");
    const nextDirectory = transcriptionDirectory(next.projectRoot, recordingId(next));
    const nextTranscript = await readJson<Transcript>(path.join(nextDirectory, "transcript.json"));
    if (!nextTranscript || nextTranscript.mediaSha256 !== next.mediaSha256 || nextTranscript.sourceId !== next.sourceId
      || nextTranscript.provider !== next.provider || piecesToSend(nextTranscript).length || !nextTranscript.segments.length)
      throw new Error("transcription_not_available");
    let review: CorrectionForReview[] = [];
    let replacing: string | undefined;
    if (previous && previous.provider !== next.provider) {
      const before = await this.publishSaved({ ...previous, purpose: "active" });
      if (before?.rejectedEdits.length) throw new Error("transcription_visible_edits_unresolved");
      if (before) {
        replacing = renderVisibleTranscript(before.transcript, before.corrections, previous.locale);
        // Each directory already owns the corrections for this exact media version and provider.
        // A change of provider yields review items only. Its empty rebase must not erase prior edits.
        review = rebaseCorrections(before.transcript, before.corrections, nextTranscript).review;
        await atomicWrite(path.join(nextDirectory, "corrections-review.json"), JSON.stringify(review));
      }
    }
    const outcome = await this.publish(next, nextDirectory, nextTranscript, undefined, replacing);
    return { ...outcome, settlementPending: await this.unsettled(nextDirectory), correctionsForReview: review, review };
  }

  /**
   * Makes another transcript the active one (for example after a comparison). Earlier corrections
   * are never guessed onto different text: they are returned for review.
   */
  static switchActive(previous: Transcript, corrections: TextCorrections, next: Transcript): { corrections: TextCorrections; review: CorrectionForReview[] } {
    return rebaseCorrections(previous, corrections, next);
  }
}
