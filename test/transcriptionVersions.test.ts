import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { AudioExtractor, type FfmpegRunner } from "../src/transcription/audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway, type TranscriptionRequest, type TranscriptionResponse } from "../src/transcription/provider.js";
import { configureTranscription } from "../src/transcription/transcriptionTools.js";
import { TranscriptionWorker, type TranscriptionJob } from "../src/transcription/transcriptionWork.js";
import { resolveTranscriptRange } from "../src/transcription/mediaLink.js";
import { readRecordingMarker } from "../src/transcription/visibleTranscript.js";

const fakeFfmpeg = (durationSeconds: number): FfmpegRunner => async (args) => {
  if (args.includes("volumedetect")) return { code: 0, stderr: "max_volume: -20.0 dB" };
  if (args.some(arg => arg.startsWith("silencedetect"))) return { code: 0, stderr: "" };
  if (args.includes("flac")) { await fs.writeFile(args.at(-1)!, `audio ${args[args.indexOf("-ss") + 1]}`); return { code: 0, stderr: "" }; }
  return { code: 1, stderr: `  Duration: 00:00:${String(durationSeconds).padStart(2, "0")}.00, start: 0\n  Stream #0:1: Audio: aac, 48000 Hz\n` };
};

/** Replies with whatever the current recording "says", and can fail settlement on demand. */
class Gateway implements TranscriptionGateway {
  says = "version A";
  acks: string[] = [];
  ackFailures: TranscriptionGatewayError[] = [];
  async submit(request: TranscriptionRequest): Promise<TranscriptionResponse> {
    return { status: "succeeded", result: { phrases: [{ text: this.says }] }, resultSha256: request.sha256 };
  }
  async poll(): Promise<TranscriptionResponse> { throw new TranscriptionGatewayError("transcription_request_not_found"); }
  async acknowledge(jobId: string): Promise<{ status: "acknowledged" }> {
    this.acks.push(jobId);
    const failure = this.ackFailures.shift();
    if (failure) throw failure;
    return { status: "acknowledged" };
  }
}

async function project(): Promise<string> {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-transcript-versions-"));
  await fs.mkdir(path.join(root, "sources", "meetings"), { recursive: true });
  await fs.writeFile(path.join(root, "sources", "meetings", "committee.mp4"), "synthetic media");
  return root;
}

const job = (root: string, sha: string): TranscriptionJob => ({ projectRoot: root, sourcePath: "sources/meetings/committee.mp4",
  sourceId: "src-1", mediaSha256: sha.repeat(64), provider: "openai", purpose: "active", locale: "en" });
const visible = (root: string) => path.join(root, "work", "transcripts", "meetings", "committee.mp4.md");

test("a replaced recording never inherits the earlier version's transcript as user corrections", async () => {
  const root = await project();
  try {
    const gateway = new Gateway();
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20)));
    await worker.advance(job(root, "a"));
    assert.equal(readRecordingMarker(await fs.readFile(visible(root), "utf8"))?.mediaSha256, "a".repeat(64));

    // Same name, same duration, different recording; the visible file was not edited.
    gateway.says = "version B";
    const replaced = await worker.advance(job(root, "b"));
    assert.match(replaced.canonical.text, /version B/);
    assert.doesNotMatch(replaced.canonical.text, /version A/);
    assert.ok(replaced.canonical.entries.every(entry => entry.textOrigin !== "user_supplied"));
    assert.equal(replaced.previousVersionCopy, undefined);
    assert.equal(readRecordingMarker(await fs.readFile(visible(root), "utf8"))?.mediaSha256, "b".repeat(64));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("edits made to an earlier version's transcript go back to that version, or are kept aside, never onto the new one", async () => {
  const root = await project();
  try {
    const gateway = new Gateway();
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20)));
    await worker.advance(job(root, "a"));
    await fs.writeFile(visible(root), (await fs.readFile(visible(root), "utf8")).replace("version A", "corrected A"));
    gateway.says = "version B";
    const b = await worker.advance(job(root, "b"));
    assert.match(b.canonical.text, /version B/);
    assert.doesNotMatch(b.canonical.text, /corrected A/);
    assert.equal(b.previousVersionCopy, undefined);
    // Back to recording A: its own correction is still there.
    const a = await worker.advance(job(root, "a"));
    assert.match(a.canonical.text, /corrected A/);

    // A damaged earlier transcript cannot be attributed anywhere: it is copied aside unchanged.
    await fs.writeFile(visible(root), (await fs.readFile(visible(root), "utf8")).replace("[#1 00:00:00", "[#1 00:00:01") + "\n");
    const damaged = await fs.readFile(visible(root), "utf8");
    const again = await worker.advance(job(root, "b"));
    assert.equal(again.previousVersionCopy, `work/transcripts/meetings/committee.mp4.previous-${"a".repeat(8)}.md`);
    assert.equal(await fs.readFile(path.join(root, ...again.previousVersionCopy!.split("/")), "utf8"), damaged);
    assert.match(again.canonical.text, /version B/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a result saved before the gateway confirmed settlement is settled again from the local journal", async () => {
  const root = await project();
  try {
    const gateway = new Gateway();
    gateway.ackFailures.push(new TranscriptionGatewayError("transcription_unavailable", true));
    let now = 1_000;
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20)), () => now);
    const first = await worker.advance(job(root, "a"));
    assert.equal(first.complete, true);
    assert.equal(first.settlementPending, true);
    assert.equal(gateway.acks.length, 1);
    now += 600_000;
    const second = await worker.advance(job(root, "a"));
    assert.equal(second.settlementPending, false);
    assert.equal(gateway.acks.length, 2);
    await worker.advance(job(root, "a"));
    assert.equal(gateway.acks.length, 2, "a confirmed result is not settled twice");

    // A definite refusal is recorded once and never damages the saved transcript.
    const other = await project();
    try {
      gateway.ackFailures.push(new TranscriptionGatewayError("transcription_request_invalid"));
      const refused = await new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20)), () => now).advance(job(other, "c"));
      assert.equal(refused.settlementPending, false);
      assert.match(refused.canonical.text, /version A/);
    } finally { await fs.rm(other, { recursive: true, force: true }); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("saving the transcript publishes the correction for search; playback from an old transcript warns", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-transcript-save-"));
  const gateway = new Gateway();
  gateway.says = "יש כאב";
  configureTranscription(gateway, new AudioExtractor(fakeFfmpeg(20)));
  try {
    await initializeTestProject(root);
    await fs.mkdir(path.join(root, "sources", "meetings"), { recursive: true });
    const media = path.join(root, "sources", "meetings", "committee.mp4");
    await fs.writeFile(media, "synthetic media");
    await processExistingBasicTextSources(root);
    const source = "sources/meetings/committee.mp4";
    const service = new ManagedToolService(root, async () => {});
    await service.transcribeSource(source, { provider: "openai" });
    const canonical = async () => {
      const record = (await readSourceRegistry(root)).sources[source]!;
      return { text: await fs.readFile(path.join(root, ...String(record.lastProcessed!.parsedTextPath).split("/")), "utf8"), path: record.lastProcessed!.parsedTextPath };
    };
    assert.match((await canonical()).text, /יש כאב/);

    // The user saves a correction; only the save handler runs, no further transcription call.
    const relative = "work/transcripts/meetings/committee.mp4.md";
    await fs.writeFile(visible(root), (await fs.readFile(visible(root), "utf8")).replace("יש כאב", "אין כאב"));
    const applied = await service.applyTranscriptEdits(relative);
    assert.equal(applied.status, "applied");
    const after = await canonical();
    assert.match(after.text, /אין כאב/);
    assert.doesNotMatch(after.text, /יש כאב/);
    // EditorLM's own rewrite of the file is not a new revision.
    assert.equal((await service.applyTranscriptEdits(relative) as any).publication.unchanged, true);
    assert.equal((await canonical()).path, after.path);
    assert.equal((await service.applyTranscriptEdits("work/transcripts/compare/meetings/committee.mp4.azure.md")).status, "not_active_transcript");

    // Playback and clips from this transcript use the recording it names.
    const marker = readRecordingMarker(await fs.readFile(visible(root), "utf8"))!;
    const range = { sourceId: marker.sourceId, mediaSha256: marker.mediaSha256, startMs: 0, endMs: 5_000 };
    assert.equal((await resolveTranscriptRange(root, range)).status, "current");
    await fs.writeFile(media, "replacement media");
    await processExistingBasicTextSources(root);
    assert.equal((await resolveTranscriptRange(root, range)).status, "version_changed");
    // The old transcript is not republished onto the new recording.
    assert.equal((await service.applyTranscriptEdits(relative)).status, "not_transcribed");
  } finally {
    configureTranscription(undefined);
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
});
