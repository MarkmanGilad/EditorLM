import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AudioExtractor, type FfmpegRunner } from "../src/transcription/audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway, type TranscriptionRequest, type TranscriptionResponse } from "../src/transcription/provider.js";
import { TranscriptionDeferred, TranscriptionWorker, type TranscriptionJob } from "../src/transcription/transcriptionWork.js";
import type { ProviderResult } from "../src/transcription/transcriptModel.js";

const fakeFfmpeg = (durationSeconds: number, options: { audio?: boolean; video?: boolean; maxVolume?: string } = {}): FfmpegRunner => async (args) => {
  if (args.includes("volumedetect")) return { code: 0, stderr: `max_volume: ${options.maxVolume ?? "-20.0"} dB` };
  if (args.some(arg => arg.startsWith("silencedetect"))) return { code: 0, stderr: "" };
  if (args.includes("flac")) { await writeFile(args.at(-1)!, `audio ${args[args.indexOf("-ss") + 1]}`); return { code: 0, stderr: "" }; }
  const streams = `${options.video ? "  Stream #0:0: Video: h264\n" : ""}${options.audio === false ? "" : "  Stream #0:1: Audio: aac, 48000 Hz\n"}`;
  return { code: 1, stderr: `  Duration: 00:00:${String(durationSeconds).padStart(2, "0")}.00, start: 0\n${streams}` };
};

class FakeGateway implements TranscriptionGateway {
  submits: TranscriptionRequest[] = [];
  acks: string[] = [];
  retained = new Map<string, TranscriptionResponse>();
  loseNextAnswer = false;
  constructor(private readonly reply: (request: TranscriptionRequest) => ProviderResult | TranscriptionGatewayError) {}
  async submit(request: TranscriptionRequest): Promise<TranscriptionResponse> {
    this.submits.push(request);
    const reply = this.reply(request);
    if (reply instanceof TranscriptionGatewayError) throw reply;
    const response = { status: "succeeded" as const, result: reply, resultSha256: request.sha256 };
    this.retained.set(request.jobId, response);
    if (this.loseNextAnswer) { this.loseNextAnswer = false; throw new TranscriptionGatewayError("transcription_unavailable", true); }
    return response;
  }
  async poll(jobId: string): Promise<TranscriptionResponse> {
    const retained = this.retained.get(jobId);
    if (!retained) throw new TranscriptionGatewayError("transcription_request_not_found");
    return retained;
  }
  async acknowledge(jobId: string): Promise<{ status: "acknowledged" }> { this.acks.push(jobId); this.retained.delete(jobId); return { status: "acknowledged" }; }
}

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "editorlm-transcribe-"));
  await mkdir(join(root, "sources", "meetings"), { recursive: true });
  await writeFile(join(root, "sources", "meetings", "committee.mp4"), "synthetic media");
  return root;
}

const job = (root: string, extra: Partial<TranscriptionJob> = {}): TranscriptionJob => ({ projectRoot: root, sourcePath: "sources/meetings/committee.mp4",
  sourceId: "src-1", mediaSha256: "a".repeat(64), provider: "openai", purpose: "active", language: "he", locale: "he", ...extra });

test("a recording is planned, transcribed piece by piece, saved before acknowledgement and published visibly", async () => {
  const root = await project();
  try {
    const gateway = new FakeGateway(request => ({ phrases: [{ text: `קטע ${request.bytes.toString().split(" ")[1]}` }] }));
    const outcome = await new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(50, { video: true }))).advance(job(root));
    assert.equal(outcome.complete, true);
    assert.deepEqual(gateway.submits.map(request => [request.durationMs, request.mediaType, request.provider]),
      [[30_000, "audio/flac", "openai"], [20_000, "audio/flac", "openai"]]);
    assert.equal(gateway.acks.length, 2);
    assert.equal(new Set(gateway.submits.map(request => request.recordingId)).size, 1);
    const visible = await readFile(join(root, "work", "transcripts", "meetings", "committee.mp4.md"), "utf8");
    assert.match(visible, /^\[#1 00:00:00–00:00:30\] קטע 0\.000$/m);
    assert.match(visible, /פס הקול בלבד/);
    assert.match(outcome.canonical.text, /\[#2 00:00:30–00:00:50\] קטע 30\.000/);
    assert.deepEqual(outcome.canonical.entries.map(entry => entry.sourceLocation), ["time[0-30000]", "time[30000-50000]"]);
    // Nothing is sent again on a later wake.
    await new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(50))).advance(job(root));
    assert.equal(gateway.submits.length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a lost answer after the provider finished is recovered from the gateway without sending audio again", async () => {
  const root = await project();
  try {
    const gateway = new FakeGateway(() => ({ phrases: [{ text: "שלום" }] }));
    gateway.loseNextAnswer = true;
    let now = 1_000;
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20)), () => now);
    await assert.rejects(worker.advance(job(root)), TranscriptionDeferred);
    assert.equal(gateway.acks.length, 0);
    now += 60_000;
    const outcome = await worker.advance(job(root));
    assert.equal(outcome.complete, true);
    assert.equal(gateway.submits.length, 1);
    assert.equal(gateway.acks.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("user corrections in the visible file are absorbed; unattributable edits leave the file untouched", async () => {
  const root = await project();
  try {
    const gateway = new FakeGateway(() => ({ phrases: [{ text: "יש כאב" }] }));
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20)));
    await worker.advance(job(root));
    const file = join(root, "work", "transcripts", "meetings", "committee.mp4.md");
    await writeFile(file, (await readFile(file, "utf8")).replace("יש כאב", "אין כאב"));
    const corrected = await worker.advance(job(root));
    assert.match(corrected.canonical.text, /\] אין כאב$/m);
    assert.equal(corrected.canonical.entries[0]!.textOrigin, "user_supplied");
    const damaged = (await readFile(file, "utf8")).replace("[#1 00:00:00–00:00:20]", "[#1 00:00:05–00:00:20]");
    await writeFile(file, damaged);
    const outcome = await worker.advance(job(root));
    assert.deepEqual(outcome.rejectedEdits.map(edit => edit.kind), ["time_changed"]);
    assert.equal(await readFile(file, "utf8"), damaged);
    assert.match(outcome.canonical.text, /אין כאב/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejected audio becomes a visible gap, silence is covered, and comparison transcripts live apart", async () => {
  const root = await project();
  try {
    const gateway = new FakeGateway(request => request.durationMs === 30_000 ? new TranscriptionGatewayError("transcription_audio_rejected") : { phrases: [] });
    const outcome = await new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(50, { maxVolume: "-70.0" }))).advance(job(root));
    assert.equal(outcome.complete, false);
    assert.deepEqual(outcome.transcript.pieces.map(piece => piece.status), ["failed", "silence"]);
    assert.equal(gateway.acks.length, 1);
    const azure = new FakeGateway(() => ({ phrases: [{ text: "שלום", startMs: 100, endMs: 900, speaker: "1" }] }));
    const comparison = await new TranscriptionWorker(azure, new AudioExtractor(fakeFfmpeg(20)))
      .advance(job(root, { provider: "azure", purpose: "comparison" }));
    assert.equal(comparison.visiblePath, "work/transcripts/compare/meetings/committee.mp4.azure.md");
    assert.match(await readFile(join(root, comparison.visiblePath), "utf8"), /תמליל השוואה[\s\S]*Microsoft Azure[\s\S]*\[#1 00:00:00–00:00:01\] 1: שלום/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("media without an audio track is refused before anything is sent", async () => {
  const root = await project();
  try {
    const gateway = new FakeGateway(() => ({ phrases: [] }));
    await assert.rejects(new TranscriptionWorker(gateway, new AudioExtractor(fakeFfmpeg(20, { audio: false, video: true }))).advance(job(root)), /no_audio_track/);
    assert.equal(gateway.submits.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("promoting a comparison keeps exact corrections, returns the rest for review, and sends nothing again", async () => {
  const root = await project();
  try {
    const openai = new FakeGateway(() => ({ phrases: [{ text: "יש כאב" }] }));
    const worker = new TranscriptionWorker(openai, new AudioExtractor(fakeFfmpeg(20)));
    await worker.advance(job(root));
    const file = join(root, "work", "transcripts", "meetings", "committee.mp4.md");
    await writeFile(file, (await readFile(file, "utf8")).replace("יש כאב", "אין כאב"));
    const azure = new FakeGateway(() => ({ phrases: [{ text: "יש כאב חזק", startMs: 0, endMs: 20_000, speaker: "1" }] }));
    await new TranscriptionWorker(azure, new AudioExtractor(fakeFfmpeg(20))).advance(job(root, { provider: "azure", purpose: "comparison" }));
    const promoted = await new TranscriptionWorker(azure, new AudioExtractor(fakeFfmpeg(20))).promote(job(root), job(root, { provider: "azure" }));
    assert.equal(azure.submits.length, 1);
    assert.equal(promoted.review.length, 1);
    assert.match(await readFile(file, "utf8"), /Microsoft Azure[\s\S]*\] 1: יש כאב חזק/);
    // Promotion reuses the saved recording: advancing the active job afterwards sends nothing.
    await new TranscriptionWorker(azure, new AudioExtractor(fakeFfmpeg(20))).advance(job(root, { provider: "azure" }));
    assert.equal(azure.submits.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
