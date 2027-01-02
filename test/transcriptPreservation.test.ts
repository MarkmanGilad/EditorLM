import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { loadSearchSources } from "../src/embedding/projectCorpus.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { disposeSourceProcessingQueues, ManagedToolError, ManagedToolService } from "../src/tools/managedToolService.js";
import { AudioExtractor } from "../src/transcription/audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway } from "../src/transcription/provider.js";
import { readTranscriptionSettings } from "../src/transcription/transcriptionSettings.js";
import { configureTranscription } from "../src/transcription/transcriptionTools.js";
import { TranscriptionWorker, type TranscriptionJob } from "../src/transcription/transcriptionWork.js";
import { visibleTranscriptPath } from "../src/transcription/visibleTranscript.js";
import { initializeTestProject } from "./projectFixture.js";

const source = "sources/voice.webm";
const file = visibleTranscriptPath(source);

async function recording(check: (root: string, service: ManagedToolService, visible: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "elm-preserve-"));
  const sent: string[] = [];
  const gateway: TranscriptionGateway = {
    async creditRates() { return { openai: "1000000", azure: "1000000" }; },
    async poll() { throw new TranscriptionGatewayError("transcription_request_not_found"); },
    async submit(request, _signal, guard) {
      await guard?.("dispatch");
      sent.push(request.provider);
      return { status: "succeeded", result: { phrases: [{ text: request.provider + " original" }] }, resultSha256: request.sha256 };
    },
    async acknowledge() { return { status: "acknowledged" }; },
  };
  try {
    await initializeTestProject(root);
    await fs.writeFile(path.join(root, source), "synthetic recording");
    await processExistingBasicTextSources(root);
    configureTranscription(gateway, new AudioExtractor(async args => {
      if (args.includes("flac")) await fs.writeFile(args.at(-1)!, "fixture");
      return { code: 0, stderr: "Duration: 00:00:08.00, start: 0\n  Stream #0:0: Audio: opus, 48000 Hz\n" };
    }));
    const service = new ManagedToolService(root, async () => {});
    const transcribe = (options: Record<string, unknown>) => service.transcribeSource(source, options) as Promise<{ status: string }>;
    assert.equal((await transcribe({ provider: "openai" })).status, "transcribed");
    const comparison = { provider: "azure", purpose: "comparison" };
    assert.equal((await transcribe(comparison)).status, "confirmation_required");
    assert.equal((await transcribe({ ...comparison, confirmCost: true })).status, "transcribed");
    await check(root, service, path.join(root, file));
    assert.deepEqual(sent, ["openai", "azure"]);
  } finally {
    configureTranscription(undefined);
    disposeSourceProcessingQueues();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function expectSearch(root: string, provider: string, text: string) {
  const record = (await readSourceRegistry(root)).sources[source]!;
  assert.equal(record.lastProcessed?.transcription?.provider, provider);
  const { sources } = await loadSearchSources(root, [source]);
  assert.equal(sources.length, 1);
  assert.ok(sources[0]!.text.includes(text));
}

for (const timing of ["after absorbing edits", "just before replacing the file"]) {
  test("a save " + timing + " stops promotion and survives a provider round trip", t =>
    recording(async (root, service, visible) => {
      const latest = (await fs.readFile(visible, "utf8")).replace("openai original", "latest correction");
      let saved = false;
      const save = async () => {
        saved = true;
        await fs.writeFile(visible, latest);
      };
      if (timing === "after absorbing edits") {
        const original = TranscriptionWorker.prototype.publishSaved;
        t.mock.method(TranscriptionWorker.prototype, "publishSaved", async function (this: TranscriptionWorker, job: TranscriptionJob) {
          const result = await original.call(this, job);
          if (!saved && job.provider === "openai") await save();
          return result;
        });
      } else {
        const open = fs.open;
        t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
          const handle = await open(...args);
          if (!saved && String(args[0]).startsWith(visible + ".")) await save();
          return handle;
        });
      }
      const result = await service.selectActiveTranscript(source, "azure").catch(error => error);
      assert.equal(saved, true);
      assert.equal(await fs.readFile(visible, "utf8"), latest);
      assert.ok(result instanceof ManagedToolError);
      assert.equal(result.code, "transcription_visible_edits_unresolved");
      assert.equal((await readTranscriptionSettings(root)).activeBySource[source], "openai");
      assert.equal((await service.applyTranscriptEdits(file)).status, "applied");
      await expectSearch(root, "openai", "latest correction");
      await service.selectActiveTranscript(source, "azure");
      await expectSearch(root, "azure", "azure original");
      await service.selectActiveTranscript(source, "openai");
      assert.equal(await fs.readFile(visible, "utf8"), latest);
      await expectSearch(root, "openai", "latest correction");
    }));
}
