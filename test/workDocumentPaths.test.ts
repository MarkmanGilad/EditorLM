import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { initializeTestProject } from "./projectFixture.js";
import { updateProjectLanguageSettings } from "../src/core/projectSettings.js";
import { refreshManagedProjectMap } from "../src/project/projectAssets.js";

for (const artifact of ["Hebrew", "English"] as const) {
  test(`fresh ${artifact} artifact project uses its filenames despite opposite conversation language`, async () => {
    const root = await mkdtemp(join(tmpdir(), "editorlm-work-names-"));
    try {
      await initializeTestProject(root, { artifact, conversation: artifact === "Hebrew" ? "English" : "Hebrew" });
      const settings = await readFile(join(root, ".editorlm/PROJECT_SETTINGS.md"), "utf8");
      const map = await readFile(join(root, ".editorlm/PROJECT_MAP.md"), "utf8");
      const subject = artifact === "Hebrew" ? "נושא הפרויקט.md" : "PROJECT_SUBJECT.md";
      assert.ok(settings.includes(`work/${subject}`));
      const subjectLink = /\[Project Subject\]\(([^)]+)\)/.exec(map)![1]!;
      assert.equal(decodeURI(subjectLink), `../work/${subject}`);
      await writeFile(join(root, "work", subject), "test subject");
      assert.equal(await readFile(join(root, ".editorlm", decodeURI(subjectLink)), "utf8"), "test subject");
      if (artifact === "Hebrew") {
        for (const name of ["ראיות רפואיות.md", "סיכום רפואי.md", "פערי ראיות.md", "עמודים להשלמה.md", "<document-id>.תוכנית.md", "<document-id>.אימות.md", "<packet-id>.תוכן עניינים.md", "<document-id>.להפקה.md"]) assert.ok(settings.includes(`work/${name}`), name);
        assert.doesNotMatch(map, /work\/(?:PROJECT_SUBJECT|MEDICAL_EVIDENCE|MEDICAL_SUMMARY)\.md|\.PLAN\.md|\.VERIFICATION\.md/);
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
    assert.ok(updated.includes("work/נושא הפרויקט.md"));
    assert.ok(updated.includes("work/<document-id>.אימות.md"));
    await writeFile(target, updated);
    await refreshManagedProjectMap(root, 2);
    assert.ok(decodeURI(await readFile(join(root, ".editorlm/PROJECT_MAP.md"), "utf8")).includes("../work/נושא הפרויקט.md"));
    assert.equal(updateProjectLanguageSettings(updated, { conversation: "English", artifact: "English" }), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});
