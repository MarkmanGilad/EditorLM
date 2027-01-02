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
import { readTranscriptionSettings, setActiveTranscriptionProvider, setDefaultTranscriptionProvider } from "../src/transcription/transcriptionSettings.js";
import * as tools from "../src/transcription/transcriptionTools.js";
import { TranscriptionDeferred, TranscriptionWorker } from "../src/transcription/transcriptionWork.js";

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
  async creditRates() { return { openai: "1000000", azure: "1000000" }; }
  async poll(): Promise<TranscriptionResponse> {
    this.polls++;
    if (this.mode === "running") return { status: "running" };
    throw new TranscriptionGatewayError("transcription_request_not_found");
  }
  async submit(request: TranscriptionRequest, _signal?: AbortSignal, beforeUpload?: () => Promise<void>): Promise<TranscriptionResponse> {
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
    assert.equal((await transcribe({ provider: "openai", resumeId: waiting.resumeId })).status, "cancelled");
    assert.equal((await transcribe({ ...active, resumeId: "invalid" })).status, "cancelled");
    assert.equal(gateway.admissions.length, 1);
    gateway.mode = "ok";
    release(true);
    const completed = await transcribe({ ...active, resumeId: waiting.resumeId });
    assert.equal(completed.status, "transcribed");
    assert.equal(completed.provider, "azure");
    assert.equal((await transcribe({ ...active, resumeId: waiting.resumeId })).status, "cancelled");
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
    assert.equal((await transcribe(resume)).status, "cancelled");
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
