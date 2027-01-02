import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import type { ProjectLanguage } from "../src/core/languages.js";
import { writeProjectSettings } from "../src/core/projectSettings.js";
import { loadSearchSources } from "../src/embedding/projectCorpus.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { disposeSourceProcessingQueues, ManagedToolError, ManagedToolService } from "../src/tools/managedToolService.js";
import { AudioExtractor } from "../src/transcription/audioExtraction.js";
import { TranscriptionGatewayError, type TranscriptionGateway } from "../src/transcription/provider.js";
import { readTranscriptionSettings } from "../src/transcription/transcriptionSettings.js";
import { activeTranscriptOutcome, configureTranscription } from "../src/transcription/transcriptionTools.js";
import { TranscriptionWorker, type TranscriptionJob } from "../src/transcription/transcriptionWork.js";
import { renderVisibleTranscript, visibleTranscriptPath } from "../src/transcription/visibleTranscript.js";
import { initializeTestProject } from "./projectFixture.js";

const source = "sources/voice.webm";
const file = visibleTranscriptPath(source);

async function recording(check: (root: string, service: ManagedToolService, visible: string) => Promise<void>,
  silenceLanguage?: ProjectLanguage) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "elm-preserve-"));
  const sent: string[] = [];
  const gateway: TranscriptionGateway = {
    async creditRates() { return { openai: "1000000", azure: "1000000" }; },
    async poll() { throw new TranscriptionGatewayError("transcription_request_not_found"); },
    async submit(request, _signal, guard) {
      await guard?.("dispatch");
      sent.push(request.provider);
      const phrases = request.durationMs === 11_000 ? [] : [{ text: request.provider + " original" }];
      return { status: "succeeded", result: { phrases }, resultSha256: request.sha256 };
    },
    async acknowledge() { return { status: "acknowledged" }; },
  };
  try {
    await initializeTestProject(root, { conversation: "English", artifact: silenceLanguage ?? "English" });
    await fs.writeFile(path.join(root, source), "synthetic recording");
    await processExistingBasicTextSources(root);
    configureTranscription(gateway, new AudioExtractor(async args => {
      if (args.includes("flac")) await fs.writeFile(args.at(-1)!, "fixture");
      if (args.includes("volumedetect")) return { code: 0, stderr: "max_volume: -70.0 dB" };
      return { code: 0, stderr: `Duration: 00:00:${silenceLanguage ? "41" : "08"}.00, start: 0\n  Stream #0:0: Audio: opus, 48000 Hz\n` };
    }));
    const service = new ManagedToolService(root, async () => {});
    const transcribe = (options: Record<string, unknown>) => service.transcribeSource(source, options) as Promise<{ status: string }>;
    assert.equal((await transcribe({ provider: "openai" })).status, "transcribed");
    const comparison = { provider: "azure", purpose: "comparison" };
    assert.equal((await transcribe(comparison)).status, "confirmation_required");
    assert.equal((await transcribe({ ...comparison, confirmCost: true })).status, "transcribed");
    await check(root, service, path.join(root, file));
    assert.deepEqual(sent, silenceLanguage ? ["openai", "openai", "azure"] : ["openai", "azure"]);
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

for (const [from, to] of [["Hebrew", "English"], ["Hebrew", "French"], ["English", "Hebrew"]] as const) {
  test(`an untouched silence in ${from} allows speech edits after choosing ${to}`, () =>
    recording(async (root, service, visible) => {
      const initial = await fs.readFile(visible, "utf8");
      const gap = "[~2 00:00:30–00:00:41] ";
      assert.ok(initial.includes(gap + (from === "Hebrew" ? "(שקט)" : "(silence)")));
      await writeProjectSettings(root, { conversation: "English", artifact: to, layoutVersion: 2 });
      await fs.writeFile(visible, initial.replace("openai original", "corrected speech"));
      assert.equal((await service.applyTranscriptEdits(file)).status, "applied");
      await expectSearch(root, "openai", "corrected speech");
      const processed = (await readSourceRegistry(root)).sources[source]!.lastProcessed!;
      const map = JSON.parse(await fs.readFile(path.join(root, processed.locationMapPath!), "utf8"));
      assert.deepEqual(map.entries, [{ sourceLocation: "time[0-30000]", parsedTextLineStart: 1, parsedTextLineEnd: 1,
        segmentId: 1, textOrigin: "user_supplied" }]);
      await service.selectActiveTranscript(source, "azure");
      await expectSearch(root, "azure", "azure original");
      await service.selectActiveTranscript(source, "openai");
      const restored = await fs.readFile(visible, "utf8");
      assert.ok(restored.includes("corrected speech"));
      assert.ok(restored.includes(gap + (to === "Hebrew" ? "(שקט)" : "(silence)")));
      await expectSearch(root, "openai", "corrected speech");
    }, from));
}

for (const [before, after] of [["(שקט)", "(silence)"], ["(silence)", "(שקט)"], ["(שקט)", "manual text"],
  ["00:00:30–00:00:41", "00:00:31–00:00:41"]] as const) {
  const fromHebrew = before !== "(silence)";
  test(`changing ${before} to ${after} on a silence line is rejected after a language change`, () =>
    recording(async (root, service, visible) => {
      const corrected = (await fs.readFile(visible, "utf8")).replace("openai original", "corrected speech");
      const edited = corrected.replace(before, after);
      await writeProjectSettings(root, { conversation: "English", artifact: fromHebrew ? "English" : "Hebrew", layoutVersion: 2 });
      await fs.writeFile(visible, edited);
      const result = await service.applyTranscriptEdits(file);
      assert.equal(result.status, "edits_rejected");
      assert.deepEqual(result.rejectedEdits, [{ kind: "not_editable", line: edited.split("\n").findIndex(s => s.startsWith("[~")) + 1 }]);
      await assert.rejects(service.selectActiveTranscript(source, "azure"), { code: "transcription_visible_edits_unresolved" });
      assert.equal(await fs.readFile(visible, "utf8"), edited);
      await expectSearch(root, "openai", "openai original");
      await fs.writeFile(visible, corrected);
      assert.equal((await service.applyTranscriptEdits(file)).status, "applied");
      await expectSearch(root, "openai", "corrected speech");
    }, fromHebrew ? "Hebrew" : "English"));
}

test("changing the entire header and silence label cannot replace the last rendered language", () =>
  recording(async (root, service, visible) => {
    const item = (await readSourceRegistry(root)).sources[source]!;
    const saved = await activeTranscriptOutcome({ projectRoot: root, sourcePath: source, locale: "he",
      sourceId: item.sourceId!, mediaSha256: item.sourceSha256! });
    assert.ok(saved);
    await writeProjectSettings(root, { conversation: "English", artifact: "English", layoutVersion: 2 });
    const translated = renderVisibleTranscript(saved.transcript, saved.corrections, "en").replace("openai original", "corrected speech");
    await fs.writeFile(visible, translated);
    assert.equal((await service.applyTranscriptEdits(file)).status, "edits_rejected");
    assert.equal((await service.applyTranscriptEdits(file)).status, "edits_rejected");
    assert.equal(await fs.readFile(visible, "utf8"), translated);
  }, "Hebrew"));
