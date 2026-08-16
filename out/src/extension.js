"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const vscode = __importStar(require("vscode"));
const projectWorkflow_js_1 = require("./core/projectWorkflow.js");
const codexSidebar_js_1 = require("./integrations/codexSidebar.js");
const projectInitializer_js_1 = require("./project/projectInitializer.js");
const workflowViewId = "editorlm.workflow";
function activate(context) {
    const provider = new WorkflowProvider();
    context.subscriptions.push(vscode.window.registerTreeDataProvider(workflowViewId, provider));
    context.subscriptions.push(vscode.window.registerTreeDataProvider("editorlm.home", new HomeProvider()));
    context.subscriptions.push(vscode.commands.registerCommand("editorlm.initializeProject", async () => {
        const workspace = getWorkspaceRoot();
        if (!workspace) {
            void vscode.window.showWarningMessage("Open a folder before initializing an EditorLM project.");
            return;
        }
        const languages = await selectLanguages();
        if (!languages) {
            return;
        }
        await (0, projectInitializer_js_1.initializeProject)(workspace.fsPath, languages);
        provider.refresh();
        void vscode.window.showInformationMessage("EditorLM project setup is complete. Define the Project Subject with Codex next.");
    }), vscode.commands.registerCommand("editorlm.processSources", async () => {
        const selected = await vscode.window.showQuickPick((0, projectWorkflow_js_1.getProcessScopeOptions)(), {
            title: "EditorLM: Process Sources",
            placeHolder: "Choose the source scope to preview",
        });
        if (!selected) {
            return;
        }
        void vscode.window.showInformationMessage(`${selected.label} selected. Source Processing begins in Stage 5; no files were processed.`);
    }));
    void openCodexSidebar();
}
async function openCodexSidebar() {
    try {
        const result = await (0, codexSidebar_js_1.ensureCodexSidebar)({
            findExtension: () => vscode.extensions.getExtension(codexSidebar_js_1.codexExtensionId),
            installExtension: async () => {
                await vscode.commands.executeCommand("workbench.extensions.installExtension", codexSidebar_js_1.codexExtensionId);
            },
            openSidebar: async () => {
                await vscode.commands.executeCommand("chatgpt.openSidebar");
            },
        });
        if (result === "installed-and-opened") {
            void vscode.window.showInformationMessage("Codex was installed and opened in the sidebar.");
        }
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showWarningMessage(`EditorLM could not open Codex automatically: ${message}`);
    }
}
class WorkflowProvider {
    onDidChangeTreeDataEmitter = new vscode.EventEmitter();
    onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
    refresh() {
        this.onDidChangeTreeDataEmitter.fire(undefined);
    }
    getTreeItem(element) {
        return element;
    }
    async getChildren() {
        const root = getWorkspaceRoot();
        if (!root) {
            return [new WorkflowItem("Open a folder to start an EditorLM project.", "info")];
        }
        const initialized = await pathExists(path.join(root.fsPath, "AGENTS.md"));
        const state = (0, projectWorkflow_js_1.getWorkflowState)({ initialized });
        const items = [
            new WorkflowItem(initialized ? "Project: initialized" : "Project: not initialized", "project"),
            new WorkflowItem(`Next: ${state.message}`, "next"),
        ];
        const processItem = new WorkflowItem("Process Sources", "process");
        processItem.command = {
            command: "editorlm.processSources",
            title: "Process Sources",
        };
        items.push(processItem);
        return items;
    }
}
class WorkflowItem extends vscode.TreeItem {
    constructor(label, contextValue) {
        super(label, vscode.TreeItemCollapsibleState.None);
        this.contextValue = contextValue;
    }
}
class HomeProvider {
    getTreeItem(element) {
        return element;
    }
    getChildren() {
        return [
            new WorkflowItem("Project status and processing are in EditorLM Workflow under Explorer.", "info"),
        ];
    }
}
function getWorkspaceRoot() {
    return vscode.workspace.workspaceFolders?.[0]?.uri;
}
async function selectLanguages() {
    const conversation = await vscode.window.showInputBox({
        title: "EditorLM: Conversation language",
        prompt: "Language Codex uses to speak with the user",
        value: "English",
        ignoreFocusOut: true,
    });
    if (!conversation) {
        return undefined;
    }
    const artifact = await vscode.window.showInputBox({
        title: "EditorLM: Artifact language",
        prompt: "Language for new or substantially rewritten Markdown artifacts",
        value: "English",
        ignoreFocusOut: true,
    });
    if (!artifact) {
        return undefined;
    }
    return { conversation, artifact };
}
async function pathExists(target) {
    try {
        await fs.access(target);
        return true;
    }
    catch {
        return false;
    }
}
