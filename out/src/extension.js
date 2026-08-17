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
const sourceDiscovery_js_1 = require("./sources/sourceDiscovery.js");
const panel_js_1 = require("./ui/panel.js");
const welcome_js_1 = require("./ui/welcome.js");
function activate(context) {
    const provider = new EditorLmPanelProvider();
    context.subscriptions.push(vscode.window.registerWebviewViewProvider("editorlm.home", provider));
    const existingRoot = getWorkspaceRoot();
    if (existingRoot) {
        void (0, projectInitializer_js_1.migrateProjectMapName)(existingRoot.fsPath)
            .then(() => (0, projectInitializer_js_1.upgradeProjectSubjectStartGuidance)(existingRoot.fsPath))
            .then(() => provider.refresh());
    }
    const subjectWatcher = vscode.workspace.createFileSystemWatcher("**/planning/project_subject.md");
    const sourceWatcher = vscode.workspace.createFileSystemWatcher("**/*");
    context.subscriptions.push(subjectWatcher, subjectWatcher.onDidCreate(() => provider.refresh()), subjectWatcher.onDidChange(() => provider.refresh()), subjectWatcher.onDidDelete(() => provider.refresh()), sourceWatcher, sourceWatcher.onDidCreate(() => provider.refresh()), sourceWatcher.onDidChange(() => provider.refresh()), sourceWatcher.onDidDelete(() => provider.refresh()));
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
        const snapshot = await getWorkflowSnapshot();
        if (!(0, projectWorkflow_js_1.canProcessSources)(snapshot)) {
            void vscode.window.showWarningMessage("Agree the Project Subject with Codex before using Process Sources.");
            return;
        }
        const selected = await vscode.window.showQuickPick((0, projectWorkflow_js_1.getProcessScopeOptions)(), {
            title: "EditorLM: Process Sources",
            placeHolder: "Choose the source scope to preview; no files will be processed",
        });
        if (!selected) {
            return;
        }
        const root = getWorkspaceRoot();
        if (!root) {
            return;
        }
        const inventory = await discoverSourceInventory(root);
        if (inventory.unprocessed.length === 0) {
            provider.showSourceSelection([]);
            void vscode.window.showInformationMessage("No supported source files are available under sources/. Add supported files there, then try again.");
            return;
        }
        const sourcePaths = await selectSourceScope(selected.id, inventory, root);
        if (!sourcePaths) {
            return;
        }
        provider.showSourceSelection(sourcePaths);
        void vscode.window.showInformationMessage(`${selected.label}: ${sourcePaths.length} source${sourcePaths.length === 1 ? "" : "s"} selected. No files were processed.`);
    }), vscode.commands.registerCommand("editorlm.openWelcome", () => openWelcome()));
    void openCodexSidebar();
    const welcomeTimer = setTimeout(() => {
        void openWelcomeIfNeeded();
    }, welcome_js_1.welcomeStartupDelayMs);
    context.subscriptions.push(new vscode.Disposable(() => clearTimeout(welcomeTimer)));
}
async function openWelcomeIfNeeded() {
    const root = getWorkspaceRoot();
    const initialized = root ? await pathExists(path.join(root.fsPath, "AGENTS.md")) : false;
    if ((0, welcome_js_1.shouldShowWelcome)({ workspaceOpen: Boolean(root), initialized })) {
        await openWelcome();
    }
}
async function openWelcome() {
    const root = getWorkspaceRoot();
    const panel = vscode.window.createWebviewPanel("editorlm.welcome", "Welcome to EditorLM", vscode.ViewColumn.Active, { enableScripts: true });
    panel.webview.html = (0, welcome_js_1.getWelcomeHtml)(Boolean(root));
    panel.webview.onDidReceiveMessage(async (message) => {
        switch (message.command) {
            case "open-folder":
                await vscode.commands.executeCommand("vscode.openFolder", undefined, false);
                break;
            case "initialize":
                await vscode.commands.executeCommand("editorlm.initializeProject");
                break;
            case "explorer":
                await vscode.commands.executeCommand("workbench.view.explorer");
                break;
        }
    });
}
class EditorLmPanelProvider {
    view;
    revealedSourcesForRoot;
    selectedSourcePaths;
    resolveWebviewView(view) {
        this.view = view;
        view.webview.options = { enableScripts: true };
        view.webview.onDidReceiveMessage(async (message) => {
            switch (message.command) {
                case "initialize":
                    await vscode.commands.executeCommand("editorlm.initializeProject");
                    break;
                case "process":
                    await vscode.commands.executeCommand("editorlm.processSources");
                    break;
            }
        });
        this.refresh();
    }
    refresh() {
        void this.render();
    }
    showSourceSelection(sourcePaths) {
        this.selectedSourcePaths = sourcePaths;
        this.refresh();
    }
    async render() {
        if (!this.view) {
            return;
        }
        const snapshot = await getWorkflowSnapshot();
        const workflow = (0, projectWorkflow_js_1.getWorkflowState)(snapshot);
        const root = getWorkspaceRoot();
        const sourceInventory = snapshot.initialized && root
            ? await discoverSourceInventory(root)
            : undefined;
        if (workflow.nextStep === "add-sources") {
            await this.revealSourcesFolderIfNeeded();
        }
        const primaryAction = (0, projectWorkflow_js_1.getPrimaryWorkflowAction)(snapshot);
        const action = !snapshot.initialized
            ? "initialize"
            : (0, projectWorkflow_js_1.canProcessSources)(snapshot)
                ? "process"
                : undefined;
        this.view.webview.html = (0, panel_js_1.getEditorLmPanelHtml)({
            initialized: snapshot.initialized,
            nextMessage: workflow.message,
            primaryAction: action,
            codexPrompt: workflow.nextStep === "define-subject" ? "Start Project Subject" : undefined,
            sourceInventory,
            selectedSourcePaths: this.selectedSourcePaths,
        });
    }
    async revealSourcesFolderIfNeeded() {
        const root = getWorkspaceRoot();
        if (!root || this.revealedSourcesForRoot === root.fsPath) {
            return;
        }
        this.revealedSourcesForRoot = root.fsPath;
        try {
            await vscode.commands.executeCommand("workbench.view.explorer");
            await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.joinPath(root, "sources"));
        }
        catch {
            this.revealedSourcesForRoot = undefined;
        }
    }
}
async function discoverSourceInventory(root) {
    const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, "**/*"));
    return (0, sourceDiscovery_js_1.collectSourceInventory)(files.map((file) => vscode.workspace.asRelativePath(file, false)));
}
async function selectSourceScope(scope, inventory, root) {
    const allSourcePaths = inventory.unprocessed.map((source) => source.path);
    if (scope === "new-or-changed" || scope === "all") {
        return allSourcePaths;
    }
    if (scope === "folder") {
        const sourcesRoot = vscode.Uri.joinPath(root, "sources");
        const chosen = await vscode.window.showOpenDialog({
            title: "EditorLM: Choose a folder under sources",
            defaultUri: sourcesRoot,
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: "Choose source folder",
        });
        if (!chosen) {
            return undefined;
        }
        if (!isInsideSourcesFolder(chosen[0], sourcesRoot)) {
            void vscode.window.showWarningMessage("Choose a folder inside sources/.");
            return undefined;
        }
        const folderPath = vscode.workspace.asRelativePath(chosen[0], false).replace(/\\/g, "/");
        return allSourcePaths.filter((sourcePath) => sourcePath.startsWith(`${folderPath}/`));
    }
    const picked = await vscode.window.showQuickPick(allSourcePaths.map((sourcePath) => ({ label: sourcePath, description: "Unprocessed source" })), {
        title: "EditorLM: Select source files",
        placeHolder: "Select one or more supported files under sources/",
        canPickMany: true,
    });
    return picked?.map((item) => item.label);
}
function isInsideSourcesFolder(candidate, sourcesRoot) {
    const rootPath = sourcesRoot.fsPath.toLowerCase().replace(/[\\/]+$/, "");
    const candidatePath = candidate.fsPath.toLowerCase();
    return candidatePath.startsWith(`${rootPath}${path.sep.toLowerCase()}`) || candidatePath === rootPath;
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
function getWorkspaceRoot() {
    return vscode.workspace.workspaceFolders?.[0]?.uri;
}
async function getWorkflowSnapshot(root = getWorkspaceRoot()) {
    if (!root) {
        return { initialized: false };
    }
    const initialized = await pathExists(path.join(root.fsPath, "AGENTS.md"));
    if (!initialized) {
        return { initialized };
    }
    const subjectPath = path.join(root.fsPath, "planning", "project_subject.md");
    try {
        const subject = await fs.readFile(subjectPath, "utf8");
        return { initialized, projectSubject: (0, projectWorkflow_js_1.isProjectSubjectAgreed)(subject) ? "agreed" : "draft" };
    }
    catch (error) {
        if (isNotFound(error)) {
            return { initialized, projectSubject: "missing" };
        }
        throw error;
    }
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
function isNotFound(error) {
    return typeof error === "object" && error !== null && error.code === "ENOENT";
}
