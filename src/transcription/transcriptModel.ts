import { sha256 } from "../embedding/fingerprints.js";

/**
 * Provider-neutral transcript model. Every provider adapter returns ProviderSegmentResult;
 * time comes from local segmentation unless the provider reports its own word or segment times.
 */
export interface ProviderSegmentResult {
  text: string;
  /** Offsets inside the submitted audio piece, when the provider reports them. */
  startMs?: number;
  endMs?: number;
  speaker?: string;
}

/** A planned piece of the original recording, before or after transcription. */
export interface SegmentWindow { startMs: number; endMs: number }

export type SegmentStatus =
  | "transcribed"
  | "silence"          // Empty provider result over audio below the silence threshold.
  | "unclear_audio"    // Empty provider result while the window contains sound.
  | "failed"
  | "pending";

export interface TranscriptSegment {
  /** Stable within one media version; never reused for another window. */
  id: number;
  startMs: number;
  endMs: number;
  status: SegmentStatus;
  /** Machine text exactly as the provider returned it (transcribed segments only). */
  machineText?: string;
  speaker?: string;
  failureReason?: string;
}

export interface Transcript {
  schemaVersion: 1;
  sourcePath: string;
  sourceId: string;
  /** SHA-256 of the media file bytes that were transcribed. */
  mediaSha256: string;
  durationMs: number;
  /** True when the source is a video; only its audio track was processed. */
  audioTrackOnly: boolean;
  segments: TranscriptSegment[];
}

/** User word corrections, keyed by segment ID and bound to one media version. */
export interface TextCorrections {
  mediaSha256: string;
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

/** Assigns IDs 1..n in time order. Re-transcribing the same windows of the same media yields the same IDs. */
export function plannedTranscript(base: Omit<Transcript, "schemaVersion" | "segments">, windows: readonly SegmentWindow[]): Transcript {
  assertSegmentWindows(windows, base.durationMs);
  return { schemaVersion: 1, ...base,
    segments: windows.map((window, index) => ({ id: index + 1, startMs: window.startMs, endMs: window.endMs, status: "pending" as const })) };
}

/**
 * Classifies an empty provider result conservatively: only measured audio below the threshold
 * counts as silence; anything louder or unmeasured remains a visible gap.
 */
export function classifyEmptyResult(level: AudioLevel, silenceThresholdDb: number): "silence" | "unclear_audio" {
  return level.maxVolumeDb !== undefined && Number.isFinite(level.maxVolumeDb) && level.maxVolumeDb < silenceThresholdDb
    ? "silence" : "unclear_audio";
}

/** Applies one provider result to a pending or failed segment. Results for other states are ignored. */
export function withSegmentResult(transcript: Transcript, segmentId: number,
  outcome: { result: ProviderSegmentResult; level: AudioLevel; silenceThresholdDb: number } | { failure: string }): Transcript {
  return { ...transcript, segments: transcript.segments.map(segment => {
    if (segment.id !== segmentId || segment.status === "transcribed" || segment.status === "silence") return segment;
    if ("failure" in outcome) return { id: segment.id, startMs: segment.startMs, endMs: segment.endMs, status: "failed", failureReason: outcome.failure };
    const text = outcome.result.text.replace(/\s+/g, " ").trim();
    if (!text) return { id: segment.id, startMs: segment.startMs, endMs: segment.endMs,
      status: classifyEmptyResult(outcome.level, outcome.silenceThresholdDb) };
    return { id: segment.id, startMs: segment.startMs, endMs: segment.endMs, status: "transcribed", machineText: text,
      ...(outcome.result.speaker ? { speaker: outcome.result.speaker } : {}) };
  }) };
}

/** Segments that a resume must still send. Completed segments are never re-sent. */
export function segmentsToSend(transcript: Transcript): TranscriptSegment[] {
  return transcript.segments.filter(segment => segment.status === "pending" || segment.status === "failed");
}

/**
 * A source is complete only when no window is missing, unless the user accepted the listed gaps.
 * Accepted gaps are bound to segment IDs of this media version.
 */
export function transcriptCompletion(transcript: Transcript, acceptedGapIds: readonly number[] = []):
  { complete: boolean; openGaps: TranscriptSegment[] } {
  const accepted = new Set(acceptedGapIds);
  const openGaps = transcript.segments.filter(segment => segment.status !== "transcribed" && segment.status !== "silence"
    && !(segment.status === "unclear_audio" && accepted.has(segment.id))
    && !(segment.status === "failed" && accepted.has(segment.id)));
  return { complete: openGaps.length === 0, openGaps };
}

/** Text shown, searched and cited: the user's correction when it belongs to this media version, else the machine text. */
export function effectiveText(segment: TranscriptSegment, corrections: TextCorrections | undefined, mediaSha256: string): string | undefined {
  if (segment.status !== "transcribed") return undefined;
  const correction = corrections?.mediaSha256 === mediaSha256 ? corrections.bySegment[String(segment.id)] : undefined;
  return correction?.text ?? segment.machineText;
}

export function correctedByUser(segment: TranscriptSegment, corrections: TextCorrections | undefined, mediaSha256: string): boolean {
  return segment.status === "transcribed" && corrections?.mediaSha256 === mediaSha256
    && corrections.bySegment[String(segment.id)] !== undefined;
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

export interface CanonicalTranscript {
  text: string;
  entries: Array<{ sourceLocation: string; parsedTextLineStart: number; parsedTextLineEnd: number; segmentId: number;
    textOrigin: "audio_transcription" | "user_supplied" }>;
}

/**
 * Canonical text holds only searchable speech: one line per transcribed segment, each mapped to its
 * time range. Gaps and silence are not text; they stay visible in the user transcript and completion state.
 */
export function canonicalTranscript(transcript: Transcript, corrections?: TextCorrections): CanonicalTranscript {
  const lines: string[] = [];
  const entries: CanonicalTranscript["entries"] = [];
  for (const segment of transcript.segments) {
    const text = effectiveText(segment, corrections, transcript.mediaSha256);
    if (text === undefined) continue;
    lines.push(`[#${segment.id} ${clockRange(segment)}] ${segment.speaker ? `${segment.speaker}: ` : ""}${text}`);
    entries.push({ sourceLocation: timeLocation(segment), parsedTextLineStart: lines.length, parsedTextLineEnd: lines.length,
      segmentId: segment.id, textOrigin: correctedByUser(segment, corrections, transcript.mediaSha256) ? "user_supplied" : "audio_transcription" });
  }
  return { text: lines.length ? `${lines.join("\n")}\n` : "", entries };
}

export interface ListeningApproval {
  sourceId: string;
  mediaSha256: string;
  segmentId: number;
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
  digest: string;
}

function approvalDigest(fields: Omit<ListeningApproval, "digest">): string {
  return sha256(JSON.stringify([fields.sourceId, fields.mediaSha256, fields.segmentId, fields.startMs, fields.endMs, fields.text, fields.speaker ?? null]));
}

export function listeningApproval(transcript: Transcript, segmentId: number, corrections?: TextCorrections): ListeningApproval {
  const segment = transcript.segments.find(item => item.id === segmentId);
  const text = segment && effectiveText(segment, corrections, transcript.mediaSha256);
  if (!segment || text === undefined) throw new Error("segment_not_transcribed");
  const fields = { sourceId: transcript.sourceId, mediaSha256: transcript.mediaSha256, segmentId, startMs: segment.startMs,
    endMs: segment.endMs, text, ...(segment.speaker ? { speaker: segment.speaker } : {}) };
  return { ...fields, digest: approvalDigest(fields) };
}

/** An approval holds only while the source, media bytes, window, wording and speaker are all unchanged. */
export function approvalIsCurrent(approval: ListeningApproval, transcript: Transcript, corrections?: TextCorrections): boolean {
  try {
    const current = listeningApproval(transcript, approval.segmentId, corrections);
    return current.digest === approval.digest && approvalDigest(approval) === approval.digest;
  } catch { return false; }
}

/**
 * Re-transcription of the same media version keeps corrections whose window is unchanged.
 * A correction whose window now overlaps new windows only partly is kept for review, never guessed.
 * Corrections from another media version are never applied; they all go to review.
 */
export function rebaseCorrections(previous: Transcript, corrections: TextCorrections, next: Transcript):
  { corrections: TextCorrections; review: Array<{ previousSegmentId: number; startMs: number; endMs: number; text: string }> } {
  const kept: TextCorrections = { mediaSha256: next.mediaSha256, bySegment: {} };
  const review: Array<{ previousSegmentId: number; startMs: number; endMs: number; text: string }> = [];
  const sameMedia = corrections.mediaSha256 === previous.mediaSha256 && previous.mediaSha256 === next.mediaSha256;
  for (const [id, correction] of Object.entries(corrections.bySegment)) {
    const old = previous.segments.find(segment => String(segment.id) === id);
    if (!old) continue;
    const match = sameMedia ? next.segments.find(segment => segment.startMs === old.startMs && segment.endMs === old.endMs
      && segment.speaker === old.speaker) : undefined;
    if (match) kept.bySegment[String(match.id)] = { text: correction.text, machineText: match.machineText ?? correction.machineText };
    else review.push({ previousSegmentId: old.id, startMs: old.startMs, endMs: old.endMs, text: correction.text });
  }
  return { corrections: kept, review };
}
