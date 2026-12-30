// Run after compile with node scripts/test-report.cjs tagging-scale node test/taggingScale.benchmark.cjs
// Synthetic UTF-16 text. Reports include durations, counts and memory only. Rendering is tested separately.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { performance } = require("node:perf_hooks");
const { capture, planGroup, saveCapture } = require("../out/src/tagging/actions.js");
const { anchorFor } = require("../out/src/tagging/anchors.js");
const { directContent } = require("../out/src/tagging/content.js");
const { sha, TagEdit, emptyState } = require("../out/src/tagging/model.js");
const { panel } = require("../out/src/tagging/presentation.js");
const { readTagQuery } = require("../out/src/tagging/query.js");
const { verifyTags } = require("../out/src/tagging/review.js");
const { TagEditorState } = require("../out/src/tagging/editorState.js");
const { writeTags } = require("../out/src/tagging/store.js");
const stats = {}, start = () => performance.now();
function sample(key, from) { (stats[key] ??= []).push(start() - from); }
async function fixture(root) {
  await fs.mkdir(path.join(root, ".editorlm"), { recursive: true });
  await fs.mkdir(path.join(root, "work"), { recursive: true });
  const data = new TagEdit(emptyState());
  const tags = Array.from({ length: 500 }, (_, i) => data.editTag("תגית " + i));
  const selections = [];
  for (let i = 0; i < 100; i++) {
    const file = "work/מחברת " + i + ".md";
    const n = i === 0 ? 1000 : i <= 90 ? 91 : 90;
    const blocks = Array.from({ length: n }, (_, j) => "מחברת " + i + " · שורת מחקר " + j + " · דוגמת טקסט נבחרת " + j);
    const text = blocks.join("\n");
    await fs.writeFile(path.join(root, file), text);
    const hash = sha(text);
    const doc = data.document({ path: file, hash });
    const content = directContent(text, { sourceSha256: hash, canonicalTextSha256: hash }, true);
    let start = 0;
    for (let j = 0; j < n; j++) {
      const end = start + blocks[j].length;
      const a = anchorFor(content, start, end);
      const saved = data.passage(doc.id, a);
      data.link("passages", [saved.id], [{ id: tags[(i + j) % tags.length].id }]);
      if (i === 0 && j < 24) selections.push({ type: "text", source: file, start, end, normalizedHash: hash });
      start = end + 1;
    }
  }
  assert.equal(data.data.passages.size, 10000);
  const at = start();
  await writeTags(root, "", data.changes());
  sample("initialWrite", at);
  return { tags, selections };
}

module.exports = { fixture };

if (require.main === module) (async () => {
  const parent = await fs.realpath(os.tmpdir());
  assert.doesNotMatch(parent, /dropbox/i);
  assert.ok(process.env.EDITORLM_TEST_REPORT);
  const root = await fs.mkdtemp(path.join(parent, "editorlm-metrics-"));
  try {
    const { tags, selections } = await fixture(root);
    let at = start();
    const session = new TagEditorState(root);
    const initial = await verifyTags(root, { editor: true, data: session.read() });
    const first = panel(initial, "bench");
    sample("firstProjection", at);
    assert.equal(first.passages.length, 10000);
    assert.equal(first.documents.length, 100);
    at = start();
    await readTagQuery(root, "list_tags", {});
    sample("agentTagList", at);
    for (const selection of selections) {
      at = start();
      const pending = await capture(root, selection, session);
      sample("beforePicker", at);
      at = start();
      const next = await saveCapture(root, pending, { tags: [{ id: tags.at(-1).id }] }, session);
      sample("confirmationToCommit", at);
      assert.ok(next.changed);
      const reload = start();
      const state = session.read();
      sample("readCommittedRows", reload);
      const verified = start();
      const view = await verifyTags(root, { data: state, editor: true, files: next.files });
      sample("verifyAllFiles", verified);
      const hydrate = start();
      const updated = panel(view, "bench");
      sample("projection", hydrate);
      sample("confirmationToFullProjection", at);
      assert.equal(updated.passages.filter(p => p.id === next.id && p.tagIds.length === 2).length, 1);
    }
    at = start();
    const view = await verifyTags(root, { editor: true, data: session.read() });
    sample("groupRevalidation", at);
    const batch = planGroup(new TagEdit(view.data), "passages", [...view.active.keys()].slice(0, 200), [{ id: tags.at(-2).id }]);
    const locking = start();
    const token = await writeTags(root, view.data.token, batch.edit.changes(), {
      bulk: true, validate: () => view.files.validate(), confirm: view.files.confirm,
    });
    session.saved(batch.edit.data, token);
    sample("groupCommitIncludingBackup", locking);
    const refreshed = panel(await verifyTags(root, { editor: true, data: session.read(), files: view.files }), "bench");
    const targets = new Set(batch.ids);
    assert.equal(refreshed.passages.filter(p => targets.has(p.id) && p.tagIds.includes(tags.at(-2).id)).length, 200);
    sample("groupIncludingProjection", at);
    const ms = Object.fromEntries(Object.entries(stats).map(([name, samples]) => {
      samples.sort((a, b) => a - b);
      return [name, { n: samples.length, median: Math.round(samples[Math.floor(samples.length / 2)]),
        p95: Math.round(samples[Math.ceil(.95 * samples.length) - 1]) }];
    }));
    console.log(JSON.stringify({ ms, maximumResidentMiB: Math.ceil(process.resourceUsage().maxRSS / 1024) }, null, 2));
  } finally {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { force: true, recursive: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
