import { splitDesktopEvidenceQuery } from "../src/integrations/pdfPageNavigation.js";
import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { inspectCanonicalTextReadiness } from "../src/sources/canonicalTextReadiness.js";
import { getSourceLineMetadata } from "../src/sources/sourceText.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { AudioExtractor, type FfmpegRunner } from "../src/transcription/audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway, type TranscriptionRequest, type TranscriptionResponse } from "../src/transcription/provider.js";
import { configureTranscription } from "../src/transcription/transcriptionTools.js";
import { buildMediaRangeLink, parseMediaRangeQuery, resolveMediaRangeLink } from "../src/transcription/mediaLink.js";
import { clipArguments, clipFileName, exportClip, readClipRecords } from "../src/transcription/clipExport.js";
import { sourceOfTranscriptPath, transcriptLineRanges } from "../src/transcription/visibleTranscript.js";

const fakeFfmpeg = (durationSeconds: number): FfmpegRunner => async (args) => {
  if (args.includes("volumedetect")) return { code: 0, stderr: "max_volume: -20.0 dB" };
  if (args.some(arg => arg.startsWith("silencedetect"))) return { code: 0, stderr: "" };
  if (args.includes("flac")) { await fs.writeFile(args.at(-1)!, `audio ${args[args.indexOf("-ss") + 1]}`); return { code: 0, stderr: "" }; }
  return { code: 1, stderr: `  Duration: 00:00:${String(durationSeconds).padStart(2, "0")}.00, start: 0\n  Stream #0:0: Video: h264\n  Stream #0:1: Audio: aac, 48000 Hz\n` };
};

const gateway: TranscriptionGateway = {
  async submit(request: TranscriptionRequest): Promise<TranscriptionResponse> {
    return { status: "succeeded", result: { phrases: [{ text: `שלום ${request.bytes.toString().split(" ")[1]}` }] }, resultSha256: "c".repeat(64) };
  },
  async poll(): Promise<TranscriptionResponse> { throw new TranscriptionGatewayError("transcription_request_not_found"); },
  async acknowledge() { return { status: "acknowledged" as const }; },
};

test("recording links carry identity, version and range, and reject anything else", () => {
  const link = buildMediaRangeLink({ sourceId: "src-1", versionId: "v-1" }, 751_000, 765_000);
  assert.equal(link, "vscode://editorlm.editorlm/open-media?sourceId=src-1&versionId=v-1&start=751000&end=765000");
  assert.deepEqual(parseMediaRangeQuery(new URL(link).search.slice(1)), { sourceId: "src-1", versionId: "v-1", startMs: 751_000, endMs: 765_000 });
  for (const query of ["sourceId=a&versionId=b&start=5&end=5", "sourceId=a&versionId=b&start=1&end=2&path=x", "sourceId=a/b&versionId=b&start=1&end=2", "sourceId=a&versionId=b&start=-1&end=2"]) {
    assert.throws(() => parseMediaRangeQuery(query), /Invalid recording link/);
  }
});

test("transcript files map back to their recording and expose each line's range", () => {
  assert.equal(sourceOfTranscriptPath("work/transcripts/meetings/committee.mp4.md"), "sources/meetings/committee.mp4");
  assert.equal(sourceOfTranscriptPath("work/transcripts/compare/meetings/committee.mp4.azure.md"), "sources/meetings/committee.mp4");
  assert.equal(sourceOfTranscriptPath("work/notes.md"), undefined);
  assert.equal(sourceOfTranscriptPath("work/transcripts/../x.md"), undefined);
  assert.deepEqual(transcriptLineRanges("# title\n[#3 00:12:31–00:12:45] 1: text\n[~2 00:00:00–00:00:30] gap\n"),
    [{ line: 1, segmentId: 3, startMs: 751_000, endMs: 765_000, prefixLength: "[#3 00:12:31–00:12:45]".length }]);
});

test("clips: sound is re-encoded exactly, video is copied from the key frame, names are safe", () => {
  const audio = clipArguments("in.mp4", { startMs: 1_500, endMs: 4_000 }, "out.m4a", undefined);
  assert.deepEqual(audio.slice(audio.indexOf("-ss"), audio.indexOf("-ss") + 4), ["-ss", "1.500", "-t", "2.500"]);
  assert.ok(audio.includes("aac") && audio.includes("-vn") && audio.at(-2) === "ipod");
  const video = clipArguments("in.mp4", { startMs: 1_500, endMs: 4_000 }, "out.mp4", { muxer: "mp4" });
  assert.ok(video.includes("copy") && video.indexOf("-ss") < video.indexOf("-i") && video.at(-2) === "mp4");
  assert.equal(clipFileName("sources/a/ישיבת: הוועדה.mp4", 751_200, 764_100, ".mp4"), "ישיבת_ הוועדה 00-12-31–00-12-45.mp4");
});

test("citations get recording and transcript links; corrections keep them, replacement warns; clips are recorded", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-transcription-links-"));
  configureTranscription(gateway, new AudioExtractor(fakeFfmpeg(50)));
  try {
    await initializeTestProject(root);
    await fs.mkdir(path.join(root, "sources", "meetings"), { recursive: true });
    const media = path.join(root, "sources", "meetings", "committee.mp4");
    await fs.writeFile(media, "synthetic media");
    await processExistingBasicTextSources(root);
    const source = "sources/meetings/committee.mp4";
    const service = new ManagedToolService(root, async () => {});
    await service.transcribeSource(source, { provider: "openai" });
    // Link resolution, playback and reading saved text must stay available without a gateway.
    configureTranscription(undefined);
    const { version } = await inspectCanonicalTextReadiness(root, source);
    const metadata = await getSourceLineMetadata(root, source, { version, line_ranges: [{ start: 2, end: 2 }] } as any) as any;
    const [location] = metadata.locations;
    assert.equal(location.sourceLocation, "time[30000-50000]");
    assert.match(location.link, /^vscode:\/\/editorlm\.editorlm\/open-media\?sourceId=.+&start=30000&end=50000$/);
    assert.match(location.transcriptLink, /^work\/transcripts\/meetings\/committee\.mp4\.md#L\d+$/);
    const transcript = await fs.readFile(path.join(root, "work/transcripts/meetings/committee.mp4.md"), "utf8");
    assert.match(transcript.split(/\r?\n/)[Number(location.transcriptLink.split("#L")[1]) - 1]!, /^\[#2 /);
    const query = new URL(location.link).search.slice(1);
    assert.equal((await resolveMediaRangeLink(root, query)).status, "current");

    // A word correction republishes the transcript but leaves the recording version, so the link stays current.
    const file = path.join(root, "work/transcripts/meetings/committee.mp4.md");
    await fs.writeFile(file, transcript.replace("שלום 30.000", "שלום רב"));
    configureTranscription(gateway, new AudioExtractor(fakeFfmpeg(50)));
    await service.transcribeSource(source, { provider: "openai" });
    configureTranscription(undefined);
    assert.equal((await resolveMediaRangeLink(root, query)).status, "current");

    const record = (await readSourceRegistry(root)).sources[source]!;
    let ran: string[] = [];
    const clip = await exportClip(root, { sourcePath: source, versionId: record.currentVersion, startMs: 30_200, endMs: 33_900, audioOnly: false },
      async args => { ran = args; await fs.writeFile(args.at(-1)!, "clip"); return { code: 0, stderr: "" }; });
    assert.equal(clip.path, "work/clips/committee 00-00-30–00-00-34.mp4");
    assert.equal(clip.kind, "video");
    assert.ok(ran.includes("copy"));
    assert.equal(await fs.readFile(path.join(root, clip.path), "utf8"), "clip");
    const audioOnly = await exportClip(root, { sourcePath: source, versionId: record.currentVersion, startMs: 30_200, endMs: 33_900, audioOnly: true },
      async args => { await fs.writeFile(args.at(-1)!, "clip"); return { code: 0, stderr: "" }; });
    assert.equal(audioOnly.path, "work/clips/committee 00-00-30–00-00-34.m4a");
    assert.deepEqual((await readClipRecords(root)).map(item => [item.startMs, item.endMs, item.mediaSha256 === record.sourceSha256]), [[30_200, 33_900, true], [30_200, 33_900, true]]);

    // The same name with different bytes is a new version: the old reference warns.
    await fs.writeFile(media, "replacement media");
    await processExistingBasicTextSources(root);
    const replaced = await resolveMediaRangeLink(root, query);
    assert.equal(replaced.status, "version_changed");
    await assert.rejects(exportClip(root, { sourcePath: source, versionId: record.currentVersion, startMs: 0, endMs: 1_000, audioOnly: true },
      async () => ({ code: 0, stderr: "" })), /replaced/);
  } finally {
    configureTranscription(undefined);
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("desktop recording citations route to their project and retain the checked time interval", () => {
  const projectId = "b32bac52-8904-4af3-a18d-f4dc62f37346";
  const uri = new URL(buildMediaRangeLink({sourceId: "src-1", versionId: "v-1"}, 110, 2430, projectId));
  assert.equal(uri.protocol, "editorlm:");
  assert.equal(uri.pathname, "/open-media");
  const target = splitDesktopEvidenceQuery(uri.search, parseMediaRangeQuery);
  assert.equal(target.projectId, projectId);
  assert.deepEqual(parseMediaRangeQuery(target.evidence), {sourceId: "src-1", versionId: "v-1", startMs: 110, endMs: 2430});
  assert.throws(() => splitDesktopEvidenceQuery(uri.search));
  assert.throws(() => splitDesktopEvidenceQuery(uri.search + "&projectId=" + projectId, parseMediaRangeQuery));
});
