// Run via node scripts/test-report.cjs tagging-media node test/taggingMedia.benchmark.cjs
// The WAV is PCM silence; its transcript is a synthetic data fixture, never sent to a provider.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { createHash } = require("node:crypto");
const { processBasicTextSource } = require("../out/src/sources/basicProcessing.js");
const { readSourceRegistry } = require("../out/src/sources/sourceRegistry.js");
const { canonicalTranscript } = require("../out/src/transcription/transcriptModel.js");
const { recordingId, transcriptionDirectory } = require("../out/src/transcription/transcriptionWork.js");
const { publishTranscript } = require("../out/src/transcription/transcriptPublication.js");
const { capture, checkGroup, planGroup, saveCapture } = require("../out/src/tagging/actions.js");
const { anchorFor } = require("../out/src/tagging/anchors.js");
const { writeTags } = require("../out/src/tagging/store.js");
const { TagEditorState } = require("../out/src/tagging/editorState.js");
const { TagFiles } = require("../out/src/tagging/files.js");
const { sha, TagEdit } = require("../out/src/tagging/model.js");
const { panel } = require("../out/src/tagging/presentation.js");
const { verifyTags } = require("../out/src/tagging/review.js");

const now = () => performance.now();
const stats = {};
function measure(name, begin) { (stats[name] ??= []).push(now() - begin); }
function summarize(samples) {
  const ms = [...samples].sort((a, b) => a - b);
  return { n: ms.length, median: Math.round(ms[Math.floor(ms.length / 2)]), p95: Math.round(ms[Math.ceil(ms.length * .95) - 1]) };
}

const rate = 48000, chunk = 1024 ** 2, bytes = 300 * chunk;
async function wave(file) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(bytes + 36, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(2 * rate, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(bytes, 40);
  const expected = createHash("sha256").update(header);
  const fd = await fs.open(file, "wx", 0o600);
  try {
    await fd.writeFile(header);
    const silence = Buffer.alloc(chunk);
    for (let i = 0; i < 300; i++) { expected.update(silence); await fd.writeFile(silence); }
    await fd.sync();
  } finally { await fd.close(); }
  assert.equal((await fs.stat(file)).size, bytes + 44);
  return expected.digest("hex");
}

async function fixture(root, file) {
  await fs.mkdir(path.join(root, ".editorlm"));
  await fs.mkdir(path.join(root, "sources"));
  const expected = await wave(path.join(root, file));
  await processBasicTextSource(root, file);
  const record = (await readSourceRegistry(root)).sources[file];
  assert.equal(record.sourceSha256, expected);
  const durationMs = bytes / (rate * 2) * 1000;
  const transcript = {
    schemaVersion: 1, provider: "azure", sourcePath: file, sourceId: record.sourceId, mediaSha256: record.sourceSha256,
    durationMs, audioTrackOnly: false, nextSegmentId: 101,
    pieces: [{ startMs: 0, endMs: durationMs, status: "transcribed", index: 0 }],
    segments: Array.from({ length: 100 }, (_, i) => ({ id: i + 1, pieceIndex: 0, startMs: 1000 + i * 5000,
      endMs: 4000 + i * 5000, machineText: "בדיקת דמה מספר " + (i + 1) + "." })),
  };
  const dir = transcriptionDirectory(root, recordingId(transcript));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "transcript.json"), JSON.stringify(transcript));
  await publishTranscript(root, file, transcript, canonicalTranscript(transcript));
}

(async () => {
  const parent = await fs.realpath(os.tmpdir());
  assert.doesNotMatch(parent, /dropbox/i);
  assert.ok(process.env.EDITORLM_TEST_REPORT);
  const root = await fs.mkdtemp(path.join(parent, "editorlm-metrics-audio-"));
  try {
    const source = "sources/מדידת דמה.wav";
    await fixture(root, source);
    let text;
    for (let i = 0; i <= 24; i++) {
      const begin = now(), files = new TagFiles(root);
      const doc = await files.read(source);
      await files.validate();
      assert.ok(doc.content);
      text = doc.content.text;
      measure(i === 0 ? "firstValidation" : "repeatValidation", begin);
    }
    const targetMs = summarize(stats.repeatValidation).p95 + 500;
    console.log("Baseline verified; validation plus 500 ms", targetMs);
    const rows = new TagEditorState(root), normalizedHash = sha(text);
    let choice = { create: "מדידה" };
    for (let i = 1; i <= 24; i++) {
      const words = "בדיקת דמה מספר " + i + ".", start = text.indexOf(words);
      assert.ok(start >= 0);
      const selection = { type: "text", source, start, end: start + words.length, normalizedHash };
      const opening = now();
      const selected = await capture(root, selection, rows);
      measure("beforePicker", opening);
      const begin = now();
      const result = await saveCapture(root, selected, { tags: [choice] }, rows);
      measure("confirmationToCommit", begin);
      assert.ok(result.changed);
      choice = { id: result.tags[0] };
      const view = await verifyTags(root, { editor: true, data: rows.read(), files: result.files });
      const found = panel(view, "synthetic").passages.find(p => p.id === result.id);
      assert.equal(found.text, words);
      measure("confirmationToFullProjection", begin);
    }
    // Six commands race on the exact same verified revision. No stale write may
    // be rebased onto another selection. The loser can retry with a fresh choice.
    const concurrent = Array.from({ length: 6 }, (_, n) => {
      const words = "בדיקת דמה מספר " + (25 + n) + ".", start = text.indexOf(words);
      assert.ok(start >= 0);
      return { type: "text", source, start, end: start + words.length, normalizedHash };
    });
    const opened = now();
    const pending = await Promise.all(concurrent.map(selection => capture(root, selection, rows)));
    measure("parallelCaptureSix", opened);
    const racing = now();
    const saved = await Promise.allSettled(pending.map(item => saveCapture(root, item, { tags: [choice] }, rows)));
    measure("parallelConfirmSix", racing);
    const changed = saved.filter(item => item.status === "fulfilled");
    assert.equal(changed.length, 1);
    assert.equal(changed[0].value.changed, true);
    assert.ok(saved.every(item => item.status === "fulfilled" || item.reason?.code === "changed"));
    assert.equal(rows.read().passages.size, 25);
    const retry = concurrent[saved.findIndex(item => item.status === "rejected")];
    const retryBegin = now();
    const latest = await capture(root, retry, rows);
    const added = await saveCapture(root, latest, { tags: [choice] }, rows);
    assert.equal(added.changed, true);
    const final = await verifyTags(root, { editor: true });
    assert.equal(final.active.size, 26);
    assert.equal(final.data.passages.size, 26);
    assert.equal(final.data.tags.size, 1);
    assert.equal(final.data.passages.get(added.id).anchor.text, text.slice(retry.start, retry.end));
    measure("newCaptureAndSaveAfterConflictIncludingIndependentRecheck", retryBegin);

    // Complete the synthetic collection to 100 distinct retained transcript ranges.
    const tagged = new TagEdit(final.data);
    const [[documentId, current]] = final.loaded;
    for (let n = 1; n <= 100; n++) {
      const words = "בדיקת דמה מספר " + n + ".", start = text.indexOf(words);
      assert.ok(start >= 0);
      const item = tagged.passage(documentId, anchorFor(current.content, start, start + words.length));
      tagged.link("passages", [item.id], [choice]);
    }
    assert.equal(tagged.data.passages.size, 100);
    await writeTags(root, final.data.token, tagged.changes(), { validate: () => final.files.validate(), confirm: final.files.confirm });
    const registry = require("../out/src/sources/sourceRegistry.js");
    const digest = registry.fileSha256;
    const media = path.join(root, source);
    let calls = 0, ticks = 0;
    const heartbeat = setInterval(() => ticks++, 10);
    registry.fileSha256 = async file => { if (file === media) calls++; return digest(file); };
    try {
      const groupStart = now();
      const view = await verifyTags(root, { editor: true, data: rows.read() });
      assert.equal(view.active.size, 100);
      const ids = [...view.active.keys()];
      checkGroup(view, ids, "passages");
      const group = planGroup(new TagEdit(view.data), "passages", ids, [{ create: "קבוצתי" }]);
      const token = await writeTags(root, view.data.token, group.edit.changes(), {
        bulk: true, validate: () => view.files.validate(), confirm: view.files.confirm,
      });
      rows.saved(group.edit.data, token);
      measure("group100IncludingBackup", groupStart);
      const rendered = panel(await verifyTags(root, { editor: true, data: rows.read(), files: view.files }), "synthetic");
      measure("group100IncludingProjection", groupStart);
      assert.equal(rendered.passages.length, 100);
      assert.ok(rendered.passages.every(item => item.tagIds.length === 2));
      assert.equal(calls, 1);
      assert.ok(ticks > 0);
    } finally {
      registry.fileSha256 = digest;
      clearInterval(heartbeat);
    }
    // Modify only a byte at the end and restore mtime. The stale choice must fail.
    const stale = await capture(root, retry, rows), before = rows.read().token;
    const prior = await fs.stat(media);
    const fd = await fs.open(media, "r+");
    try {
      await fd.write(Buffer.from([127]), 0, 1, prior.size - 1);
      await fd.sync();
    } finally { await fd.close(); }
    await fs.utimes(media, prior.atime, prior.mtime);
    await assert.rejects(saveCapture(root, stale, { tags: [{ create: "אסור" }] }, rows), { code: "changed" });
    assert.equal(rows.read().token, before);
    assert.equal(rows.read().tags.size, 2);
    console.log(JSON.stringify({ sourceBytes: bytes + 44, targetMs, groupMediaHashes: calls, groupEventLoopTicks: ticks,
      ms: Object.fromEntries(Object.entries(stats).map(([k, samples]) => [k, summarize(samples)])),
      maximumResidentMiB: Math.ceil(process.resourceUsage().maxRSS / 1024) }, null, 2));
  } finally {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { force: true, recursive: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
