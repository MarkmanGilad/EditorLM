import { sha256 } from "../embedding/fingerprints.js";

export const transcriptionProviders = ["openai", "azure"] as const;
export type TranscriptionProviderId = typeof transcriptionProviders[number];

export function isTranscriptionProvider(value: unknown): value is TranscriptionProviderId {
  return typeof value === "string" && (transcriptionProviders as readonly string[]).includes(value);
}

/** One phrase as any provider adapter returns it. Offsets are relative to the submitted piece. */
export interface ProviderPhrase {
  text: string;
  startMs?: number;
  endMs?: number;
  speaker?: string;
}

/** The shared result shape of every provider adapter. */
export interface ProviderResult { phrases: ProviderPhrase[] }

/** A window of the original recording sent to the provider as one request. */
export interface SegmentWindow { startMs: number; endMs: number }

export type PieceStatus =
  | "pending"
  | "transcribed"
  | "silence"          // Empty provider result over audio below the silence threshold.
  | "unclear_audio"    // Empty provider result while the window contains sound, or level unmeasured.
  | "failed";

export interface TranscriptPiece extends SegmentWindow {
  index: number;
  status: PieceStatus;
  failureReason?: string;
}

/** A searchable, citable line. IDs are assigned once and persisted; they are never reused. */
export interface TranscriptSegment extends SegmentWindow {
  id: number;
  pieceIndex: number;
  /** Machine text exactly as the provider returned it, whitespace-normalized. */
  machineText: string;
  speaker?: string;
}

export interface Transcript {
  schemaVersion: 1;
  provider: TranscriptionProviderId;
  sourcePath: string;
  sourceId: string;
  /** SHA-256 of the media file bytes that were transcribed. */
  mediaSha256: string;
  durationMs: number;
  /** True when the source is a video; only its audio track was processed. */
  audioTrackOnly: boolean;
  pieces: TranscriptPiece[];
  segments: TranscriptSegment[];
  nextSegmentId: number;
}

/** User word corrections, keyed by segment ID and bound to one media version and provider transcript. */
export interface TextCorrections {
  mediaSha256: string;
  provider: TranscriptionProviderId;
  bySegment: Record<string, { text: string; machineText: string }>;
}

export interface AudioLevel {
  /** Peak level in dBFS for the window, as measured locally. Undefined when measurement failed. */
  maxVolumeDb?: number;
}

const maximumDurationMs = 7 * 24 * 3_600_000;

export function assertSegmentWindows(windows: readonly SegmentWindow[], durationMs: number): void {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > maximumDurationMs) throw new Error("invalid_media_duration");
  let previous = 0;
  for (const window of windows) {
    if (!Number.isSafeInteger(window.startMs) || !Number.isSafeInteger(window.endMs)
      || window.startMs !== previous || window.endMs <= window.startMs || window.endMs > durationMs) throw new Error("invalid_segment_windows");
    previous = window.endMs;
  }
  if (previous !== durationMs) throw new Error("segment_windows_do_not_cover_media");
}

export function plannedTranscript(base: Omit<Transcript, "schemaVersion" | "pieces" | "segments" | "nextSegmentId">, windows: readonly SegmentWindow[]): Transcript {
  if (!isTranscriptionProvider(base.provider)) throw new Error("invalid_transcription_provider");
  assertSegmentWindows(windows, base.durationMs);
  return { schemaVersion: 1, ...base, segments: [], nextSegmentId: 1,
    pieces: windows.map((window, index) => ({ index, startMs: window.startMs, endMs: window.endMs, status: "pending" as const })) };
}

/**
 * Classifies an empty provider result conservatively: only measured audio below the threshold
 * counts as silence; anything louder or unmeasured remains a visible gap.
 */
export function classifyEmptyResult(level: AudioLevel, silenceThresholdDb: number): "silence" | "unclear_audio" {
  return level.maxVolumeDb !== undefined && Number.isFinite(level.maxVolumeDb) && level.maxVolumeDb < silenceThresholdDb
    ? "silence" : "unclear_audio";
}

function normalized(text: string): string { return text.replace(/\s+/g, " ").trim(); }

/**
 * Maps provider phrases into absolute, ordered segments inside their piece. A phrase without
 * provider times takes the whole piece; provider times are clamped to the piece and never invented.
 */
function phraseWindows(piece: SegmentWindow, phrases: readonly ProviderPhrase[]): Array<SegmentWindow & { text: string; speaker?: string }> {
  const length = piece.endMs - piece.startMs;
  return phrases.map(phrase => ({ phrase, text: normalized(phrase.text) })).filter(item => item.text).map(({ phrase, text }) => {
    const timed = Number.isFinite(phrase.startMs) && Number.isFinite(phrase.endMs) && phrase.endMs! > phrase.startMs!;
    const start = timed ? Math.min(length - 1, Math.max(0, Math.floor(phrase.startMs!))) : 0;
    const end = timed ? Math.max(start + 1, Math.min(length, Math.ceil(phrase.endMs!))) : length;
    const speaker = typeof phrase.speaker === "string" ? normalized(phrase.speaker).slice(0, 64) : "";
    return { startMs: piece.startMs + start, endMs: piece.startMs + end, text, ...(speaker ? { speaker } : {}) };
  }).sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/** Applies one provider outcome to a pending or failed piece. A finished piece is never overwritten. */
export function withPieceResult(transcript: Transcript, pieceIndex: number,
  outcome: { result: ProviderResult; level: AudioLevel; silenceThresholdDb: number } | { failure: string }): Transcript {
  const piece = transcript.pieces.find(item => item.index === pieceIndex);
  if (!piece || piece.status === "transcribed" || piece.status === "silence") return transcript;
  const replace = (next: TranscriptPiece) => transcript.pieces.map(item => item.index === pieceIndex ? next : item);
  const window = { index: piece.index, startMs: piece.startMs, endMs: piece.endMs };
  if ("failure" in outcome) return { ...transcript, pieces: replace({ ...window, status: "failed", failureReason: outcome.failure }) };
  const lines = phraseWindows(piece, Array.isArray(outcome.result.phrases) ? outcome.result.phrases : []);
  if (!lines.length) return { ...transcript, pieces: replace({ ...window, status: classifyEmptyResult(outcome.level, outcome.silenceThresholdDb) }) };
  let next = transcript.nextSegmentId;
  const added = lines.map(line => ({ id: next++, pieceIndex, startMs: line.startMs, endMs: line.endMs, machineText: line.text,
    ...(line.speaker ? { speaker: line.speaker } : {}) }));
  return { ...transcript, pieces: replace({ ...window, status: "transcribed" }), nextSegmentId: next,
    segments: [...transcript.segments, ...added].sort((a, b) => a.startMs - b.startMs || a.id - b.id) };
}

/** Pieces that a resume must still send. Finished pieces are never re-sent. */
export function piecesToSend(transcript: Transcript): TranscriptPiece[] {
  return transcript.pieces.filter(piece => piece.status === "pending" || piece.status === "failed");
}

/**
 * A source is complete only when no window is missing, unless the user accepted the listed gaps.
 * Accepted gaps are bound to piece indexes of this transcript.
 */
export function transcriptCompletion(transcript: Transcript, acceptedGapPieces: readonly number[] = []):
  { complete: boolean; openGaps: TranscriptPiece[] } {
  const accepted = new Set(acceptedGapPieces);
  const openGaps = transcript.pieces.filter(piece => piece.status === "pending"
    || ((piece.status === "failed" || piece.status === "unclear_audio") && !accepted.has(piece.index)));
  return { complete: openGaps.length === 0, openGaps };
}

function correctionsApply(corrections: TextCorrections | undefined, transcript: Transcript): corrections is TextCorrections {
  return corrections?.mediaSha256 === transcript.mediaSha256 && corrections.provider === transcript.provider;
}

/** Text shown, searched and cited: the user's correction when it belongs to this transcript, else the machine text. */
export function effectiveText(segment: TranscriptSegment, corrections: TextCorrections | undefined, transcript: Transcript): string {
  return (correctionsApply(corrections, transcript) ? corrections.bySegment[String(segment.id)]?.text : undefined) ?? segment.machineText;
}

export function correctedByUser(segment: TranscriptSegment, corrections: TextCorrections | undefined, transcript: Transcript): boolean {
  return correctionsApply(corrections, transcript) && corrections.bySegment[String(segment.id)] !== undefined;
}

export function emptyCorrections(transcript: Transcript): TextCorrections {
  return { mediaSha256: transcript.mediaSha256, provider: transcript.provider, bySegment: {} };
}

export function timeLocation(window: SegmentWindow): string {
  return `time[${window.startMs}-${window.endMs}]`;
}

export function parseTimeLocation(location: string): SegmentWindow | undefined {
  const match = /^time\[(\d{1,12})-(\d{1,12})\]$/.exec(location);
  if (!match) return undefined;
  const window = { startMs: Number(match[1]), endMs: Number(match[2]) };
  return window.endMs > window.startMs ? window : undefined;
}

export function clockTime(milliseconds: number): string {
  const total = Math.floor(milliseconds / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

/** Display range rounds outward to whole seconds so the shown range always contains the segment. */
export function clockRange(window: SegmentWindow): string {
  return `${clockTime(window.startMs)}–${clockTime(Math.ceil(window.endMs / 1000) * 1000)}`;
}

export function segmentPrefix(segment: TranscriptSegment): string {
  return `[#${segment.id} ${clockRange(segment)}]`;
}

export interface CanonicalTranscript {
  text: string;
  entries: Array<{ sourceLocation: string; parsedTextLineStart: number; parsedTextLineEnd: number; segmentId: number;
    textOrigin: "audio_transcription" | "user_supplied" }>;
}

/**
 * Canonical text holds only searchable speech: one line per segment, each mapped to its time range.
 * Gaps and silence are not text; they stay visible in the user transcript and in completion state.
 */
export function canonicalTranscript(transcript: Transcript, corrections?: TextCorrections): CanonicalTranscript {
  const lines: string[] = [];
  const entries: CanonicalTranscript["entries"] = [];
  for (const segment of transcript.segments) {
    lines.push(`${segmentPrefix(segment)} ${segment.speaker ? `${segment.speaker}: ` : ""}${effectiveText(segment, corrections, transcript)}`);
    entries.push({ sourceLocation: timeLocation(segment), parsedTextLineStart: lines.length, parsedTextLineEnd: lines.length,
      segmentId: segment.id, textOrigin: correctedByUser(segment, corrections, transcript) ? "user_supplied" : "audio_transcription" });
  }
  return { text: lines.length ? `${lines.join("\n")}\n` : "", entries };
}

export interface ListeningApproval {
  sourceId: string;
  mediaSha256: string;
  provider: TranscriptionProviderId;
  segmentId: number;
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
  digest: string;
}

function approvalDigest(fields: Omit<ListeningApproval, "digest">): string {
  return sha256(JSON.stringify([fields.sourceId, fields.mediaSha256, fields.provider, fields.segmentId, fields.startMs, fields.endMs,
    fields.text, fields.speaker ?? null]));
}

export function listeningApproval(transcript: Transcript, segmentId: number, corrections?: TextCorrections): ListeningApproval {
  const segment = transcript.segments.find(item => item.id === segmentId);
  if (!segment) throw new Error("segment_not_transcribed");
  const fields = { sourceId: transcript.sourceId, mediaSha256: transcript.mediaSha256, provider: transcript.provider, segmentId,
    startMs: segment.startMs, endMs: segment.endMs, text: effectiveText(segment, corrections, transcript),
    ...(segment.speaker ? { speaker: segment.speaker } : {}) };
  return { ...fields, digest: approvalDigest(fields) };
}

/** An approval holds only while the source, media bytes, transcript, window, wording and speaker are unchanged. */
export function approvalIsCurrent(approval: ListeningApproval, transcript: Transcript, corrections?: TextCorrections): boolean {
  try {
    const current = listeningApproval(transcript, approval.segmentId, corrections);
    return current.digest === approval.digest && approvalDigest(approval) === approval.digest;
  } catch { return false; }
}

export interface CorrectionForReview { previousSegmentId: number; startMs: number; endMs: number; speaker?: string; text: string }

/**
 * Re-transcription with the same provider of the same media keeps corrections whose window and
 * speaker are unchanged. Any other correction, including after replaced media or a provider switch,
 * is kept for review and never guessed onto new text.
 */
export function rebaseCorrections(previous: Transcript, corrections: TextCorrections, next: Transcript):
  { corrections: TextCorrections; review: CorrectionForReview[] } {
  const kept = emptyCorrections(next);
  const review: CorrectionForReview[] = [];
  const comparable = correctionsApply(corrections, previous) && previous.mediaSha256 === next.mediaSha256 && previous.provider === next.provider;
  for (const [id, correction] of Object.entries(corrections.bySegment)) {
    const old = previous.segments.find(segment => String(segment.id) === id);
    if (!old) continue;
    const match = comparable ? next.segments.find(segment => segment.startMs === old.startMs && segment.endMs === old.endMs
      && segment.speaker === old.speaker) : undefined;
    if (match) kept.bySegment[String(match.id)] = { text: correction.text, machineText: match.machineText };
    else review.push({ previousSegmentId: old.id, startMs: old.startMs, endMs: old.endMs, ...(old.speaker ? { speaker: old.speaker } : {}), text: correction.text });
  }
  return { corrections: kept, review };
}
