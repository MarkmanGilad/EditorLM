import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadSearchSources } from "../src/embedding/projectCorpus.js";
import { chunkSource } from "../src/embedding/chunker.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { AudioExtractor, type FfmpegRunner } from "../src/transcription/audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway, type TranscriptionRequest, type TranscriptionResponse } from "../src/transcription/provider.js";
import { readTranscriptionSettings, setActiveTranscriptionProvider, setDefaultTranscriptionProvider } from "../src/transcription/transcriptionSettings.js";
import * as tools from "../src/transcription/transcriptionTools.js";
import { recordingId, transcriptionDirectory, TranscriptionDeferred, TranscriptionWorker } from "../src/transcription/transcriptionWork.js";

const source = "sources/recording.webm";
const file = "work/transcripts/recording.webm.md";
const media: FfmpegRunner = async args => {
  if (args.some(a => a.startsWith("silencedetect"))) return { code: 0, stderr: "" };
  if (args.includes("flac")) { await fs.writeFile(args.at(-1)!, "synthetic audio"); return { code: 0, stderr: "" }; }
  return { code: 1, stderr: "Duration: 00:00:08.00, start: 0\n  Stream #0:0: Audio: opus, 48000 Hz\n" };
};

class Gateway implements TranscriptionGateway {
  admissions: TranscriptionRequest[] = [];
  sent: TranscriptionRequest[] = [];
  polls = 0;
  acks = 0;
  mode = "ok";
  admitted?: () => void;
  async creditRates(_signal?: AbortSignal) { return { openai: "1000000", azure: "1000000" }; }
  async poll(_id?: string): Promise<TranscriptionResponse> {
    this.polls++;
    if (this.mode === "running") return { status: "running" };
    throw new TranscriptionGatewayError("transcription_request_not_found");
  }
  async submit(request: TranscriptionRequest, _signal?: AbortSignal, beforeUpload?: (stage?: "check" | "dispatch") => Promise<void>): Promise<TranscriptionResponse> {
    this.admissions.push(request);
    if (this.mode === "denied") throw new TranscriptionGatewayError("transcription_consent_required");
    if (this.mode === "failed") throw new TranscriptionGatewayError("transcription_provider_failed");
    this.admitted?.();
    await beforeUpload?.();
    this.sent.push(request);
    if (this.mode === "accepted") return { status: "running" };
    if (this.mode === "no-speech") return { status: "succeeded", result: { phrases: [] }, resultSha256: "a".repeat(64) };
    return { status: "succeeded", result: { phrases: [{ text: request.provider + " original" }] }, resultSha256: "c".repeat(64) };
  }
  async acknowledge() { this.acks++; return { status: "acknowledged" as const }; }
}

async function fixture(action: (context: {
  root: string; gateway: Gateway; service: ManagedToolService;
  transcribe: (options?: Record<string, unknown>) => Promise<any>;
  setup: (consent?: (value: any) => Promise<boolean>, longer?: boolean) => void;
  changeAccount: () => void;
}) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "elm-provider-"));
  const gateway = new Gateway();
  let revision = 1;
  try {
    await initializeTestProject(root);
    await fs.writeFile(path.join(root, source), "test media");
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => {});
    const transcribe = async (options: Record<string, unknown> = {}) =>
      service.transcribeSource(source, options);
    const setup = (requestConsent?: (value: any) => Promise<boolean>, longer = false) =>
      tools.configureTranscription(gateway, new AudioExtractor(async (args, signal) => {
        const result = await media(args, signal);
        if (longer) result.stderr = result.stderr.replace("00:00:08.00", "00:00:41.00");
        return result;
      }), { accountRevision: () => revision, requestConsent });
    setup();
    await action({ root, gateway, service, transcribe, setup, changeAccount: () => { revision++; } });
  } finally {
    tools.configureTranscription(undefined);
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("a new agent request asks once with the project preference first and sends no recording", () =>
  fixture(async ({ root, gateway, transcribe }) => {
    await setDefaultTranscriptionProvider(root, "azure");
    const choice = await transcribe();
    assert.equal(choice.status, "provider_required");
    assert.deepEqual(choice.providers, ["azure", "openai"]);
    assert.equal(gateway.polls, 0);
    assert.equal(gateway.sent.length, 0);
    assert.deepEqual((await readTranscriptionSettings(root)).activeBySource, {});
    await assert.rejects(transcribe({ provider: "other" }), /openai or azure/);
    await assert.rejects(transcribe({ provider: "openai", confirmCost: true }));
    assert.equal(gateway.sent.length, 0);
  }));

test("an explicit provider applies to this recording only, preserving active corrections, publication and the user's default", () =>
  fixture(async ({ root, gateway, service, transcribe }) => {
    const first = await transcribe({ provider: "azure" });
    assert.equal(first.provider, "azure");
    assert.equal(first.complete, true);
    assert.equal(first.alternativeProvider, "openai");
    assert.equal(first.estimatedCredits, undefined);
    assert.equal((await readTranscriptionSettings(root)).defaultProvider, "openai");
    const visible = path.join(root, file);
    await fs.writeFile(visible, (await fs.readFile(visible, "utf8")).replace("azure original", "azure corrected"));
    assert.equal((await service.applyTranscriptEdits(file)).status, "applied");
    const original = await fs.readFile(visible);
    const canonical = async () => (await readSourceRegistry(root)).sources[source]!.lastProcessed!.parsedTextPath;
    const published = await canonical();
    await service.setTranscriptionProvider("azure");
    await service.setTranscriptionProvider("openai");
    assert.equal((await transcribe()).status, "provider_required");
    assert.equal((await transcribe({ provider: "openai" })).status, "comparison_required");
    assert.equal((await transcribe({ provider: "azure" })).provider, "azure");
    assert.equal(gateway.sent.length, 1);
    const comparison = { provider: "openai", purpose: "comparison" };
    const estimate = await transcribe(comparison);
    assert.equal(estimate.status, "confirmation_required");
    assert.equal(estimate.estimatedCredits, "0.133334");
    assert.equal(gateway.sent.length, 1);
    const other = await transcribe({ ...comparison, confirmCost: true });
    assert.equal(other.status, "transcribed");
    assert.equal(other.alternativeProvider, undefined);
    assert.equal((await transcribe({ provider: "azure" })).alternativeProvider, undefined);
    assert.equal(gateway.sent.length, 2);
    assert.equal(other.publication, undefined);
    assert.match(other.visibleTranscript, /\/compare\//);
    assert.equal(await canonical(), published);
    assert.deepEqual(await fs.readFile(visible), original);
    assert.deepEqual(gateway.sent.map(x => x.provider), ["azure", "openai"]);
    assert.equal((await readTranscriptionSettings(root)).activeBySource[source], "azure");
  }));

test("running on the gateway means poll, never a second upload or another job", () =>
  fixture(async ({ root, gateway }) => {
    gateway.mode = "running";
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(media));
    await assert.rejects(worker.advance({ projectRoot: root, sourcePath: source, mediaSha256: "a".repeat(64),
      sourceId: "synthetic", purpose: "active", provider: "openai", locale: "he" }), TranscriptionDeferred);
    assert.equal(gateway.polls, 1);
    assert.equal(gateway.admissions.length, 0);
  }));

test("consent denial is actionable, does not promote a failed choice and cannot grant itself", () =>
  fixture(async ({ root, gateway, setup, transcribe }) => {
    gateway.mode = "denied";
    let count = 0;
    setup(async request => {
      count++;
      assert.equal(request.provider, "openai");
      assert.equal(request.sourcePath, source);
      assert.equal(request.projectRoot, root);
      assert.equal(request.mediaSha256.length, 64);
      assert.ok(request.sourceId);
      assert.equal(request.signal.aborted, false);
      return false;
    });
    const blocked = await transcribe({ provider: "openai" });
    assert.equal(blocked.status, "consent_required");
    assert.equal(blocked.code, "transcription_consent_required");
    assert.match(blocked.note, /account.*do not retry/i);
    assert.equal(blocked.alternativeProvider, undefined);
    assert.equal(count, 1);
    assert.equal(gateway.admissions.length, 1);
    assert.equal(gateway.sent.length, 0);
    assert.equal((await readTranscriptionSettings(root)).activeBySource[source], undefined);
    gateway.mode = "ok";
    assert.equal((await transcribe({ provider: "azure" })).provider, "azure");
    assert.deepEqual(gateway.sent.map(x => x.provider), ["azure"]);
  }));

test("a failed historical consent pin does not force another upload to that provider", () =>
  fixture(async ({ root, gateway, transcribe }) => {
    await setActiveTranscriptionProvider(root, source, "openai");
    assert.equal((await transcribe({ provider: "azure" })).provider, "azure");
    assert.deepEqual(gateway.sent.map(x => x.provider), ["azure"]);
  }));

test("one verified recovery reuses admission and job identity, even if the preference changes", () =>
  fixture(async ({ gateway, root, setup, transcribe }) => {
    gateway.mode = "denied";
    let prompts = 0;
    setup(async () => {
      prompts++;
      await setDefaultTranscriptionProvider(root, "azure");
      gateway.mode = "ok";
      return true;
    });
    const results = await Promise.all([transcribe({ provider: "openai" }), transcribe({ provider: "openai" })]);
    assert.deepEqual(results.map(x => x.status), ["transcribed", "transcribed"]);
    assert.equal(prompts, 1);
    assert.equal(gateway.admissions.length, 2);
    assert.equal(new Set(gateway.admissions.map(x => x.jobId)).size, 1);
    assert.equal(gateway.acks, 1);
    assert.deepEqual(gateway.sent.map(x => x.provider), ["openai"]);
    assert.equal((await readTranscriptionSettings(root)).defaultProvider, "azure");
  }));

for (const reason of ["switched", "changed", "cancelled", "denied again", "different tool host"]) {
  test("a deferred consent cannot resume with " + reason, () =>
    fixture(async ({ gateway, root, setup, transcribe, changeAccount }) => {
      gateway.mode = "denied";
      let prompts = 0;
      let authorized = true;
      setup(async () => {
        prompts++;
        if (reason === "switched") changeAccount();
        if (reason === "changed") await fs.writeFile(path.join(root, source), "different media");
        if (reason === "cancelled") tools.cancelPendingTranscriptions();
        if (reason === "different tool host") authorized = false;
        if (reason !== "denied again") gateway.mode = "ok";
        return true;
      });
      const result = await transcribe({ provider: "openai", authorized: async () => authorized });
      assert.equal(result.status, reason === "denied again" ? "consent_required" : "cancelled");
      assert.equal(prompts, 1);
      assert.equal(gateway.admissions.length, reason === "denied again" ? 2 : 1);
      assert.equal(gateway.sent.length, 0);
      assert.equal(gateway.acks, 0);
    }));
}

test("a terminal provider refusal is never reported as transcribed or selectable", () =>
  fixture(async ({ gateway, service, transcribe }) => {
    gateway.mode = "failed";
    const result = await transcribe({ provider: "openai" });
    assert.equal(result.status, "failed");
    assert.equal(result.code, "transcription_provider_failed");
    assert.equal(result.alternativeProvider, undefined);
    assert.equal(result.complete, false);
    assert.equal(result.publication, undefined);
    assert.equal(gateway.acks, 0);
    await assert.rejects(service.selectActiveTranscript(source, "openai"));
  }));

test("a delayed request returns a bound handle. Another provider cannot steal it, repeat it or restart a cancelled operation", () =>
  fixture(async ({ gateway, root, setup, transcribe }) => {
    gateway.mode = "denied";
    let release!: (ok: boolean) => void;
    const choice = new Promise<boolean>(resolve => { release = resolve; });
    let prompts = 0;
    setup(async r => {
      prompts++;
      assert.equal(await r.authorized(), true);
      return choice;
    });
    const active = { provider: "azure" };
    const waiting = await transcribe(active);
    assert.equal(waiting.status, "pending");
    assert.match(waiting.resumeId, /^[a-f0-9-]{36}$/);
    assert.equal((await transcribe({ provider: "openai" })).status, "transcription_busy");
    assert.equal((await transcribe({ provider: "openai", resumeId: waiting.resumeId })).code, "transcription_request_not_found");
    assert.equal((await transcribe({ ...active, resumeId: "invalid" })).code, "transcription_request_not_found");
    assert.equal(gateway.admissions.length, 1);
    gateway.mode = "ok";
    release(true);
    const completed = await transcribe({ ...active, resumeId: waiting.resumeId });
    assert.equal(completed.status, "transcribed");
    assert.equal(completed.provider, "azure");
    assert.equal((await transcribe({ ...active, resumeId: waiting.resumeId })).code, "transcription_request_not_found");
    assert.equal(gateway.sent.length, 1);
    assert.equal(prompts, 1);
    const pollCount = gateway.polls;
    const record = (await readSourceRegistry(root)).sources[source]!;
    const saved = await tools.activeTranscriptOutcome({ sourcePath: source, projectRoot: root, sourceId: record.sourceId!, mediaSha256: record.sourceSha256!, locale: "he" });
    assert.equal(saved?.transcript.provider, "azure");
    assert.equal(gateway.polls, pollCount);
  }));

test("a provider question and setting change do not overwrite each other or any source", () =>
  fixture(async ({ root, gateway }) => {
    await Promise.all([
      setDefaultTranscriptionProvider(root, "azure", "openai"),
      setActiveTranscriptionProvider(root, source, "openai"),
      setActiveTranscriptionProvider(root, "sources/second.webm", "azure"),
    ]);
    await assert.rejects(setDefaultTranscriptionProvider(root, "openai", "openai"), /transcription_preference_changed/);
    assert.deepEqual(await readTranscriptionSettings(root), {
      schemaVersion: 1, defaultProvider: "azure", activeBySource: { [source]: "openai", "sources/second.webm": "azure" },
    });
    assert.equal(gateway.sent.length, 0);
  }));

test("a confirmed alternative needs a prior matching quote, and approval does not survive an account switch", () =>
  fixture(async ({ gateway, transcribe, changeAccount }) => {
    await transcribe({ provider: "openai" });
    const alternate = { provider: "azure", purpose: "comparison", confirmCost: true };
    assert.equal((await transcribe(alternate)).status, "confirmation_required");
    changeAccount();
    assert.equal((await transcribe(alternate)).status, "confirmation_required");
    assert.deepEqual(gateway.sent.map(x => x.provider), ["openai"]);
  }));

test("aborting the waiting caller stops the same recording even if the dialog later returns true", () =>
  fixture(async ({ gateway, transcribe, setup }) => {
    const control = new AbortController();
    gateway.mode = "denied";
    setup(async r => {
      control.abort();
      assert.equal(r.signal.aborted, true);
      assert.equal(await r.authorized(), false);
      gateway.mode = "ok";
      return true;
    });
    const result = await transcribe({ provider: "openai", signal: control.signal });
    assert.equal(result.status, "cancelled");
    assert.equal(gateway.sent.length, 0);
  }));

test("a revoked agent cannot upload audio after successful admission", () =>
  fixture(async ({ gateway, transcribe }) => {
    let allowed = true;
    gateway.admitted = () => { allowed = false; };
    const result = await transcribe({ provider: "azure", authorized: async () => allowed });
    assert.equal(result.status, "cancelled");
    assert.equal(gateway.admissions.length, 1);
    assert.equal(gateway.sent.length, 0);
    assert.equal(gateway.acks, 0);
  }));

test("a delayed rejection cannot reopen consent on a status check or any subsequent resume", () =>
  fixture(async ({ gateway, setup, transcribe, root }) => {
    gateway.mode = "denied";
    let prompts = 0;
    let rejectChoice!: () => void;
    setup(async () => {
      prompts++;
      return new Promise<boolean>(resolve => { rejectChoice = () => resolve(false); });
    });
    const active = { provider: "azure" };
    const waiting = await transcribe(active);
    assert.equal(waiting.status, "pending");
    assert.ok(waiting.resumeId);
    const resume = { ...active, resumeId: waiting.resumeId };
    rejectChoice();
    assert.equal((await transcribe(resume)).status, "consent_required");
    await tools.transcriptionStatus(root);
    assert.equal((await transcribe(resume)).code, "transcription_request_not_found");
    assert.equal(prompts, 1);
    assert.equal(gateway.admissions.length, 1);
    assert.equal(gateway.sent.length, 0);
    setup(async () => { prompts++; return false; });
    assert.equal((await transcribe(active)).status, "consent_required");
    assert.equal(prompts, 2);
  }));

test("a second piece denied consent preserves the first piece and its provider across a later explicit request", () =>
  fixture(async ({ root, gateway, transcribe, setup }) => {
    let prompts = 0;
    setup(async () => { prompts++; return false; }, true);
    gateway.admitted = () => { gateway.mode = "denied"; };
    const active = { provider: "openai" };
    const rejected = await transcribe(active);
    assert.equal(rejected.status, "consent_required");
    assert.equal(rejected.alternativeProvider, undefined);
    assert.equal(prompts, 1);
    assert.equal(gateway.sent.length, 1);
    assert.equal(gateway.acks, 1);
    assert.equal((await readTranscriptionSettings(root)).activeBySource[source], "openai");
    assert.equal((await transcribe({ provider: "azure" })).status, "comparison_required");
    gateway.admitted = undefined;
    gateway.mode = "ok";
    const completed = await transcribe(active);
    assert.equal(completed.status, "transcribed");
    assert.equal(completed.alternativeProvider, "azure");
    assert.equal(prompts, 1);
    assert.equal(gateway.sent.length, 2);
    assert.equal(gateway.acks, 2);
    assert.notEqual(gateway.sent[0]!.jobId, gateway.sent[1]!.jobId);
    assert.equal(gateway.sent[1]!.jobId, gateway.admissions[1]!.jobId);
    assert.deepEqual(gateway.sent.map(p => [p.provider, p.durationMs]), [["openai", 30_000], ["openai", 11_000]]);
  }));

test("a pending job never opens consent a second time or overshares after it becomes necessary again", () =>
  fixture(async ({ gateway, transcribe, setup }) => {
    gateway.mode = "denied";
    let prompts = 0;
    setup(async () => { prompts++; gateway.mode = "accepted"; return true; });
    const active = { provider: "azure" };
    const partial = await transcribe(active);
    assert.equal(partial.status, "pending");
    assert.equal(partial.alternativeProvider, undefined);
    gateway.mode = "denied";
    await new Promise(resolve => setTimeout(resolve, Math.max(1, Date.parse(partial.retryAt) - Date.now() + 30)));
    const next = await transcribe({ ...active, resumeId: partial.resumeId });
    assert.equal(prompts, 1);
    assert.equal(next.status, "consent_required");
    assert.equal(next.alternativeProvider, undefined);
    assert.equal(gateway.sent.length, 1);
  }));

test("only a partial result with real text can offer an alternative, never silence or uncertain audio alone", async () => {
  await fixture(async ({ gateway, transcribe, setup }) => {
    setup(undefined, true);
    gateway.admitted = () => { gateway.mode = "failed"; };
    const partial = await transcribe({ provider: "openai" });
    assert.equal(partial.status, "partial");
    assert.equal(partial.alternativeProvider, "azure");
    assert.equal(partial.pieces.transcribed, 1);
    assert.equal(partial.pieces.failed, 1);
  });
  await fixture(async ({ gateway, transcribe }) => {
    gateway.mode = "no-speech";
    const empty = await transcribe({ provider: "azure" });
    assert.equal(empty.status, "no_speech");
    assert.equal(empty.alternativeProvider, undefined);
  });
});

test("a blocked comparison cannot reuse the first estimate on a new request after denial", () =>
  fixture(async ({ gateway, transcribe, setup }) => {
    await transcribe({ provider: "openai" });
    gateway.mode = "denied";
    let prompts = 0;
    setup(async () => { prompts++; return false; });
    const other = { provider: "azure", purpose: "comparison" };
    assert.equal((await transcribe(other)).status, "confirmation_required");
    const approved = { ...other, confirmCost: true };
    assert.equal((await transcribe(approved)).status, "consent_required");
    gateway.mode = "ok";
    assert.equal((await transcribe(approved)).status, "confirmation_required");
    assert.equal(prompts, 1);
    assert.deepEqual(gateway.sent.map(r => r.provider), ["openai"]);
  }));

async function afterUnlock(root: string) {
  const directory = path.join(root, ".editorlm", "state");
  for (let n = 0; n < 200; n++) {
    if (!(await fs.readdir(directory)).some(name => name.startsWith("transcribe-") && name.endsWith(".lock"))) {
      await new Promise(resolve => setImmediate(resolve));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("The recording lock was not released.");
}

test("a recording lock excludes a separate host and cancellation by handle stops late consent without optional comparison fields", () =>
  fixture(async ({ root, gateway, setup, transcribe }) => {
    await transcribe({ provider: "openai" });
    let release!: (granted: boolean) => void;
    const modal = new Promise<boolean>(resolve => { release = resolve; });
    let observed!: AbortSignal;
    setup(async request => { observed = request.signal; return modal; });
    gateway.mode = "denied";
    const other = { provider: "azure", purpose: "comparison", language: "he" };
    assert.equal((await transcribe(other)).status, "confirmation_required");
    const waiting = await transcribe({ ...other, confirmCost: true });
    assert.equal(waiting.status, "pending");
    try {
      const competing = await promisify(execFile)(process.execPath, ["-e", [
        "const tool = require(process.argv[1]);",
        "const root = process.argv[2], source = process.argv[3];",
        "const service = require(process.argv[4]);",
        "tool.configureTranscription(new Proxy({}, {get: () => () => { throw Error('unexpected gateway call'); }}));",
        "new service.ManagedToolService(root, async () => {}).transcribeSource(source, {provider:'openai'})",
        "  .then(r => console.log(r.status)).finally(() => service.disposeSourceProcessingQueues());",
      ].join("\n"), require.resolve("../src/transcription/transcriptionTools.js"), root, source,
        require.resolve("../src/tools/managedToolService.js")],
      { timeout: 8_000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir() } });
      assert.equal(competing.stdout.trim(), "transcription_busy");
      const stop = { provider: "azure", resumeId: waiting.resumeId, cancel: true };
      const wrong = await transcribe({ ...stop, provider: "openai" });
      const foreign = await transcribe({ ...stop, resumeId: "another-operation" });
      const mismatch = await transcribe({ provider: "azure", resumeId: waiting.resumeId });
      const notAborted = !observed.aborted;
      const stopped = await transcribe(stop);
      gateway.mode = "ok";
      release(true);
      await afterUnlock(root);
      assert.equal(stopped.status, "cancelled");
      assert.equal(notAborted, true);
      assert.equal(observed.aborted, true);
      assert.deepEqual(gateway.sent.map(r => r.provider), ["openai"]);
      assert.deepEqual([wrong.status, foreign.status, mismatch.status], ["failed", "failed", "failed"]);
      assert.equal((await transcribe(stop)).status, "failed");
    } finally { release(false); }
  }));

test("a late rejection survives the pending reply as a sanitized terminal failure without a second request", () =>
  fixture(async ({ root, gateway, transcribe }) => {
    let fail!: (reason: Error) => void;
    gateway.submit = async piece => {
      gateway.admissions.push(piece);
      return new Promise<TranscriptionResponse>((_, reject) => { fail = reject; });
    };
    const waiting = await transcribe({ provider: "openai" });
    assert.equal(waiting.status, "pending");
    fail(new Error("synthetic-secret raw error /private/fixture.mp3"));
    await afterUnlock(root);
    const continuation = { provider: "openai", resumeId: waiting.resumeId };
    const reply = await transcribe(continuation);
    assert.equal(reply.status, "failed");
    assert.equal(reply.complete, false);
    assert.equal(reply.code, "transcription_failed");
    assert.doesNotMatch(JSON.stringify(reply), /synthetic-secret|raw error|private|fixture/);
    assert.equal((await transcribe(continuation)).status, "failed");
    assert.equal(gateway.admissions.length, 1);
    assert.equal(gateway.sent.length, 0);
  }));

test("round trips restore each provider's own corrections in the visible file, canonical text and searchable chunks", () =>
  fixture(async ({ root, gateway, service, transcribe }) => {
    const visible = path.join(root, file);
    const check = async (which: string, absent: string) => {
      const record = (await readSourceRegistry(root)).sources[source]!;
      assert.equal(record.lastProcessed?.transcription?.provider, which);
      const text = await fs.readFile(path.join(root, record.lastProcessed!.parsedTextPath), "utf8");
      const searchable = await loadSearchSources(root, [source]);
      assert.equal(searchable.sources.length, 1);
      assert.equal(searchable.excluded.length, 0);
      const chunks = chunkSource(searchable.sources[0]!);
      for (const content of [text, await fs.readFile(visible, "utf8"), searchable.sources[0]!.text, chunks.map(c => c.text).join(" ")]) {
        assert.ok(content.includes(which + " corrected"), which);
        assert.ok(!content.includes(absent + " corrected"), absent);
      }
    };
    const correct = async (which: string) => {
      await fs.writeFile(visible, (await fs.readFile(visible, "utf8")).replace(which + " original", which + " corrected"));
      assert.equal((await service.applyTranscriptEdits(file)).status, "applied");
    };
    await transcribe({ provider: "openai" });
    await correct("openai");
    const other = { provider: "azure", purpose: "comparison" };
    await transcribe(other);
    await transcribe({ ...other, confirmCost: true });
    await check("openai", "azure");
    const swapped = await service.selectActiveTranscript(source, "azure") as any;
    assert.deepEqual(swapped.correctionsForReview.map((r: any) => r.text), ["openai corrected"]);
    assert.doesNotMatch(await fs.readFile(visible, "utf8"), /openai corrected/);
    await correct("azure");
    await check("azure", "openai");
    for (const [which, prior] of [["openai", "azure"], ["azure", "openai"]]) {
      const result = await service.selectActiveTranscript(source, which) as any;
      assert.deepEqual(result.correctionsForReview.map((r: any) => r.text), [prior + " corrected"]);
      await check(which!, prior!);
    }
    assert.equal(gateway.sent.length, 2);
  }));

for (const purpose of ["active", "comparison"]) {
  test("replacement during provider reply never publishes obsolete " + purpose + " text or damages edits", () =>
    fixture(async ({ root, gateway, transcribe }) => {
      const original = path.join(root, source);
      const visible = path.join(root, file);
      const request = purpose === "active" ? { provider: "openai" } : { provider: "azure", purpose, confirmCost: true };
      if (purpose === "comparison") {
        await transcribe({ provider: "openai" });
        await fs.writeFile(visible, (await fs.readFile(visible, "utf8")).replace("openai original", "user edit"));
        await transcribe({ provider: "azure", purpose });
      }
      const previous = purpose === "comparison" ? await fs.readFile(visible, "utf8") : undefined;
      const initial = gateway.submit.bind(gateway);
      gateway.submit = async (...args) => {
        const result = await initial(...args);
        await fs.writeFile(original, "next media");
        return result;
      };
      const reply = await transcribe(request);
      assert.equal(reply.status, "failed");
      assert.equal(reply.code, "transcription_source_changed");
      assert.equal(reply.publication, undefined);
      assert.equal(reply.visibleTranscript, undefined);
      assert.equal(await fs.readFile(visible, "utf8").catch(() => undefined), previous);
      assert.deepEqual(await fs.readdir(path.join(root, "work/transcripts/compare")).catch(() => []), []);
      assert.equal((await readTranscriptionSettings(root)).activeBySource[source], purpose === "comparison" ? "openai" : undefined);
      assert.equal((await loadSearchSources(root, [source])).sources.length, 0);
      assert.equal(gateway.acks, purpose === "active" ? 1 : 2);
      gateway.submit = initial;
      await fs.writeFile(original, "test media");
      if (purpose === "comparison") await transcribe({ provider: "azure", purpose });
      const recovered = await transcribe(request);
      assert.equal(recovered.status, "transcribed");
      assert.equal(gateway.sent.length, purpose === "active" ? 1 : 2);
    }));
}

test("failure in the initial poll does not pin a provider or require a comparison after cancelling", () =>
  fixture(async ({ root, gateway, transcribe }) => {
    const poll = gateway.poll.bind(gateway);
    gateway.poll = async () => { throw new TranscriptionGatewayError("transcription_unavailable", true); };
    const waiting = await transcribe({ provider: "openai", language: "he" });
    assert.equal(waiting.status, "pending");
    assert.equal(gateway.sent.length, 0);
    assert.equal((await transcribe({ provider: "openai", language: "he", cancel: true, resumeId: waiting.resumeId })).status, "cancelled");
    gateway.poll = poll;
    const next = await transcribe({ provider: "azure" });
    assert.equal(next.status, "transcribed");
    assert.equal(next.provider, "azure");
    assert.equal(next.alternativeProvider, "openai");
    assert.equal((await readTranscriptionSettings(root)).activeBySource[source], "azure");
    assert.deepEqual(gateway.sent.map(item => item.provider), ["azure"]);
  }));

for (const phase of ["admission", "token check only", "uncertain upload", "running job"]) {
  test("cancelling a pending request correctly distinguishes " + phase + " from other phases", () =>
    fixture(async ({ gateway, transcribe, root }) => {
      const submit = gateway.submit.bind(gateway);
      const reachedTransport = phase === "uncertain upload" || phase === "running job";
      gateway.submit = async (piece, _signal, beforeUpload) => {
        if (phase !== "admission") await beforeUpload?.("check");
        if (reachedTransport) {
          await beforeUpload?.("dispatch");
          gateway.sent.push(piece);
        }
        if (phase === "running job") return { status: "running" };
        throw new TranscriptionGatewayError("transcription_unavailable", true);
      };
      const waiting = await transcribe({ provider: "openai" });
      assert.equal(waiting.status, "pending");
      assert.equal((await transcribe({ provider: "openai", cancel: true, resumeId: waiting.resumeId })).status, "cancelled");
      gateway.submit = submit;
      const next = await transcribe({ provider: "azure" });
      assert.equal(next.status, reachedTransport ? "comparison_required" : "transcribed");
      assert.equal(gateway.sent.length, 1);
      assert.equal(gateway.sent[0]!.provider, reachedTransport ? "openai" : "azure");
      assert.equal((await readTranscriptionSettings(root)).activeBySource[source], gateway.sent[0]!.provider);
    }));
}

test("completion check detects a replacement after publication callback and never returns stale success", () =>
  fixture(async ({ gateway, root }) => {
    const item = (await readSourceRegistry(root)).sources[source]!;
    const result = await tools.transcribeSource({ projectRoot: root, sourcePath: source, mediaSha256: item.sourceSha256!,
      sourceId: item.sourceId!, locale: "en" }, { provider: "openai" }, async () => {
        await fs.writeFile(path.join(root, source), "next media");
        return { publication: { complete: true } };
      });
    assert.equal(result.status, "failed");
    assert.equal(result.code, "transcription_source_changed");
    assert.equal(result.visibleTranscript, undefined);
    assert.equal(result.publication, undefined);
    assert.equal(gateway.sent.length, 1);
  }));

test("a visible edit made during the final source check is included before any transcript rewrite", () =>
  fixture(async ({ root, transcribe, gateway }) => {
    await transcribe({ provider: "openai" });
    const item = (await readSourceRegistry(root)).sources[source]!;
    const visible = path.join(root, file);
    const text = await fs.readFile(visible, "utf8");
    await fs.writeFile(visible, text.replace("openai original", "earlier edit"));
    const outcome = await new TranscriptionWorker(gateway, new AudioExtractor(media)).advance({
      projectRoot: root, sourcePath: source, mediaSha256: item.sourceSha256!, sourceId: item.sourceId!,
      locale: "en", purpose: "active", provider: "openai",
    }, undefined, undefined, async () => { await fs.writeFile(visible, text.replace("openai original", "latest edit")); });
    assert.match(await fs.readFile(visible, "utf8"), /latest edit/);
    assert.match(outcome.canonical.text, /latest edit/);
    assert.equal(gateway.sent.length, 1);
  }));

test("a direct worker journals uncertainty only at dispatch even with two local token checks", () =>
  fixture(async ({ root, gateway }) => {
    const item = (await readSourceRegistry(root)).sources[source]!;
    const job = { projectRoot: root, sourcePath: source, mediaSha256: item.sourceSha256!, sourceId: item.sourceId!,
      locale: "en", purpose: "active", provider: "openai" } as const;
    const journal = path.join(transcriptionDirectory(root, recordingId(job)), "piece-00000.json");
    const evidence = async () => JSON.parse(await fs.readFile(journal, "utf8")).remotePossible;
    let now = 1;
    let dispatch = false;
    gateway.submit = async (piece, _signal, beforeUpload) => {
      await beforeUpload?.("check");
      await beforeUpload?.("check");
      if (dispatch) {
        assert.equal(await evidence(), false);
        await beforeUpload?.("dispatch");
        assert.equal(await evidence(), true);
        gateway.sent.push(piece);
      }
      throw new TranscriptionGatewayError("transcription_unavailable", true);
    };
    const worker = new TranscriptionWorker(gateway, new AudioExtractor(media), () => now);
    await assert.rejects(worker.advance(job), TranscriptionDeferred);
    assert.equal(await evidence(), false);
    assert.equal(gateway.sent.length, 0);
    dispatch = true;
    now += 60_000;
    await assert.rejects(worker.advance(job), TranscriptionDeferred);
    assert.equal(await evidence(), true);
    assert.equal(gateway.sent.length, 1);
  }));

test("a definitive audio refusal after dispatch releases only the failed provider choice", () =>
  fixture(async ({ gateway, transcribe, root }) => {
    const submit = gateway.submit.bind(gateway);
    gateway.submit = async (piece, _signal, beforeUpload) => {
      await beforeUpload?.("dispatch");
      gateway.sent.push(piece);
      throw new TranscriptionGatewayError("transcription_audio_rejected");
    };
    const failure = await transcribe({ provider: "openai" });
    assert.equal(failure.status, "failed");
    assert.equal(failure.code, "transcription_audio_rejected");
    assert.equal(failure.publication, undefined);
    assert.equal(failure.alternativeProvider, undefined);
    assert.equal(gateway.acks, 0);
    assert.equal(gateway.sent.length, 1);
    assert.equal((await readTranscriptionSettings(root)).activeBySource[source], undefined);
    assert.equal((await transcribe()).status, "provider_required");
    assert.equal(gateway.sent.length, 1);
    gateway.submit = submit;
    const next = await transcribe({ provider: "azure" });
    assert.equal(next.status, "transcribed");
    assert.equal(next.provider, "azure");
    assert.deepEqual(gateway.sent.map(p => p.provider), ["openai", "azure"]);
    assert.equal(gateway.acks, 1);
    assert.equal((await readTranscriptionSettings(root)).activeBySource[source], "azure");
  }));

test("a rejected unregistered piece is not posted again on resume of a running sibling", clock =>
  fixture(async ({ gateway, transcribe, setup }) => {
    setup(undefined, true);
    clock.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const submit = gateway.submit.bind(gateway);
    let secondJob: string | undefined;
    gateway.submit = async (piece, _signal, beforeUpload) => {
      await beforeUpload?.("dispatch");
      gateway.sent.push(piece);
      if (piece.durationMs === 30_000) throw new TranscriptionGatewayError("transcription_audio_rejected");
      secondJob = piece.jobId;
      return { status: "running" };
    };
    let firstJobPolls = 0;
    gateway.poll = async id => {
      if (id === secondJob && secondJob)
        return { status: "succeeded", result: { phrases: [{ text: "second window" }] }, resultSha256: "d".repeat(64) };
      if (id === gateway.sent[0]?.jobId) firstJobPolls++;
      throw new TranscriptionGatewayError("transcription_request_not_found");
    };
    const request = { provider: "openai" };
    const pending = await transcribe(request);
    assert.equal(pending.status, "pending");
    assert.equal(gateway.sent.length, 2);
    clock.mock.timers.tick(5_100);
    const partial = await transcribe({ ...request, resumeId: pending.resumeId });
    assert.equal(partial.status, "partial");
    assert.equal(partial.pieces.transcribed, 1);
    assert.equal(partial.pieces.failed, 1);
    assert.equal(gateway.sent.length, 2);
    assert.equal(firstJobPolls, 0);
    assert.equal(gateway.acks, 1);
    assert.equal((await transcribe({ provider: "azure" })).status, "comparison_required");
    gateway.submit = submit;
    const retry = await transcribe(request);
    assert.equal(retry.status, "transcribed");
    assert.equal(gateway.acks, 2);
    assert.equal(gateway.sent.length, 3);
    assert.equal(gateway.sent[2]!.jobId, gateway.sent[0]!.jobId);
    assert.equal(firstJobPolls, 1);
  }));

test("cancelling a delayed comparison rate lookup aborts the pricing call and releases its recording", clock =>
  fixture(async ({ root, gateway, transcribe }) => {
    let queries = 0;
    let observed: AbortSignal | undefined;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const rates = gateway.creditRates.bind(gateway);
    let finish!: () => void;
    gateway.creditRates = async signal => {
      queries++;
      observed = signal;
      entered();
      await new Promise<void>((resolve, reject) => {
        finish = resolve;
        signal?.addEventListener("abort", () => reject(new Error("synthetic rate cancellation")), { once: true });
      });
      return rates();
    };
    assert.equal((await transcribe({ provider: "openai" })).status, "transcribed");
    assert.equal(queries, 0);
    const request = { provider: "azure", purpose: "comparison" };
    clock.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    try {
      const work = transcribe(request);
      await started;
      clock.mock.timers.tick(8_005);
      const pending = await work;
      assert.equal(pending.status, "pending");
      const cancel = await transcribe({ provider: "azure", resumeId: pending.resumeId, cancel: true });
      assert.equal(cancel.status, "cancelled");
      assert.equal(observed?.aborted, true);
      assert.equal(queries, 1);
    } finally {
      clock.mock.timers.reset();
      finish?.();
      await afterUnlock(root);
    }
    gateway.creditRates = rates;
    const fresh = await transcribe({ ...request, confirmCost: true });
    assert.equal(fresh.status, "confirmation_required");
    assert.equal(gateway.sent.length, 1);
    assert.equal(gateway.acks, 1);
  }));

for (const [seconds, action] of [[900, "resume"], [3600, "resume"], [900, "cancel"], [3600, "expire"]] as const) {
  test("bounded Retry-After handle for " + seconds + " seconds permits " + action + " without automatic upload", clock =>
    fixture(async ({ gateway, transcribe }) => {
      clock.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
      gateway.submit = async (piece, _signal, beforeUpload) => {
        await beforeUpload?.("dispatch");
        gateway.sent.push(piece);
        throw new TranscriptionGatewayError("transcription_unavailable", true, seconds * 1000);
      };
      const pending = await transcribe({ provider: "openai" });
      assert.equal(pending.status, "pending");
      assert.equal(Date.parse(pending.retryAt) - Date.now(), seconds * 1000);
      const poll = { provider: "openai", resumeId: pending.resumeId };
      let resumed = 0;
      gateway.poll = async id => {
        resumed++;
        assert.equal(id, gateway.sent[0]?.jobId);
        return { status: "succeeded", result: { phrases: [{ text: "recovered" }] }, resultSha256: "b".repeat(64) };
      };
      clock.mock.timers.tick(seconds * 1000 - 1);
      const early = await transcribe(poll);
      assert.equal(early.status, "pending");
      assert.equal(early.resumeId, pending.resumeId);
      assert.equal(resumed, 0);
      if (action === "cancel") assert.equal((await transcribe({ ...poll, cancel: true })).status, "cancelled");
      clock.mock.timers.tick(action === "expire" ? 600_002 : 1);
      assert.equal(resumed, 0);
      const result = await transcribe(poll);
      if (action === "resume") {
        assert.equal(result.status, "transcribed");
        assert.equal(resumed, 1);
        assert.equal(gateway.acks, 1);
      } else {
        assert.equal(result.code, "transcription_request_not_found");
        assert.equal(resumed, 0);
        assert.equal(gateway.acks, 0);
      }
      assert.equal(gateway.sent.length, 1);
    }));
}

for (const recovery of ["authoritative poll", "refused resubmission", "uncertain prior job"]) {
  test("audio refusal resolves only its own dispatch, case " + recovery, clock =>
    fixture(async ({ gateway, transcribe }) => {
      clock.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      const submit = gateway.submit.bind(gateway);
      const poll = gateway.poll.bind(gateway);
      let attempts = 0;
      gateway.submit = async (piece, _signal, beforeUpload) => {
        await beforeUpload?.("dispatch");
        gateway.sent.push(piece);
        attempts++;
        if (attempts === 1) throw new TranscriptionGatewayError("transcription_unavailable", true);
        throw new TranscriptionGatewayError("transcription_audio_rejected");
      };
      const pending = await transcribe({ provider: "openai" });
      assert.equal(pending.status, "pending");
      const jobId = gateway.sent[0]!.jobId;
      gateway.poll = async id => {
        assert.equal(id, jobId);
        if (recovery === "authoritative poll") throw new TranscriptionGatewayError("transcription_audio_rejected");
        if (recovery === "uncertain prior job") throw new TranscriptionGatewayError("transcription_submission_unknown", true);
        throw new TranscriptionGatewayError("transcription_request_not_found");
      };
      clock.mock.timers.tick(10_001);
      const result = await transcribe({ provider: "openai", resumeId: pending.resumeId });
      assert.equal(result.status, "failed");
      assert.equal(result.code, "transcription_audio_rejected");
      assert.equal(gateway.acks, 0);
      assert.equal(attempts, recovery === "authoritative poll" ? 1 : 2);
      assert.ok(gateway.sent.every(piece => piece.jobId === jobId));
      gateway.submit = submit;
      gateway.poll = poll;
      const next = await transcribe({ provider: "azure" });
      assert.equal(next.status, recovery === "authoritative poll" ? "transcribed" : "comparison_required");
      assert.equal(gateway.sent.length, 2);
    }));
}
