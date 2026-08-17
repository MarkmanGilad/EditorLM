import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  defaultProjectFolders,
  canProcessSources,
  getPrimaryWorkflowAction,
  getProcessScopeOptions,
  getWorkflowState,
  isProjectSubjectAgreed,
} from "../src/core/projectWorkflow.js";
import {
  initializeProject,
  migrateProjectMapName,
  upgradeProjectSubjectStartGuidance,
} from "../src/project/projectInitializer.js";
import { ensureCodexSidebar, type CodexHost } from "../src/integrations/codexSidebar.js";
import { collectSourceInventory } from "../src/sources/sourceDiscovery.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "../src/ui/welcome.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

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

test("Stage 4 classifies sources without reading their contents", () => {
  const inventory = collectSourceInventory([
    "sources/cases/smith.pdf",
    "sources/notes.md",
    "sources/archive.zip",
    "outside-paper.docx",
    "knowledge/generated.md",
    "excluded/not-for-this-project.pdf",
    "planning/plan.md",
  ]);

  assert.deepEqual(inventory.unprocessed.map((source) => source.path), [
    "sources/cases/smith.pdf",
    "sources/notes.md",
  ]);
  assert.deepEqual(inventory.unsupported.map((source) => source.path), ["sources/archive.zip"]);
  assert.deepEqual(inventory.needsPlacementReview.map((source) => source.path), ["outside-paper.docx"]);
  assert.equal(inventory.excludedCount, 1);
});

test("EditorLM contributes its workflow view below the standard Explorer tree", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    activationEvents: string[];
    scripts: Record<string, string>;
    contributes: {
      views?: Record<string, Array<{ id: string; name: string; type?: string }>>;
      viewsContainers?: {
        activitybar?: Array<{ id: string; title: string; icon: string }>;
      };
    };
  };

  assert.deepEqual(manifest.contributes.views?.explorer, [{
    id: "editorlm.home",
    name: "EditorLM",
    type: "webview",
  }]);
  assert.equal(manifest.contributes.viewsContainers?.activitybar, undefined);
  assert.ok(manifest.activationEvents.includes("onStartupFinished"));
  assert.match(manifest.scripts["package:vsix"], /vsce package/);
  assert.match(manifest.scripts["install:local"], /--install-extension/);
  assert.match(manifest.scripts["install:local"], /--force/);
});

test("EditorLM shows its welcome page until the current folder is initialized", () => {
  assert.equal(shouldShowWelcome({ workspaceOpen: false, initialized: false }), true);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: false }), true);
  assert.equal(shouldShowWelcome({ workspaceOpen: true, initialized: true }), false);
  assert.ok(welcomeStartupDelayMs > 0);
});

test("the welcome page explains that EditorLM appears inside Explorer", () => {
  const html = getWelcomeHtml(true);
  assert.match(html, /aria-label="Explorer icon"/);
  assert.match(html, /EditorLM panel appears below the normal project file tree/);
  assert.match(html, /If Codex asks you to sign in, complete sign-in in the Codex panel/);
  assert.match(html, /click <strong>Next<\/strong> and then <strong>Sign In<\/strong>/);
  assert.match(html, /class="codex-setup"/);
  assert.doesNotMatch(html, /aria-label="EditorLM icon"/);
});

test("the EditorLM panel renders initialization as a real button", () => {
  const html = getEditorLmPanelHtml({
    initialized: false,
    nextMessage: "Initialize this folder as an EditorLM project.",
    primaryAction: "initialize",
  });
  assert.match(html, /Before initializing, check the Codex panel on the right/);
  assert.match(html, /click <strong>Next<\/strong> and then <strong>Sign In<\/strong>/);
  assert.match(html, /class="codex-setup"/);
  assert.match(html, /<button class="primary" data-command="initialize">Initialize EditorLM Project<\/button>/);
});

test("the EditorLM panel tells the user the exact Codex prompt for the Project Subject", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    nextMessage: "Start the Project Subject in Codex before processing sources.",
    codexPrompt: "Start Project Subject",
  });
  assert.match(html, /In the Codex chat, type:/);
  assert.match(html, /<code>Start Project Subject<\/code>/);
  assert.doesNotMatch(html, /Define Project Subject with Codex<\/button>/);
});

test("the EditorLM panel shows source status and a persistent placement warning", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    nextMessage: "Add sources.",
    sourceInventory: collectSourceInventory([
      "sources/cases/smith.pdf",
      "sources/archive.zip",
      "incoming/other-paper.docx",
    ]),
  });

  assert.match(html, /1 unprocessed source/);
  assert.match(html, /1 unsupported file/);
  assert.match(html, /Possible source outside <code>sources\/<\/code>/);
  assert.match(html, /incoming\/other-paper\.docx/);
});

test("the welcome command does not call an unsupported VS Code close-welcome command", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.doesNotMatch(extensionSource, /workbench\.action\.closeWelcomePage/);
  assert.match(extensionSource, /createWebviewPanel/);
});

test("the welcome folder action explicitly reuses the current VS Code window", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /executeCommand\("vscode\.openFolder", undefined, false\)/);
});

test("an initialized project guides the user to the future Project Subject stage", () => {
  assert.equal(getWorkflowState({ initialized: true }).nextStep, "define-subject");
  assert.match(getWorkflowState({ initialized: true }).message, /Start Project Subject/);
  assert.equal(getPrimaryWorkflowAction({ initialized: false })?.command, "editorlm.initializeProject");
  assert.equal(getPrimaryWorkflowAction({ initialized: true }), undefined);
});

test("an agreed Project Subject advances the workflow to Add sources", () => {
  const workflow = getWorkflowState({ initialized: true, projectSubject: "agreed" });
  assert.equal(workflow.nextStep, "add-sources");
  assert.match(workflow.message, /Add source documents to sources\//);
  assert.match(workflow.message, /Windows File Explorer or VS Code Explorer/);
  assert.equal(isProjectSubjectAgreed("---\neditorlm_project_subject: agreed\n---\n# Subject"), true);
  assert.equal(isProjectSubjectAgreed("# Subject\nThe parties agreed on a schedule."), false);
  assert.equal(isProjectSubjectAgreed("# Draft\n\neditorlm_project_subject: agreed"), false);
  assert.equal(canProcessSources({ initialized: true, projectSubject: "agreed" }), true);
  assert.equal(canProcessSources({ initialized: true, projectSubject: "draft" }), false);
});

test("Stage 3 reveals the existing sources folder without adding an upload feature", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /revealSourcesFolderIfNeeded/);
  assert.match(extensionSource, /executeCommand\("revealInExplorer"/);
  assert.doesNotMatch(extensionSource, /workspace\.fs\.writeFile|copyFile|fs\.rename/);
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
    assert.match(agents, /Start Project Subject/);
    assert.match(agents, /skills\/project-context\/SKILL\.md/);
    assert.match(agents, /What are you writing, and what will be your sources\?/);
    assert.match(agents, /Ask at most one focused follow-up question at a time/);
    assert.match(agents, /Do not create `planning\/project_subject\.md` until the user has provided enough context/);

    const projectMap = await readFile(join(root, "PROJECT_MAP.md"), "utf8");
    assert.match(projectMap, /# Project Map/);
    assert.match(projectMap, /\[Excluded documents\]\(excluded\/\)/);
    assert.match(projectMap, /editorlm_project_subject: agreed/);
    assert.match(agents, /Read `PROJECT_MAP\.md`/);

    const skill = await readFile(join(root, "skills", "project-context", "SKILL.md"), "utf8");
    assert.match(skill, /Converse with the user in Hebrew/);
    assert.match(skill, /Start Project Subject/);
    assert.match(skill, /What are you writing, and what will be your sources\?/);
    assert.match(skill, /Do not turn this step into planning, outlining, or a long questionnaire/);
    assert.match(skill, /Do not create `planning\/project_subject\.md` yet/);
    assert.match(skill, /editorlm_project_subject: agreed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project migrates its navigation map without losing content", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "PROJECT_CONTEXT.md"), "# Existing map\n", "utf8");
    await migrateProjectMapName(root);

    assert.equal(await readFile(join(root, "PROJECT_MAP.md"), "utf8"), "# Existing map\n");
    await assert.rejects(stat(join(root, "PROJECT_CONTEXT.md")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project receives the clarified Project Subject start rule without replacing its instructions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "# User instructions\n\nKeep this text.\n", "utf8");
    await upgradeProjectSubjectStartGuidance(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Keep this text/);
    assert.match(agents, /Do not create `planning\/project_subject\.md` until the user has provided enough context/);
    assert.match(agents, /Ask at most one focused follow-up question at a time/);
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
