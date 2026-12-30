import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, symlink, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { updateProjectLanguageSettings } from "../src/core/projectSettings.js";
import { refreshManagedProjectMap } from "../src/project/projectAssets.js";
import { listWorkDocuments, refreshWorkDocumentRegister } from "../src/project/workDocuments.js";

test("the work register tracks nested working files separately from sources and skips linked directories", async t => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-work-register-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "work/טיוטות"), { recursive: true });
  await mkdir(join(root, "sources"));
  await writeFile(join(root, "sources/source.md"), "evidence");
  await symlink(join(root, "sources"), join(root, "work/linked"), "junction");
  const file = "work/טיוטות/דף נוסחאות — שיטות כמותיות.md";
  await writeFile(join(root, file), "draft");
  await writeFile(join(root, "work/~$notes.docx"), "lock");
  await refreshWorkDocumentRegister(root, 2);
  const register = join(root, ".editorlm/state/work-documents.json");
  assert.deepEqual(JSON.parse(await readFile(register, "utf8")), { documents: [file] });
  await rename(join(root, file), join(root, "work/final.md"));
  assert.deepEqual(await listWorkDocuments(root, 2), ["work/final.md"]);
  await rm(join(root, "work/final.md"));
  await refreshWorkDocumentRegister(root, 2);
  assert.deepEqual(JSON.parse(await readFile(register, "utf8")), { documents: [] });
});

for (const artifact of ["Hebrew", "English"] as const) {
  test(`fresh ${artifact} artifact project uses its filenames despite opposite conversation language`, async () => {
    const root = await mkdtemp(join(tmpdir(), "editorlm-work-names-"));
    try {
      await initializeTestProject(root, { artifact, conversation: artifact === "Hebrew" ? "English" : "Hebrew" });
      const settings = await readFile(join(root, ".editorlm/PROJECT_SETTINGS.md"), "utf8");
      const map = await readFile(join(root, ".editorlm/PROJECT_MAP.md"), "utf8");
      assert.doesNotMatch(settings, /Project Subject|PROJECT_SUBJECT|נושא הפרויקט/);
      assert.doesNotMatch(map, /Project Subject|PROJECT_SUBJECT|נושא הפרויקט/);
      assert.match(map, /## Project configuration/);
      if (artifact === "Hebrew") {
        for (const name of ["ראיות רפואיות.md", "סיכום רפואי.md", "פערי ראיות.md", "עמודים להשלמה.md", "<document-id>.תוכנית.md", "<document-id>.אימות.md", "<packet-id>.תוכן עניינים.md", "<document-id>.להפקה.md"]) assert.ok(settings.includes(`work/${name}`), name);
        assert.doesNotMatch(map, /work\/(?:MEDICAL_EVIDENCE|MEDICAL_SUMMARY)\.md|\.PLAN\.md|\.VERIFICATION\.md/);
      }
      assert.doesNotMatch(map, /\{\{[A-Z_]+\}\}/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test("changing current document language updates role paths and preserves unrelated settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-work-names-"));
  try {
    await initializeTestProject(root, { conversation: "English", artifact: "English" });
    const target = join(root, ".editorlm/PROJECT_SETTINGS.md");
    const original = await readFile(target, "utf8") + "\nUser note: keep this unchanged.\n";
    const updated = updateProjectLanguageSettings(original, { conversation: "English", artifact: "Hebrew" });
    assert.match(updated, /artifact_language: he/);
    assert.match(updated, /conversation_language: en/);
    assert.ok(updated.endsWith("User note: keep this unchanged.\n"));
    assert.doesNotMatch(updated, /Project Subject|PROJECT_SUBJECT|נושא הפרויקט/);
    assert.ok(updated.includes("work/<document-id>.אימות.md"));
    await writeFile(target, updated);
    await refreshManagedProjectMap(root, 2);
    assert.doesNotMatch(decodeURI(await readFile(join(root, ".editorlm/PROJECT_MAP.md"), "utf8")), /Project Subject|PROJECT_SUBJECT|נושא הפרויקט/);
    assert.equal(updateProjectLanguageSettings(updated, { conversation: "English", artifact: "English" }), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const folder of ["Other project", "פרויקט נוסף"]) {
  test("work files exclude private EditorLM directories under " + folder, async t => {
    const root = await mkdtemp(join(tmpdir(), "editorlm-private-work-"));
    t.after(() => rm(root, {recursive:true, force:true}));
    const base = "work/" + folder;
    const visible = [base + "/.editorlm-notes/מחשבות.md", base + "/.editorlm.files/notes.txt",
      base + "/editorlm/report.md", base + "/EditorLM-tags-export.json"];
    const hidden = [base + "/.editorlm/tagging.sqlite", base + "/.editorlm/tagging.sqlite-journal",
      base + "/.editorlm/tagging-backups/past.sqlite", base + "/sub/.EditorLM/state/source-registry.json",
      base + "/deep/sub/.EDITORLM/processed/transcript.txt"];
    for (const relative of [...visible,...hidden]) {
      await mkdir(dirname(join(root, relative)), {recursive:true});
      await writeFile(join(root, relative), "fixture");
    }
    assert.deepEqual(await listWorkDocuments(root, 2), visible.sort());
    await refreshWorkDocumentRegister(root, 2);
    assert.deepEqual(JSON.parse(await readFile(join(root, ".editorlm/state/work-documents.json"), "utf8")),
      {documents:visible});
    for (const relative of hidden) assert.equal(await readFile(join(root, relative), "utf8"), "fixture");
  });
}
