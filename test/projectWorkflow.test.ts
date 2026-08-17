import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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
import { processBasicTextSource, processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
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
    "docs",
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
    "sources/data.csv",
    "sources/evidence.xlsx",
      "sources/archive.zip",
      "outside-paper.docx",
      "knowledge/generated.md",
      "knowledge/misplaced-source.pdf",
      "excluded/not-for-this-project.pdf",
      "planning/plan.md",
      "AGENTS.md",
      "PROJECT_MAP.md",
      "docs/PROJECT_MAP.md",
  ]);

  assert.deepEqual(inventory.unprocessed.map((source) => source.path), [
    "sources/cases/smith.pdf",
    "sources/data.csv",
    "sources/evidence.xlsx",
    "sources/notes.md",
  ]);
  assert.deepEqual(inventory.unsupported.map((source) => source.path), ["sources/archive.zip"]);
  assert.deepEqual(inventory.needsPlacementReview.map((source) => source.path), [
    "knowledge/misplaced-source.pdf",
    "outside-paper.docx",
  ]);
  assert.equal(inventory.excludedCount, 1);
});

test("Basic Source Processing automatically records a directly readable source locally", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-basic-processing-"));
  try {
    await writeFile(join(root, "notes.md"), "# Notes\n\nA local source.\n", "utf8");

    const result = await processBasicTextSource(root, "notes.md");

    assert.equal(result.outcome, "processed");
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "source-registry.json"), "utf8")) as {
      sources: Record<string, { format: string; lastProcessed: { characterCount: number } }>;
    };
    assert.equal(registry.sources["notes.md"].format, "markdown");
    assert.equal(registry.sources["notes.md"].lastProcessed.characterCount, 25);
    const log = await readFile(join(root, ".editorlm", "processing-log.jsonl"), "utf8");
    assert.match(log, /"outcome":"processed"/);
    assert.equal(await readFile(join(root, "notes.md"), "utf8"), "# Notes\n\nA local source.\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Basic Source Processing includes directly readable sources already present at initialization", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-existing-sources-"));
  try {
    await mkdir(join(root, "sources"));
    await writeFile(join(root, "sources", "existing.txt"), "Existing local source", "utf8");

    const results = await processExistingBasicTextSources(root);

    assert.deepEqual(results.map((result) => result.relativePath), ["sources/existing.txt"]);
    const registry = JSON.parse(await readFile(join(root, ".editorlm", "source-registry.json"), "utf8")) as {
      sources: Record<string, unknown>;
    };
    assert.ok(registry.sources["sources/existing.txt"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("opening an initialized project queues its existing directly readable sources", async () => {
  const extensionSource = await readFile("src/extension.ts", "utf8");
  assert.match(extensionSource, /processExistingBasicTextSources\(existingRoot\.fsPath\)/);
  assert.match(extensionSource, /pathExists\(path\.join\(existingRoot\.fsPath, "AGENTS\.md"\)\)/);
});

test("EditorLM contributes its workflow view below the standard Explorer tree", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as {
    activationEvents: string[];
    scripts: Record<string, string>;
    extensionDependencies: string[];
    dependencies?: Record<string, string>;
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
  assert.ok(manifest.extensionDependencies.includes("openai.chatgpt"));
  assert.ok(manifest.extensionDependencies.includes("KunalPathak.safe-pdf-viewer"));
  assert.match(manifest.scripts["package:vsix"], /vsce package/);
  assert.match(manifest.scripts["package:vsix"], /--no-dependencies/);
  assert.match(manifest.scripts["package:vsix"], /release\\editorlm-/);
  assert.match(manifest.scripts["install:local"], /--install-extension/);
  assert.match(manifest.scripts["install:local"], /release\\editorlm-/);
  assert.match(manifest.scripts["install:local"], /--force/);
  assert.equal(manifest.dependencies?.["node-html-parser"], undefined);
  const vscodeIgnore = await readFile(".vscodeignore", "utf8");
  assert.doesNotMatch(vscodeIgnore, /^node_modules\/$/m);
  assert.match(vscodeIgnore, /^installer\/$/m);
  assert.match(vscodeIgnore, /^release\/$/m);
  assert.match(vscodeIgnore, /^scripts\/$/m);
});

test("the Windows release launcher installs the adjacent VSIX and can bootstrap VS Code", async () => {
  const launcher = await readFile("installer/Install-EditorLM.cmd", "utf8");
  const installer = await readFile("installer/Install-EditorLM.ps1", "utf8");

  assert.match(launcher, /Install-EditorLM\.ps1/);
  assert.match(installer, /editorlm-\*\.vsix/);
  assert.match(installer, /Get-Command\s+"code\.cmd"/);
  assert.match(installer, /https:\/\/update\.code\.visualstudio\.com\/latest\/win32-x64-user\/stable/);
  assert.match(installer, /--install-extension/);
  assert.match(installer, /--force/);
  assert.match(installer, /Start-Process/);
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
    primaryAction: "process",
    sourceInventory: collectSourceInventory([
      "sources/cases/smith.pdf",
      "sources/archive.zip",
      "incoming/other-paper.docx",
    ]),
  });

  assert.match(html, /1 detected source/);
  assert.match(html, /1 unsupported file/);
  assert.doesNotMatch(html, /detected source in <code>sources\/<\/code> ·/);
  assert.match(html, /1 detected source in <code>sources<\/code><br>1 unsupported file/);
  assert.match(html, /Possible source outside <code>sources<\/code>/);
  assert.match(html, /incoming\/other-paper\.docx/);
});

test("the EditorLM panel distinguishes automatic local preparation from AI processing", () => {
  const html = getEditorLmPanelHtml({
    initialized: true,
    nextMessage: "Add sources.",
    primaryAction: "process",
    sourceInventory: collectSourceInventory(["sources/notes.md", "sources/paper.pdf"]),
    basicProcessing: { locallyPrepared: 1, failed: 0, awaitingAi: 1 },
  });

  assert.match(html, /1 locally prepared text source/);
  assert.match(html, /1 source awaiting AI processing/);
  assert.match(html, /Process Sources/);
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
  assert.match(workflow.message, /Add source documents to sources using/);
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

    const projectMap = await readFile(join(root, "docs", "PROJECT_MAP.md"), "utf8");
    assert.match(projectMap, /# Project Map/);
    assert.match(projectMap, /\[Excluded documents\]\(\.\.\/excluded\/\)/);
    assert.match(projectMap, /editorlm_project_subject: agreed/);
    assert.match(agents, /Read `docs\/PROJECT_MAP\.md`/);
    await assert.rejects(stat(join(root, "PROJECT_MAP.md")));

    const skill = await readFile(join(root, "skills", "project-context", "SKILL.md"), "utf8");
    assert.match(skill, /Converse with the user in Hebrew/);
    assert.match(skill, /Start Project Subject/);
    assert.match(skill, /What are you writing, and what will be your sources\?/);
    assert.match(skill, /Do not turn this step into planning, outlining, or a long questionnaire/);
    assert.match(skill, /Do not create `planning\/project_subject\.md` yet/);
    assert.match(skill, /editorlm_project_subject: agreed/);
    const processingSkill = await readFile(join(root, "skills", "source-processing", "SKILL.md"), "utf8");
    assert.match(processingSkill, /editorlm-evidence-gap-check: v1/);
    assert.match(processingSkill, /explicitly authorize a web search/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project moves its navigation map into docs without losing content", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "PROJECT_MAP.md"), "# Existing map\n", "utf8");
    await migrateProjectMapName(root);

    assert.equal(await readFile(join(root, "docs", "PROJECT_MAP.md"), "utf8"), "# Existing map\n");
    await assert.rejects(stat(join(root, "PROJECT_MAP.md")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an existing project receives the clarified Project Subject start rule without replacing its instructions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-project-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "# User instructions\n\nKeep this text.\n", "utf8");
    await mkdir(join(root, "skills", "source-processing"), { recursive: true });
    await writeFile(join(root, "skills", "source-processing", "SKILL.md"), "# Source Processing\n", "utf8");
    await upgradeProjectSubjectStartGuidance(root);

    const agents = await readFile(join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /Keep this text/);
    assert.match(agents, /Do not create `planning\/project_subject\.md` until the user has provided enough context/);
    assert.match(agents, /Ask at most one focused follow-up question at a time/);
    const processingSkill = await readFile(join(root, "skills", "source-processing", "SKILL.md"), "utf8");
    assert.match(processingSkill, /Do not search the web, download material, or use external material unless/);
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
