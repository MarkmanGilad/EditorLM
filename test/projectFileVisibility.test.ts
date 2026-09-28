import assert from "node:assert/strict";
import test from "node:test";

import {
  applyEditorLmReadOnlyProtection,
  applyProjectFileVisibility,
  editorLmFileExclusionKeys,
  editorLmReadOnlyKeys,
  getProjectFileVisibilityState,
} from "../src/project/projectFileVisibility.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

test("clean view adds only EditorLM-owned exclusions", () => {
  const original = { "**/*.tmp": true, "**/generated": { when: "$(basename).ts" } };
  const updated = applyProjectFileVisibility(original, "clean");

  assert.deepEqual(updated, {
    ...original,
    ...Object.fromEntries(editorLmFileExclusionKeys.map((key) => [key, true])),
  });
  assert.deepEqual(original, { "**/*.tmp": true, "**/generated": { when: "$(basename).ts" } });
});

test("show EditorLM files removes only EditorLM-owned exclusions", () => {
  const updated = applyProjectFileVisibility({
    ...Object.fromEntries(editorLmFileExclusionKeys.map((key) => [key, true])),
    "**/*.tmp": true,
  }, "show-editorlm");

  assert.deepEqual(updated, { "**/*.tmp": true });
  assert.equal((editorLmFileExclusionKeys as readonly string[]).includes("**/.editorlm"), true);
  assert.ok(editorLmFileExclusionKeys.includes("**/.agents"));
  assert.ok(editorLmFileExclusionKeys.includes("**/.claude"));
  assert.ok(editorLmFileExclusionKeys.includes("**/.codex"));
  assert.ok(!editorLmFileExclusionKeys.some(key => key.includes("user Skills")));
  assert.ok(editorLmFileExclusionKeys.includes("**/.editorlm/state"));
  assert.ok(!editorLmFileExclusionKeys.some((key) => key.includes("skills/user")));
});

test("read-only protection adds only EditorLM-managed paths", () => {
  const original = { "**/vendor/**": true };
  const updated = applyEditorLmReadOnlyProtection(original);

  assert.deepEqual(updated, {
    ...original,
    ...Object.fromEntries(editorLmReadOnlyKeys.map((key) => [key, true])),
  });
  assert.deepEqual(original, { "**/vendor/**": true });
  assert.ok(editorLmReadOnlyKeys.includes(".agents/skills/editorlm-*/**"));
  assert.ok(editorLmReadOnlyKeys.includes(".editorlm/tools/**"));
  assert.ok(!editorLmReadOnlyKeys.some((key) => key.includes("skills/user") || key.includes("work")));
});

test("visibility state distinguishes local clean view from inherited hiding", () => {
  assert.deepEqual(getProjectFileVisibilityState({
    ...Object.fromEntries(editorLmFileExclusionKeys.map((key) => [key, true])),
  }), { mode: "clean", limitedByOtherSettings: false });

  assert.deepEqual(getProjectFileVisibilityState({}, { "**/.editorlm/state": true }), {
    mode: "show-editorlm",
    limitedByOtherSettings: true,
  });
});

test("initialized panel has no hidden-file selector or workflow controls", () => {
  const clean = getEditorLmPanelHtml({
    initialized: true,
  });
  assert.match(clean, /Ask the agent how to continue/);
  assert.doesNotMatch(clean, /Project files|set-clean-view|show-editorlm-files/);
  assert.doesNotMatch(clean, /Start Project Definition|Assess Source Processing|Review Evidence Gaps/);

  const beforeSetup = getEditorLmPanelHtml({
    initialized: false,
  });
  assert.doesNotMatch(beforeSetup, /data-command="set-clean-view"/);
});

test("clean-view setup preserves unrelated exclusions and is idempotent", () => {
  const current = { "**/.editorlm": false, "**/private": true, "**/user-skill": { when: "README.md" } };
  const migrated = applyProjectFileVisibility(current, "clean");
  assert.equal(migrated["**/.editorlm"], true);
  assert.equal(migrated["**/.editorlm/state"], true);
  assert.equal(migrated["**/private"], true);
  assert.deepEqual(migrated["**/user-skill"], { when: "README.md" });
  assert.deepEqual(applyProjectFileVisibility(migrated, "clean"), migrated);

  const userHidden = applyProjectFileVisibility({ "**/.editorlm": true, "**/private": true }, "clean");
  assert.equal(userHidden["**/.editorlm"], true);
  assert.equal(userHidden["**/.editorlm/state"], true);
  assert.equal(userHidden["**/private"], true);
});
