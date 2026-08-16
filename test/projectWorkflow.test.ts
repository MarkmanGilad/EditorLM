import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  defaultProjectFolders,
  getProcessScopeOptions,
  getWorkflowState,
} from "../src/core/projectWorkflow.js";
import { initializeProject } from "../src/project/projectInitializer.js";
import { ensureCodexSidebar, type CodexHost } from "../src/integrations/codexSidebar.js";

test("setup creates every approved project folder including excluded", () => {
  assert.deepEqual(defaultProjectFolders, [
    "sources",
    "excluded",
    "knowledge",
    "planning",
    "draft",
    "skills",
    ".editorlm",
  ]);
});

test("Process Sources offers the approved scopes without processing", () => {
  assert.deepEqual(
    getProcessScopeOptions().map((option) => option.id),
    ["new-or-changed", "all", "folder", "selected-files"],
  );
});

test("EditorLM contributes its workflow below VS Code Explorer without a duplicate activity-bar view", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    contributes: {
      views?: Record<string, Array<{ id: string }>>;
      viewsContainers?: unknown;
    };
  };

  assert.deepEqual(manifest.contributes.views?.explorer, [{ id: "editorlm.workflow", name: "EditorLM Workflow" }]);
  assert.equal(manifest.contributes.viewsContainers, undefined);
  assert.equal(manifest.contributes.views?.editorlm, undefined);
});

test("an initialized project guides the user to the future Project Subject stage", () => {
  assert.equal(getWorkflowState({ initialized: true }).nextStep, "define-subject");
});

test("initialization creates the approved local project shell", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await initializeProject(root, { conversation: "Hebrew", artifact: "English" });

    await Promise.all(
      defaultProjectFolders.map((folder) => stat(join(root, folder))),
    );

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Converse with the user in: Hebrew/);
    assert.match(agents, /Create or substantially rewrite project artifacts in: English/);
    assert.match(agents, /excluded\/.*outside the corpus/s);

    const projectContext = await readFile(join(root, "PROJECT_CONTEXT.md"), "utf8");
    assert.match(projectContext, /\[Excluded documents\]\(excluded\/\)/);

    const skill = await readFile(join(root, "skills", "project-context", "SKILL.md"), "utf8");
    assert.match(skill, /Converse with the user in Hebrew/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an installed Codex extension is activated and its sidebar opened", async () => {
  const calls: string[] = [];
  const host: CodexHost = {
    findExtension: () => ({ activate: async () => { calls.push("activate"); } }),
    installExtension: async () => { calls.push("install"); },
    openSidebar: async () => { calls.push("open"); },
  };

  assert.equal(await ensureCodexSidebar(host), "opened");
  assert.deepEqual(calls, ["activate", "open"]);
});

test("a missing Codex extension is installed before opening its sidebar", async () => {
  const calls: string[] = [];
  let installed = false;
  const host: CodexHost = {
    findExtension: () =>
      installed ? { activate: async () => { calls.push("activate"); } } : undefined,
    installExtension: async () => {
      calls.push("install");
      installed = true;
    },
    openSidebar: async () => { calls.push("open"); },
  };

  assert.equal(await ensureCodexSidebar(host), "installed-and-opened");
  assert.deepEqual(calls, ["install", "activate", "open"]);
});
