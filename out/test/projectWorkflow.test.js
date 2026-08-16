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
(0, node_test_1.default)("EditorLM contributes its workflow below VS Code Explorer without a duplicate activity-bar view", async () => {
    const manifest = JSON.parse(await (0, promises_1.readFile)("package.json", "utf8"));
    strict_1.default.deepEqual(manifest.contributes.views?.explorer, [{ id: "editorlm.workflow", name: "EditorLM Workflow" }]);
    strict_1.default.equal(manifest.contributes.viewsContainers, undefined);
    strict_1.default.equal(manifest.contributes.views?.editorlm, undefined);
});
(0, node_test_1.default)("an initialized project guides the user to the future Project Subject stage", () => {
    strict_1.default.equal((0, projectWorkflow_js_1.getWorkflowState)({ initialized: true }).nextStep, "define-subject");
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
        const projectContext = await (0, promises_1.readFile)((0, node_path_1.join)(root, "PROJECT_CONTEXT.md"), "utf8");
        strict_1.default.match(projectContext, /\[Excluded documents\]\(excluded\/\)/);
        const skill = await (0, promises_1.readFile)((0, node_path_1.join)(root, "skills", "project-context", "SKILL.md"), "utf8");
        strict_1.default.match(skill, /Converse with the user in Hebrew/);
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
