import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  approvalIsCurrent, canonicalTranscript, clockRange, listeningApproval, parseTimeLocation, piecesToSend, plannedTranscript,
  rebaseCorrections, transcriptCompletion, withPieceResult, type ProviderResult, type Transcript, type TranscriptionProviderId,
} from "../src/transcription/transcriptModel.js";
import { comparisonTranscriptPath, readVisibleTranscriptEdits, renderVisibleTranscript, visibleTranscriptPath } from "../src/transcription/visibleTranscript.js";
import { chargeSavedPiece, cumulativeUsageDelta, emptyRecordingUsage } from "../src/transcription/transcriptionBilling.js";
import { planSegments, providerSegmentation } from "../src/transcription/segmentation.js";
import { readTranscriptionSettings, setDefaultTranscriptionProvider } from "../src/transcription/transcriptionSettings.js";
import { AudioExtractor, parseMaxVolume, parseProbe, parseSilenceMidpoints, pieceArguments } from "../src/transcription/audioExtraction.js";

const media = "a".repeat(64);
const loud = { level: { maxVolumeDb: -12 }, silenceThresholdDb: -50 };
const thirds = [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 40_000 }, { startMs: 40_000, endMs: 60_000 }];
const base = (provider: TranscriptionProviderId = "openai") =>
  ({ provider, sourcePath: "sources/meetings/committee.mp4", sourceId: "src-1", mediaSha256: media, durationMs: 60_000, audioTrackOnly: true });
const whole = (text: string): ProviderResult => ({ phrases: [{ text }] });

function openai(texts: string[], windows = thirds): Transcript {
  let transcript = plannedTranscript(base(), windows);
  texts.forEach((text, index) => { transcript = withPieceResult(transcript, index, { result: whole(text), ...loud }); });
  return transcript;
}

test("segmentation covers the recording, cuts at silence near the target and never exceeds the provider maximum", () => {
  const windows = planSegments(95_000, [18_000, 41_000, 70_000]);
  assert.deepEqual(windows, [{ startMs: 0, endMs: 18_000 }, { startMs: 18_000, endMs: 41_000 }, { startMs: 41_000, endMs: 70_000 }, { startMs: 70_000, endMs: 95_000 }]);
  const forced = planSegments(70_000, []);
  assert.deepEqual(forced.map(window => window.endMs), [30_000, 60_000, 70_000]);
  for (const window of [...windows, ...forced]) assert.ok(window.endMs - window.startMs <= 30_000);
  const azure = planSegments(80 * 60_000, [24 * 60_000, 51 * 60_000], providerSegmentation.azure);
  assert.deepEqual(azure.map(window => window.endMs / 60_000), [24, 51, 80]);
  assert.throws(() => plannedTranscript(base(), [{ startMs: 0, endMs: 30_000 }]), /cover/);
  assert.throws(() => plannedTranscript({ ...base(), provider: "other" as TranscriptionProviderId }, thirds), /provider/);
});

test("the visible transcript names the source and provider, marks automatic text and audio-only video, and mirrors the source path", () => {
  const visible = renderVisibleTranscript(openai(["יש כאב בגב", "שנייה", "שלישית"]), undefined, "he");
  assert.match(visible, /sources\/meetings\/committee\.mp4/);
  assert.match(visible, /תומלל על ידי: OpenAI/);
  assert.match(visible, /תמלול אוטומטי, לא אומת/);
  assert.match(visible, /פס הקול בלבד/);
  assert.match(visible, /^\[#1 00:00:00–00:00:20\] יש כאב בגב$/m);
  assert.equal(visibleTranscriptPath("sources/meetings/committee.mp4"), "work/transcripts/meetings/committee.mp4.md");
  assert.equal(comparisonTranscriptPath("sources/meetings/committee.mp4", "azure"), "work/transcripts/compare/meetings/committee.mp4.azure.md");
  assert.throws(() => visibleTranscriptPath("sources/../secret.mp3"));
  assert.throws(() => visibleTranscriptPath("work/a.mp3"));
});

test("Azure phrases keep provider times and speakers inside their piece in the same result shape", () => {
  let transcript = plannedTranscript(base("azure"), [{ startMs: 0, endMs: 60_000 }]);
  transcript = withPieceResult(transcript, 0, { result: { phrases: [
    { text: "שנייה", startMs: 31_200, endMs: 34_000, speaker: "1" },
    { text: "יש כאב", startMs: 1_200, endMs: 3_900, speaker: "2" },
    { text: "מחוץ לטווח", startMs: 58_000, endMs: 75_000 },
  ] }, ...loud });
  assert.deepEqual(transcript.segments.map(segment => [segment.id, segment.startMs, segment.endMs, segment.speaker]),
    [[1, 1_200, 3_900, "2"], [2, 31_200, 34_000, "1"], [3, 58_000, 60_000, undefined]]);
  const canonical = canonicalTranscript(transcript);
  assert.match(canonical.text, /^\[#1 00:00:01–00:00:04\] 2: יש כאב$/m);
  assert.equal(canonical.entries[0]!.sourceLocation, "time[1200-3900]");
});

test("a word correction flows into canonical text with the same recording, segment and full time range", () => {
  const transcript = openai(["יש כאב בגב", "שנייה", "שלישית"]);
  const edited = renderVisibleTranscript(transcript, undefined, "he").replace("יש כאב בגב", "אין כאב בגב");
  const result = readVisibleTranscriptEdits(edited, transcript, undefined, "he");
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.changedSegmentIds, [1]);
  const canonical = canonicalTranscript(transcript, result.corrections);
  assert.match(canonical.text, /^\[#1 00:00:00–00:00:20\] אין כאב בגב$/m);
  assert.doesNotMatch(canonical.text, /יש כאב/);
  assert.deepEqual(canonical.entries[0], { sourceLocation: "time[0-20000]", parsedTextLineStart: 1, parsedTextLineEnd: 1, segmentId: 1, textOrigin: "user_supplied" });
  assert.equal(canonical.entries[1]!.textOrigin, "audio_transcription");
  assert.deepEqual(parseTimeLocation(canonical.entries[0]!.sourceLocation), { startMs: 0, endMs: 20_000 });
  const again = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, result.corrections, "he") + "  ", transcript, result.corrections, "he");
  assert.deepEqual(again.changedSegmentIds, []);
  const reverted = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, undefined, "he"), transcript, result.corrections, "he");
  assert.deepEqual(reverted.corrections.bySegment, {});
});

test("the shown range contains a sentence at the end of a segment", () => {
  assert.equal(clockRange({ startMs: 12_400, endMs: 29_100 }), "00:00:12–00:00:30");
});

test("overlapping speech: a correction changes only the speaker line it was written in, also after reopening", () => {
  let transcript = plannedTranscript(base("azure"), [{ startMs: 0, endMs: 60_000 }]);
  transcript = withPieceResult(transcript, 0, { result: { phrases: [
    { text: "יש כאב", startMs: 0, endMs: 20_000, speaker: "דובר A" },
    { text: "יש כאב", startMs: 0, endMs: 20_000, speaker: "דובר B" },
    { text: "סוף", startMs: 20_000, endMs: 60_000 },
  ] }, ...loud });
  const edited = renderVisibleTranscript(transcript, undefined)
    .replace("[#2 00:00:00–00:00:20] דובר B: יש כאב", "[#2 00:00:00–00:00:20] דובר B: אין כאב");
  const result = readVisibleTranscriptEdits(edited, transcript, undefined);
  assert.deepEqual(result.changedSegmentIds, [2]);
  const reopened = renderVisibleTranscript(transcript, JSON.parse(JSON.stringify(result.corrections)));
  assert.match(reopened, /\[#1 00:00:00–00:00:20\] דובר A: יש כאב/);
  assert.match(reopened, /\[#2 00:00:00–00:00:20\] דובר B: אין כאב/);
  assert.deepEqual(readVisibleTranscriptEdits(reopened, transcript, result.corrections).changedSegmentIds, []);
  // Removing the speaker prefix is not a text correction.
  const unlabeled = reopened.replace("דובר A: יש כאב", "יש כאב");
  assert.deepEqual(readVisibleTranscriptEdits(unlabeled, transcript, result.corrections).rejected.map(item => item.kind), ["speaker_changed"]);
});

test("edits that cannot be attributed are rejected and never applied", () => {
  const transcript = openai(["one", "two", "three"]);
  const visible = renderVisibleTranscript(transcript, undefined);
  const damaged = visible
    .replace("[#1 00:00:00–00:00:20] one", "[#1 00:00:01–00:00:20] uno")
    .replace("[#2 00:00:20–00:00:40] two", "[2 00:00:20 two edited")
    .replace("[#3 00:00:40–00:01:00] three", "[#3 00:00:40–00:01:00] three\n[#3 00:00:40–00:01:00] again\n[#9 00:00:40–00:01:00] new");
  const result = readVisibleTranscriptEdits(damaged, transcript, undefined);
  assert.deepEqual(result.changedSegmentIds, []);
  assert.deepEqual(result.rejected.map(item => item.kind), ["time_changed", "damaged_prefix", "duplicate_segment", "unknown_segment"]);
  assert.deepEqual(readVisibleTranscriptEdits(visible.replace(/^\[#2 .*$/m, ""), transcript, undefined).changedSegmentIds, []);
});

test("partial transcription shows the exact gap, blocks completion and resumes only that window", () => {
  let transcript = plannedTranscript(base(), thirds);
  transcript = withPieceResult(transcript, 0, { result: whole("יש כאב"), ...loud });
  transcript = withPieceResult(transcript, 1, { failure: "provider_unavailable" });
  transcript = withPieceResult(transcript, 2, { result: whole("סוף"), ...loud });
  assert.match(renderVisibleTranscript(transcript, undefined, "he"), /^\[~2 00:00:20–00:00:40\] — לא תומלל \(provider_unavailable\)$/m);
  assert.deepEqual(transcriptCompletion(transcript).openGaps.map(piece => piece.index), [1]);
  assert.deepEqual(piecesToSend(transcript).map(piece => piece.index), [1]);
  const corrections = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, undefined).replace("יש כאב", "אין כאב"), transcript, undefined).corrections;
  transcript = withPieceResult(transcript, 0, { result: whole("other"), ...loud });
  transcript = withPieceResult(transcript, 1, { result: whole("אמצע"), ...loud });
  assert.equal(transcriptCompletion(transcript).complete, true);
  assert.match(canonicalTranscript(transcript, corrections).text, /\[#1 00:00:00–00:00:20\] אין כאב\n\[#3 00:00:20–00:00:40\] אמצע\n\[#2 00:00:40–00:01:00\] סוף/);
});

test("empty results: measured silence is covered, sound or an unmeasured window stays a visible gap", () => {
  let transcript = plannedTranscript(base(), thirds);
  transcript = withPieceResult(transcript, 0, { result: whole("  "), level: { maxVolumeDb: -70 }, silenceThresholdDb: -50 });
  transcript = withPieceResult(transcript, 1, { result: { phrases: [] }, level: { maxVolumeDb: -30 }, silenceThresholdDb: -50 });
  transcript = withPieceResult(transcript, 2, { result: whole(""), level: {}, silenceThresholdDb: -50 });
  assert.deepEqual(transcript.pieces.map(piece => piece.status), ["silence", "unclear_audio", "unclear_audio"]);
  const visible = renderVisibleTranscript(transcript, undefined, "he");
  assert.match(visible, /^\[~1 00:00:00–00:00:20\] \(שקט\)$/m);
  assert.match(visible, /^\[~2 00:00:20–00:00:40\] — לא זוהה דיבור; ייתכן דיבור חלש$/m);
  assert.equal(transcriptCompletion(transcript).complete, false);
  assert.equal(transcriptCompletion(transcript, [1, 2]).complete, true);
  assert.equal(canonicalTranscript(transcript).text, "");
  const typed = visible.replace("(שקט)", "מישהו דיבר");
  assert.deepEqual(readVisibleTranscriptEdits(typed, transcript, undefined, "he").rejected.map(item => item.kind), ["not_editable"]);
});

test("listening approval is bound to the source, media bytes, provider transcript, window, wording and speaker", () => {
  const transcript = openai(["יש כאב", "שנייה", "שלישית"]);
  const approval = listeningApproval(transcript, 1);
  assert.equal(approvalIsCurrent(approval, transcript), true);
  const corrected = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, undefined).replace("יש כאב", "אין כאב"), transcript, undefined).corrections;
  assert.equal(approvalIsCurrent(approval, transcript, corrected), false);
  assert.equal(approvalIsCurrent(approval, { ...transcript, mediaSha256: "b".repeat(64) }), false);
  assert.equal(approvalIsCurrent(approval, { ...transcript, sourceId: "src-2" }), false);
  assert.equal(approvalIsCurrent(approval, { ...transcript, provider: "azure" }), false);
  assert.equal(approvalIsCurrent({ ...approval, text: "forged" }, transcript), false);
});

test("re-transcription keeps corrections on unchanged windows; moved windows, replaced media and a provider switch go to review", () => {
  const previous = openai(["יש כאב", "שנייה", "שלישית"]);
  const corrections = readVisibleTranscriptEdits(renderVisibleTranscript(previous, undefined)
    .replace("יש כאב", "אין כאב").replace("שלישית", "שלוש"), previous, undefined).corrections;
  const same = openai(["יש  כאב", "שנייה", "שלישי"], [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 45_000 }, { startMs: 45_000, endMs: 60_000 }]);
  const rebased = rebaseCorrections(previous, corrections, same);
  assert.deepEqual(Object.keys(rebased.corrections.bySegment), ["1"]);
  assert.equal(rebased.corrections.bySegment["1"]!.text, "אין כאב");
  assert.deepEqual(rebased.review.map(item => item.previousSegmentId), [3]);
  for (const next of [{ ...openai(["יש כאב", "שנייה", "שלישית"]), mediaSha256: "b".repeat(64) }, { ...openai(["יש כאב", "שנייה", "שלישית"]), provider: "azure" as const }]) {
    const moved = rebaseCorrections(previous, corrections, next);
    assert.deepEqual(moved.corrections.bySegment, {});
    assert.deepEqual(moved.review.map(item => item.previousSegmentId).sort(), [1, 3]);
    assert.doesNotMatch(canonicalTranscript(next, corrections).text, /אין כאב/);
  }
});

test("price does not depend on splitting, failures or resumes", () => {
  const rate = { rateUnits: 1_000_000n, basisQuantity: 60_000n };
  const single = chargeSavedPiece(emptyRecordingUsage(), { index: 0, startMs: 0, endMs: 60_000 }, rate).delta;
  let usage = emptyRecordingUsage();
  let total = 0n;
  const pieces = Array.from({ length: 6 }, (_, index) => ({ index, startMs: index * 10_000, endMs: (index + 1) * 10_000 }));
  for (const piece of [pieces[0]!, pieces[1]!, pieces[1]!, pieces[2]!, pieces[4]!, pieces[5]!, pieces[3]!]) {
    const charged = chargeSavedPiece(usage, piece, rate);
    usage = charged.usage;
    total += charged.delta;
  }
  assert.equal(single, 1_000_000n);
  assert.equal(total, single);
  const odd = [333, 333, 334].reduce((state, duration, index) => {
    const start = state.usage.chargedMs;
    const next = chargeSavedPiece(state.usage, { index, startMs: start, endMs: start + duration }, { rateUnits: 1n, basisQuantity: 1000n });
    return { usage: next.usage, total: state.total + next.delta };
  }, { usage: emptyRecordingUsage(), total: 0n });
  assert.equal(odd.total, cumulativeUsageDelta(0n, 1000n, 1n, 1000n));
  assert.throws(() => cumulativeUsageDelta(10n, 5n, 1n, 1n));
});

test("the project default provider starts at OpenAI and only accepts known providers", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-transcription-"));
  try {
    assert.equal((await readTranscriptionSettings(root)).defaultProvider, "openai");
    await setDefaultTranscriptionProvider(root, "azure");
    assert.equal((await readTranscriptionSettings(root)).defaultProvider, "azure");
    await assert.rejects(setDefaultTranscriptionProvider(root, "whisper"), /invalid_transcription_provider/);
    assert.equal((await readTranscriptionSettings(root)).defaultProvider, "azure");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("ffmpeg reports are parsed for duration, streams, silences and levels without touching the source", async () => {
  const report = "Input #0, mov,mp4\n  Duration: 00:01:02.50, start: 0.000\n  Stream #0:0[0x1](und): Video: h264\n  Stream #0:1[0x2](heb): Audio: aac (LC), 48000 Hz, stereo\n";
  assert.deepEqual(parseProbe(report), { durationMs: 62_500, hasAudio: true, hasVideo: true });
  assert.deepEqual(parseProbe("Duration: 00:00:05.00\n  Stream #0:0: Video: png"), { durationMs: 5_000, hasAudio: false, hasVideo: true });
  assert.deepEqual(parseSilenceMidpoints("[silencedetect] silence_start: 9.5\n[silencedetect] silence_end: 10.5 | silence_duration: 1\nsilence_start: 30\n"), [10_000]);
  assert.equal(parseMaxVolume("[Parsed_volumedetect_0] max_volume: -23.4 dB"), -23.4);
  assert.equal(parseMaxVolume("max_volume: -inf dB"), -Infinity);
  assert.equal(parseMaxVolume("nothing"), undefined);
  const args = pieceArguments("sources/a.mp4", { startMs: 20_000, endMs: 40_500 }, "piece.flac");
  assert.deepEqual(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 4), ["-ss", "20.000", "-t", "20.500"]);
  assert.equal(args.at(-1), "piece.flac");
  assert.ok(args.includes("-vn") && !args.includes("sources/a.mp4.tmp"));
  const failing = new AudioExtractor(async () => { throw new Error("spawn failed"); });
  assert.equal(await failing.maxVolume("x", { startMs: 0, endMs: 1 }), undefined);
});
