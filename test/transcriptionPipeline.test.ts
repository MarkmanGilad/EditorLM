import { estimatedCredits } from "../src/transcription/transcriptionTools.js";
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, canonicalValid } from "../src/sources/sourceRegistry.js";
import { enqueueAutomaticSourceExtraction } from "../src/sources/automaticSourceExtraction.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { getSourceFormat, isSupportedSourcePath } from "../src/shared/sourceFormats.js";
import { AudioExtractor, type FfmpegRunner } from "../src/transcription/audioExtraction.js";
import type { TranscriptionGateway, TranscriptionRequest, TranscriptionResponse } from "../src/transcription/provider.js";
import { configureTranscription } from "../src/transcription/transcriptionTools.js";
import { loadEmbeddableSources } from "../src/embedding/projectCorpus.js";
import { chunkSource } from "../src/embedding/chunker.js";

const fakeFfmpeg = (durationSeconds: number): FfmpegRunner => async (args) => {
  if (args.includes("volumedetect")) return { code: 0, stderr: "max_volume: -20.0 dB" };
  if (args.some(arg => arg.startsWith("silencedetect"))) return { code: 0, stderr: "" };
  if (args.includes("flac")) { await fs.writeFile(args.at(-1)!, `audio ${args[args.indexOf("-ss") + 1]}`); return { code: 0, stderr: "" }; }
  return { code: 1, stderr: `  Duration: 00:00:${String(durationSeconds).padStart(2, "0")}.00, start: 0\n  Stream #0:0: Video: h264\n  Stream #0:1: Audio: aac, 48000 Hz\n` };
};

class FakeGateway implements TranscriptionGateway {
  submits: TranscriptionRequest[] = [];
  async submit(request: TranscriptionRequest): Promise<TranscriptionResponse> {
    this.submits.push(request);
    const offset = request.bytes.toString().split(" ")[1];
    const result = request.provider === "azure"
      ? { phrases: [{ text: `azure ${offset}`, startMs: 0, endMs: request.durationMs, speaker: "1" }] }
      : { phrases: [{ text: `openai ${offset}` }] };
    return { status: "succeeded", result, resultSha256: "b".repeat(64) };
  }
  async poll(): Promise<TranscriptionResponse> { throw Object.assign(new (await import("../src/transcription/provider.js")).TranscriptionGatewayError("transcription_request_not_found")); }
  async acknowledge(): Promise<{ status: "acknowledged" }> { return { status: "acknowledged" }; }
}

test("media sources register as recordings and are never sent to local text extraction", () => {
  for (const file of ["sources/a.mp3", "sources/b.MP4", "sources/c.m4a", "sources/d.webm"]) {
    assert.equal(isSupportedSourcePath(file), true);
    assert.equal(getSourceFormat(file), "media");
  }
});

test("a recording is transcribed, published with time locations, and a comparison waits for an approved price", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-transcription-pipeline-"));
  const gateway = new FakeGateway();
  configureTranscription(gateway, new AudioExtractor(fakeFfmpeg(50)));
  try {
    await initializeTestProject(root);
    await fs.mkdir(path.join(root, "sources", "meetings"), { recursive: true });
    await fs.writeFile(path.join(root, "sources", "meetings", "committee.mp4"), "synthetic media");
    await processExistingBasicTextSources(root);
    assert.equal(await enqueueAutomaticSourceExtraction(root), 0);
    const source = "sources/meetings/committee.mp4";
    assert.equal((await readSourceRegistry(root)).sources[source]!.extractionRequest, undefined);
    const service = new ManagedToolService(root, async () => {});
    await assert.rejects(service.extractSource(source), /editorlm_transcribe_source/);

    const choice = await service.transcribeSource(source, {}) as any;
    assert.equal(choice.status, "provider_required");
    assert.deepEqual(choice.providers, ["openai", "azure"]);
    assert.equal(gateway.submits.length, 0);
    const active = await service.transcribeSource(source, { provider: "openai" }) as any;
    assert.equal(active.status, "transcribed");
    assert.equal(active.provider, "openai");
    assert.equal(active.publication.complete, true);
    assert.equal(gateway.submits.length, 2);
    let record = (await readSourceRegistry(root)).sources[source]!;
    assert.equal(record.format, "media");
    assert.equal(await canonicalValid(root, source, record), true);
    const map = JSON.parse(await fs.readFile(path.join(root, record.lastProcessed.locationMapPath), "utf8"));
    assert.deepEqual(map.entries.map((entry: any) => entry.sourceLocation), ["time[0-30000]", "time[30000-50000]"]);
    const [embeddable] = await loadEmbeddableSources(root, [source]);
    const chunks = chunkSource(embeddable!);
    assert.ok(chunks.some(chunk => chunk.sourceLocations.includes("time[0-30000]")));

    const estimate = await service.transcribeSource(source, { provider: "azure", purpose: "comparison" }) as any;
    assert.equal(estimate.status, "confirmation_required");
    assert.equal(estimate.estimatedTokens, null);
    await assert.rejects(service.transcribeSource(source, { provider: "azure", purpose: "comparison", confirmCost: true }), /transcription_provider_unpriced|No price/);
    assert.equal(gateway.submits.length, 2);

    await assert.rejects(service.selectActiveTranscript(source, "azure"), /comparison transcript/);
    await service.setTranscriptionProvider("azure");
    assert.equal((await service.transcriptionStatus() as any).defaultProvider, "azure");
    record = (await readSourceRegistry(root)).sources[source]!;
    assert.match(await fs.readFile(path.join(root, record.lastProcessed.parsedTextPath), "utf8"), /openai 0\.000/);
  } finally {
    configureTranscription(undefined);
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("quotes use the selected provider's microcredit rate and round once for the recording", () => {
  assert.equal(estimatedCredits("1000000", 5244), "0.0874");
  assert.equal(estimatedCredits("1000000", 60000), "1");
  assert.equal(estimatedCredits("1000000", 1), "0.000017");
  assert.equal(estimatedCredits("2500000", 120000), "5");
  assert.throws(() => estimatedCredits("0", 10));
});
