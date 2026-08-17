"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const promises_1 = require("node:fs/promises");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const node_test_1 = __importDefault(require("node:test"));
const projectWorkflow_js_1 = require("../src/core/projectWorkflow.js");
const projectInitializer_js_1 = require("../src/project/projectInitializer.js");
const codexSidebar_js_1 = require("../src/integrations/codexSidebar.js");
const sourceDiscovery_js_1 = require("../src/sources/sourceDiscovery.js");
const welcome_js_1 = require("../src/ui/welcome.js");
const panel_js_1 = require("../src/ui/panel.js");
(0, node_test_1.default)("setup creates every approved project folder including excluded", () => {
    strict_1.default.deepEqual(projectWorkflow_js_1.defaultProjectFolders, [
        "sources",
        "excluded",
        "knowledge",
        "planning",
        "draft",
        "skills",
        ".editorlm",
    ]);
});
(0, node_test_1.default)("Process Sources offers the approved scopes without processing", () => {
    strict_1.default.deepEqual((0, projectWorkflow_js_1.getProcessScopeOptions)().map((option) => option.id), ["new-or-changed", "all", "folder", "selected-files"]);
});
(0, node_test_1.default)("Stage 4 classifies sources without reading their contents", () => {
    const inventory = (0, sourceDiscovery_js_1.collectSourceInventory)([
        "sources/cases/smith.pdf",
        "sources/notes.md",
        "sources/archive.zip",
        "outside-paper.docx",
        "knowledge/generated.md",
        "excluded/not-for-this-project.pdf",
        "planning/plan.md",
    ]);
    strict_1.default.deepEqual(inventory.unprocessed.map((source) => source.path), [
        "sources/cases/smith.pdf",
        "sources/notes.md",
    ]);
    strict_1.default.deepEqual(inventory.unsupported.map((source) => source.path), ["sources/archive.zip"]);
    strict_1.default.deepEqual(inventory.needsPlacementReview.map((source) => source.path), ["outside-paper.docx"]);
    strict_1.default.equal(inventory.excludedCount, 1);
});
(0, node_test_1.default)("EditorLM contributes its workflow view below the standard Explorer tree", async () => {
    const manifest = JSON.parse(await (0, promises_1.readFile)("package.json", "utf8"));
    strict_1.default.deepEqual(manifest.contributes.views?.explorer, [{
            id: "editorlm.home",
            name: "EditorLM",
            type: "webview",
        }]);
    strict_1.default.equal(manifest.contributes.viewsContainers?.activitybar, undefined);
    strict_1.default.ok(manifest.activationEvents.includes("onStartupFinished"));
    strict_1.default.match(manifest.scripts["package:vsix"], /vsce package/);
    strict_1.default.match(manifest.scripts["install:local"], /--install-extension/);
    strict_1.default.match(manifest.scripts["install:local"], /--force/);
});
(0, node_test_1.default)("EditorLM shows its welcome page until the current folder is initialized", () => {
    strict_1.default.equal((0, welcome_js_1.shouldShowWelcome)({ workspaceOpen: false, initialized: false }), true);
    strict_1.default.equal((0, welcome_js_1.shouldShowWelcome)({ workspaceOpen: true, initialized: false }), true);
    strict_1.default.equal((0, welcome_js_1.shouldShowWelcome)({ workspaceOpen: true, initialized: true }), false);
    strict_1.default.ok(welcome_js_1.welcomeStartupDelayMs > 0);
});
(0, node_test_1.default)("the welcome page explains that EditorLM appears inside Explorer", () => {
    const html = (0, welcome_js_1.getWelcomeHtml)(true);
    strict_1.default.match(html, /aria-label="Explorer icon"/);
    strict_1.default.match(html, /EditorLM panel appears below the normal project file tree/);
    strict_1.default.match(html, /If Codex asks you to sign in, complete sign-in in the Codex panel/);
    strict_1.default.match(html, /click <strong>Next<\/strong> and then <strong>Sign In<\/strong>/);
    strict_1.default.match(html, /class="codex-setup"/);
    strict_1.default.doesNotMatch(html, /aria-label="EditorLM icon"/);
});
(0, node_test_1.default)("the EditorLM panel renders initialization as a real button", () => {
    const html = (0, panel_js_1.getEditorLmPanelHtml)({
        initialized: false,
        nextMessage: "Initialize this folder as an EditorLM project.",
        primaryAction: "initialize",
    });
    strict_1.default.match(html, /Before initializing, check the Codex panel on the right/);
    strict_1.default.match(html, /click <strong>Next<\/strong> and then <strong>Sign In<\/strong>/);
    strict_1.default.match(html, /class="codex-setup"/);
    strict_1.default.match(html, /<button class="primary" data-command="initialize">Initialize EditorLM Project<\/button>/);
});
(0, node_test_1.default)("the EditorLM panel tells the user the exact Codex prompt for the Project Subject", () => {
    const html = (0, panel_js_1.getEditorLmPanelHtml)({
        initialized: true,
        nextMessage: "Start the Project Subject in Codex before processing sources.",
        codexPrompt: "Start Project Subject",
    });
    strict_1.default.match(html, /In the Codex chat, type:/);
    strict_1.default.match(html, /<code>Start Project Subject<\/code>/);
    strict_1.default.doesNotMatch(html, /Define Project Subject with Codex<\/button>/);
});
(0, node_test_1.default)("the EditorLM panel shows source status and a persistent placement warning", () => {
    const html = (0, panel_js_1.getEditorLmPanelHtml)({
        initialized: true,
        nextMessage: "Add sources.",
        sourceInventory: (0, sourceDiscovery_js_1.collectSourceInventory)([
            "sources/cases/smith.pdf",
            "sources/archive.zip",
            "incoming/other-paper.docx",
        ]),
    });
    strict_1.default.match(html, /1 unprocessed source/);
    strict_1.default.match(html, /1 unsupported file/);
    strict_1.default.match(html, /Possible source outside <code>sources\/<\/code>/);
    strict_1.default.match(html, /incoming\/other-paper\.docx/);
});
(0, node_test_1.default)("the welcome command does not call an unsupported VS Code close-welcome command", async () => {
    const extensionSource = await (0, promises_1.readFile)("src/extension.ts", "utf8");
    strict_1.default.doesNotMatch(extensionSource, /workbench\.action\.closeWelcomePage/);
    strict_1.default.match(extensionSource, /createWebviewPanel/);
});
(0, node_test_1.default)("the welcome folder action explicitly reuses the current VS Code window", async () => {
    const extensionSource = await (0, promises_1.readFile)("src/extension.ts", "utf8");
    strict_1.default.match(extensionSource, /executeCommand\("vscode\.openFolder", undefined, false\)/);
});
(0, node_test_1.default)("an initialized project guides the user to the future Project Subject stage", () => {
    strict_1.default.equal((0, projectWorkflow_js_1.getWorkflowState)({ initialized: true }).nextStep, "define-subject");
    strict_1.default.match((0, projectWorkflow_js_1.getWorkflowState)({ initialized: true }).message, /Start Project Subject/);
    strict_1.default.equal((0, projectWorkflow_js_1.getPrimaryWorkflowAction)({ initialized: false })?.command, "editorlm.initializeProject");
    strict_1.default.equal((0, projectWorkflow_js_1.getPrimaryWorkflowAction)({ initialized: true }), undefined);
});
(0, node_test_1.default)("an agreed Project Subject advances the workflow to Add sources", () => {
    const workflow = (0, projectWorkflow_js_1.getWorkflowState)({ initialized: true, projectSubject: "agreed" });
    strict_1.default.equal(workflow.nextStep, "add-sources");
    strict_1.default.match(workflow.message, /Add source documents to sources\//);
    strict_1.default.match(workflow.message, /Windows File Explorer or VS Code Explorer/);
    strict_1.default.equal((0, projectWorkflow_js_1.isProjectSubjectAgreed)("---\neditorlm_project_subject: agreed\n---\n# Subject"), true);
    strict_1.default.equal((0, projectWorkflow_js_1.isProjectSubjectAgreed)("# Subject\nThe parties agreed on a schedule."), false);
    strict_1.default.equal((0, projectWorkflow_js_1.isProjectSubjectAgreed)("# Draft\n\neditorlm_project_subject: agreed"), false);
    strict_1.default.equal((0, projectWorkflow_js_1.canProcessSources)({ initialized: true, projectSubject: "agreed" }), true);
    strict_1.default.equal((0, projectWorkflow_js_1.canProcessSources)({ initialized: true, projectSubject: "draft" }), false);
});
(0, node_test_1.default)("Stage 3 reveals the existing sources folder without adding an upload feature", async () => {
    const extensionSource = await (0, promises_1.readFile)("src/extension.ts", "utf8");
    strict_1.default.match(extensionSource, /revealSourcesFolderIfNeeded/);
    strict_1.default.match(extensionSource, /executeCommand\("revealInExplorer"/);
    strict_1.default.doesNotMatch(extensionSource, /workspace\.fs\.writeFile|copyFile|fs\.rename/);
});
(0, node_test_1.default)("initialization creates the approved local project shell", async () => {
    const root = await (0, promises_1.mkdtemp)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "editorlm-project-"));
    try {
        await (0, projectInitializer_js_1.initializeProject)(root, { conversation: "Hebrew", artifact: "English" });
        await Promise.all(projectWorkflow_js_1.defaultProjectFolders.map((folder) => (0, promises_1.stat)((0, node_path_1.join)(root, folder))));
        const agents = await (0, promises_1.readFile)((0, node_path_1.join)(root, "AGENTS.md"), "utf8");
        strict_1.default.match(agents, /Converse with the user in: Hebrew/);
        strict_1.default.match(agents, /Create or substantially rewrite project artifacts in: English/);
        strict_1.default.match(agents, /excluded\/.*outside the corpus/s);
        strict_1.default.match(agents, /Start Project Subject/);
        strict_1.default.match(agents, /skills\/project-context\/SKILL\.md/);
        strict_1.default.match(agents, /What are you writing, and what will be your sources\?/);
        strict_1.default.match(agents, /Ask at most one focused follow-up question at a time/);
        strict_1.default.match(agents, /Do not create `planning\/project_subject\.md` until the user has provided enough context/);
        const projectMap = await (0, promises_1.readFile)((0, node_path_1.join)(root, "PROJECT_MAP.md"), "utf8");
        strict_1.default.match(projectMap, /# Project Map/);
        strict_1.default.match(projectMap, /\[Excluded documents\]\(excluded\/\)/);
        strict_1.default.match(projectMap, /editorlm_project_subject: agreed/);
        strict_1.default.match(agents, /Read `PROJECT_MAP\.md`/);
        const skill = await (0, promises_1.readFile)((0, node_path_1.join)(root, "skills", "project-context", "SKILL.md"), "utf8");
        strict_1.default.match(skill, /Converse with the user in Hebrew/);
        strict_1.default.match(skill, /Start Project Subject/);
        strict_1.default.match(skill, /What are you writing, and what will be your sources\?/);
        strict_1.default.match(skill, /Do not turn this step into planning, outlining, or a long questionnaire/);
        strict_1.default.match(skill, /Do not create `planning\/project_subject\.md` yet/);
        strict_1.default.match(skill, /editorlm_project_subject: agreed/);
    }
    finally {
        await (0, promises_1.rm)(root, { recursive: true, force: true });
    }
});
(0, node_test_1.default)("an existing project migrates its navigation map without losing content", async () => {
    const root = await (0, promises_1.mkdtemp)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "editorlm-project-"));
    try {
        await (0, promises_1.writeFile)((0, node_path_1.join)(root, "PROJECT_CONTEXT.md"), "# Existing map\n", "utf8");
        await (0, projectInitializer_js_1.migrateProjectMapName)(root);
        strict_1.default.equal(await (0, promises_1.readFile)((0, node_path_1.join)(root, "PROJECT_MAP.md"), "utf8"), "# Existing map\n");
        await strict_1.default.rejects((0, promises_1.stat)((0, node_path_1.join)(root, "PROJECT_CONTEXT.md")));
    }
    finally {
        await (0, promises_1.rm)(root, { recursive: true, force: true });
    }
});
(0, node_test_1.default)("an existing project receives the clarified Project Subject start rule without replacing its instructions", async () => {
    const root = await (0, promises_1.mkdtemp)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "editorlm-project-"));
    try {
        await (0, promises_1.writeFile)((0, node_path_1.join)(root, "AGENTS.md"), "# User instructions\n\nKeep this text.\n", "utf8");
        await (0, projectInitializer_js_1.upgradeProjectSubjectStartGuidance)(root);
        const agents = await (0, promises_1.readFile)((0, node_path_1.join)(root, "AGENTS.md"), "utf8");
        strict_1.default.match(agents, /Keep this text/);
        strict_1.default.match(agents, /Do not create `planning\/project_subject\.md` until the user has provided enough context/);
        strict_1.default.match(agents, /Ask at most one focused follow-up question at a time/);
    }
    finally {
        await (0, promises_1.rm)(root, { recursive: true, force: true });
    }
});
(0, node_test_1.default)("an installed Codex extension is activated and its sidebar opened", async () => {
    const calls = [];
    const host = {
        findExtension: () => ({ activate: async () => { calls.push("activate"); } }),
        installExtension: async () => { calls.push("install"); },
        openSidebar: async () => { calls.push("open"); },
    };
    strict_1.default.equal(await (0, codexSidebar_js_1.ensureCodexSidebar)(host), "opened");
    strict_1.default.deepEqual(calls, ["activate", "open"]);
});
(0, node_test_1.default)("a missing Codex extension is installed before opening its sidebar", async () => {
    const calls = [];
    let installed = false;
    const host = {
        findExtension: () => installed ? { activate: async () => { calls.push("activate"); } } : undefined,
        installExtension: async () => {
            calls.push("install");
            installed = true;
        },
        openSidebar: async () => { calls.push("open"); },
    };
    strict_1.default.equal(await (0, codexSidebar_js_1.ensureCodexSidebar)(host), "installed-and-opened");
    strict_1.default.deepEqual(calls, ["install", "activate", "open"]);
});
