import * as path from "node:path";
import { clockRange, clockTime, effectiveText, type TextCorrections, type Transcript, type TranscriptSegment } from "./transcriptModel.js";

export type TranscriptLocale = "en" | "he";

const labels = {
  en: { title: "Transcript", source: "Source", duration: "Duration", automatic: "Automatic transcription, not verified.",
    audioOnly: "Video: only the audio track was processed.", edit: "You can correct the wording after the time range. Keep the bracket at the start of each line.",
    silence: "(silence)", unclear: "— no speech recognized; there may be quiet speech", failed: "— not transcribed", pending: "— not transcribed yet" },
  he: { title: "תמליל", source: "מקור", duration: "משך", automatic: "תמלול אוטומטי, לא אומת.",
    audioOnly: "וידאו: עובד פס הקול בלבד.", edit: "אפשר לתקן את הנוסח שאחרי טווח הזמן. אין לשנות את הסוגריים שבתחילת כל שורה.",
    silence: "(שקט)", unclear: "— לא זוהה דיבור; ייתכן דיבור חלש", failed: "— לא תומלל", pending: "— עדיין לא תומלל" },
} as const;

/** work/transcripts mirrors the path under sources/, so equal file names in different folders never collide. */
export function visibleTranscriptPath(sourcePath: string): string {
  const normalized = sourcePath.replace(/\\/g, "/");
  if (!normalized.startsWith("sources/") || normalized.split("/").some(part => part === ".." || part === "")) throw new Error("invalid_source_path");
  return path.posix.join("work/transcripts", `${normalized.slice("sources/".length)}.md`);
}

function segmentLine(segment: TranscriptSegment, transcript: Transcript, corrections: TextCorrections | undefined, locale: TranscriptLocale): string {
  const prefix = `[#${segment.id} ${clockRange(segment)}]`;
  const text = effectiveText(segment, corrections, transcript.mediaSha256);
  if (text !== undefined) return `${prefix} ${segment.speaker ? `${segment.speaker}: ` : ""}${text}`;
  const label = labels[locale];
  switch (segment.status) {
    case "silence": return `${prefix} ${label.silence}`;
    case "unclear_audio": return `${prefix} ${label.unclear}`;
    case "failed": return `${prefix} ${label.failed}${segment.failureReason ? ` (${segment.failureReason})` : ""}`;
    default: return `${prefix} ${label.pending}`;
  }
}

export function renderVisibleTranscript(transcript: Transcript, corrections: TextCorrections | undefined, locale: TranscriptLocale = "en"): string {
  const label = labels[locale];
  const header = [
    `# ${label.title}: ${path.posix.basename(transcript.sourcePath)}`,
    "",
    `${label.source}: \`${transcript.sourcePath}\``,
    `${label.duration}: ${clockTime(transcript.durationMs)}`,
    "",
    label.automatic,
    ...(transcript.audioTrackOnly ? [label.audioOnly] : []),
    label.edit,
    "",
  ];
  const body = transcript.segments.map(segment => segmentLine(segment, transcript, corrections, locale));
  return `${[...header, ...body].join("\n")}\n`;
}

export type RejectedEdit =
  | { kind: "damaged_prefix"; line: number }
  | { kind: "unknown_segment"; line: number; segmentId: number }
  | { kind: "duplicate_segment"; line: number; segmentId: number }
  | { kind: "time_changed"; line: number; segmentId: number }
  | { kind: "speaker_changed"; line: number; segmentId: number }
  | { kind: "not_editable"; line: number; segmentId: number }
  | { kind: "empty_text"; line: number; segmentId: number };

/**
 * Reads the user's edited transcript. Lines are matched by segment ID, never by time alone, so a
 * correction in overlapping speech changes only the segment it was written in. Anything that cannot be
 * attributed unambiguously is rejected and reported, never applied. Missing lines change nothing.
 */
export function readVisibleTranscriptEdits(content: string, transcript: Transcript, corrections: TextCorrections | undefined, locale: TranscriptLocale = "en"):
  { corrections: TextCorrections; changedSegmentIds: number[]; rejected: RejectedEdit[] } {
  const current: TextCorrections = corrections?.mediaSha256 === transcript.mediaSha256
    ? { mediaSha256: corrections.mediaSha256, bySegment: { ...corrections.bySegment } }
    : { mediaSha256: transcript.mediaSha256, bySegment: {} };
  const byId = new Map(transcript.segments.map(segment => [segment.id, segment]));
  const seen = new Set<number>();
  const changed: number[] = [];
  const rejected: RejectedEdit[] = [];
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (!raw.startsWith("[")) return;
    const match = /^\[#(\d{1,9}) (\d{2}:\d{2}:\d{2})–(\d{2}:\d{2}:\d{2})\] ?(.*)$/.exec(raw);
    if (!match) { if (/^\[#?\d/.test(raw)) rejected.push({ kind: "damaged_prefix", line }); return; }
    const segmentId = Number(match[1]);
    const segment = byId.get(segmentId);
    if (!segment) { rejected.push({ kind: "unknown_segment", line, segmentId }); return; }
    if (seen.has(segmentId)) { rejected.push({ kind: "duplicate_segment", line, segmentId }); return; }
    seen.add(segmentId);
    if (`${match[2]}–${match[3]}` !== clockRange(segment)) { rejected.push({ kind: "time_changed", line, segmentId }); return; }
    const expected = segmentLine(segment, transcript, current, locale);
    if (raw === expected) return;
    if (segment.status !== "transcribed") { rejected.push({ kind: "not_editable", line, segmentId }); return; }
    let text = match[4]!;
    if (segment.speaker) {
      if (!text.startsWith(`${segment.speaker}: `)) { rejected.push({ kind: "speaker_changed", line, segmentId }); return; }
      text = text.slice(segment.speaker.length + 2);
    }
    text = text.replace(/\s+/g, " ").trim();
    if (!text) { rejected.push({ kind: "empty_text", line, segmentId }); return; }
    if (text === effectiveText(segment, current, transcript.mediaSha256)) return;
    if (text === segment.machineText) delete current.bySegment[String(segmentId)];
    else current.bySegment[String(segmentId)] = { text, machineText: segment.machineText! };
    changed.push(segmentId);
  });
  return { corrections: current, changedSegmentIds: changed, rejected };
}
