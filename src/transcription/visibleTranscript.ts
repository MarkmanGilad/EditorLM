import * as path from "node:path";
import { sha256 } from "../embedding/fingerprints.js";
import {
  clockRange, clockTime, effectiveText, emptyCorrections, segmentPrefix,
  type TextCorrections, type Transcript, type TranscriptionProviderId, type TranscriptPiece, type TranscriptSegment,
} from "./transcriptModel.js";

export type TranscriptLocale = "en" | "he";

const providerNames: Record<TranscriptionProviderId, string> = { openai: "OpenAI", azure: "Microsoft Azure" };

const labels = {
  en: { title: "Transcript", comparison: "Comparison transcript", source: "Source", duration: "Duration", provider: "Transcribed by",
    automatic: "Automatic transcription, not verified.", audioOnly: "Video: only the audio track was processed.",
    notSearched: "This comparison is not used for search or citation.",
    edit: "You can correct the wording after the bracket. Keep the bracket at the start of each line.",
    silence: "(silence)", unclear: "— no speech recognized; there may be quiet speech", failed: "— not transcribed", pending: "— not transcribed yet" },
  he: { title: "תמליל", comparison: "תמליל השוואה", source: "מקור", duration: "משך", provider: "תומלל על ידי",
    automatic: "תמלול אוטומטי, לא אומת.", audioOnly: "וידאו: עובד פס הקול בלבד.",
    notSearched: "תמליל ההשוואה לא משמש לחיפוש או לציטוט.",
    edit: "אפשר לתקן את הנוסח שאחרי הסוגריים. אין לשנות את הסוגריים שבתחילת כל שורה.",
    silence: "(שקט)", unclear: "— לא זוהה דיבור; ייתכן דיבור חלש", failed: "— לא תומלל", pending: "— עדיין לא תומלל" },
} as const;

function relativeToSources(sourcePath: string): string {
  const normalized = sourcePath.replace(/\\/g, "/");
  if (!normalized.startsWith("sources/") || normalized.split("/").some(part => part === ".." || part === "" || part === ".")) throw new Error("invalid_source_path");
  return normalized.slice("sources/".length);
}

/** work/transcripts mirrors the path under sources/, so equal file names in different folders never collide. */
export function visibleTranscriptPath(sourcePath: string): string {
  return path.posix.join("work/transcripts", `${relativeToSources(sourcePath)}.md`);
}

/** Comparison transcripts live apart from the active transcript and are never searched. */
export function comparisonTranscriptPath(sourcePath: string, provider: TranscriptionProviderId): string {
  return path.posix.join("work/transcripts/compare", `${relativeToSources(sourcePath)}.${provider}.md`);
}

function pieceMarker(piece: TranscriptPiece): string { return `[~${piece.index + 1} ${clockRange(piece)}]`; }

function pieceLine(piece: TranscriptPiece, locale: TranscriptLocale): string {
  const label = labels[locale];
  switch (piece.status) {
    case "silence": return `${pieceMarker(piece)} ${label.silence}`;
    case "unclear_audio": return `${pieceMarker(piece)} ${label.unclear}`;
    case "failed": return `${pieceMarker(piece)} ${label.failed}${piece.failureReason ? ` (${piece.failureReason})` : ""}`;
    default: return `${pieceMarker(piece)} ${label.pending}`;
  }
}

function segmentLine(segment: TranscriptSegment, transcript: Transcript, corrections: TextCorrections | undefined): string {
  return `${segmentPrefix(segment)} ${segment.speaker ? `${segment.speaker}: ` : ""}${effectiveText(segment, corrections, transcript)}`;
}

function transcriptHeader(transcript: Transcript, locale: TranscriptLocale, comparison = false): string[] {
  const label = labels[locale];
  return [
    `# ${comparison ? label.comparison : label.title}: ${path.posix.basename(transcript.sourcePath)}`,
    "",
    recordingMarkerLine(transcript),
    "",
    `${label.source}: \`${transcript.sourcePath}\``,
    `${label.duration}: ${clockTime(transcript.durationMs)}`,
    `${label.provider}: ${providerNames[transcript.provider]}`,
    "",
    label.automatic,
    ...(transcript.audioTrackOnly ? [label.audioOnly] : []),
    comparison ? label.notSearched : label.edit,
    "",
  ];
}

export function renderVisibleTranscript(transcript: Transcript, corrections: TextCorrections | undefined,
  locale: TranscriptLocale = "en", options: { comparison?: boolean } = {}): string {
  const header = transcriptHeader(transcript, locale, options.comparison);
  const body: Array<{ startMs: number; order: number; line: string }> = [];
  for (const piece of transcript.pieces) {
    if (piece.status !== "transcribed") body.push({ startMs: piece.startMs, order: 0, line: pieceLine(piece, locale) });
  }
  for (const segment of transcript.segments) body.push({ startMs: segment.startMs, order: segment.id, line: segmentLine(segment, transcript, corrections) });
  body.sort((a, b) => a.startMs - b.startMs || a.order - b.order);
  return `${[...header, ...body.map(item => item.line)].join("\n")}\n`;
}

/**
 * Binds a visible transcript to the exact recording it was made from. Edits, playback and clips
 * from this file use this identity, never the file name, so a replaced recording is never confused
 * with the one the transcript belongs to.
 */
export interface RecordingMarker { sourceId: string; mediaSha256: string; provider: TranscriptionProviderId }

function recordingMarkerLine(transcript: Pick<Transcript, "sourceId" | "mediaSha256" | "provider">): string {
  return `<!-- editorlm-recording sourceId=${transcript.sourceId} media=${transcript.mediaSha256} provider=${transcript.provider} -->`;
}

export function readRecordingMarker(content: string): RecordingMarker | undefined {
  const found = /^<!-- editorlm-recording sourceId=([A-Za-z0-9_-]{1,128}) media=([a-f0-9]{64}) provider=(openai|azure) -->$/m.exec(content);
  return found ? { sourceId: found[1]!, mediaSha256: found[2]!, provider: found[3] as TranscriptionProviderId } : undefined;
}

export function markerMatches(marker: RecordingMarker | undefined, transcript: Pick<Transcript, "sourceId" | "mediaSha256" | "provider">): boolean {
  return !!marker && marker.sourceId === transcript.sourceId && marker.mediaSha256 === transcript.mediaSha256 && marker.provider === transcript.provider;
}

export type RejectedEdit =
  | { kind: "damaged_prefix"; line: number }
  | { kind: "unknown_segment"; line: number; segmentId: number }
  | { kind: "duplicate_segment"; line: number; segmentId: number }
  | { kind: "time_changed"; line: number; segmentId: number }
  | { kind: "speaker_changed"; line: number; segmentId: number }
  | { kind: "not_editable"; line: number }
  | { kind: "empty_text"; line: number; segmentId: number };

// A project language change affects the next rendering, not the fixed lines in the saved file.
// Prefer the previous rendering's digest. If the transcript has since advanced, its full
// generated header still identifies the language independently of the line being checked.
function savedLocale(content: string, transcript: Transcript, corrections: TextCorrections | undefined,
  fallback: TranscriptLocale, renderedSha256?: string): TranscriptLocale | undefined {
  const locales = Object.keys(labels) as TranscriptLocale[];
  if (renderedSha256) {
    const saved = locales.find(lang => sha256(renderVisibleTranscript(transcript, corrections, lang)) === renderedSha256);
    if (saved) return saved;
  }
  const header = locales.find(lang => content.startsWith(transcriptHeader(transcript, lang).join("\n") + "\n"));
  return header ?? (renderedSha256 ? undefined : fallback);
}

/**
 * Reads the user's edited transcript. Lines are matched by segment ID, never by time alone, so a
 * correction in overlapping speech changes only the segment it was written in. Anything that cannot be
 * attributed unambiguously is rejected and reported, never applied. Missing lines change nothing.
 */
export function readVisibleTranscriptEdits(content: string, transcript: Transcript, corrections: TextCorrections | undefined,
  locale: TranscriptLocale = "en", renderedSha256?: string):
  { corrections: TextCorrections; changedSegmentIds: number[]; rejected: RejectedEdit[] } {
  const current = corrections?.mediaSha256 === transcript.mediaSha256 && corrections.provider === transcript.provider
    ? { ...corrections, bySegment: { ...corrections.bySegment } } : emptyCorrections(transcript);
  const byId = new Map(transcript.segments.map(segment => [segment.id, segment]));
  const pieces = new Map(transcript.pieces.map(piece => [piece.index + 1, piece]));
  const seen = new Set<number>();
  const changed: number[] = [];
  const rejected: RejectedEdit[] = [];
  const normalized = content.replace(/\r\n?/g, "\n");
  const gapLocale = normalized.includes("[~") ? savedLocale(normalized, transcript, corrections, locale, renderedSha256) : undefined;
  normalized.split("\n").forEach((raw, index) => {
    const line = index + 1;
    if (!raw.startsWith("[")) return;
    const gap = /^\[~(\d{1,9}) /.exec(raw);
    if (gap) {
      const piece = pieces.get(Number(gap[1]));
      if (!piece || !gapLocale || raw.trimEnd() !== pieceLine(piece, gapLocale)) rejected.push({ kind: "not_editable", line });
      return;
    }
    const match = /^\[#(\d{1,9}) (\d{2}:\d{2}:\d{2})–(\d{2}:\d{2}:\d{2})\] ?(.*)$/.exec(raw);
    if (!match) { if (/^\[[#~]?\d/.test(raw)) rejected.push({ kind: "damaged_prefix", line }); return; }
    const segmentId = Number(match[1]);
    const segment = byId.get(segmentId);
    if (!segment) { rejected.push({ kind: "unknown_segment", line, segmentId }); return; }
    if (seen.has(segmentId)) { rejected.push({ kind: "duplicate_segment", line, segmentId }); return; }
    seen.add(segmentId);
    if (`${match[2]}–${match[3]}` !== clockRange(segment)) { rejected.push({ kind: "time_changed", line, segmentId }); return; }
    let text = match[4]!;
    if (segment.speaker) {
      if (!text.startsWith(`${segment.speaker}: `)) { rejected.push({ kind: "speaker_changed", line, segmentId }); return; }
      text = text.slice(segment.speaker.length + 2);
    }
    text = text.replace(/\s+/g, " ").trim();
    if (!text) { rejected.push({ kind: "empty_text", line, segmentId }); return; }
    if (text === effectiveText(segment, current, transcript)) return;
    if (text === segment.machineText) delete current.bySegment[String(segmentId)];
    else current.bySegment[String(segmentId)] = { text, machineText: segment.machineText };
    changed.push(segmentId);
  });
  return { corrections: current, changedSegmentIds: changed, rejected };
}

/** The recording a visible or comparison transcript belongs to, or undefined for any other file. */
export function sourceOfTranscriptPath(relativePath: string): string | undefined {
  const normalized = relativePath.replace(/\\/g, "/");
  const comparison = /^work\/transcripts\/compare\/(.+)\.(?:openai|azure)\.md$/.exec(normalized);
  const active = comparison ? undefined : /^work\/transcripts\/(?!compare\/)(.+)\.md$/.exec(normalized);
  const rest = (comparison ?? active)?.[1];
  if (!rest || rest.split("/").some(part => part === ".." || part === "" || part === ".")) return undefined;
  return `sources/${rest}`;
}

/** Time ranges of segment lines, with their exact text offsets, for editor links and clip selection. */
export function transcriptLineRanges(text: string): Array<{ line: number; segmentId: number; startMs: number; endMs: number; prefixLength: number }> {
  const result: Array<{ line: number; segmentId: number; startMs: number; endMs: number; prefixLength: number }> = [];
  const ms = (clock: string) => { const [h, m, s] = clock.split(":").map(Number); return ((h! * 60 + m!) * 60 + s!) * 1000; };
  text.split(/\r?\n/).forEach((line, index) => {
    const match = /^\[#(\d+) (\d{2,}:\d{2}:\d{2})–(\d{2,}:\d{2}:\d{2})\]/.exec(line);
    if (!match) return;
    const startMs = ms(match[2]!), endMs = ms(match[3]!);
    if (endMs > startMs) result.push({ line: index, segmentId: Number(match[1]), startMs, endMs, prefixLength: match[0].length });
  });
  return result;
}
