import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import {
  canProcessSources,
  getProcessScopeOptions,
  getPrimaryWorkflowAction,
  getWorkflowState,
  isProjectSubjectAgreed,
  type ProjectSubjectState,
} from "./core/projectWorkflow.js";
import { codexExtensionId, ensureCodexSidebar } from "./integrations/codexSidebar.js";
import {
  initializeProject,
  migrateProjectMapName,
  type ProjectLanguages,
  upgradeProjectSubjectStartGuidance,
} from "./project/projectInitializer.js";
import { collectSourceInventory, type SourceInventory } from "./sources/sourceDiscovery.js";
import {
  isBasicTextSource,
  getBasicProcessingSummary,
  processBasicTextSource,
  processExistingBasicTextSources,
} from "./sources/basicProcessing.js";
import { getEditorLmPanelHtml, type PanelAction } from "./ui/panel.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "./ui/welcome.js";

export function activate(context: vscode.ExtensionContext): void {
  const provider = new EditorLmPanelProvider();
  const basicProcessingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  context.subscriptions.push(vscode.window.registerWebviewViewProvider("editorlm.home", provider));
  const existingRoot = getWorkspaceRoot();
  if (existingRoot) {
    void migrateProjectMapName(existingRoot.fsPath)
      .then(() => upgradeProjectSubjectStartGuidance(existingRoot.fsPath))
      .then(async () => {
        if (await pathExists(path.join(existingRoot.fsPath, "AGENTS.md"))) {
          await processExistingBasicTextSources(existingRoot.fsPath);
        }
      })
      .then(() => provider.refresh());
  }
  const subjectWatcher = vscode.workspace.createFileSystemWatcher("**/planning/project_subject.md");
  const sourceWatcher = vscode.workspace.createFileSystemWatcher("**/*");
  context.subscriptions.push(
    subjectWatcher,
    subjectWatcher.onDidCreate(() => provider.refresh()),
    subjectWatcher.onDidChange(() => provider.refresh()),
    subjectWatcher.onDidDelete(() => provider.refresh()),
    sourceWatcher,
    sourceWatcher.onDidCreate((uri) => {
      provider.refresh();
      scheduleBasicSourceProcessing(uri, provider, basicProcessingTimers);
    }),
    sourceWatcher.onDidChange((uri) => {
      provider.refresh();
      scheduleBasicSourceProcessing(uri, provider, basicProcessingTimers);
    }),
    sourceWatcher.onDidDelete(() => provider.refresh()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.initializeProject", async () => {
      const workspace = getWorkspaceRoot();
      if (!workspace) {
        void vscode.window.showWarningMessage("Open a folder before initializing an EditorLM project.");
        return;
      }

      const languages = await selectLanguages();
      if (!languages) {
        return;
      }

      await initializeProject(workspace.fsPath, languages);
      await processExistingBasicTextSources(workspace.fsPath);
      provider.refresh();
      void vscode.window.showInformationMessage("EditorLM project setup is complete. Define the Project Subject with Codex next.");
    }),
    vscode.commands.registerCommand("editorlm.processSources", async () => {
      const snapshot = await getWorkflowSnapshot();
      if (!canProcessSources(snapshot)) {
        void vscode.window.showWarningMessage(
          "Agree the Project Subject with Codex before using Process Sources.",
        );
        return;
      }

      const selected = await vscode.window.showQuickPick(getProcessScopeOptions(), {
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
        void vscode.window.showInformationMessage(
          "No supported source files are available under sources/. Add supported files there, then try again.",
        );
        return;
      }
      const sourcePaths = await selectSourceScope(selected.id, inventory, root);
      if (!sourcePaths) {
        return;
      }

      provider.showSourceSelection(sourcePaths);
      void vscode.window.showInformationMessage(
        `${selected.label}: ${sourcePaths.length} source${sourcePaths.length === 1 ? "" : "s"} selected. No files were processed.`,
      );
    }),
    vscode.commands.registerCommand("editorlm.openWelcome", () => openWelcome()),
  );

  void openCodexSidebar();
  const welcomeTimer = setTimeout(() => {
    void openWelcomeIfNeeded();
  }, welcomeStartupDelayMs);
  context.subscriptions.push(new vscode.Disposable(() => clearTimeout(welcomeTimer)));
  context.subscriptions.push(new vscode.Disposable(() => {
    for (const timer of basicProcessingTimers.values()) {
      clearTimeout(timer);
    }
  }));
}

function scheduleBasicSourceProcessing(
  sourceUri: vscode.Uri,
  provider: EditorLmPanelProvider,
  timers: Map<string, ReturnType<typeof setTimeout>>,
): void {
  const root = getWorkspaceRoot();
  if (!root) {
    return;
  }
  const relativePath = vscode.workspace.asRelativePath(sourceUri, false).replace(/\\/g, "/");
  if (!relativePath.startsWith("sources/") || !isBasicTextSource(relativePath)) {
    return;
  }
  const existing = timers.get(relativePath);
  if (existing) {
    clearTimeout(existing);
  }
  timers.set(relativePath, setTimeout(() => {
    timers.delete(relativePath);
    void runBasicSourceProcessing(root, relativePath, provider);
  }, 750));
}

async function runBasicSourceProcessing(
  root: vscode.Uri,
  relativePath: string,
  provider: EditorLmPanelProvider,
): Promise<void> {
  if (!await pathExists(path.join(root.fsPath, "AGENTS.md"))) {
    return;
  }
  await processBasicTextSource(root.fsPath, relativePath);
  provider.refresh();
}

async function openWelcomeIfNeeded(): Promise<void> {
  const root = getWorkspaceRoot();
  const initialized = root ? await pathExists(path.join(root.fsPath, "AGENTS.md")) : false;
  if (shouldShowWelcome({ workspaceOpen: Boolean(root), initialized })) {
    await openWelcome();
  }
}

async function openWelcome(): Promise<void> {
  const root = getWorkspaceRoot();
  const panel = vscode.window.createWebviewPanel(
    "editorlm.welcome",
    "Welcome to EditorLM",
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );
  panel.webview.html = getWelcomeHtml(Boolean(root));

  panel.webview.onDidReceiveMessage(async (message: { command?: string }) => {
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

class EditorLmPanelProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private revealedSourcesForRoot: string | undefined;
  private selectedSourcePaths: readonly string[] | undefined;

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage(async (message: { command?: PanelAction }) => {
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

  refresh(): void {
    void this.render();
  }

  showSourceSelection(sourcePaths: readonly string[]): void {
    this.selectedSourcePaths = sourcePaths;
    this.refresh();
  }

  private async render(): Promise<void> {
    if (!this.view) {
      return;
    }

    const snapshot = await getWorkflowSnapshot();
    const workflow = getWorkflowState(snapshot);
    const root = getWorkspaceRoot();
    const sourceInventory = snapshot.initialized && root
      ? await discoverSourceInventory(root)
      : undefined;
    const basicProcessing = sourceInventory && root
      ? await getBasicProcessingSummary(root.fsPath, sourceInventory.unprocessed.map((source) => source.path))
      : undefined;
    if (workflow.nextStep === "add-sources") {
      await this.revealSourcesFolderIfNeeded();
    }
    const primaryAction = getPrimaryWorkflowAction(snapshot);
    const action: PanelAction | undefined = !snapshot.initialized
      ? "initialize"
      : canProcessSources(snapshot)
          ? "process"
          : undefined;

    this.view.webview.html = getEditorLmPanelHtml({
      initialized: snapshot.initialized,
      nextMessage: workflow.message,
      primaryAction: action,
      codexPrompt: workflow.nextStep === "define-subject" ? "Start Project Subject" : undefined,
      sourceInventory,
      basicProcessing,
      selectedSourcePaths: this.selectedSourcePaths,
    });
  }

  private async revealSourcesFolderIfNeeded(): Promise<void> {
    const root = getWorkspaceRoot();
    if (!root || this.revealedSourcesForRoot === root.fsPath) {
      return;
    }

    this.revealedSourcesForRoot = root.fsPath;
    try {
      await vscode.commands.executeCommand("workbench.view.explorer");
      await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.joinPath(root, "sources"));
    } catch {
      this.revealedSourcesForRoot = undefined;
    }
  }
}

async function discoverSourceInventory(root: vscode.Uri): Promise<SourceInventory> {
  const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, "**/*"));
  return collectSourceInventory(files.map((file) => vscode.workspace.asRelativePath(file, false)));
}

async function selectSourceScope(
  scope: string,
  inventory: SourceInventory,
  root: vscode.Uri,
): Promise<readonly string[] | undefined> {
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

  const picked = await vscode.window.showQuickPick(
    allSourcePaths.map((sourcePath) => ({ label: sourcePath, description: "Unprocessed source" })),
    {
      title: "EditorLM: Select source files",
      placeHolder: "Select one or more supported files under sources/",
      canPickMany: true,
    },
  );
  return picked?.map((item) => item.label);
}

function isInsideSourcesFolder(candidate: vscode.Uri, sourcesRoot: vscode.Uri): boolean {
  const rootPath = sourcesRoot.fsPath.toLowerCase().replace(/[\\/]+$/, "");
  const candidatePath = candidate.fsPath.toLowerCase();
  return candidatePath.startsWith(`${rootPath}${path.sep.toLowerCase()}`) || candidatePath === rootPath;
}

async function openCodexSidebar(): Promise<void> {
  try {
    const result = await ensureCodexSidebar({
      findExtension: () => vscode.extensions.getExtension(codexExtensionId),
      installExtension: async () => {
        await vscode.commands.executeCommand(
          "workbench.extensions.installExtension",
          codexExtensionId,
        );
      },
      openSidebar: async () => {
        await vscode.commands.executeCommand("chatgpt.openSidebar");
      },
    });

    if (result === "installed-and-opened") {
      void vscode.window.showInformationMessage("Codex was installed and opened in the sidebar.");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showWarningMessage(
      `EditorLM could not open Codex automatically: ${message}`,
    );
  }
}

function getWorkspaceRoot(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

async function getWorkflowSnapshot(root = getWorkspaceRoot()): Promise<{
  initialized: boolean;
  projectSubject?: ProjectSubjectState;
}> {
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
    return { initialized, projectSubject: isProjectSubjectAgreed(subject) ? "agreed" : "draft" };
  } catch (error) {
    if (isNotFound(error)) {
      return { initialized, projectSubject: "missing" };
    }
    throw error;
  }
}

async function selectLanguages(): Promise<ProjectLanguages | undefined> {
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

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function isNotFound(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}
