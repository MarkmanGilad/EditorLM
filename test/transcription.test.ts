import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalIsCurrent, canonicalTranscript, clockRange, listeningApproval, parseTimeLocation, plannedTranscript,
  rebaseCorrections, segmentsToSend, transcriptCompletion, withSegmentResult, type Transcript,
} from "../src/transcription/transcriptModel.js";
import { readVisibleTranscriptEdits, renderVisibleTranscript, visibleTranscriptPath } from "../src/transcription/visibleTranscript.js";
import { chargeSavedSegment, cumulativeUsageDelta, emptyRecordingUsage } from "../src/transcription/transcriptionBilling.js";
import { planSegments } from "../src/transcription/segmentation.js";
import { ScriptedTranscriptionProvider } from "../src/transcription/provider.js";

const media = "a".repeat(64);
const base = { sourcePath: "sources/meetings/committee.mp4", sourceId: "src-1", mediaSha256: media, durationMs: 60_000, audioTrackOnly: true };
const loud = { level: { maxVolumeDb: -12 }, silenceThresholdDb: -50 };

function transcribed(texts: string[], windows = [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 40_000 }, { startMs: 40_000, endMs: 60_000 }]): Transcript {
  let transcript = plannedTranscript(base, windows);
  texts.forEach((text, index) => { transcript = withSegmentResult(transcript, index + 1, { result: { text }, ...loud }); });
  return transcript;
}

test("segmentation covers the recording, cuts at silence near the target and never exceeds the maximum", () => {
  const windows = planSegments(95_000, [18_000, 41_000, 70_000]);
  assert.deepEqual(windows, [{ startMs: 0, endMs: 18_000 }, { startMs: 18_000, endMs: 41_000 }, { startMs: 41_000, endMs: 70_000 }, { startMs: 70_000, endMs: 95_000 }]);
  const forced = planSegments(70_000, []);
  assert.deepEqual(forced.map(window => window.endMs), [30_000, 60_000, 70_000]);
  for (const window of [...windows, ...forced]) assert.ok(window.endMs - window.startMs <= 30_000);
  assert.throws(() => plannedTranscript(base, [{ startMs: 0, endMs: 30_000 }]), /cover/);
});

test("the visible transcript names the source, marks automatic text and audio-only video, and mirrors the source path", () => {
  const transcript = transcribed(["יש כאב בגב", "שנייה", "שלישית"]);
  const visible = renderVisibleTranscript(transcript, undefined, "he");
  assert.match(visible, /sources\/meetings\/committee\.mp4/);
  assert.match(visible, /תמלול אוטומטי, לא אומת/);
  assert.match(visible, /פס הקול בלבד/);
  assert.match(visible, /^\[#1 00:00:00–00:00:20\] יש כאב בגב$/m);
  assert.equal(visibleTranscriptPath("sources/meetings/committee.mp4"), "work/transcripts/meetings/committee.mp4.md");
  assert.throws(() => visibleTranscriptPath("sources/../secret.mp3"));
  assert.throws(() => visibleTranscriptPath("work/a.mp3"));
});

test("a word correction flows into canonical text with the same recording, segment and full time range", () => {
  const transcript = transcribed(["יש כאב בגב", "שנייה", "שלישית"]);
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
  // Re-reading the corrected file is stable; reverting to machine text removes the correction.
  const again = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, result.corrections, "he"), transcript, result.corrections, "he");
  assert.deepEqual(again.changedSegmentIds, []);
  const reverted = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, undefined, "he"), transcript, result.corrections, "he");
  assert.deepEqual(reverted.corrections.bySegment, {});
});

test("the shown range contains a sentence at the end of a segment", () => {
  assert.equal(clockRange({ startMs: 12_400, endMs: 29_100 }), "00:00:12–00:00:30");
});

test("overlapping speech: a correction changes only the speaker line it was written in", () => {
  let transcript = plannedTranscript(base, [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 40_000 }, { startMs: 40_000, endMs: 60_000 }]);
  // Two speakers share one time window in a provider that labels speakers.
  transcript = { ...transcript, segments: [
    { id: 1, startMs: 0, endMs: 20_000, status: "transcribed", machineText: "יש כאב", speaker: "דובר A" },
    { id: 2, startMs: 0, endMs: 20_000, status: "transcribed", machineText: "יש כאב", speaker: "דובר B" },
    { id: 3, startMs: 20_000, endMs: 60_000, status: "transcribed", machineText: "סוף" },
  ] };
  const visible = renderVisibleTranscript(transcript, undefined);
  const edited = visible.replace("[#2 00:00:00–00:00:20] דובר B: יש כאב", "[#2 00:00:00–00:00:20] דובר B: אין כאב");
  const result = readVisibleTranscriptEdits(edited, transcript, undefined);
  assert.deepEqual(result.changedSegmentIds, [2]);
  // Reopening: the saved corrections re-render identically and still touch only speaker B.
  const reopened = renderVisibleTranscript(transcript, result.corrections);
  assert.match(reopened, /\[#1 00:00:00–00:00:20\] דובר A: יש כאב/);
  assert.match(reopened, /\[#2 00:00:00–00:00:20\] דובר B: אין כאב/);
  assert.deepEqual(readVisibleTranscriptEdits(reopened, transcript, result.corrections).changedSegmentIds, []);
});

test("edits that cannot be attributed are rejected and never applied", () => {
  const transcript = transcribed(["one", "two", "three"]);
  const visible = renderVisibleTranscript(transcript, undefined);
  const damaged = visible
    .replace("[#1 00:00:00–00:00:20] one", "[#1 00:00:01–00:00:20] uno")
    .replace("[#2 00:00:20–00:00:40] two", "[2 00:00:20 two edited")
    .replace("[#3 00:00:40–00:01:00] three", "[#3 00:00:40–00:01:00] three\n[#3 00:00:40–00:01:00] again\n[#9 00:00:40–00:01:00] new");
  const result = readVisibleTranscriptEdits(damaged, transcript, undefined);
  assert.deepEqual(result.changedSegmentIds, []);
  assert.deepEqual(result.rejected.map(item => item.kind), ["time_changed", "damaged_prefix", "duplicate_segment", "unknown_segment"]);
  // Deleting a line changes nothing.
  assert.deepEqual(readVisibleTranscriptEdits(visible.replace(/^\[#2 .*$/m, ""), transcript, undefined).changedSegmentIds, []);
});

test("partial transcription shows the exact gap, blocks completion and resumes only that window", () => {
  let transcript = plannedTranscript(base, [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 40_000 }, { startMs: 40_000, endMs: 60_000 }]);
  transcript = withSegmentResult(transcript, 1, { result: { text: "יש כאב" }, ...loud });
  transcript = withSegmentResult(transcript, 2, { failure: "provider_unavailable" });
  transcript = withSegmentResult(transcript, 3, { result: { text: "סוף" }, ...loud });
  assert.match(renderVisibleTranscript(transcript, undefined, "he"), /^\[#2 00:00:20–00:00:40\] — לא תומלל \(provider_unavailable\)$/m);
  assert.deepEqual(transcriptCompletion(transcript).openGaps.map(segment => segment.id), [2]);
  assert.deepEqual(segmentsToSend(transcript).map(segment => segment.id), [2]);
  const corrections = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, undefined).replace("יש כאב", "אין כאב"), transcript, undefined).corrections;
  // A late duplicate result for a finished segment does not overwrite it.
  transcript = withSegmentResult(transcript, 1, { result: { text: "other" }, ...loud });
  transcript = withSegmentResult(transcript, 2, { result: { text: "אמצע" }, ...loud });
  assert.equal(transcriptCompletion(transcript).complete, true);
  assert.match(canonicalTranscript(transcript, corrections).text, /\[#1 00:00:00–00:00:20\] אין כאב\n\[#2 00:00:20–00:00:40\] אמצע/);
});

test("empty results: measured silence is covered, sound or an unmeasured window stays a visible gap", () => {
  let transcript = plannedTranscript(base, [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 40_000 }, { startMs: 40_000, endMs: 60_000 }]);
  transcript = withSegmentResult(transcript, 1, { result: { text: "  " }, level: { maxVolumeDb: -70 }, silenceThresholdDb: -50 });
  transcript = withSegmentResult(transcript, 2, { result: { text: "" }, level: { maxVolumeDb: -30 }, silenceThresholdDb: -50 });
  transcript = withSegmentResult(transcript, 3, { result: { text: "" }, level: {}, silenceThresholdDb: -50 });
  assert.deepEqual(transcript.segments.map(segment => segment.status), ["silence", "unclear_audio", "unclear_audio"]);
  const visible = renderVisibleTranscript(transcript, undefined, "he");
  assert.match(visible, /^\[#1 00:00:00–00:00:20\] \(שקט\)$/m);
  assert.match(visible, /^\[#2 00:00:20–00:00:40\] — לא זוהה דיבור; ייתכן דיבור חלש$/m);
  assert.equal(transcriptCompletion(transcript).complete, false);
  assert.equal(transcriptCompletion(transcript, [2, 3]).complete, true);
  assert.equal(canonicalTranscript(transcript).text, "");
  // A gap line is not editable text.
  const typed = visible.replace("(שקט)", "מישהו דיבר");
  assert.deepEqual(readVisibleTranscriptEdits(typed, transcript, undefined, "he").rejected.map(item => item.kind), ["not_editable"]);
});

test("listening approval is bound to the source, the media bytes, the window, the wording and the speaker", () => {
  const transcript = transcribed(["יש כאב", "שנייה", "שלישית"]);
  const approval = listeningApproval(transcript, 1);
  assert.equal(approvalIsCurrent(approval, transcript), true);
  const corrected = readVisibleTranscriptEdits(renderVisibleTranscript(transcript, undefined).replace("יש כאב", "אין כאב"), transcript, undefined).corrections;
  assert.equal(approvalIsCurrent(approval, transcript, corrected), false);
  assert.equal(approvalIsCurrent(approval, { ...transcript, mediaSha256: "b".repeat(64) }), false);
  assert.equal(approvalIsCurrent(approval, { ...transcript, sourceId: "src-2" }), false);
  assert.equal(approvalIsCurrent({ ...approval, text: "forged" }, transcript), false);
});

test("re-transcription keeps corrections on unchanged windows and sends moved or replaced-media corrections to review", () => {
  const previous = transcribed(["יש כאב", "שנייה", "שלישית"]);
  const corrections = readVisibleTranscriptEdits(renderVisibleTranscript(previous, undefined)
    .replace("יש כאב", "אין כאב").replace("שלישית", "שלוש"), previous, undefined).corrections;
  const same = transcribed(["יש  כאב", "שנייה", "שלישי"], [{ startMs: 0, endMs: 20_000 }, { startMs: 20_000, endMs: 45_000 }, { startMs: 45_000, endMs: 60_000 }]);
  const rebased = rebaseCorrections(previous, corrections, same);
  assert.deepEqual(Object.keys(rebased.corrections.bySegment), ["1"]);
  assert.equal(rebased.corrections.bySegment["1"]!.text, "אין כאב");
  assert.deepEqual(rebased.review.map(item => item.previousSegmentId), [3]);
  const replaced = { ...transcribed(["יש כאב", "שנייה", "שלישית"]), mediaSha256: "b".repeat(64) };
  const afterReplacement = rebaseCorrections(previous, corrections, replaced);
  assert.deepEqual(afterReplacement.corrections.bySegment, {});
  assert.deepEqual(afterReplacement.review.map(item => item.previousSegmentId).sort(), [1, 3]);
  // Corrections bound to other media bytes never apply.
  assert.doesNotMatch(canonicalTranscript(replaced, corrections).text, /אין כאב/);
});

test("price does not depend on splitting, failures or resumes", () => {
  // One credit (1,000,000 units) per minute.
  const rate = { rateUnits: 1_000_000n, basisQuantity: 60_000n };
  const whole = chargeSavedSegment(emptyRecordingUsage(), { id: 1, startMs: 0, endMs: 60_000 }, rate).delta;
  let usage = emptyRecordingUsage();
  let total = 0n;
  const pieces = Array.from({ length: 6 }, (_, index) => ({ id: index + 1, startMs: index * 10_000, endMs: (index + 1) * 10_000 }));
  // Piece 4 fails first and is resumed last; piece 2 is saved twice by a retried acknowledgement.
  for (const piece of [pieces[0]!, pieces[1]!, pieces[1]!, pieces[2]!, pieces[4]!, pieces[5]!, pieces[3]!]) {
    const charged = chargeSavedSegment(usage, piece, rate);
    usage = charged.usage;
    total += charged.delta;
  }
  assert.equal(whole, 1_000_000n);
  assert.equal(total, whole);
  // Odd durations never accumulate per-piece rounding.
  const odd = [333, 333, 334].reduce((state, duration, index) => {
    const start = state.usage.chargedMs;
    const next = chargeSavedSegment(state.usage, { id: index + 1, startMs: start, endMs: start + duration }, { rateUnits: 1n, basisQuantity: 1000n });
    return { usage: next.usage, total: state.total + next.delta };
  }, { usage: emptyRecordingUsage(), total: 0n });
  assert.equal(odd.total, cumulativeUsageDelta(0n, 1000n, 1n, 1000n));
  assert.throws(() => cumulativeUsageDelta(10n, 5n, 1n, 1n));
});

test("the scripted provider returns the shared result shape and reports failures", async () => {
  const provider = new ScriptedTranscriptionProvider([{ text: "שלום" }, new Error("provider_unavailable")]);
  assert.equal(provider.speakers, false);
  assert.deepEqual(await provider.transcribe(), { text: "שלום" });
  await assert.rejects(provider.transcribe(), /provider_unavailable/);
});
