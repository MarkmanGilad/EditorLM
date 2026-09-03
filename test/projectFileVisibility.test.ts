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
    "**/.editorlm": true,
    "**/.vscode": true,
    "**/AGENTS.md": true,
    "**/.gitignore": true,
    "**/.agents/skills/editorlm-*": true,
  });
  assert.deepEqual(original, { "**/*.tmp": true, "**/generated": { when: "$(basename).ts" } });
});

test("show EditorLM files removes only EditorLM-owned exclusions", () => {
  const updated = applyProjectFileVisibility({
    "**/.editorlm": true,
    "**/.vscode": true,
    "**/AGENTS.md": true,
    "**/.gitignore": true,
    "**/.agents/skills/editorlm-*": true,
    "**/*.tmp": true,
  }, "show-editorlm");

  assert.deepEqual(updated, { "**/*.tmp": true });
  assert.equal(editorLmFileExclusionKeys.length, 5);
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
    "**/.editorlm": true,
    "**/.vscode": true,
    "**/AGENTS.md": true,
    "**/.gitignore": true,
    "**/.agents/skills/editorlm-*": true,
  }), { mode: "clean", limitedByOtherSettings: false });

  assert.deepEqual(getProjectFileVisibilityState({}, { "**/.editorlm": true }), {
    mode: "show-editorlm",
    limitedByOtherSettings: true,
  });
});

test("initialized panel renders the project-file selector without workflow controls", () => {
  const clean = getEditorLmPanelHtml({
    initialized: true,
    projectFileVisibility: { mode: "clean", limitedByOtherSettings: false },
  });
  assert.match(clean, /Project files/);
  assert.match(clean, /data-command="set-clean-view">Clean view/);
  assert.match(clean, /data-command="show-editorlm-files">Show EditorLM files/);
  assert.match(clean, /choice selected" data-command="set-clean-view"/);
  assert.doesNotMatch(clean, /Start Project Definition|Assess Source Processing|Review Evidence Gaps/);

  const beforeSetup = getEditorLmPanelHtml({
    initialized: false,
    projectFileVisibility: { mode: "clean", limitedByOtherSettings: false },
  });
  assert.doesNotMatch(beforeSetup, /data-command="set-clean-view"/);
});

test("panel reports inherited exclusions and escapes visibility errors", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    projectFileVisibility: { mode: "show-editorlm", limitedByOtherSettings: true },
    projectFileVisibilityError: "Could not update <settings>.",
  });
  assert.match(html, /Some EditorLM files are still hidden by your VS Code settings/);
  assert.match(html, /Could not update &lt;settings&gt;\./);
});
