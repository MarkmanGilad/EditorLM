import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";

import {
  getPrimaryWorkflowAction,
  getWorkflowState,
  isProjectSubjectAgreed,
  type ProjectSubjectState,
} from "./core/projectWorkflow.js";
import { codexExtensionId, ensureCodexSidebar } from "./integrations/codexSidebar.js";
import {
  initializeProject,
  migrateProjectMapName,
  restoreEditorLmWorkflowDefaults,
  type ProjectLanguages,
  upgradeProjectSubjectStartGuidance,
} from "./project/projectInitializer.js";
import { appendAutomaticFileChange, isWorkLoggablePath, type WorkLogFileChange } from "./project/workLog.js";
import { collectSourceInventory, isSupportedSourcePath, type SourceInventory } from "./sources/sourceDiscovery.js";
import {
  getBasicProcessingSummary,
  processBasicTextSource,
  processExistingBasicTextSources,
} from "./sources/basicProcessing.js";
import { getEditorLmPanelHtml, type PanelAction, type SetupLanguages } from "./ui/panel.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "./ui/welcome.js";
import { EditorLmAccountService } from "./gateway/accountService.js";
import { EditorLmEmbeddingGatewayClient } from "./gateway/embeddingGatewayClient.js";

let activeWelcomePanel: vscode.WebviewPanel | undefined;
let welcomeSetupInProgress = false;

export function activate(context: vscode.ExtensionContext): void {
  void suppressMicrosoftWelcome();
  const closeWelcomeTimer = setTimeout(() => void closeMicrosoftWelcomeTabs(), 250);
  context.subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabs(() => void closeMicrosoftWelcomeTabs()),
    new vscode.Disposable(() => clearTimeout(closeWelcomeTimer)),
  );
  const accountService = new EditorLmAccountService(context.secrets);
  const provider = new EditorLmPanelProvider(accountService, () => void refreshWelcomePanel(accountService));
  context.subscriptions.push(vscode.window.registerUriHandler({
    handleUri: async (uri) => {
      if (uri.path !== "/auth-callback") return;
      try {
        const state = await accountService.completePasswordlessSignIn(uri);
        provider.refresh();
        void refreshWelcomePanel(accountService);
        void vscode.window.showInformationMessage(state === "active" ? "EditorLM account connected." : "EditorLM sign-in succeeded. Your beta invitation is still required.");
      } catch (error) {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM sign-in failed.");
      }
    },
  }));
  const basicProcessingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const workLogTimers = new Map<string, ReturnType<typeof setTimeout>>();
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
  const subjectWatcher = vscode.workspace.createFileSystemWatcher("**/PROJECT_SUBJECT.md");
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
      scheduleAutomaticWorkLog(uri, "created", workLogTimers);
    }),
    sourceWatcher.onDidChange((uri) => {
      provider.refresh();
      scheduleBasicSourceProcessing(uri, provider, basicProcessingTimers);
      scheduleAutomaticWorkLog(uri, "updated", workLogTimers);
    }),
    sourceWatcher.onDidDelete(() => provider.refresh()),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.initializeProject", async () => {
      const languages = await selectLanguages();
      if (!languages) {
        return;
      }
      await initializeActiveProject(languages, provider);
    }),
    vscode.commands.registerCommand("editorlm.openWelcome", () => openWelcome(accountService, provider)),
    vscode.commands.registerCommand("editorlm.testEmbeddingGateway", () => testEmbeddingGateway(accountService)),
  );

  void openCodexSidebar();
  const welcomeTimer = setTimeout(() => {
    void openWelcomeIfNeeded(accountService, provider);
  }, welcomeStartupDelayMs);
  context.subscriptions.push(new vscode.Disposable(() => clearTimeout(welcomeTimer)));
  context.subscriptions.push(new vscode.Disposable(() => {
    for (const timer of basicProcessingTimers.values()) {
      clearTimeout(timer);
    }
    for (const timer of workLogTimers.values()) {
      clearTimeout(timer);
    }
  }));
}

/** A deliberate, non-workflow diagnostic used only to validate the hosted gateway. */
async function testEmbeddingGateway(accountService: EditorLmAccountService): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("editorlm");
  const gatewayUrl = configuration.get<string>("supabaseUrl", "").replace(/\/$/, "");
  const publishableKey = configuration.get<string>("supabasePublishableKey", "");
  if (!gatewayUrl || !publishableKey) {
    void vscode.window.showErrorMessage("Configure the EditorLM account service before testing the embedding gateway.");
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    "Send one short test sentence to EditorLM's embedding gateway? This uses a small number of EditorLM beta embedding tokens. No project file content will be sent.",
    { modal: true },
    "Send Test Request",
  );
  if (choice !== "Send Test Request") return;

  try {
    const client = new EditorLmEmbeddingGatewayClient({ gatewayUrl, publishableKey, sessionProvider: accountService });
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Testing the EditorLM embedding gateway" },
      () => client.embed({
        requestId: randomUUID(),
        model: "text-embedding-3-large",
        chunks: ["EditorLM gateway connectivity test."],
      }),
    );
    const dimensions = result.embeddings[0]?.length ?? 0;
    void vscode.window.showInformationMessage(
      `EditorLM embedding gateway works: ${dimensions} dimensions, ${result.usage.totalTokens} input tokens.`,
    );
  } catch (error) {
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM embedding gateway test failed.");
  }
}

async function suppressMicrosoftWelcome(): Promise<void> {
  if (!shouldSuppressMicrosoftWelcome()) {
    return;
  }
  const workbench = vscode.workspace.getConfiguration("workbench");
  if (workbench.get<string>("startupEditor") === "none") {
    return;
  }
  try {
    await workbench.update("startupEditor", "none", vscode.ConfigurationTarget.Global);
  } catch {
    // A locked or policy-managed user setting must not prevent EditorLM from starting.
  }
}

function shouldSuppressMicrosoftWelcome(): boolean {
  return vscode.workspace.getConfiguration("editorlm").get<boolean>("suppressMicrosoftWelcome", true);
}

async function closeMicrosoftWelcomeTabs(): Promise<void> {
  if (!shouldSuppressMicrosoftWelcome()) {
    return;
  }
  const welcomeTabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(isMicrosoftWelcomeTab);
  if (welcomeTabs.length > 0) {
    await vscode.window.tabGroups.close(welcomeTabs, true);
  }
}

function isMicrosoftWelcomeTab(tab: vscode.Tab): boolean {
  if (tab.input instanceof vscode.TabInputText) {
    return tab.input.uri.scheme.toLowerCase() === "walkthrough"
      && tab.input.uri.authority === "vscode_getting_started";
  }
  if (tab.input instanceof vscode.TabInputCustom) {
    return tab.input.viewType === "workbench.editors.gettingStartedInput";
  }
  return tab.input instanceof vscode.TabInputWebview
    && tab.input.viewType === "workbench.editors.gettingStartedInput";
}

function scheduleAutomaticWorkLog(
  changedUri: vscode.Uri,
  change: WorkLogFileChange,
  timers: Map<string, ReturnType<typeof setTimeout>>,
): void {
  const root = getWorkspaceRoot();
  if (!root || !existsSync(path.join(root.fsPath, "AGENTS.md"))) return;
  const relativePath = vscode.workspace.asRelativePath(changedUri, false).replace(/\\/g, "/");
  if (!isWorkLoggablePath(relativePath)) return;
  const existing = timers.get(relativePath);
  if (existing) clearTimeout(existing);
  timers.set(relativePath, setTimeout(() => {
    timers.delete(relativePath);
    void appendAutomaticFileChange(root.fsPath, relativePath, change);
  }, 500));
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
  if (!relativePath.startsWith("sources/") || !isSupportedSourcePath(relativePath)) {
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

async function openWelcomeIfNeeded(accountService: EditorLmAccountService, provider: EditorLmPanelProvider): Promise<void> {
  const root = getWorkspaceRoot();
  const initialized = root ? await pathExists(path.join(root.fsPath, "AGENTS.md")) : false;
  const accountState = await accountService.state();
  const workflow = getWorkflowState(await getWorkflowSnapshot(root));
  if (shouldShowWelcome({ workspaceOpen: Boolean(root), initialized, accountState, workflowStep: workflow.nextStep, workflowMessage: workflow.message })) {
    await vscode.commands.executeCommand("workbench.view.explorer");
    await vscode.commands.executeCommand("workbench.action.openView", "editorlm.home");
    await openWelcome(accountService, provider);
  }
}

async function openWelcome(accountService: EditorLmAccountService, provider: EditorLmPanelProvider): Promise<void> {
  const panel = vscode.window.createWebviewPanel(
    "editorlm.welcome",
    "EditorLM Help",
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );
  activeWelcomePanel = panel;
  panel.onDidDispose(() => {
    if (activeWelcomePanel === panel) activeWelcomePanel = undefined;
  });
  await refreshWelcomePanel(accountService);

  panel.webview.onDidReceiveMessage(async (message: { command?: string; text?: string }) => {
    switch (message.command) {
      case "open-folder":
        await vscode.commands.executeCommand("vscode.openFolder", undefined, false);
        break;
      case "explorer":
        await vscode.commands.executeCommand("workbench.view.explorer");
        await vscode.commands.executeCommand("workbench.action.openView", "editorlm.home");
        break;
      case "editorlm-sign-in":
        await provider.startSignIn();
        break;
      case "open-setup":
        provider.startSetup();
        break;
      case "copy-prompt":
        if (typeof message.text === "string") await vscode.env.clipboard.writeText(message.text);
        break;
    }
  });
}

async function refreshWelcomePanel(accountService: EditorLmAccountService): Promise<void> {
  if (!activeWelcomePanel) return;
  const root = getWorkspaceRoot();
  const snapshot = await getWorkflowSnapshot(root);
  const initialized = snapshot.initialized;
  const accountState = await accountService.state();
  const workflow = getWorkflowState(snapshot);
  activeWelcomePanel.webview.html = getWelcomeHtml({
    workspaceOpen: Boolean(root),
    initialized,
    accountState,
    workflowStep: workflow.nextStep,
    workflowMessage: root ? workflow.message : "Open or create a project folder to continue.",
    setupInProgress: welcomeSetupInProgress,
  });
}

class EditorLmPanelProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private revealedSourcesForRoot: string | undefined;
  private setupLanguages: SetupLanguages | undefined;
  private signInEmail: string | undefined;
  constructor(
    private readonly accountService: EditorLmAccountService,
    private readonly onStateChanged: () => void = () => {},
  ) {}

  startSetup(): void {
    welcomeSetupInProgress = true;
    this.setupLanguages = { conversation: "English", artifact: "English" };
    void vscode.commands.executeCommand("workbench.view.explorer");
    void vscode.commands.executeCommand("workbench.action.openView", "editorlm.home");
    this.refresh();
  }

  async startSignIn(): Promise<void> {
    const email = await vscode.window.showInputBox({ title: "Sign in to EditorLM", prompt: "Enter your email address for a passwordless sign-in link", ignoreFocusOut: true });
    if (!email) return;
    try {
      await this.accountService.startPasswordlessSignIn(email);
      this.signInEmail = email;
      this.refresh();
      void vscode.window.showInformationMessage("EditorLM sent a sign-in link. Open it in this device's browser to return to VS Code.");
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM sign-in could not start.");
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.show(true);
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage(async (message: { command?: PanelAction; language?: string; text?: string }) => {
      if (message.command === "start-sign-in") {
        await this.startSignIn();
        return;
      }
      if (message.command === "open-folder") {
        await vscode.commands.executeCommand("vscode.openFolder", undefined, false);
        return;
      }
      if (message.command === "open-setup") {
        this.startSetup();
        return;
      }
      if (message.command === "set-conversation" && isSetupLanguage(message.language) && this.setupLanguages) {
        this.setupLanguages = { ...this.setupLanguages, conversation: message.language };
        this.refresh();
        return;
      }
      if (message.command === "set-artifact" && isSetupLanguage(message.language) && this.setupLanguages) {
        this.setupLanguages = { ...this.setupLanguages, artifact: message.language };
        this.refresh();
        return;
      }
      if (message.command === "create-project" && this.setupLanguages) {
        await initializeActiveProject(this.setupLanguages, this);
        this.setupLanguages = undefined;
        welcomeSetupInProgress = false;
        this.refresh();
        return;
      }
      if (message.command === "copy-prompt" && message.text) {
        await vscode.env.clipboard.writeText(message.text);
        return;
      }
      if (message.command === "restore-workflow-defaults") {
        const workspace = getWorkspaceRoot();
        if (!workspace) {
          return;
        }
        const choice = await vscode.window.showWarningMessage(
          "Restore EditorLM's default workflow, default skills, and managed tools? Sources and user-facing project documents will not change. Changes you made to AGENTS.md and the default skills will be replaced.",
          { modal: true },
          "Restore Workflow Defaults",
        );
        if (choice !== "Restore Workflow Defaults") {
          return;
        }
        await restoreEditorLmWorkflowDefaults(workspace.fsPath);
        this.refresh();
        void vscode.window.showInformationMessage("EditorLM workflow defaults were restored. Your project sources, knowledge, drafts, and user skills were preserved.");
      }
    });
    this.refresh();
  }

  refresh(): void {
    this.onStateChanged();
    void this.render();
  }

  private async render(): Promise<void> {
    if (!this.view) {
      return;
    }

    const snapshot = await getWorkflowSnapshot();
    const accountState = await this.accountService.state();
    if (accountState === "active") this.signInEmail = undefined;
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

    this.view.webview.html = getEditorLmPanelHtml({
      initialized: snapshot.initialized,
      accountState,
      accountStatusError: this.accountService.statusError,
      signInEmail: this.signInEmail,
      nextMessage: root ? workflow.message : "Open or create a project folder to continue.",
      primaryAction: root ? (primaryAction ? "open-setup" : undefined) : "open-folder",
      setupLanguages: !snapshot.initialized ? this.setupLanguages : undefined,
      codexPrompt: workflow.nextStep === "define-subject"
        ? "Start Project Definition"
        : workflow.nextStep === "assess-processing"
          ? "Assess Source Processing"
          : workflow.nextStep === "review-evidence"
            ? "Review Evidence Gaps"
          : undefined,
      sourceInventory,
      basicProcessing,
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
  sourcesPresent?: boolean;
  projectSubject?: ProjectSubjectState;
  sourceProcessing?: "complete";
}> {
  if (!root) {
    return { initialized: false };
  }

  const initialized = await pathExists(path.join(root.fsPath, "AGENTS.md"));
  if (!initialized) {
    return { initialized };
  }

  const sourceFiles = await vscode.workspace.findFiles(new vscode.RelativePattern(root, "sources/**/*"));
  const sourcesPresent = collectSourceInventory(sourceFiles.map((file) => vscode.workspace.asRelativePath(file, false))).unprocessed.length > 0;

  const subjectPath = path.join(root.fsPath, "PROJECT_SUBJECT.md");
  try {
    const subject = await fs.readFile(subjectPath, "utf8");
    const mapPath = path.join(root.fsPath, ".editorlm", "knowledge", "corpus", "CORPUS_MAP.md");
    const corpusMap = await pathExists(mapPath) ? await fs.readFile(mapPath, "utf8") : "";
    const sourceProcessing = /(^editorlm_source_processing:\s*complete\s*$|Source processing is complete for the active corpus\.)/im.test(corpusMap)
      ? "complete" as const : undefined;
    return { initialized, sourcesPresent, projectSubject: isProjectSubjectAgreed(subject) ? "agreed" : "draft", sourceProcessing };
  } catch (error) {
    if (isNotFound(error)) {
      return { initialized, sourcesPresent, projectSubject: "missing" };
    }
    throw error;
  }
}

async function selectLanguages(): Promise<ProjectLanguages | undefined> {
  const conversation = await vscode.window.showQuickPick([
    { label: "English", description: "Speak with Codex in English" },
    { label: "Hebrew", description: "Speak with Codex in Hebrew" },
  ], {
    title: "EditorLM: Conversation language",
    placeHolder: "Choose the language Codex uses to speak with the user",
    ignoreFocusOut: true,
  });
  if (!conversation) {
    return undefined;
  }

  const artifact = await vscode.window.showQuickPick([
    { label: "English", description: "Create Markdown artifacts in English" },
    { label: "Hebrew", description: "Create Markdown artifacts in Hebrew" },
  ], {
    title: "EditorLM: Artifact language",
    placeHolder: "Choose the language for new or substantially rewritten Markdown artifacts",
    ignoreFocusOut: true,
  });
  if (!artifact) {
    return undefined;
  }

  return { conversation: conversation.label, artifact: artifact.label };
}

async function initializeActiveProject(
  languages: ProjectLanguages,
  provider: EditorLmPanelProvider,
): Promise<void> {
  const workspace = getWorkspaceRoot();
  if (!workspace) {
    void vscode.window.showWarningMessage("Open a folder before initializing an EditorLM project.");
    return;
  }
  await initializeProject(workspace.fsPath, languages);
  await processExistingBasicTextSources(workspace.fsPath);
  provider.refresh();
  void vscode.window.showInformationMessage("EditorLM project setup is complete. Add source documents under sources/ next.");
}

function isSetupLanguage(value: string | undefined): value is SetupLanguages["conversation"] {
  return value === "English" || value === "Hebrew";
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
