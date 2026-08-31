import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";

import { getEditorLmOpenFolderCommand } from "./core/editorLmProfile.js";
import { getPrimaryInitializationAction } from "./core/projectWorkflow.js";
import { isReservedSourceMaterialPath, readProjectLayoutVersion } from "./core/projectLayout.js";
import { acceptUsageConsent, editorLmApplicationDataRoot, hasUsageConsent } from "./core/usageConsent.js";
import { codexExtensionId, ensureCodexSidebar } from "./integrations/codexSidebar.js";
import {
  readPendingInstallerActivationRequest,
  removePendingInstallerActivationRequest,
  writeInstallerActivationReceipt,
} from "./integrations/installerActivation.js";
import {
  initializeProject,
  migrateProjectMapName,
  refreshProjectMap,
  restoreEditorLmWorkflowDefaults,
  type ProjectLanguages,
  upgradeProjectEditorAssociations,
  upgradeProjectSubjectStartGuidance,
} from "./project/projectInitializer.js";
import {
  applyProjectFileVisibility,
  getProjectFileVisibilityState,
  type FilesExcludeSetting,
  type ProjectFileVisibilityMode,
} from "./project/projectFileVisibility.js";
import { collectSourceInventory, type SourceInventory } from "./sources/sourceDiscovery.js";
import {
  getBasicProcessingSummary,
  processBasicSourcePath,
  processExistingBasicTextSources,
  removeBasicSourcePath,
} from "./sources/basicProcessing.js";
import { getEditorLmPanelHtml, SUPPORTED_SETUP_LANGUAGES, type PanelAction, type SetupLanguages } from "./ui/panel.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "./ui/welcome.js";
import { EditorLmAccountService, type EditorLmAccountState } from "./gateway/accountService.js";
import { EditorLmEmbeddingGatewayClient } from "./gateway/embeddingGatewayClient.js";
import { startEditorLmBridge } from "./integrations/editorLmBridge.js";
import { applyInstallationMcpRegistration, disableEditorLmMcp, enableEditorLmMcp, refreshRegisteredMcpRuntime } from "./integrations/codexMcpRegistration.js";
import { resolvePdfPageTarget } from "./integrations/pdfPageNavigation.js";
import { EditorLmPdfViewerProvider, editorLmPdfViewType } from "./integrations/pdfViewer.js";
import { executeProjectStructureMigration, planProjectStructureMigration } from "./project/projectStructureMigration.js";

let activeWelcomePanel: vscode.WebviewPanel | undefined;
let welcomeSetupInProgress = false;
const mcpReloadedExtensionVersionKey = "editorlm.mcpReloadedExtensionVersion";

interface SourceReconciliationState {
  timer?: ReturnType<typeof setTimeout>;
  run: Promise<void>;
  pending: Map<string, SourceWatcherChange>;
}

type SourceWatcherChange = "upsert" | "remove";

export function activate(context: vscode.ExtensionContext): void {
  const pdfViewerProvider = new EditorLmPdfViewerProvider(context);
  context.subscriptions.push(pdfViewerProvider.register());
  void suppressMicrosoftWelcome();
  const closeWelcomeTimer = setTimeout(() => void closeMicrosoftWelcomeTabs(), 250);
  context.subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabs(() => void closeMicrosoftWelcomeTabs()),
    new vscode.Disposable(() => clearTimeout(closeWelcomeTimer)),
  );
  const accountService = new EditorLmAccountService(context.secrets);
  const bridgePromise = startEditorLmBridge(context, accountService).then((bridge) => {
    context.subscriptions.push(bridge);
    return bridge;
  });
  const mcpRegistrationPromise = bridgePromise.then(async (bridge) => {
    await refreshRegisteredMcpRuntime(context);
    const registration = await applyInstallationMcpRegistration(context, bridge.registryPath);
    if (registration.changed && vscode.extensions.getExtension(codexExtensionId)?.isActive) {
      await reloadCodexForChangedMcpRegistration(context);
    }
  });
  void mcpRegistrationPromise.catch((error) => {
    void vscode.window.showWarningMessage(`EditorLM local tools are unavailable: ${error instanceof Error ? error.message : String(error)}`);
  });
  const provider = new EditorLmPanelProvider(accountService, (signInEmail) => void refreshWelcomePanel(accountService, signInEmail));
  void handlePendingInstallerActivation(accountService, provider, mcpRegistrationPromise);
  context.subscriptions.push(vscode.window.registerUriHandler({
    handleUri: async (uri) => {
      if (uri.path === "/open-pdf") {
        await handlePdfPageUri(uri, pdfViewerProvider);
        return;
      }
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
  const sourceReconciliation: SourceReconciliationState = {
    run: Promise.resolve(),
    pending: new Map(),
  };
  context.subscriptions.push(vscode.window.registerWebviewViewProvider("editorlm.home", provider));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    const root = getWorkspaceRoot();
    if (root && event.affectsConfiguration("files.exclude", root)) {
      provider.refresh();
    }
  }));
  const existingRoot = getWorkspaceRoot();
  if (existingRoot) {
    sourceReconciliation.run = pathExists(path.join(existingRoot.fsPath, "AGENTS.md"))
      .then(async (initialized) => {
        if (!initialized) return;
        await migrateProjectMapName(existingRoot.fsPath);
        await upgradeProjectSubjectStartGuidance(existingRoot.fsPath);
        await upgradeProjectEditorAssociations(existingRoot.fsPath);
        await processExistingBasicTextSources(existingRoot.fsPath);
      })
      .then(() => provider.refresh())
      .catch((error) => reportSourceReconciliationError(error));
  }
  const sourceWatcher = vscode.workspace.createFileSystemWatcher("**/*");
  context.subscriptions.push(
    sourceWatcher,
    sourceWatcher.onDidCreate((uri) => {
      provider.refresh();
      scheduleSourceReconciliation(uri, "upsert", provider, sourceReconciliation);
    }),
    sourceWatcher.onDidChange((uri) => {
      provider.refresh();
      scheduleSourceReconciliation(uri, "upsert", provider, sourceReconciliation);
    }),
    sourceWatcher.onDidDelete((uri) => {
      provider.refresh();
      scheduleSourceReconciliation(uri, "remove", provider, sourceReconciliation);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.initializeProject", async () => {
      const languages = await selectLanguages();
      if (!languages) {
        return;
      }
      await initializeActiveProject(languages, provider, accountService);
    }),
    vscode.commands.registerCommand("editorlm.openWelcome", () => openWelcome(accountService, provider)),
    vscode.commands.registerCommand("editorlm.testEmbeddingGateway", () => testEmbeddingGateway(accountService)),
    vscode.commands.registerCommand("editorlm.enableCodexTools", async () => {
      const bridge = await bridgePromise;
      const registration = await enableEditorLmMcp(context, bridge.registryPath);
      if (registration.changed && vscode.extensions.getExtension(codexExtensionId)?.isActive) {
        await reloadCodexForChangedMcpRegistration(context);
      }
    }),
    vscode.commands.registerCommand("editorlm.disableCodexTools", () => disableEditorLmMcp()),
    vscode.commands.registerCommand("editorlm.openPdfAtPage", async (relativePath: string, page: number) => {
      const query = new URLSearchParams({ path: relativePath, page: String(page) }).toString();
      await openPdfAtPage(resolvePdfPageTarget(requireWorkspaceRoot().fsPath, query), pdfViewerProvider);
    }),
    vscode.commands.registerCommand("editorlm.simplifyProjectStructure", async () => {
      const root = getWorkspaceRoot();
      if (!root || !await pathExists(path.join(root.fsPath, "AGENTS.md"))) {
        void vscode.window.showWarningMessage("Open an initialized EditorLM project first.");
        return;
      }
      if (await readProjectLayoutVersion(root.fsPath) === 2) {
        void vscode.window.showInformationMessage("This project already uses the simplified structure.");
        return;
      }
      const migration = await planProjectStructureMigration(root.fsPath);
      if (migration.conflicts.length > 0) {
        const details = migration.conflicts.map((item) => `${item.from} → ${item.to}`).join("\n");
        void vscode.window.showErrorMessage(`Resolve these path conflicts before migration:\n${details}`, { modal: true });
        return;
      }
      const preview = migration.moves.length === 0 ? "Create work/ and enable the simplified layout." : migration.moves.map((item) => `${item.from} → ${item.to}`).join("\n");
      const choice = await vscode.window.showWarningMessage(`Apply the simplified EditorLM project structure?\n${preview}`, { modal: true }, "Apply Migration");
      if (choice !== "Apply Migration") return;
      await executeProjectStructureMigration(root.fsPath, migration);
      await restoreEditorLmWorkflowDefaults(root.fsPath);
      await refreshProjectMap(root.fsPath);
      await processExistingBasicTextSources(root.fsPath);
      provider.refresh();
      void vscode.window.showInformationMessage("EditorLM project structure updated. Ask the agent to update any old paths inside user documents.");
    }),
  );

  void mcpRegistrationPromise.then(() => openCodexSidebar()).catch(() => {});
  const welcomeTimer = setTimeout(() => {
    void openWelcomeIfNeeded(accountService, provider);
  }, welcomeStartupDelayMs);
  context.subscriptions.push(new vscode.Disposable(() => clearTimeout(welcomeTimer)));
  context.subscriptions.push(new vscode.Disposable(() => {
    if (sourceReconciliation.timer) {
      clearTimeout(sourceReconciliation.timer);
    }
  }));

}

async function handlePendingInstallerActivation(
  accountService: EditorLmAccountService,
  provider: EditorLmPanelProvider,
  mcpRegistrationPromise: Promise<void>,
): Promise<void> {
  try {
    const installerActivation = await readPendingInstallerActivationRequest();
    if (!installerActivation) return;
    await mcpRegistrationPromise;
    await openCodexSidebar();
    const accountState = await accountService.state();
    if (accountState !== "active") {
      await openWelcome(accountService, provider);
    }
    await closeInstallerTabs(accountState);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await closeInstallerTabs(accountState);
    await writeInstallerActivationReceipt(installerActivation);
    await removePendingInstallerActivationRequest();
  } catch (error) {
    void vscode.window.showErrorMessage(
      `EditorLM could not finish installer activation: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function reloadCodexForChangedMcpRegistration(context: vscode.ExtensionContext): Promise<void> {
  const extensionVersion = String(context.extension.packageJSON.version ?? "unknown");
  if (context.globalState.get<string>(mcpReloadedExtensionVersionKey) === extensionVersion) return;
  await context.globalState.update(mcpReloadedExtensionVersionKey, extensionVersion);
  await vscode.commands.executeCommand("workbench.action.reloadWindow");
}

async function handlePdfPageUri(uri: vscode.Uri, pdfViewerProvider: EditorLmPdfViewerProvider): Promise<void> {
  try {
    const target = resolvePdfPageTarget(requireWorkspaceRoot().fsPath, uri.query);
    await openPdfAtPage(target, pdfViewerProvider);
  } catch (error) {
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM could not open the PDF page.");
  }
}

async function openPdfAtPage(
  target: { absolutePath: string; page: number },
  pdfViewerProvider: EditorLmPdfViewerProvider,
): Promise<void> {
  const resource = vscode.Uri.file(target.absolutePath);
  await vscode.workspace.fs.stat(resource);

  if (await pdfViewerProvider.navigateOpenPanel(resource, target.page)) return;

  const matchingTabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => {
    const input = tab.input;
    return input instanceof vscode.TabInputCustom
      && input.uri.fsPath.localeCompare(resource.fsPath, undefined, { sensitivity: "accent" }) === 0;
  });
  if (matchingTabs.length > 0) {
    await vscode.window.tabGroups.close(matchingTabs, true);
  }

  const requestId = pdfViewerProvider.prepareOpenAtPage(resource, target.page);
  try {
    await vscode.commands.executeCommand(
      "vscode.openWith",
      resource,
      editorLmPdfViewType,
      { preview: false },
    );
  } catch (error) {
    pdfViewerProvider.clearPreparedPage(resource, requestId);
    throw error;
  }
}

function requireWorkspaceRoot(): vscode.Uri {
  const root = getWorkspaceRoot();
  if (!root) {
    throw new Error("Open an EditorLM project folder first.");
  }
  return root;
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

async function closeInstallerTabs(accountState: EditorLmAccountState): Promise<void> {
  const installerWelcomePath = path.join(editorLmApplicationDataRoot(), "EditorLM", "WELCOME.md");
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => {
      if (tab.isDirty) return false;
      if (isMicrosoftWelcomeTab(tab)) return true;
      return tab.input instanceof vscode.TabInputText
        && path.resolve(tab.input.uri.fsPath).localeCompare(path.resolve(installerWelcomePath), undefined, { sensitivity: "accent" }) === 0;
    });
  if (tabs.length > 0) {
    await vscode.window.tabGroups.close(tabs, true);
  }
  if (accountState === "active") {
    activeWelcomePanel?.dispose();
  }
}

function isMicrosoftWelcomeTab(tab: vscode.Tab): boolean {
  if (!tab.isDirty && tab.label === "Welcome") return true;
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

function scheduleSourceReconciliation(
  sourceUri: vscode.Uri,
  change: SourceWatcherChange,
  provider: EditorLmPanelProvider,
  state: SourceReconciliationState,
): void {
  const root = getWorkspaceRoot();
  if (!root) {
    return;
  }
  const relativePath = vscode.workspace.asRelativePath(sourceUri, false).replace(/\\/g, "/");
  if (!(relativePath === "sources" || relativePath.startsWith("sources/"))) {
    return;
  }
  state.pending.set(relativePath, change);
  if (state.timer) {
    clearTimeout(state.timer);
  }
  state.timer = setTimeout(() => {
    state.timer = undefined;
    const pending = [...state.pending.entries()];
    state.pending.clear();
    state.run = state.run
      .then(() => runSourceReconciliation(root, pending, provider))
      .catch((error) => reportSourceReconciliationError(error));
  }, 750);
}

async function runSourceReconciliation(
  root: vscode.Uri,
  pending: ReadonlyArray<readonly [string, SourceWatcherChange]>,
  provider: EditorLmPanelProvider,
): Promise<void> {
  if (!await pathExists(path.join(root.fsPath, "AGENTS.md"))) {
    return;
  }
  for (const [relativePath, change] of pending) {
    if (change === "remove") {
      await removeBasicSourcePath(root.fsPath, relativePath);
    } else {
      await processBasicSourcePath(root.fsPath, relativePath);
    }
  }
  provider.refresh();
}

function reportSourceReconciliationError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  void vscode.window.showErrorMessage(`EditorLM could not update the local source registry: ${message}`);
}

async function openWelcomeIfNeeded(accountService: EditorLmAccountService, provider: EditorLmPanelProvider): Promise<void> {
  const root = getWorkspaceRoot();
  const initialized = root ? await pathExists(path.join(root.fsPath, "AGENTS.md")) : false;
  const accountState = await accountService.state();
  const usageConsentAccepted = await hasUsageConsent();
  if (shouldShowWelcome({ workspaceOpen: Boolean(root), initialized, accountState, usageConsentAccepted })) {
    await vscode.commands.executeCommand("workbench.view.explorer");
    await vscode.commands.executeCommand("workbench.action.openView", "editorlm.home");
    await openWelcome(accountService, provider);
  }
}

async function openWelcome(accountService: EditorLmAccountService, provider: EditorLmPanelProvider): Promise<void> {
  if (activeWelcomePanel) {
    activeWelcomePanel.reveal(vscode.ViewColumn.Active);
    await refreshWelcomePanel(accountService);
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    "editorlm.welcome",
    "EditorLM Setup",
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );
  activeWelcomePanel = panel;
  panel.onDidDispose(() => {
    if (activeWelcomePanel === panel) activeWelcomePanel = undefined;
  });
  await refreshWelcomePanel(accountService);

  panel.webview.onDidReceiveMessage(async (message: { command?: string; chatGptAccountAccepted?: boolean; editorLmTokenCostsAccepted?: boolean }) => {
    switch (message.command) {
      case "accept-usage-consent":
        if (message.chatGptAccountAccepted && message.editorLmTokenCostsAccepted) {
          await acceptUsageConsent();
          await vscode.commands.executeCommand("editorlm.enableCodexTools");
          provider.refresh();
          await refreshWelcomePanel(accountService);
        }
        break;
      case "open-folder":
        await openEditorLmProjectFolder();
        break;
      case "explorer":
        await vscode.commands.executeCommand("workbench.view.explorer");
        await vscode.commands.executeCommand("workbench.action.openView", "editorlm.home");
        break;
      case "editorlm-sign-in":
        await provider.startSignIn();
        break;
      case "open-setup":
        await provider.startSetup();
        break;
    }
  });
}

async function refreshWelcomePanel(accountService: EditorLmAccountService, signInEmail?: string): Promise<void> {
  if (!activeWelcomePanel) return;
  const root = getWorkspaceRoot();
  const snapshot = await getInitializationSnapshot(root);
  const initialized = snapshot.initialized;
  const accountState = await accountService.state();
  const usageConsentAccepted = await hasUsageConsent();
  activeWelcomePanel.webview.html = getWelcomeHtml({
    workspaceOpen: Boolean(root),
    initialized,
    accountState,
    usageConsentAccepted,
    setupInProgress: welcomeSetupInProgress,
    signInEmail,
  });
}

class EditorLmPanelProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private setupLanguages: SetupLanguages | undefined;
  private signInEmail: string | undefined;
  private projectFileVisibilityError: string | undefined;
  constructor(
    private readonly accountService: EditorLmAccountService,
    private readonly onStateChanged: (signInEmail?: string) => void = () => {},
  ) {}

  async startSetup(): Promise<void> {
    welcomeSetupInProgress = true;
    this.setupLanguages = { conversation: "English", artifact: "English" };
    await vscode.commands.executeCommand("workbench.view.explorer");
    await vscode.commands.executeCommand("workbench.action.openView", "editorlm.home");
    this.view?.show(true);
    this.refresh();
  }

  async startSignIn(): Promise<void> {
    const email = await vscode.window.showInputBox({ title: "Register or sign in to EditorLM", prompt: "Enter your email. EditorLM will send a confirmation link that you must click to finish registration.", ignoreFocusOut: true });
    if (!email) return;
    try {
      await this.accountService.startPasswordlessSignIn(email);
      this.signInEmail = email;
      this.refresh();
      void vscode.window.showInformationMessage("EditorLM sent a confirmation email. Open it, click the link, and allow the browser to return to VS Code.");
    } catch (error) {
      void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM sign-in could not start.");
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.show(true);
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage(async (message: { command?: PanelAction; language?: string }) => {
      if (message.command === "start-sign-in") {
        await this.startSignIn();
        return;
      }
      if (message.command === "open-folder") {
        await openEditorLmProjectFolder();
        return;
      }
      if (message.command === "open-setup") {
        await this.startSetup();
        return;
      }
      if (message.command === "open-welcome") {
        await openWelcome(this.accountService, this);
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
        await initializeActiveProject(this.setupLanguages, this, this.accountService);
        this.setupLanguages = undefined;
        welcomeSetupInProgress = false;
        this.refresh();
        return;
      }
      if (message.command === "set-clean-view" || message.command === "show-editorlm-files") {
        const root = getWorkspaceRoot();
        if (!root || !await pathExists(path.join(root.fsPath, "AGENTS.md"))) return;
        try {
          await setProjectFileVisibility(root, message.command === "set-clean-view" ? "clean" : "show-editorlm");
          this.projectFileVisibilityError = undefined;
          await vscode.commands.executeCommand("workbench.files.action.refreshFilesExplorer");
        } catch {
          this.projectFileVisibilityError = "EditorLM could not change the project-file view.";
        }
        this.refresh();
        return;
      }
    });
    this.refresh();
  }

  refresh(): void {
    this.onStateChanged(this.signInEmail);
    void this.render();
  }

  private async render(): Promise<void> {
    if (!this.view) {
      return;
    }

    const snapshot = await getInitializationSnapshot();
    const usageConsentAccepted = await hasUsageConsent();
    const accountState = await this.accountService.state();
    if (accountState === "active") this.signInEmail = undefined;
    const root = getWorkspaceRoot();
    const sourceInventory = snapshot.initialized && root
      ? await discoverSourceInventory(root)
      : undefined;
    const basicProcessing = sourceInventory && root
      ? await getBasicProcessingSummary(root.fsPath, sourceInventory.unprocessed.map((source) => source.path))
      : undefined;
    const primaryAction = getPrimaryInitializationAction(snapshot);
    const projectFileVisibility = snapshot.initialized && root
      ? readProjectFileVisibility(root)
      : undefined;

    this.view.webview.html = getEditorLmPanelHtml({
      initialized: snapshot.initialized,
      usageConsentAccepted,
      accountState,
      accountStatusError: this.accountService.statusError,
      signInEmail: this.signInEmail,
      primaryAction: root ? (primaryAction ? "open-setup" : undefined) : "open-folder",
      setupLanguages: !snapshot.initialized ? this.setupLanguages : undefined,
      sourceInventory,
      basicProcessing,
      projectFileVisibility,
      projectFileVisibilityError: this.projectFileVisibilityError,
    });
  }
}

async function openEditorLmProjectFolder(): Promise<void> {
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Open Project Folder",
    title: "Open or Create EditorLM Project Folder",
  });
  const folder = selected?.[0];
  if (!folder) return;

  const request = getEditorLmOpenFolderCommand(folder);
  await vscode.commands.executeCommand(request.command, request.folder, request.options);
}

async function discoverSourceInventory(root: vscode.Uri): Promise<SourceInventory> {
  const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, "**/*"));
  const relativePaths = files.map((file) => vscode.workspace.asRelativePath(file, false));
  const layoutVersion = await readProjectLayoutVersion(root.fsPath);
  if (layoutVersion === 2) await notifyReservedSourceFolders(root.fsPath, relativePaths);
  return collectSourceInventory(relativePaths, layoutVersion);
}

async function notifyReservedSourceFolders(root: string, relativePaths: readonly string[]): Promise<void> {
  const settingsPath = path.join(root, ".editorlm", "state", "project-notices.json");
  let settings: Record<string, unknown> = {};
  try { settings = JSON.parse(await fs.readFile(settingsPath, "utf8")) as Record<string, unknown>; } catch { /* No notices have been recorded yet. */ }
  const acknowledged = new Set(Array.isArray(settings.reservedFolderNotices) ? settings.reservedFolderNotices.filter((v): v is string => typeof v === "string") : []);
  const populated = [...new Set(relativePaths.filter((value) => isReservedSourceMaterialPath(value, 2)).map((value) => value.replace(/\\/g, "/").split("/")[1]!.toLowerCase()))];
  for (const folder of populated) {
    if (acknowledged.has(folder)) continue;
    acknowledged.add(folder);
    void vscode.window.showInformationMessage(`Files under sources/${folder}/ are not evidence. Move genuine evidence elsewhere under sources/.`);
  }
  settings.reservedFolderNotices = [...acknowledged].sort();
  await fs.writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

function readProjectFileVisibility(root: vscode.Uri) {
  const configuration = vscode.workspace.getConfiguration("files", root);
  const inspected = configuration.inspect<FilesExcludeSetting>("exclude");
  const local = getLocalFilesExclude(inspected);
  const effective = configuration.get<FilesExcludeSetting>("exclude", {});
  return getProjectFileVisibilityState(local, effective);
}

async function setProjectFileVisibility(root: vscode.Uri, mode: ProjectFileVisibilityMode): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("files", root);
  const inspected = configuration.inspect<FilesExcludeSetting>("exclude");
  const target = getFilesExcludeTarget();
  const local = getLocalFilesExclude(inspected);
  await configuration.update("exclude", applyProjectFileVisibility(local, mode), target);
}

function getFilesExcludeTarget(): vscode.ConfigurationTarget {
  return vscode.workspace.workspaceFile
    ? vscode.ConfigurationTarget.WorkspaceFolder
    : vscode.ConfigurationTarget.Workspace;
}

function getLocalFilesExclude(
  inspected: ReturnType<vscode.WorkspaceConfiguration["inspect"]> | undefined,
): FilesExcludeSetting {
  const values = inspected as {
    workspaceValue?: FilesExcludeSetting;
    workspaceFolderValue?: FilesExcludeSetting;
  } | undefined;
  return (vscode.workspace.workspaceFile ? values?.workspaceFolderValue : values?.workspaceValue) ?? {};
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

async function getInitializationSnapshot(root = getWorkspaceRoot()): Promise<{ initialized: boolean }> {
  if (!root) {
    return { initialized: false };
  }
  return { initialized: await pathExists(path.join(root.fsPath, "AGENTS.md")) };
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
  accountService: EditorLmAccountService,
): Promise<void> {
  if (!await hasUsageConsent()) {
    void vscode.window.showWarningMessage("Accept both EditorLM usage conditions before project setup.");
    await openWelcome(accountService, provider);
    return;
  }
  const accountState = await accountService.state();
  if (accountState !== "active") {
    void vscode.window.showWarningMessage("An active EditorLM account is required before project setup.");
    provider.refresh();
    return;
  }
  const workspace = getWorkspaceRoot();
  if (!workspace) {
    void vscode.window.showWarningMessage("Open a folder before initializing an EditorLM project.");
    return;
  }
  await initializeProject(workspace.fsPath, languages);
  await processExistingBasicTextSources(workspace.fsPath);
  provider.refresh();
  void vscode.window.showInformationMessage("EditorLM project setup is complete. Ask the agent how to continue.");
}

function isSetupLanguage(value: string | undefined): value is SetupLanguages["conversation"] {
  return value !== undefined && (SUPPORTED_SETUP_LANGUAGES as readonly string[]).includes(value);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}
