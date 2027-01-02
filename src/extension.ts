import { connectClassroom, manageSchool, schoolStatus } from "./ui/schoolMcp.js";
import { DesktopStartup, hasRestoredMarkdownSplit, hasVisibleDesktopDocument } from "./integrations/desktopStartup.js";
import { desktopEvidence } from "./integrations/desktopEvidence.js";
import { parseSlideFragment, resolveSlideLink } from "./sources/slideEvidenceLink.js";
import { safeProjectFile } from "./sources/sourceRegistry.js";
import { refreshWorkDocumentRegister } from "./project/workDocuments.js";
import { desktopSession, desktopSessionFile, desktopUpdateStatus, desktopCheckForUpdates, noteDesktopIssue } from "./gateway/desktopSession.js";
import { desktopAgentExtension, desktopAgentInstallation, monitorDesktopAgents, onDesktopAgentAdded, prepareDesktopAgents } from "./ui/desktopAgents.js";
import { requiredDesktopAgentsReady } from "./ui/agentInstallation.js";
import { MediaRangePlayer, transcriptRangeLinks, watchTranscriptEdits } from "./integrations/mediaRangePlayer.js";
import { openTranscriptText } from "./integrations/transcriptText.js";
import { desktopTranscriptionConsent } from "./ui/transcriptionConsent.js";
import { recordingOpenError } from "./ui/transcriptionMessages.js";
import { cancelPendingTranscriptions, configureTranscription } from "./transcription/transcriptionTools.js";
import { TranscriptionGatewayClient } from "./gateway/transcriptionGatewayClient.js";
import { AccountConnectionNotice } from "./ui/accountConnectionNotice.js";
import { registerOfficeCommands } from "./ui/officeCommands.js";
import { registerOfficeDocumentCommands } from "./ui/officeDocuments.js";
import { registerLanguageCommands } from "./ui/commandLanguages.js";
import { registerCloudIdleSession } from "./integrations/cloudIdleSession.js";
import { cloudStorageState } from "./gateway/cloudStorage.js";
import { StorageWarningMonitor, storageWarningText } from "./ui/cloudStorageWarnings.js";
import { CreditUsageWarningMonitor, monthlyCreditWarningText, machineBalanceWarningText } from "./ui/creditUsageWarnings.js";
import { automaticCloudWork } from "./gateway/automaticCloudWork.js";
import { cloudSourceActivity } from "./sources/sourceBackgroundActivity.js";
import { registeredProcessingRequest } from "./sources/sourceProcessingRequests.js";
import { supportOrigin } from "./shared/issueReport.js";
import { protectedAccountConfiguration, serviceDeployment } from "./gateway/serviceDeployment.js";
import { readCloudAccountBinding } from "./gateway/cloudAccountConnection.js";
import { registerCloudProjectManagement } from "./ui/cloudProjectManagement.js";
import { registerCloudProjectTransfer, type TransferRegistration } from "./ui/cloudProjectTransfer.js";
import { syncCopilotChatVisibility, chatVisibilitySelectionKey, openAgentPanels } from "./integrations/agentPanels.js";
import { registerCodexQueuePatch } from "./integrations/codexQueuePatchIntegration.js";
import { reprocessMigrationHeldSource } from "./project/projectMigrationRecovery.js";
import { inspectProjectMigration } from "./project/projectMigrationInspection.js";
import { projectMigrationReady, assertProjectMigrationReady, isMigrationRunning, migrationStoragePath } from "./project/projectMigrationGate.js";
import { upgradeExistingProject } from "./project/projectMigrationService.js";
import { restoreMigration } from "./project/projectMigrationTransaction.js";
import { prepareMigrationShell } from "./project/projectMigrationPackages.js";
import { CapabilityGatewayClient } from "./gateway/capabilityGatewayClient.js";
import { readBuildTrust } from "./capabilities/trust.js";
import { registerCopilotMcpProvider, applyCopilotMcpRegistration } from "./integrations/copilotMcpProvider.js";
import { agentHostIds, agentHosts, codexAgentHost, copilotAgentHost, desktopAgentSelected, desktopStarterHosts, guideAgentHost } from "./core/agentHosts.js";
import { resumeAutomaticSourceWork } from "./sources/automaticSourceExtraction.js";
import { SourceEmbeddingMaintenance } from "./embedding/sourceEmbeddingMaintenance.js";
import { SourcePublicationMonitor } from "./sources/sourcePublicationMonitor.js";
import { EditorLmEmbeddingService } from "./embedding/embeddingService.js";
import { ManagedToolService, disposeSourceProcessingQueues, sourceProcessingHasPendingWork, type SourcePageOpener } from "./tools/managedToolService.js";
import { existingProjectPath } from "./shared/projectPaths.js";
import { registerMedicalSource } from "./capabilities/medicalSource.js";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { homedir } from "node:os";
import * as vscode from "vscode";
import { readSourceRegistry } from "./sources/sourceRegistry.js";

import { getEditorLmOpenFolderCommand } from "./core/editorLmProfile.js";
import { getInterfaceLocale, onInterfaceLocaleChanged, entryLocale, isLocale, websiteLocale, type InterfaceLocale } from "./ui/interfaceLocale.js";
import { windowLocale } from "./ui/windowLocale.js";
import { homeText } from "./ui/homeMessages.js";
import { desktopText, isolatedName, updateOffer } from "./ui/desktopMessages.js";
import { prepareSetupFolder, hasDesktopProjectShell, cloudDocumentsRoot, cloudProjectRoot, type SetupFolderChoice } from "./project/setupFolder.js";
import { getPrimaryInitializationAction } from "./core/projectWorkflow.js";
import { registerDocumentRestart } from "./ui/reprocessDocument.js";
import { isReservedSourceMaterialPath, readProjectLayoutVersion } from "./core/projectLayout.js";
import { acceptHostConsent, acceptUsageConsent, editorLmApplicationDataRoot, hasUsageConsent } from "./core/usageConsent.js";
import { codexExtensionId, ensureCodexSidebar } from "./integrations/codexSidebar.js";
import {
  readPendingInstallerActivationRequest,
  removePendingInstallerActivationRequest,
  writeInstallerActivationReceipt,
  writeInstallerActivationState,
} from "./integrations/installerActivation.js";
import {
  migrateProjectMapName,
  refreshProjectMap,
  restoreEditorLmWorkflowDefaults,
  upgradeProjectEditorAssociations,
  refreshManagedProjectShell,
} from "./project/projectInitializer.js";
import {
  applyProjectFileVisibility,
  type FilesExcludeSetting,
} from "./project/projectFileVisibility.js";
import { collectSourceInventory, type SourceInventory } from "./sources/sourceDiscovery.js";
import {
  getBasicProcessingSummary,
  processExistingBasicTextSources,
  sourceRegistrationNeedsRetry,
} from "./sources/basicProcessing.js";
import {
  disposeSourceReconciliation,
  reportSourceReconciliationError,
  retryLockedSources,
  scheduleSourceReconciliation,
  type SourceReconciliationState,
} from "./sources/sourceReconciliation.js";
import { getEditorLmPanelHtml, getPanelLoadErrorHtml, getPanelLayoutKey, getPanelData, panelAmount, updateProgressText, type PanelAction } from "./ui/panel.js";
import { SourceReadinessFeedback } from "./ui/sourceReadinessFeedback.js";
import { DesktopSourceFailures } from "./ui/desktopSourceFailures.js";
import type { SourceFeedbackSummary } from "./sources/sourceReadinessFeedback.js";
import { capabilityMessage } from "./ui/capabilityMessages.js";
import { getWelcomeHtml, shouldShowWelcome, welcomeStartupDelayMs } from "./ui/welcome.js";
import { initializationWaitHtml } from "./ui/initializationWait.js";
import { registerCreditPrices } from "./ui/creditPrices.js";
import { gettingStartedHtml, helpPanelTitle, helpReportFallback } from "./ui/gettingStarted.js";
import { registerAgentNavigation, selectedProjectAgents, focusSelectedAgent } from "./integrations/agentNavigation.js";
import { accountPageHtml } from "./ui/accountPage.js";
import { accountPlanStatus, accountText } from "./ui/accountMessages.js";
import { attachAccountBilling } from "./ui/accountBilling.js";
import { attachAccountUsage, isUsageStoragePath, startUsageBackground } from "./usage/usageService.js";
import { tagStoragePath } from "./tagging/storagePath.js";
import { SignInFormController } from "./ui/signInForm.js";
import { closeMicrosoftWelcomeTabs, isMicrosoftWelcomeTab, suppressMicrosoftWelcome } from "./ui/microsoftWelcome.js";
import { installationProfileSetting, isEditorLmOwnedProfile, chatSettingOwnerKey, initializeEditorLmChatSetting, reconcileChatSettingOwner, type ChatSettingOwner } from "./ui/copilotDefault.js";
import { EditorLmAccountService, type EditorLmAccountState } from "./gateway/accountService.js";
import { EditorLmEmbeddingGatewayClient } from "./gateway/embeddingGatewayClient.js";
import { OcrGatewayClient } from "./gateway/ocrGatewayClient.js";
import { configureAzureOcr } from "./sources/azureOcrWork.js";
import { localEmbeddingBridge, startEditorLmBridge } from "./integrations/editorLmBridge.js";
import { applyInstallationMcpRegistration, offerTagToolApproval } from "./integrations/codexMcpRegistration.js";
import { waitForInstallerTrust } from "./ui/installerTrust.js";
import { openCapabilitySetup, autoInitializeDesktopProject, savedUserSetup, openFolderWithSavedSetup, closeCapabilitySetup, revealCapabilitySetup, capabilityService, applyClaudeMcpRegistration, hasPendingCapabilitySetup, hasIncompleteCapabilitySetup, consumeExistingProjectHandoff } from "./integrations/capabilityIntegration.js";
import { readPartialSetup } from "./capabilities/partialSetup.js";
import { readProjectCapabilitiesOptional } from "./capabilities/projectState.js";
import { pruneUnreferencedMcpRuntimes } from "./integrations/mcpRuntime.js";
import { resolvePdfPageTarget } from "./integrations/pdfPageNavigation.js";
import { resolvePdfEvidenceLink } from "./sources/pdfEvidenceLink.js";
import { pdfLinkFailure, pdfLinkPrompt } from "./ui/pdfLinkMessages.js";
import { EditorLmPdfViewerProvider, editorLmPdfViewType } from "./integrations/pdfViewer.js";
import { registerHtmlPreview } from "./integrations/htmlPreview.js";
import { executeProjectStructureMigration, planProjectStructureMigration } from "./project/projectStructureMigration.js";
import { isUserSkillPath, syncUserSkillEnvelopes } from "./project/userSkills.js";
import { createSignOutAction } from "./ui/signOut.js";
import { createSetupResume, type SetupResumeResult } from "./integrations/setupResume.js";
import { startApprovedCloudStarter } from "./integrations/capabilityIntegration.js";


let activeWelcomePanel: vscode.WebviewPanel | undefined;
let activeGettingStartedPanel: vscode.WebviewPanel | undefined;
let pendingInitializationPanel: vscode.WebviewPanel | undefined;
let welcomeRenderRevision = 0;
interface UsageReviewDocument {
  documentId: number;
  accountState: EditorLmAccountState;
  sessionRevision: number;
  consumed?: boolean;
}
interface UsageReviewMessage {
  command?: string;
  documentId?: number;
  language?: string;
  localToolsAccepted?: boolean;
  editorLmTokenCostsAccepted?: boolean;
}
const welcomeRenderStates = new WeakMap<vscode.WebviewPanel, {
  signature: string; review?: UsageReviewDocument; state: Parameters<typeof getWelcomeHtml>[0];
  sessionRevision: number; documentId: number; approvingStarter?: boolean;
}>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  if (await registerCloudProjectManagement(context)) return;
  if (process.env.EDITORLM_DESKTOP_SESSION_FILE) {
    void vscode.commands.executeCommand("setContext", "editorlm.desktopPilot", true);

  }
  registerAgentNavigation(context);
  void vscode.commands.executeCommand("setContext", "editorlm.accountActionsReady", true);
  registerCodexQueuePatch(context);
  context.subscriptions.push(startUsageBackground(getUsageWorkspaceRoot));
  const refreshHostAvailability = () => Promise.all([
    vscode.commands.executeCommand("setContext", "editorlm.codexAvailable", Boolean(vscode.extensions.getExtension(codexExtensionId))),
    vscode.commands.executeCommand("setContext", "editorlm.claudeAvailable", Boolean(vscode.extensions.getExtension(agentHosts["claude-code"].extensionId))),
  ]);
  void refreshHostAvailability();
  context.subscriptions.push(vscode.extensions.onDidChange(() => void refreshHostAvailability()));
  const pdfViewerProvider = new EditorLmPdfViewerProvider(context);
  context.subscriptions.push(pdfViewerProvider.register(),
    vscode.commands.registerCommand("editorlm.openPreviewPdfPage", (uri: vscode.Uri) => pdfViewerProvider.openPreviewPage(uri)));
  context.subscriptions.push(registerHtmlPreview());
  const accountService = new EditorLmAccountService(context.secrets, cancelPendingTranscriptions);
  const display = await windowLocale(context, getWorkspaceRoot()?.fsPath, entryLocale(),
    Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE), () => accountService.displayPreferenceSubject);
  configureAzureOcr(new OcrGatewayClient(accountService));
  context.subscriptions.push(new vscode.Disposable(() => configureAzureOcr(undefined)));
  // Consent and allowance are enforced by the gateway admission before any audio is sent.
  const transcriptionGateway = new TranscriptionGatewayClient({
    getActiveAccessToken: refresh => accountService.getTranscriptionAccessToken(refresh),
  });
  configureTranscription(transcriptionGateway, undefined, {
    accountRevision: () => accountService.transcriptionAccountRevision,
    ...(desktopSessionFile() && { requestConsent: desktopTranscriptionConsent(accountService) }),
  });
  context.subscriptions.push({ dispose: () => configureTranscription(undefined) },
    vscode.workspace.onDidChangeWorkspaceFolders(() => cancelPendingTranscriptions()),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("editorlm")) cancelPendingTranscriptions();
    }));
  registerCreditPrices(context, accountService, signal => transcriptionGateway.creditRates(signal));
  const openManagedSourcePage: SourcePageOpener = async (projectRoot, sourcePath, page) => {
    const query = new URLSearchParams({ path: sourcePath, page: String(page) }).toString();
    await openPdfAtPage(resolvePdfPageTarget(projectRoot, query), pdfViewerProvider);
  };
  registerCopilotMcpProvider(context);
  const bridgePromise = startEditorLmBridge(context, accountService, openManagedSourcePage).then((bridge) => {
    context.subscriptions.push(bridge);
    return bridge;
  });
  let returningAgent: Promise<string | undefined> | undefined;
  const mcpRegistrationPromise = bridgePromise.then(async (bridge) => {
    if (!vscode.workspace.isTrusted) await new Promise<void>(resolve => {
      const granted = vscode.workspace.onDidGrantWorkspaceTrust(() => { granted.dispose(); resolve(); });
      context.subscriptions.push(granted);
    });
    const root = getWorkspaceRoot();
    if (!root || !await pathExists(path.join(root.fsPath, ".editorlm", "PROJECT_MAP.md"))) return;
    const savedProject = await readProjectCapabilitiesOptional(root.fsPath);
    if (!savedProject) return;
    // Restrict automatic panels and registration without rewriting project membership.
    const projectCapabilities = { hosts: savedProject.hosts.filter(desktopAgentSelected) };
    if (!cloudDocumentsRoot(process.platform, true, homedir()) && await isEditorLmOwnedProfile(context.globalStorageUri.fsPath,
      vscode.workspace.getConfiguration("workbench.settings").get("applyToAllProfiles", []),
      vscode.workspace.getConfiguration().inspect<string>(installationProfileSetting)?.globalValue)) {
      const execute = (command: string, ...args: unknown[]) => vscode.commands.executeCommand(command, ...args);
      if (await syncCopilotChatVisibility(projectCapabilities.hosts, await vscode.commands.getCommands(true), execute,
        context.workspaceState.get<string>(chatVisibilitySelectionKey), selection => context.workspaceState.update(chatVisibilitySelectionKey, selection))) {
        // A verified return already owns the single focus request.
        if (!returningAgent || !await returningAgent)
          await openAgentPanels(projectCapabilities.hosts, execute, process.env.EDITORLM_DESKTOP_SESSION_FILE ? vscode.extensions : undefined);
      }
    }
    let codexChanged = false;
    if (projectCapabilities.hosts.includes("codex") && vscode.extensions.getExtension(codexExtensionId)) {
      codexChanged = (await applyInstallationMcpRegistration(context, bridge.registryPath)).changed;
    }
    if (projectCapabilities.hosts.includes("claude-code") && vscode.extensions.getExtension(agentHosts["claude-code"].extensionId)) {
      await applyClaudeMcpRegistration(context, bridge.registryPath, root.fsPath);
    }
    if (projectCapabilities.hosts.includes(copilotAgentHost))
      await applyCopilotMcpRegistration(context, bridge.registryPath, root.fsPath);
    if (codexChanged && vscode.extensions.getExtension(codexExtensionId)?.isActive) {
      // The current session may still use its previous server until the user reloads.
      // A normal next launch can prune it once the new connection is in use.
      await reloadCodexForChangedMcpRegistration();
      return;
    }
    try { await pruneUnreferencedMcpRuntimes(context); }
    catch (error) {
      // Runtime pruning is maintenance only. Another window may legitimately hold
      // the inventory lock; registrations and the current runtime remain usable.
      if (!(error instanceof Error) || error.message !== "editorlm_registration_busy") throw error;
    }
  });
  void mcpRegistrationPromise.catch((error) => {
    if (error instanceof Error && /^codex_mcp_(ownership_conflict|concurrent_edit|recovery_conflict|receipt_invalid)$/.test(error.message)) {
      void vscode.window.showWarningMessage(capabilityMessage(error, getInterfaceLocale()));
      return;
    }
    void vscode.window.showWarningMessage(`EditorLM local tools are unavailable: ${error instanceof Error ? error.message : String(error)}`);
  });
  const desktopFailures = process.env.EDITORLM_DESKTOP_SESSION_FILE
    ? new DesktopSourceFailures(context.workspaceState, getInterfaceLocale, () => getWorkspaceRoot()?.fsPath) : undefined;
  const sourceFeedback = new SourceReadinessFeedback(getWorkspaceRoot, getInterfaceLocale, () => provider.refresh(), desktopFailures);
  const transfers: TransferRegistration = registerCloudProjectTransfer(context, accountService, {
    editorlmVersion: context.extension.packageJSON.version, refreshProjects: () => void vscode.commands.executeCommand("editorlm.project.refresh"),
  });
  const provider: EditorLmPanelProvider = new EditorLmPanelProvider(accountService, () => void refreshWelcomePanel(accountService, provider),
    getInterfaceLocale, context, () => sourceFeedback.summary, () => transfers.pendingCount(), desktopFailures, display.choose);
  if (process.env.EDITORLM_DESKTOP_SELECTED_AGENTS)
    context.subscriptions.push(onDesktopAgentAdded(() => provider.refresh()));
  const finishStarterView = async () => {
    const waitingPanel = pendingInitializationPanel;
    if (!waitingPanel || !await provider.desktopStartup?.ownsCurrent()) return;
    const {initialized} = await getInitializationSnapshot();
    if (pendingInitializationPanel !== waitingPanel) return;
    waitingPanel.dispose();
    if (!initialized) {
      void noteDesktopIssue("project_setup_failed");
      await openWelcome(accountService, provider);
    }
  };
  if (process.env.EDITORLM_DESKTOP_SESSION_FILE && process.env.EDITORLM_DESKTOP_OWNER) {
    let updateOffered = false;
    const whenFocused = () => {
      if (updateOffered || provider.desktopStartup?.stage !== "ready" || !vscode.window.state.focused) return;
      updateOffered = true;
      void offerDesktopUpdate().catch(() => {});
    };
    context.subscriptions.push(vscode.window.onDidChangeWindowState(whenFocused));
    provider.desktopStartup = new DesktopStartup(context, accountService, process.env.EDITORLM_DESKTOP_OWNER,
      async () => (await bridgePromise).registryPath, () => {
        provider.refresh();
        if (provider.desktopStartup?.stage === "ready") {
          whenFocused();
          void provider.followBackgroundAgents();
          if (pendingInitializationPanel) void finishStarterView().catch(() => {});
        }
        if (provider.desktopStartup?.stage === "failed") void openWelcome(accountService, provider);
      }, () => [pendingInitializationPanel, activeWelcomePanel].some(panel =>
        panel?.active || (panel?.visible && panel.viewColumn === vscode.window.tabGroups.activeTabGroup.viewColumn)));
    if (!process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE && await provider.desktopStartup.selectFolder()) return;
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
      // The broker's progress indicator must not consume the only trust event.
      void desktopSession("workspace-preparing").catch(() => {}).then(() => provider.prepareAgents({trustGranted:true}))
        .catch(() => desktopSession("workspace-failed").catch(() => {}));
    }));
  }
  // Read the returning project's choice and the provider catalog together,
  // before scheduling maintenance. Other launches keep the normal setup order.
  returningAgent = provider.desktopStartup?.returningAgent();
  const returningStart = returningAgent && provider.prepareAgents({trustGranted:false, returningAgent});
  const beforeScan = returningAgent && returningStart && waitForReturningChat(returningAgent, returningStart);
  // A fresh desktop window only selects the project and then closes. Updating
  // settings there can open a native save dialog during the folder handoff.
  void suppressMicrosoftWelcome();
  if (desktopAgentSelected(copilotAgentHost) && context.globalStorageUri.scheme === "file") {
    const chat = vscode.workspace.getConfiguration("chat");
    void initializeEditorLmChatSetting(context.globalStorageUri.fsPath, {
      profileId: vscode.workspace.getConfiguration().inspect<string>(installationProfileSetting)?.globalValue,
      globalValue: chat.inspect<boolean>("disableAIFeatures")?.globalValue,
      migrateExisting: !context.globalState.get<boolean>("editorlm.assistantPanelRestore.v2"),
      markMigrated: () => context.globalState.update("editorlm.assistantPanelRestore.v2", true),
      applyToAllProfiles: vscode.workspace.getConfiguration("workbench.settings").get("applyToAllProfiles", []),
      update: () => chat.update("disableAIFeatures", false, vscode.ConfigurationTarget.Global),
      recordOwner: owner => context.globalState.update(chatSettingOwnerKey, owner),
    }).catch(() => { /* Settings defaults must not block activation. */ });
  }
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (!event.affectsConfiguration("chat.disableAIFeatures")) return;
    const owner = context.globalState.get<ChatSettingOwner>(chatSettingOwnerKey);
    const next = reconcileChatSettingOwner(owner, vscode.workspace.getConfiguration("chat").inspect<boolean>("disableAIFeatures")?.globalValue);
    if (next !== owner) void context.globalState.update(chatSettingOwnerKey, next);
  }));
  const closeWelcomeTimer = setTimeout(() => void closeMicrosoftWelcomeTabs(), 250);
  context.subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabs(() => void closeMicrosoftWelcomeTabs()),
    new vscode.Disposable(() => clearTimeout(closeWelcomeTimer)),
  );
  context.subscriptions.push(transfers.onDidChangePending(() => provider.refresh()));
  if (desktopFailures) context.subscriptions.push(desktopFailures.register());
  if (!beforeScan) sourceFeedback.register();
  context.subscriptions.push(sourceFeedback);
  context.subscriptions.push(onInterfaceLocaleChanged(() => {
    provider.localeChanged();
    sourceFeedback.localeChanged();
  }));
  context.subscriptions.push(accountService, accountService.onDidChangeAccount(() => {
    display.accountChanged();
    provider.refresh();
  }));
  const installerActivationPromise = handlePendingInstallerActivation(accountService, provider, mcpRegistrationPromise, context);
  const openAccountWebsite = async (target: "account" | "admin") => {
    const locale = getInterfaceLocale();
    try {
      const url = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
        title: desktopText(locale, "connecting") },
        () => accountService.startBrowserLink(target, websiteLocale(locale)));
      if (!await vscode.env.openExternal(vscode.Uri.parse(url))) throw Error("browser_not_opened");
    } catch {
      void vscode.window.showErrorMessage(desktopText(getInterfaceLocale(), target === "admin" ? "noAdmin" : "noAccount"));
    }
  };
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.myAccount", () => openAccountWebsite("account")));
  registerOfficeCommands(context, accountService);
  registerOfficeDocumentCommands(context);
  registerLanguageCommands(context);
  if (serviceDeployment().name === "credits-new-azure") {
    const warnings = new StorageWarningMonitor({
      read: cloudStorageState,
      load: key => context.globalState.get(key),
      save: (key, value) => context.globalState.update(key, value),
      notify: level => {
        const he = getInterfaceLocale() === "he", action = he ? "החשבון שלי" : "My Account";
        void Promise.resolve(vscode.window.showWarningMessage(storageWarningText(level, he), action))
          .then(selected => selected === action ? openAccountWebsite("account") : undefined).catch(() => {});
      },
    });
    void warnings.check();
    const timer = setInterval(() => { void warnings.check(); }, 30_000);
    timer.unref();
    context.subscriptions.push(new vscode.Disposable(() => { clearInterval(timer); warnings.dispose(); }));
    const creditWarnings = new CreditUsageWarningMonitor({
      read: () => accountService.getCreditUsageWarnings(),
      isCurrent: scope => accountService.isCurrentCreditWarningScope(scope),
      load: key => context.globalState.get(key),
      save: (key, value) => context.globalState.update(key, value),
      notify: period => {
        const he = getInterfaceLocale() === "he", action = he ? "החשבון שלי" : "My Account";
        void Promise.resolve(vscode.window.showWarningMessage(monthlyCreditWarningText(period, he), action))
          .then(selected => selected === action ? openAccountWebsite("account") : undefined).catch(() => {});
      },
      notifyMachine: (balance, minutes) => {
        const he = getInterfaceLocale() === "he", action = he ? "החשבון שלי" : "My Account";
        void Promise.resolve(vscode.window.showWarningMessage(machineBalanceWarningText(balance, minutes, he), action))
          .then(selected => selected === action ? openAccountWebsite("account") : undefined).catch(() => {});
      },
    });
    void creditWarnings.check();
    const creditTimer = setInterval(() => { void creditWarnings.check(); }, 30_000);
    creditTimer.unref();
    context.subscriptions.push(accountService.onDidChangeAccount(() => { void creditWarnings.check(); }),
      new vscode.Disposable(() => { clearInterval(creditTimer); creditWarnings.dispose(); }));
  }
  // Shown only for administrator accounts; the website still enforces the role and MFA.
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.adminDashboard", () => openAccountWebsite("admin")));
  const mediaRangePlayer = new MediaRangePlayer(() => requireWorkspaceRoot().fsPath);
  const openSlide = async (query: string) => {
    const target = await resolveSlideLink(requireWorkspaceRoot().fsPath, query, getInterfaceLocale() === "he");
    await vscode.commands.executeCommand("ooxmlViewer.openSlide", vscode.Uri.file(target.absolutePath), target.slide);
  };
  const localEvidence = desktopEvidence(context, async (query, kind) => {
    if (kind === "slide") await openSlide(query);
    else if (kind === "media") await mediaRangePlayer.openLink(query);
    else await handlePdfPageUri({ query }, pdfViewerProvider);
  });
  if (process.env.EDITORLM_DESKTOP_RUNTIME) void localEvidence.resume().catch(error => vscode.window.showErrorMessage(String(error)));
  context.subscriptions.push(mediaRangePlayer);
  context.subscriptions.push(vscode.window.registerUriHandler({
    handleUri: async (uri) => {
      if (uri.path === "/open-pdf") {
        if (uri.scheme === "editorlm") {
          try { await localEvidence.dispatch(uri.query); }
          catch (error) { void vscode.window.showErrorMessage(String(error)); }
        } else await handlePdfPageUri(uri, pdfViewerProvider);
        return;
      }
      if (uri.path === "/open-slide") {
        try {
          if (uri.fragment || uri.authority !== "editorlm.editorlm") throw new Error("Invalid slide link.");
          if (uri.scheme === "editorlm") await localEvidence.dispatch(uri.query, "slide");
          else await openSlide(uri.query);
        } catch (error) { void vscode.window.showErrorMessage(String(error)); }
        return;
      }
      if (uri.path === "/open-media") {
        await (uri.scheme === "editorlm" ? localEvidence.dispatch(uri.query, "media") : mediaRangePlayer.openLink(uri.query)).catch(error => void vscode.window.showErrorMessage(recordingOpenError(getInterfaceLocale(), error)));
        return;
      }
      if (uri.path === "/account-browser-callback") {
        try {
          const approved = await accountService.completeBrowserLink(uri, async details => {
            const yes = details.locale === "he" ? "כן, זה המספר" : "Yes, it matches";
            const message = details.locale === "he" ? `האם המספר בדפדפן הוא ${details.number}?` : `Does your browser show ${details.number}?`;
            const answer = await vscode.window.showInformationMessage(message, { modal: true,
              detail: details.locale === "he" ? `החשבון: ${details.email}\nאשר רק אם פתחת כעת את ׳החשבון שלי׳.`
                : `Account: ${details.email}\nConfirm only if you just opened My Account.` }, yes);
            return answer === yes;
          });
          if (approved) void vscode.window.showInformationMessage(desktopText(getInterfaceLocale(), "browserConnected"));
        } catch {
          void vscode.window.showWarningMessage(desktopText(getInterfaceLocale(), "linkExpired"));
        }
        return;
      }
      if (uri.path !== "/auth-callback") return;
      try {
        const state = await accountService.completePasswordlessSignIn(uri);
        provider.refresh();
        provider.clearSignInForm();
        const locale = getInterfaceLocale();
        void vscode.window.showInformationMessage(state === "active" ? desktopText(locale, "connected")
          : homeText(locale, state === "invited" ? "accessPending" : state === "suspended" ? "paused"
          : state === "closing" ? "closing" : state === "deleted" ? "closed" : "serviceUnavailable"));
      } catch (error) {
        const message = error instanceof Error && error.message === "editorlm_sign_in_state_invalid"
          ? desktopText(getInterfaceLocale(), "signInAgain") : homeText(getInterfaceLocale(), "signInFailed");
        void vscode.window.showErrorMessage(message);
      }
    },
  }));
  const embeddingMaintenance = new Map<string, SourceEmbeddingMaintenance>();
  const retiringEmbeddingMaintenance = new Set<SourceEmbeddingMaintenance>();
  const disposeEmbeddingMaintenance = () => {
    for (const coordinator of embeddingMaintenance.values()) {
      coordinator.dispose();
      if (coordinator.hasPendingWork) retiringEmbeddingMaintenance.add(coordinator);
    }
    embeddingMaintenance.clear();
  };
  const wakeEmbeddingMaintenance = async (root: string, accountChanged = false) => {
    try {
    if (!await projectMigrationReady(root)) return;
    let coordinator = embeddingMaintenance.get(root);
    if (!coordinator) {
      const service = new EditorLmEmbeddingService(root, localEmbeddingBridge(context, accountService));
      coordinator = new SourceEmbeddingMaintenance(root, async () => Boolean(vscode.workspace.isTrusted
        && getWorkspaceRoot()?.fsPath === root && await hasUsageConsent() && await readProjectCapabilitiesOptional(root)),
        (source, enabled, allowPreparationRecovery) => service.maintainSourceEmbedding(source, enabled, allowPreparationRecovery), reportSourceReconciliationError);
      embeddingMaintenance.set(root, coordinator);
    }
    void coordinator.wake(accountChanged).catch(reportSourceReconciliationError);
    } catch (error) { reportSourceReconciliationError(error); }
  };
  const wakePublishedSourceWork = (uri: vscode.Uri) => {
    const root = getWorkspaceRoot();
    if (root && uri.scheme === "file" && path.relative(root.fsPath, uri.fsPath).split(path.sep).join("/") === ".editorlm/state/source-registry.json") {
      void sourceReconciliation.onReconciled?.(root.fsPath).catch(reportSourceReconciliationError);
    }
  };
  const publicationMonitor = new SourcePublicationMonitor(getUsageWorkspaceRoot, async root => {
    await sourceReconciliation.onReconciled?.(root);
    sourceFeedback.refresh();
    provider.refresh();
  }, reportSourceReconciliationError);
  context.subscriptions.push(publicationMonitor);
  if (!beforeScan) publicationMonitor.start();
  context.subscriptions.push(accountService.onDidChangeAccount(() => {
    const root = getWorkspaceRoot();
    if (root) wakeEmbeddingMaintenance(root.fsPath, true);
  }), accountService.onDidRefreshAccountStatus(() => {
    const root = getWorkspaceRoot();
    if (root) wakeEmbeddingMaintenance(root.fsPath, true);
  }), new vscode.Disposable(() => {
    disposeEmbeddingMaintenance();
  }));
  const continuations = new Map<string, {pending:boolean; run:Promise<void>}>();
  const sourceReconciliation: SourceReconciliationState = {
    onReconciled: async root => {
      const current = continuations.get(root);
      if (current) { current.pending = true; return current.run; }
      const task = {pending:false, run:Promise.resolve()};
      continuations.set(root, task);
      task.run = Promise.resolve().then(async () => {
        do {
          task.pending = false;
          if (sourceReconciliation.disposed || getUsageWorkspaceRoot() !== root || !await projectMigrationReady(root)) return;
          await resumeAutomaticSourceWork(root, {
            trustedRoot: getUsageWorkspaceRoot,
            initialized: async selected => Boolean(await readProjectCapabilitiesOptional(selected)),
            resume: async selected => {
              await new ManagedToolService(selected, openManagedSourcePage).resumeSourceProcessing();
              wakeEmbeddingMaintenance(selected);
            },
          });
        } while (task.pending);
      }).finally(() => continuations.delete(root));
      return task.run;
    },
    registrationOptions: { capabilityCacheRoot: path.join(editorLmApplicationDataRoot(), "EditorLM", "capabilities"), extensionRoot: context.extensionPath },
    run: Promise.resolve(),
    pending: new Map(),
  };
  if (beforeScan) void beforeScan.then(() => {
    if (sourceReconciliation.disposed) return;
    sourceFeedback.register();
    publicationMonitor.start();
  }).catch(reportSourceReconciliationError);
  registerCloudIdleSession(context, async () => {
    if (!vscode.workspace.isTrusted || (vscode.workspace.workspaceFolders?.length ?? 0) > 1) return "unknown";
    for (const coordinator of retiringEmbeddingMaintenance) if (!coordinator.hasPendingWork) retiringEmbeddingMaintenance.delete(coordinator);
    const localPending = () => continuations.size > 0 || sourceProcessingHasPendingWork()
      || retiringEmbeddingMaintenance.size > 0
      || [...embeddingMaintenance.values()].some(value => value.hasPendingWork)
      || !!sourceReconciliation.timer || !!sourceReconciliation.retryTimer || !!sourceReconciliation.absenceTimer || !!sourceReconciliation.queuedRuns
      || sourceReconciliation.pending.size > 0 || !!userSkillTimer || userSkillRuns > 0;
    if (localPending()) return "busy";
    const root = getWorkspaceRoot()?.fsPath;
    const documents = cloudDocumentsRoot(process.platform, true, homedir());
    if (!documents || root && path.dirname(root) !== documents) return "unknown";
    const sources = await cloudSourceActivity(documents, homedir(), root);
    if (sources !== "idle") return sources;
    if (getWorkspaceRoot()?.fsPath !== root) return "unknown";
    return localPending() ? "busy" : "idle";
  });
  let registrationResume: Promise<void> | undefined;
  const resumeCurrentSourceWork = () => {
    const root = getUsageWorkspaceRoot();
    if (!root || registrationResume) return;
    registrationResume = (async () => {
      if (sourceRegistrationNeedsRetry(root))
        await processExistingBasicTextSources(root, sourceReconciliation.registrationOptions);
      if (getUsageWorkspaceRoot() === root)
        await sourceReconciliation.onReconciled?.(root);
    })().catch(reportSourceReconciliationError).finally(() => { registrationResume = undefined; });
  };
  if (serviceDeployment().name === "credits-new-azure") {
    let admitted = automaticCloudWork.canStart();
    // Technical metadata polling only. No account/provider request, new
    // commercial timeout or abort of a previously admitted worker.
    const fundingWake = setInterval(() => {
      const next = automaticCloudWork.canStart();
      const root = getUsageWorkspaceRoot();
      if (next && root && sourceRegistrationNeedsRetry(root)) resumeCurrentSourceWork();
      if (next === admitted) return;
      admitted = next;
      for (const coordinator of embeddingMaintenance.values())
        void coordinator.wake().catch(reportSourceReconciliationError);
      if (next) resumeCurrentSourceWork();
    }, 2000);
    fundingWake.unref();
    context.subscriptions.push(new vscode.Disposable(() => clearInterval(fundingWake)));
  }
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => {
    resumeCurrentSourceWork();
    provider.refresh();
    void refreshWelcomePanel(accountService, provider);
  }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      sourceFeedback.workspaceChanged();
      disposeSourceProcessingQueues();
      disposeEmbeddingMaintenance();
      resumeCurrentSourceWork();
    }));
  let userSkillSynchronization = Promise.resolve();
  let userSkillRuns = 0;
  let userSkillTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleUserSkillSynchronization = (uri: vscode.Uri) => {
    const root = getWorkspaceRoot();
    if (!root || uri.scheme !== "file" || !isUserSkillPath(root.fsPath, uri.fsPath)) return;
    if (userSkillTimer) clearTimeout(userSkillTimer);
    userSkillTimer = setTimeout(() => {
      userSkillTimer = undefined;
      userSkillRuns++;
      userSkillSynchronization = userSkillSynchronization.then(async () => {
        if (!await projectMigrationReady(root.fsPath)) return;
        const capabilities = await readProjectCapabilitiesOptional(root.fsPath);
        if (!capabilities) return;
        const result = await syncUserSkillEnvelopes(root.fsPath, capabilities.hosts);
        if (result.ignored.length) {
          const he = getInterfaceLocale() === "he";
          void vscode.window.showWarningMessage(`${he ? "EditorLM שמר סקיל אישי שאינו מוכן לגילוי על ידי הסוכן" : "EditorLM preserved a user skill that is not ready for agent discovery"}: ${result.ignored[0]}`);
        }
      }).catch(() => {
        const he = getInterfaceLocale() === "he";
        void vscode.window.showWarningMessage(he ? "EditorLM לא הצליח לרענן את גילוי הסקילים האישיים. בדוק את הסקיל ושמור אותו שוב." : "EditorLM could not refresh user-skill discovery. Check the user skill and retry by saving it again.");
      }).finally(() => { userSkillRuns--; });
    }, 300);
  };
  context.subscriptions.push(new vscode.Disposable(() => { if (userSkillTimer) clearTimeout(userSkillTimer); }));
  context.subscriptions.push(vscode.window.registerWebviewViewProvider("editorlm.home", provider));
  // The account panel may be closed while an agent is using the cloud session.
  // Check independently of panel visibility and keep a visible recovery action.
  let connectionNoticeDisposed = false;
  context.subscriptions.push(new vscode.Disposable(() => { connectionNoticeDisposed = true; }));
  void readCloudAccountBinding().then(binding => {
    if (!binding || connectionNoticeDisposed) return;
    const status = vscode.window.createStatusBarItem("editorlm.accountConnection", vscode.StatusBarAlignment.Left, 100);
    status.name = "EditorLM connection";
    status.command = "editorlm.reconnectAccount";
    const notice = new AccountConnectionNotice({
      readState: () => accountService.state(),
      render: problem => {
        if (!problem) { status.hide(); return; }
        const he = getInterfaceLocale() === "he";
        status.text = problem === "signed-out"
          ? (he ? "$(error) EditorLM: לא מחובר — התחבר מחדש" : "$(error) EditorLM: Signed out — Reconnect")
          : (he ? "$(warning) EditorLM: החיבור אינו זמין" : "$(warning) EditorLM: Connection unavailable");
        status.tooltip = he ? "פתיחת פאנל EditorLM לחידוש החיבור" : "Open the EditorLM panel to restore the connection";
        status.backgroundColor = new vscode.ThemeColor(problem === "signed-out" ? "statusBarItem.errorBackground" : "statusBarItem.warningBackground");
        status.show();
      },
      openPanel: async () => { provider.refresh(); await vscode.commands.executeCommand("editorlm.home.focus"); },
      announce: async problem => {
        const he = getInterfaceLocale() === "he";
        const action = problem === "signed-out" ? (he ? "התחבר מחדש" : "Reconnect") : (he ? "נסה שוב" : "Retry connection");
        const message = problem === "signed-out"
          ? (he ? "EditorLM אינו מחובר לחשבון. התחבר מחדש בפאנל שנפתח כדי להמשיך להשתמש בשירותי EditorLM."
            : "EditorLM is signed out. Reconnect in the opened panel to continue using EditorLM services.")
          : (he ? "לא ניתן לאמת כרגע את החיבור ל־EditorLM. בדוק את החיבור בפאנל שנפתח; ייתכן שזו תקלה זמנית."
            : "EditorLM cannot verify the connection right now. Check the opened panel; this may be a temporary service problem.");
        const choice = problem === "signed-out" ? await vscode.window.showErrorMessage(message, action)
          : await vscode.window.showWarningMessage(message, action);
        return choice === action;
      },
      signIn: () => provider.startSignIn(),
    });
    const check = () => { void notice.check().catch(() => {}); };
    const timer = setInterval(check, 60_000);
    context.subscriptions.push(status, notice,
      accountService.onDidChangeAccount(check),
      vscode.window.onDidChangeWindowState(state => { if (state.focused) check(); }),
      onInterfaceLocaleChanged(() => notice.refreshLabel()),
      vscode.commands.registerCommand("editorlm.reconnectAccount", () => notice.reconnect()),
      new vscode.Disposable(() => clearInterval(timer)));
    check();
  }).catch(() => { /* Ordinary desktop installations have no cloud binding. */ });



  // Account/setup visibility must not wait for a remote account/catalog response.
  if (!getWorkspaceRoot()) {
    // Keep the sidebar with the assistant until its native view has opened.
    // A restored tab can also arrive while the activity bar is opening.
    const keepDocument = provider.desktopStartup && !process.env.EDITORLM_DESKTOP_OPENING_EVIDENCE
      ? (process.env.EDITORLM_DESKTOP_WAIT_CHAT === "1" ? hasVisibleDesktopDocument : hasRestoredMarkdownSplit)
      : undefined;
    if (!keepDocument?.()) void focusEntryNavigation(keepDocument)
      .catch(() => { /* The registered views remain available from the activity bar. */ });
  }
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    const root = getWorkspaceRoot();
    if (root && event.affectsConfiguration("files.exclude", root)) {
      provider.refresh();
    }
  }));
  registerDocumentRestart(context, {
    trustedRoot: getUsageWorkspaceRoot,
    isReady: async root => await hasUsageConsent() && Boolean(await readProjectCapabilitiesOptional(root)),
    locale: getInterfaceLocale,
    submit: async (root, source, fingerprint) => {
      const result = await new ManagedToolService(root, openManagedSourcePage).restartSource(source, fingerprint);
      provider.refresh();
      return result;
    },
  });
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.reprocessHeldSource", async () => {
    const root = getWorkspaceRoot(); if (!root) return;
    try {
      await assertProjectMigrationReady(root.fsPath);
      const registry = await readSourceRegistry(root.fsPath);
      const selected = await vscode.window.showQuickPick(Object.entries(registry.sources).filter(([, record]) => record.migrationHold)
        .map(([source, record]) => ({ label: source, description: record.migrationHold.reason as string, operationId: record.migrationHold.operationId as string })),
        { title: getInterfaceLocale() === "he" ? "בחירת מקור חסום לעיבוד מחדש" : "Choose held source to reprocess" });
      if (!selected) return;
      const he = getInterfaceLocale() === "he", action = he ? "עבד מחדש ושמור את המידע הקודם" : "Reprocess and retain earlier evidence";
      if (await vscode.window.showWarningMessage(he ? "הטקסט, התיקונים והחלטות הבדיקה הקודמים יישמרו. העיבוד החדש יחייב בדיקות מחדש." : "Earlier text, corrections and review decisions will be retained. Newly processed pages will need review again.", { modal: true }, action) !== action) return;
      await reprocessMigrationHeldSource(root.fsPath, selected.label, selected.operationId, action);
      await processExistingBasicTextSources(root.fsPath, sourceReconciliation.registrationOptions);
      await sourceReconciliation.onReconciled?.(root.fsPath); provider.refresh();
    } catch (error) { void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)); }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("editorlm.upgradeProject", async () => {
    const root = getWorkspaceRoot();
    if (!root) return;
    try {
      if (!vscode.workspace.isTrusted || !await hasUsageConsent()) throw new Error("Complete setup consent and trust this folder before upgrading.");
      const gateway = new CapabilityGatewayClient({
        serviceUrl: vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", ""), sessionProvider: accountService,
        target: { clientVersion: context.extension.packageJSON.version, os: process.platform as "win32" | "darwin" | "linux", arch: process.arch as "x64" | "arm64" },
        trustedKeys: await readBuildTrust(context.extensionPath),
      });
      await sourceReconciliation.run;
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: getInterfaceLocale() === "he" ? "משדרג…" : "Upgrading…" }, async () => {
        const pending = upgradeExistingProject(root.fsPath, { prepareShell: stage => prepareMigrationShell(stage, gateway, path.join(editorLmApplicationDataRoot(), "EditorLM", "capabilities")) });
        provider.refresh();
        const result = await pending;
        const he = getInterfaceLocale() === "he";
        void vscode.window.showInformationMessage(he
          ? `השדרוג הושלם. הגיבוי ודוח השימור: .editorlm/migrations/${result.operationId}`
          : `Upgrade completed. Backup and preservation report: .editorlm/migrations/${result.operationId}`);
      });
      await vscode.commands.executeCommand("workbench.action.reloadWindow");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(message.startsWith("capability_") ? capabilityMessage(error, getInterfaceLocale()) : message);
    }
    finally { provider.refresh(); }
  }), vscode.commands.registerCommand("editorlm.recoverProjectUpgrade", async () => {
    const root = getWorkspaceRoot(); if (!root || isMigrationRunning(root.fsPath)) return;
    try { await restoreMigration(root.fsPath); provider.refresh(); }
    catch (error) { void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)); }
  }));
  const reconcileOpenedProject = () => {
    const existingRoot = getWorkspaceRoot();
    if (!existingRoot || existingRoot.fsPath !== getUsageWorkspaceRoot()) return;
    sourceReconciliation.run = sourceReconciliation.run.then(() => pathExists(path.join(existingRoot.fsPath, ".editorlm", "PROJECT_MAP.md")))
      .then(async (initialized) => {
        if (!initialized || existingRoot.fsPath !== getUsageWorkspaceRoot() || sourceReconciliation.disposed) return;
        if (!await projectMigrationReady(existingRoot.fsPath)) return;
        await migrateProjectMapName(existingRoot.fsPath);
        await refreshManagedProjectShell(existingRoot.fsPath);
        await upgradeProjectEditorAssociations(existingRoot.fsPath);
        await ensureCleanProjectFileVisibility(existingRoot);
        // Preserve the registration queue and its ordering. A folder switch or
        // shutdown while chat initializes must not start work in the old root.
        if (beforeScan) {
          await beforeScan;
          if (existingRoot.fsPath !== getUsageWorkspaceRoot() || sourceReconciliation.disposed) return;
          if (!await projectMigrationReady(existingRoot.fsPath)) return;
        }
        const files = await processExistingBasicTextSources(existingRoot.fsPath, sourceReconciliation.registrationOptions);
        retryLockedSources(existingRoot, files, provider, sourceReconciliation);
        await registerMedicalSource(existingRoot.fsPath, sourceReconciliation.registrationOptions!);
        if (!sourceReconciliation.disposed) await sourceReconciliation.onReconciled?.(existingRoot.fsPath);
      })
      .then(() => provider.refresh())
      .catch((error) => reportSourceReconciliationError(error));
  };
  reconcileOpenedProject();
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(reconcileOpenedProject));
  const sourceWatcher = vscode.workspace.createFileSystemWatcher("**/*");
  // Tagging belongs to the authorized Desktop workspace. Never delay initial agent readiness or
  // start source processing when this separate, user-owned database changes.
  if (desktopSessionFile()) {
    void import("./tagging/registration.js").then(({ registerTagging }) => {
      if (!sourceReconciliation.disposed) context.subscriptions.push(registerTagging(context, sourceWatcher,
        async root => (await getInitializationSnapshot(root)).initialized && await projectMigrationReady(root.fsPath)));
    }).catch(() => { void vscode.commands.executeCommand("setContext", "editorlm.tagsReady", false); });
  }
  const localStateOnly = (uri: vscode.Uri) => {
    const relative = vscode.workspace.asRelativePath(uri, false);
    return isUsageStoragePath(relative) || migrationStoragePath(relative) || tagStoragePath(relative);
  };
  let panelRefreshTimer: NodeJS.Timeout | undefined;
  const refreshAfterChange = (uri: vscode.Uri) => {
    const file = vscode.workspace.asRelativePath(uri, false).replaceAll("\\", "/");
    if (file.startsWith(".editorlm/") && !/^(?:\.editorlm\/(?:PROJECT_MAP\.md|PROJECT_SETTINGS\.md|state\/(?:capabilities|source-registry)\.json))$/.test(file)) return;
    if (panelRefreshTimer) return;
    panelRefreshTimer = setTimeout(() => { panelRefreshTimer = undefined; provider.refresh(); }, 500);
  };
  let workTimer: NodeJS.Timeout | undefined;
  let workRefresh = Promise.resolve();
  function scheduleWorkRegister(uri: vscode.Uri): void {
    const root = getWorkspaceRoot();
    if (!root || root.fsPath !== getUsageWorkspaceRoot() || !/^(work|draft)(\/|$)/.test(vscode.workspace.asRelativePath(uri, false).replaceAll("\\", "/"))) return;
    clearTimeout(workTimer);
    workTimer = setTimeout(() => {
      workRefresh = workRefresh.then(async () => {
        if (await pathExists(path.join(root.fsPath, ".editorlm", "PROJECT_MAP.md")) && await projectMigrationReady(root.fsPath)) {
          await refreshWorkDocumentRegister(root.fsPath, await readProjectLayoutVersion(root.fsPath));
        }
      }).catch(reportSourceReconciliationError);
    }, 250);
  }
  context.subscriptions.push(
    new vscode.Disposable(() => { clearTimeout(workTimer); clearTimeout(panelRefreshTimer); }),
    sourceWatcher,
    sourceWatcher.onDidCreate((uri) => {
      scheduleWorkRegister(uri);
      if (localStateOnly(uri)) return;
      sourceFeedback.changed(uri, "create");
      refreshAfterChange(uri);
      scheduleUserSkillSynchronization(uri);
      wakePublishedSourceWork(uri);
      scheduleSourceReconciliation(uri, "upsert", provider, sourceReconciliation);
    }),
    sourceWatcher.onDidChange((uri) => {
      if (localStateOnly(uri)) return;
      sourceFeedback.changed(uri, "change");
      refreshAfterChange(uri);
      scheduleUserSkillSynchronization(uri);
      wakePublishedSourceWork(uri);
      scheduleSourceReconciliation(uri, "upsert", provider, sourceReconciliation);
    }),
    sourceWatcher.onDidDelete((uri) => {
      scheduleWorkRegister(uri);
      if (localStateOnly(uri)) return;
      sourceFeedback.changed(uri, "delete");
      refreshAfterChange(uri);
      scheduleUserSkillSynchronization(uri);
      wakePublishedSourceWork(uri);
      scheduleSourceReconciliation(uri, "remove", provider, sourceReconciliation);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("editorlm.initializeProject", async () => {
      try { await openCapabilitySetup(context, accountService, (await bridgePromise).registryPath, openEditorLmProjectFolder); }
      catch (error) { void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale())); }
    }),
    vscode.commands.registerCommand("editorlm.openProjectFolder", async (selectedPath?: string) => {
      try { await openFolderWithSavedSetup(context, accountService, beforeOpen => openEditorLmProjectFolder(beforeOpen, selectedPath)); }
      catch (error) { void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale())); }
    }),
    vscode.commands.registerCommand("editorlm.newProject", async () => {
      try {
        if (process.env.EDITORLM_DESKTOP_SESSION_FILE) {
          await openFolderWithSavedSetup(context, accountService, beforeOpen => openEditorLmProjectFolder(beforeOpen));
        } else await openCapabilitySetup(context, accountService, (await bridgePromise).registryPath, openEditorLmProjectFolder, undefined, true);
      }
      catch (error) { void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale())); }
    }),
    vscode.commands.registerCommand("editorlm.manageCapabilities", async (reusePanel?: vscode.WebviewPanel) => {
      try { await openCapabilitySetup(context, accountService, (await bridgePromise).registryPath, openEditorLmProjectFolder, reusePanel); }
      catch (error) {
        // The welcome surface passes its panel and restores itself on failure.
        if (reusePanel) throw error;
        void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale()));
      }
    }),
    vscode.commands.registerCommand("editorlm.openWelcome", () => openWelcome(accountService, provider)),
    vscode.commands.registerCommand("editorlm.gettingStarted", async (opening?: unknown) => {
      const firstChat = opening === "first-desktop-chat";
      if (activeGettingStartedPanel) { if (!firstChat) activeGettingStartedPanel.reveal(); return; }
      const locale = getInterfaceLocale();
      const guideImages = vscode.Uri.joinPath(context.extensionUri, "resources", "guide");
      const guide = vscode.window.createWebviewPanel("editorlm.gettingStarted",
        helpPanelTitle(locale),
        firstChat ? {viewColumn: vscode.ViewColumn.Active, preserveFocus: true} : vscode.ViewColumn.Active,
        { enableScripts: true, localResourceRoots: [guideImages] });
      activeGettingStartedPanel = guide;
      let disposed = false, renderVersion = 0;
      let helpLanguage: InterfaceLocale | undefined;
      const render = async () => {
        const version = ++renderVersion;
        const hosts = await selectedProjectAgents().catch(() => []);
        if (disposed || version !== renderVersion) return;
        const language = helpLanguage ?? getInterfaceLocale();
        guide.title = helpPanelTitle(language);
        guide.webview.html = gettingStartedHtml(language, hosts,
          { base: guide.webview.asWebviewUri(guideImages).toString(), csp: guide.webview.cspSource });
      };
      const languageChanges = onInterfaceLocaleChanged(() => {
        helpLanguage = undefined;
        void render();
      });
      const selectionWatcher = vscode.workspace.createFileSystemWatcher("**/.editorlm/state/capabilities.json");
      const selectionListeners = [selectionWatcher.onDidChange(() => void render()), selectionWatcher.onDidCreate(() => void render()), selectionWatcher.onDidDelete(() => void render())];
      guide.webview.onDidReceiveMessage(async message => {
        if (message?.command === "close") guide.dispose();
        else if (message?.command === "help-language") {
          if (!isLocale(message.locale) || message.locale === (helpLanguage ?? getInterfaceLocale())) return;
          helpLanguage = message.locale;
          await render();
        }
        else if (message?.command === "report-issue" && process.env.EDITORLM_DESKTOP_SESSION_FILE) {
          const language = helpLanguage ?? getInterfaceLocale();
          const url = (supportOrigin() ?? "https://editorlm.com") + "/support/report?lang=" + language;
          if (!await vscode.env.openExternal(vscode.Uri.parse(url)).then(ok => ok, () => false)) {
            void vscode.window.showWarningMessage(helpReportFallback(language, url));
          }
        }
        else if (message?.command === "openExplorer") await vscode.commands.executeCommand("workbench.view.explorer");
        else if (message?.command === "open-setup") await provider.startSetup();
        else if (message?.command === "credit-prices") await vscode.commands.executeCommand("editorlm.creditPrices", helpLanguage ?? getInterfaceLocale());
        else if (message?.command === "focus-agent") await vscode.commands.executeCommand("editorlm.focusAgent", message?.host);
        else await handleEditorGuideCommand(message?.command);
      });
      guide.onDidDispose(() => { disposed = true; languageChanges.dispose(); selectionWatcher.dispose(); selectionListeners.forEach(listener => listener.dispose()); if (activeGettingStartedPanel === guide) activeGettingStartedPanel = undefined; });
      context.subscriptions.push(guide);
      await render();
    }),
    vscode.commands.registerCommand("editorlm.signOut", createSignOutAction({
      signOut: () => {
        provider.beginDesktopSignOut();
        return accountService.signOut();
      },
      resetViews: async () => {
        closeCapabilitySetup();
        if (!cloudDocumentsRoot(process.platform, true, homedir())) display.restore();
        provider.accountSignedOut();
        await context.globalState.update("editorlm.pendingCapabilitySetup", undefined);
      },
      openSignIn: async () => {
        if (cloudDocumentsRoot(process.platform, true, homedir())) {
          activeGettingStartedPanel?.dispose();
          if (!await vscode.env.openExternal(vscode.Uri.parse("https://cloud.editorlm.com/editorlm/sign-out?locale=" + websiteLocale(getInterfaceLocale()))))
            throw Error("browser_not_opened");
        } else await openWelcome(accountService, provider);
      },
      progress: async action => vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: desktopText(getInterfaceLocale(), "signingOut"),
        cancellable: false,
      }, action),
      inform: message => { if (!cloudDocumentsRoot(process.platform, true, homedir())) void vscode.window.showInformationMessage(message); },
      warn: message => { void vscode.window.showWarningMessage(message); },
    })),
    vscode.commands.registerCommand("editorlm.testEmbeddingGateway", () => testEmbeddingGateway(accountService)),
    ...agentHostIds.flatMap(host => (["enable", "disable"] as const).map(action =>
      vscode.commands.registerCommand(`editorlm.${action}${agentHosts[host].commandSuffix}Tools`, async () => {
        try {
          const root = requireWorkspaceRoot();
          const registry = (await bridgePromise).registryPath;
          if (action === "enable" && host === codexAgentHost) {
            const result = await offerTagToolApproval(context, registry, async () => {
              const he = getInterfaceLocale() === "he";
              const accept = he ? "אישור קבוע" : "Always allow";
              const message = he
                ? "לאפשר לקודקס להציג תגיות ולחפש קטעים מתויגים בלי לבקש אישור בכל פעם? ההגדרה תחול בפרויקטים המשתמשים בפרופיל הזה. ביטול ישאיר את בקשות האישור הרגילות."
                : "Allow Codex to list tags and find tagged excerpts without asking each time? This applies across projects in this profile. Cancel keeps the usual approval checks.";
              return await vscode.window.showInformationMessage(message, { modal: true }, accept) === accept;
            });
            if (result === "updated" && vscode.extensions.getExtension(codexExtensionId)?.isActive)
              await reloadCodexForChangedMcpRegistration();
            if (result !== "unavailable") return;
          }
          const service = await capabilityService(context, accountService, root.fsPath, registry);
          const operation = await service.dispatch({ action, ids: [agentHosts[host].providerId], idempotency_key: randomUUID() }) as { operationId: string };
          await context.workspaceState.update("editorlm.capabilityOperation", operation.operationId);
          await openCapabilitySetup(context, accountService, (await bridgePromise).registryPath, openEditorLmProjectFolder);
        } catch (error) { void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale())); }
      }),
    )),
    vscode.commands.registerCommand("editorlm.openPdfEvidenceLink", async (link: string) => {
      const uri = new URL(link);
      if (uri.pathname === "/open-slide") {
        // Native Markdown and PDF annotations route slides through this command.
        // Rich Markdown and Office call the slide command directly and own their feedback.
        try {
          return await vscode.commands.executeCommand("editorlm.openSlideEvidenceLink", link);
        } catch (error) {
          const detail = error instanceof Error && typeof error.message === "string" ? error.message : "";
          const count = /^No slide ([1-9]\d{0,15})\. This presentation has ([1-9]\d{0,15}) slides\.$/.exec(detail)
            ?? /^שקף ([1-9]\d{0,15}) לא קיים\. במצגת יש ([1-9]\d{0,15}) שקפים\.$/.exec(detail);
          const he = getInterfaceLocale() === "he";
          // Never expose a path, raw link or diagnostics from another command.
          const message = count
            ? he ? `שקף ${count[1]} לא קיים. במצגת יש ${count[2]} שקפים.` : `No slide ${count[1]}. This presentation has ${count[2]} slides.`
            : he ? "לא ניתן לפתוח את השקף. יש לבדוק את ההפניה." : "Could not open the slide. Check the reference.";
          void vscode.window.showErrorMessage(message);
          throw error;
        }
      }
      if (uri.pathname === "/open-media") return vscode.commands.executeCommand("editorlm.openMediaRangeLink", link);
      if (uri.username || uri.password || uri.hash || !["editorlm:", "vscode:", "vscode-insiders:"].includes(uri.protocol) || uri.host !== "editorlm.editorlm" || uri.pathname !== "/open-pdf") {
        throw new Error("Invalid PDF evidence link.");
      }
      if (uri.protocol === "editorlm:") return localEvidence.dispatch(uri.search);
      // Preserve percent escapes until the evidence parser decodes the query once.
      await handlePdfPageUri({ query: uri.search.slice(1) }, pdfViewerProvider);
    }),
    vscode.commands.registerCommand("editorlm.openPdfAtPage", async (relativePath: string, page: number) => {
      const query = new URLSearchParams({ path: relativePath, page: String(page) }).toString();
      await openPdfAtPage(resolvePdfPageTarget(requireWorkspaceRoot().fsPath, query), pdfViewerProvider);
    }),
    vscode.commands.registerCommand("editorlm.openSlideEvidenceLink", async (link: string) => {
      const uri = new URL(link);
      if (uri.username || uri.password || uri.hash || !["editorlm:", "vscode:", "vscode-insiders:"].includes(uri.protocol) || uri.host !== "editorlm.editorlm" || uri.pathname !== "/open-slide") {
        throw new Error("Invalid presentation link.");
      }
      if (uri.protocol === "editorlm:") return localEvidence.dispatch(uri.search, "slide");
      await openSlide(uri.search);
    }),
    vscode.commands.registerCommand("editorlm.openSlideAt", async (file: vscode.Uri, fragment: string) => {
      const folder = vscode.workspace.getWorkspaceFolder(file);
      if (file.scheme !== "file" || !/\.pptx$/i.test(file.path) || !folder) throw new Error("Open the presentation's project first.");
      const { slide, end } = parseSlideFragment(fragment);
      const relative = path.relative(folder.uri.fsPath, file.fsPath).split(path.sep).join("/");
      const target = await safeProjectFile(folder.uri.fsPath, relative);
      await vscode.commands.executeCommand("ooxmlViewer.openSlide", vscode.Uri.file(target), slide, end);
    }),
    vscode.commands.registerCommand("editorlm.openMediaRangeLink", async (link: string) => {
      const uri = new URL(link);
      if (uri.username || uri.password || uri.hash || !["editorlm:", "vscode:", "vscode-insiders:"].includes(uri.protocol) || uri.host !== "editorlm.editorlm" || uri.pathname !== "/open-media") {
        throw new Error("Invalid recording link.");
      }
      if (uri.protocol === "editorlm:") return localEvidence.dispatch(uri.search, "media");
      await mediaRangePlayer.openLink(uri.search.slice(1));
    }),
    vscode.commands.registerCommand("editorlm.openTranscriptText", openTranscriptText),
    vscode.commands.registerCommand("editorlm.openTranscriptTextHe", openTranscriptText),
    vscode.commands.registerCommand("editorlm.playRecordingRange", async (sourceId: string, mediaSha256: string, startMs: number, endMs: number) => {
      if (typeof sourceId !== "string" || typeof mediaSha256 !== "string" || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs <= startMs) return;
      await mediaRangePlayer.playRange({ sourceId, mediaSha256, startMs, endMs })
        .catch(error => void vscode.window.showErrorMessage(recordingOpenError(getInterfaceLocale(), error)));
    }),
    vscode.commands.registerCommand("editorlm.saveTranscriptClipHe", () => vscode.commands.executeCommand("editorlm.saveTranscriptClip")),
    vscode.commands.registerCommand("editorlm.saveTranscriptClip", async () => {
      await mediaRangePlayer.clipFromEditor(vscode.window.activeTextEditor)
        .catch(error => void vscode.window.showErrorMessage(recordingOpenError(getInterfaceLocale(), error)));
    }),
    vscode.languages.registerDocumentLinkProvider({ scheme: "file", pattern: "**/work/transcripts/**/*.md" },
      transcriptRangeLinks(() => getWorkspaceRoot()?.fsPath)),
    watchTranscriptEdits(() => getWorkspaceRoot()?.fsPath, (root, relative) => new ManagedToolService(root, openManagedSourcePage).applyTranscriptEdits(relative)),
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
      await assertProjectMigrationReady(root.fsPath);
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
      await assertProjectMigrationReady(root.fsPath);
      await restoreEditorLmWorkflowDefaults(root.fsPath);
      await refreshProjectMap(root.fsPath);
      await processExistingBasicTextSources(root.fsPath, sourceReconciliation.registrationOptions);
      provider.refresh();
      void vscode.window.showInformationMessage("EditorLM project structure updated. Ask the agent to update any old paths inside user documents.");
    }),
  );

  // A saved setup (chosen before the project folder opened) resumes only when
  // its preconditions hold. A new folder's Trust prompt or a pending account
  // refresh must not strand it: retry when those change, never install silently.
  let setupTrustNoticeShown = false;
  let returningCloudProject = false;
  const resumePendingSetup = async (): Promise<SetupResumeResult> => {
    if (!getWorkspaceRoot() || !await projectMigrationReady(getWorkspaceRoot()!.fsPath)) return "none";
    if (returningCloudProject) {
      // Optional assistant setup and its last operation remain available in Settings.
      // Only a newly generated starter with a personal approval has startup work.
      const project = getWorkspaceRoot()!.fsPath;
      if (project !== "/srv/editorlm/user/Documents/project1" || context.workspaceState.get("editorlm.capabilityOperation")) return "none";
      if (await accountService.state() !== "active") return "blocked";
      if (!await accountService.approvedStarterOwner()) return "none";
      if (!vscode.workspace.isTrusted || !await hasUsageConsent()) return "blocked";
      await startApprovedCloudStarter(context, accountService, project, (await bridgePromise).registryPath);
      return "none";
    }
    const accountState = await accountService.state().catch(error => {
      if (provider.desktopStartup) return "unavailable" as const;
      throw error;
    });
    if ((accountState === "unavailable" || accountState === "signed-out") && provider.desktopStartup) return "retry";
    if (accountState !== "active" || !await hasUsageConsent()) return "blocked";
    if (!vscode.workspace.isTrusted) {
      if (!setupTrustNoticeShown && await hasPendingCapabilitySetup(context, accountService)) {
        setupTrustNoticeShown = true;
        const locale = getInterfaceLocale();
        const action = homeText(locale, "openTrust");
        void vscode.window.showInformationMessage(homeText(locale, "confirmFolderHint"), action)
          .then(choice => { if (choice === action && !vscode.workspace.isTrusted) void vscode.commands.executeCommand("workbench.trust.manage"); });
      }
      return "blocked";
    }
    const registry = (await bridgePromise).registryPath;
    const automatic = await autoInitializeDesktopProject(context, accountService, getWorkspaceRoot()!.fsPath, registry,
      () => showInitializationWait(true))
      .catch(error => {
        void noteDesktopIssue("project_setup_failed");
        console.error("EditorLM automatic project setup:", error);
        return "needs_settings" as const;
      });
    if (automatic === "retry") return "retry";
    if (automatic === "completed") {
      pendingInitializationPanel?.dispose();
      provider.refresh();
      return "opened";
    }
    if (automatic === "needs_settings") {
      const waitingPanel = pendingInitializationPanel;
      await openCapabilitySetup(context, accountService, registry, openEditorLmProjectFolder, waitingPanel);
      if (pendingInitializationPanel === waitingPanel) pendingInitializationPanel = undefined;
      return "opened";
    }
    if (!await hasPendingCapabilitySetup(context, accountService) && !await hasIncompleteCapabilitySetup(context, accountService, registry)) return "none";
    const waitingPanel = pendingInitializationPanel;
    await openCapabilitySetup(context, accountService, registry, openEditorLmProjectFolder, waitingPanel);
    if (pendingInitializationPanel === waitingPanel) pendingInitializationPanel = undefined;
    return "opened";
  };
  const setupResume = createSetupResume({
    attempt: resumePendingSetup,
    subscribe: signal => [vscode.workspace.onDidGrantWorkspaceTrust(signal), accountService.onDidChangeAccount(signal)],
    onRetryExhausted: () => {
      void noteDesktopIssue("project_setup_failed");
      pendingInitializationPanel?.dispose();
      void openWelcome(accountService, provider).catch(() => {});
    },
    onError: error => {
      void noteDesktopIssue("project_setup_failed");
      pendingInitializationPanel?.dispose();
      void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale()));
      void openWelcome(accountService, provider).catch(() => {});
    },
  });
  context.subscriptions.push(new vscode.Disposable(() => setupResume.dispose()));
  const initialAgents = returningStart ?? (process.env.EDITORLM_DESKTOP_SESSION_FILE ? provider.prepareAgents() : undefined);
  void initialAgents?.catch(() => {
    provider.desktopStartup?.cancelPendingReview();
    void desktopSession("workspace-failed").catch(() => {});
  });
  const welcomeTimer = setTimeout(() => {
    void (async () => {
      // Installer Trust owns the foreground until native approval; startup setup must wait.
      await installerActivationPromise;
      const openingRoot = getWorkspaceRoot();
      if (process.env.EDITORLM_DESKTOP_SESSION_FILE && openingRoot && vscode.workspace.isTrusted
        && !(await getInitializationSnapshot(openingRoot)).initialized) {
        showInitializationWait();
      }
      const root = getWorkspaceRoot();
      if (provider.desktopStartup && await provider.desktopStartup.ownsCurrent()) {
        // Cancelling the native prompt leaves the starter in "preparing" until
        // trust is actually granted. Offer the existing trust action meanwhile.
        if (!vscode.workspace.isTrusted) await openWelcome(accountService, provider);
        else if (provider.desktopStartup.stage === "ready") await finishStarterView();
        else if (provider.desktopStartup.stage !== "preparing") await openWelcome(accountService, provider);
        return;
      }
      returningCloudProject = Boolean(!provider.desktopStartup && root && serviceDeployment().name === "credits-new-azure"
        && await pathExists(path.join(root.fsPath, ".editorlm", "PROJECT_MAP.md")));
      if (returningCloudProject) {
        await consumeExistingProjectHandoff(context, accountService);
        if (!await showProjectUpgradeIfNeeded(provider) && root?.fsPath === "/srv/editorlm/user/Documents/project1"
          && !context.workspaceState.get("editorlm.capabilityOperation")) await setupResume.start();
        return;
      }
      const existingProjectHandoff = await consumeExistingProjectHandoff(context, accountService);
      if (await showProjectUpgradeIfNeeded(provider)) return;
      if (existingProjectHandoff && (!provider.desktopStartup || (await getInitializationSnapshot(root)).initialized)) {
        await vscode.commands.executeCommand("workbench.view.extension.editorlm-activitybar");
        await vscode.commands.executeCommand("editorlm.home.focus");
        provider.refresh();
        void vscode.window.showInformationMessage(desktopText(getInterfaceLocale(), "existingProject"));
        return;
      }
      const setupResult = await setupResume.start();
      if (setupResult === "opened" || setupResult === "retry") return;
      await openWelcomeIfNeeded(accountService, provider, "startup");
    })().catch(error => {
      pendingInitializationPanel?.dispose();
      void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale()));
    });
  }, welcomeStartupDelayMs);
  context.subscriptions.push(new vscode.Disposable(() => clearTimeout(welcomeTimer)));
  context.subscriptions.push(new vscode.Disposable(() => {
    disposeSourceReconciliation(sourceReconciliation);
    disposeSourceProcessingQueues();
  }));

  if (process.env.EDITORLM_DESKTOP_SESSION_FILE) {
    context.subscriptions.push(vscode.commands.registerCommand("editorlm.desktopDiagnostics", () => desktopSession("diagnostics")));
    context.subscriptions.push(vscode.commands.registerCommand("editorlm.desktopUpdate", () => provider.checkDesktopUpdates()));
    provider.desktopActivation = desktopSession("ready");
    try { await provider.desktopActivation; }
    finally { provider.desktopActivation = undefined; }
  }
}

// Only background work waits here. A stalled provider cannot starve source
// processing, and this timeout never changes the visible readiness state.
async function waitForReturningChat(agent: Promise<string | undefined>, opening: Promise<void>, limit = 12_000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([agent.then(id => id ? opening : undefined),
      new Promise<void>(resolve => { timer = setTimeout(resolve, limit).unref(); })]);
  } catch { /* The startup owner reports a failed launch. */ }
  finally { clearTimeout(timer); }
}

// Only newer hosts delegate the offer to the workbench. The panel remains
// usable if the notification is dismissed or another app has focus.
async function offerDesktopUpdate(): Promise<void> {
  const status = await desktopUpdateStatus("update-offer");
  if (!status?.availableVersion || status.busy || status.componentReady) return;
  const { title, action, later } = updateOffer(getInterfaceLocale(),
    { ...status, availableVersion: status.availableVersion }, process.platform);
  if (await vscode.window.showInformationMessage(title, action, later) === action) await requestDesktopDownload(status.installerReady);
}

// The startup prompt and Home can overlap. Share only the current handoff,
// so an explicit retry can proceed while the previous notice is still visible.
let downloadRequest: Promise<void> | undefined;
let downloadNoticeOpen = false;
function requestDesktopDownload(installerReady = false): Promise<void> {
  return downloadRequest ??= desktopSession("download-update").then(state => {
    if ((state !== "preparing" && state !== "busy") || downloadNoticeOpen) return;
    downloadNoticeOpen = true;
    const clear = () => { downloadNoticeOpen = false; };
    const locale = getInterfaceLocale();
    const message = state === "busy" ? desktopText(locale, "updateBusy")
      : desktopText(locale, installerReady ? "installerOpenDeferred" : "downloadDeferred",
        {action: desktopText(locale, installerReady ? "openInstaller" : "download")});
    void vscode.window.showInformationMessage(message).then(clear, clear);
  }, () => {
    void vscode.window.showWarningMessage(desktopText(getInterfaceLocale(), "openUpdateFailed"));
  }).finally(() => { downloadRequest = undefined; });
}

async function checkForDesktopUpdates() {
  const result = await vscode.window.withProgress({location:vscode.ProgressLocation.Window,
    title: desktopText(getInterfaceLocale(), "checking")}, () => desktopCheckForUpdates().catch(() => undefined));
  const locale = getInterfaceLocale();
  const version = result?.availableVersion ?? "";
  if (result?.componentReady) {
    if (result.componentRestart) {
      const show = desktopText(locale, "showOptions");
      if (await vscode.window.showInformationMessage(desktopText(locale, "restartReady", {version}), show) === show) {
        try { await desktopSession("show-update"); }
        catch { void vscode.window.showWarningMessage(desktopText(getInterfaceLocale(), "openUpdateFailed")); }
      }
    } else {
      void vscode.window.showInformationMessage(desktopText(locale, "closeAll", {version}));
    }
  } else if (result?.state === "available") {
    void vscode.window.showInformationMessage(desktopText(locale, "versionAvailable", {
      version, action: desktopText(locale, result.installerReady ? "openInstaller" : "download") }));
  } else if (result?.state === "current") {
    void vscode.window.showInformationMessage(desktopText(locale, "current"));
  } else if (result?.state === "preparing" || result?.state === "busy") {
    void vscode.window.showInformationMessage(desktopText(locale, "updateBusy"));
  } else {
    void vscode.window.showWarningMessage(desktopText(locale, "checkFailed"));
  }
  return result;
}

async function handlePendingInstallerActivation(
  accountService: EditorLmAccountService,
  provider: EditorLmPanelProvider,
  mcpRegistrationPromise: Promise<void>,
  context: vscode.ExtensionContext,
): Promise<void> {
  try {
    const profileId = vscode.workspace.getConfiguration().inspect<string>(installationProfileSetting)?.globalValue;
    const sharedSettings = vscode.workspace.getConfiguration("workbench.settings").get<string[]>("applyToAllProfiles", []);
    const ownedProfile = await isEditorLmOwnedProfile(context.globalStorageUri.fsPath,
      Array.isArray(sharedSettings) ? sharedSettings.filter(key => key === installationProfileSetting) : [installationProfileSetting], profileId);
    const installerActivation = await readPendingInstallerActivationRequest(undefined, undefined, {
      version: context.extension.packageJSON.version,
      profileStoragePath: context.globalStorageUri.fsPath,
      profileId: ownedProfile ? profileId! : "",
      hasWorkspace: Boolean(vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile),
    });
    if (!installerActivation) return;
    await writeInstallerActivationState(installerActivation, vscode.workspace.isTrusted ? "activating" : "waiting_for_trust");
    await waitForInstallerTrust();
    await writeInstallerActivationState(installerActivation, "activating");
    await vscode.commands.executeCommand("workbench.view.extension.editorlm-activitybar");
    await vscode.commands.executeCommand("editorlm.home.focus");
    await mcpRegistrationPromise;
    const accountState = await accountService.state();
    if (accountState !== "active") {
      await openWelcome(accountService, provider);
    } else {
      await openWelcomeIfNeeded(accountService, provider);
    }
    await closeInstallerTabs();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await closeInstallerTabs();
    await writeInstallerActivationReceipt(installerActivation);
    await removePendingInstallerActivationRequest();
  } catch (error) {
    void vscode.window.showErrorMessage(
      `EditorLM could not finish installer activation: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function reloadCodexForChangedMcpRegistration(): Promise<void> {
  const locale = getInterfaceLocale();
  const product = process.env.EDITORLM_DESKTOP_SESSION_FILE ? "EditorLM" : "VS Code";
  const reload = desktopText(locale, "reload");
  const message = desktopText(locale, "codexConnection", {product});
  if (await vscode.window.showInformationMessage(message, reload) === reload)
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
}

async function handlePdfPageUri(uri: Pick<vscode.Uri, "query">, pdfViewerProvider: EditorLmPdfViewerProvider): Promise<void> {
  try {
    const root = requireWorkspaceRoot().fsPath;
    const result = await resolvePdfEvidenceLink(root, uri.query);
    if (result.status === "current") {
      await openPdfAtPage(result.target, pdfViewerProvider);
    } else {
      const { message, action } = pdfLinkPrompt(result.status);
      if (await vscode.window.showWarningMessage(message, action) !== action) return;
      const refreshed = await resolvePdfEvidenceLink(root, uri.query);
      if (refreshed.status !== result.status) return;
      // Keep the cited page as a navigation hint after the user accepts the warning.
      const current = refreshed.status === "version_changed" ? refreshed.currentTarget : refreshed.target;
      await openPdfAtPage(current, pdfViewerProvider);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(pdfLinkFailure(error));
  }
}

async function openPdfAtPage(
  target: { absolutePath: string; relativePath: string; projectRoot: string; page: number },
  pdfViewerProvider: EditorLmPdfViewerProvider,
): Promise<void> {
  if (Object.hasOwn((await readSourceRegistry(target.projectRoot)).unresolvedIdentities, target.relativePath)) {
    throw new Error("Resolve the source identity before opening it as evidence.");
  }
  const resource = vscode.Uri.file(await existingProjectPath(target.projectRoot, target.relativePath));
  await vscode.workspace.fs.stat(resource);

  if (await pdfViewerProvider.navigateOpenPanel(resource, target.page)) return;

  const requestId = pdfViewerProvider.prepareOpenAtPage(resource, target.page);
  // Keep the Markdown document open and create one PDF tab only when none is open.
  const viewResource = resource.with({ query: new URLSearchParams({
    editorlmPdfView: randomUUID(), request: String(requestId), page: String(target.page),
  }).toString() });
  try {
    await vscode.commands.executeCommand(
      "vscode.openWith",
      viewResource,
      editorLmPdfViewType,
      { preview: false, viewColumn: vscode.ViewColumn.Active },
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
  const target = protectedAccountConfiguration();
  const gatewayUrl = target?.url ?? configuration.get<string>("supabaseUrl", "").replace(/\/$/, "");
  const publishableKey = target?.publishableKey ?? configuration.get<string>("supabasePublishableKey", "");
  if (!gatewayUrl || !publishableKey) {
    void vscode.window.showErrorMessage("Configure the EditorLM account service before testing the embedding gateway.");
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    "Send one short test sentence to EditorLM's embedding gateway? This consumes part of your embedding allowance. No project file content will be sent.",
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
      `EditorLM embedding gateway works: ${dimensions} dimensions, ${result.usage.totalTokens ?? "unknown"} input tokens.`,
    );
  } catch (error) {
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : "EditorLM embedding gateway test failed.");
  }
}

async function closeInstallerTabs(): Promise<void> {
  const installerWelcomePath = path.join(editorLmApplicationDataRoot(), "EditorLM", "WELCOME.md");
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => {
      if (tab.isDirty) return false;
      if (isMicrosoftWelcomeTab(tab)) return true;
      return tab.input instanceof vscode.TabInputText
        && path.resolve(tab.input.uri.fsPath).localeCompare(path.resolve(installerWelcomePath), undefined, { sensitivity: "accent" }) === 0;
    });
  if (tabs.length > 0) await vscode.window.tabGroups.close(tabs, true);
  // This runs only for a validated installer request in an empty workspace.
  // Walkthroughs can leave an already-empty group beside the setup panel.
  for (const group of [...vscode.window.tabGroups.all]) {
    if (group.tabs.length === 0 && vscode.window.tabGroups.all.length > 1) {
      await vscode.window.tabGroups.close(group, true);
    }
  }
  // Account sign-in is not project setup completion. Never dispose an EditorLM
  // setup panel here: it may have opened while the delayed cleanup was waiting.
}

async function showProjectUpgradeIfNeeded(provider: EditorLmPanelProvider): Promise<boolean> {
  const root = getWorkspaceRoot();
  if (!root) return false;
  const migration = await inspectProjectMigration(root.fsPath);
  if (["current", "uninitialized"].includes(migration.state)) return false;
  await vscode.commands.executeCommand("workbench.view.extension.editorlm-activitybar");
  await vscode.commands.executeCommand("editorlm.home.focus");
  provider.refresh();
  if (migration.state === "upgrade_available") {
    const he = getInterfaceLocale() === "he";
    const action = he ? "שדרוג הפרויקט" : "Upgrade Project";
    void vscode.window.showInformationMessage(he
      ? "הפרויקט נוצר בגרסה קודמת של EditorLM. יש לשדרג אותו כדי להמשיך."
      : "This project was created with an earlier version of EditorLM. Upgrade it to continue.", action)
      .then(choice => { if (choice === action) void vscode.commands.executeCommand("editorlm.upgradeProject"); });
  }
  return true;
}

async function openWelcomeIfNeeded(accountService: EditorLmAccountService, provider: EditorLmPanelProvider,
  source?: "startup"): Promise<void> {
  const root = getWorkspaceRoot();
  // A valid offline lease may admit the editor before the broker can renew
  // its first access token. Keep this display decision bound to that launch.
  const firstStartup = source === "startup" && !root && accountService.displaySessionRevision === 0
    ? provider.desktopStartup : undefined;
  const firstSession = firstStartup && desktopSessionFile();
  const firstTab = firstSession && hasVisibleDesktopDocument() ? vscode.window.tabGroups.activeTabGroup.activeTab : undefined;
  const firstWelcome = firstSession && welcomeRenderRevision;
  const [{ initialized }, accountState, usageConsentAccepted] = await Promise.all([
    getInitializationSnapshot(root), accountService.state(), hasUsageConsent(),
  ]);
  if (shouldShowWelcome({ workspaceOpen: Boolean(root), initialized, accountState, usageConsentAccepted })) {
    // Keep optional setup out of restored documents. Mandatory usage terms
    // must be visible, either in Home or in the original setup tab.
    // A valid desktop session can outlive an interruption to the separate
    // billing check. Show the problem in Home, never as an approval.
    const initialRetry = accountState === "signed-out" && Boolean(firstSession) &&
      accountService.displaySessionRevision === 0;
    const unavailable = (accountState === "unavailable" && Boolean(desktopSessionFile())) || initialRetry;
    const restored = source === "startup" && !root && (accountState === "active" || unavailable) && provider.desktopStartup
      ? () => (provider.desktopStartup?.stage === "ready" || provider.desktopStartup?.stage === "preparing")
        && hasVisibleDesktopDocument()
      : undefined;
    const review = (!usageConsentAccepted || unavailable) && !initialized ? restored : undefined;
    const startup = provider.desktopStartup, presentation = startup?.pendingPresentation;
    const eligible = review?.() && !provider.desktopInstallation?.some(row => row.phase === "failed");
    // Restoration can finish during the lookup. A closed document leaves
    // normal empty-window setup intact. Never replace a newer user action.
    if (eligible && initialRetry && (provider.desktopSignOutRequested || startup !== firstStartup ||
        desktopSessionFile() !== firstSession || firstWelcome !== welcomeRenderRevision || activeWelcomePanel ||
        pendingInitializationPanel || (firstTab && vscode.window.tabGroups.activeTabGroup.activeTab !== firstTab))) return;
    if ((presentation || provider.desktopActivation) && eligible && review) {
      // Home can share the assistant's sidebar. Resolving it during activation
      // also waits on this extension. Let both startup signals leave first.
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      const session = desktopSessionFile(), revision = welcomeRenderRevision;
      const current = () => provider.desktopStartup === startup && startup?.stage === "ready"
        && (!initialRetry || (!provider.desktopSignOutRequested && accountService.displaySessionRevision <= 1))
        && desktopSessionFile() === session && !activeWelcomePanel && !pendingInitializationPanel
        && welcomeRenderRevision === revision && (!tab || vscode.window.tabGroups.activeTabGroup.activeTab === tab)
        && review();
      const [presented] = await Promise.all([presentation, provider.desktopActivation]);
      if (presented === false || !current()) return;
      // A session refresh, sign-out or another review can occur during the wait.
      const [account, accepted] = await Promise.all([accountService.state(), hasUsageConsent()]);
      if (!current()) return;
      const retry = (account === "unavailable" && Boolean(session)) ||
        (initialRetry && account === "signed-out" && accountService.displaySessionRevision === 0);
      if (!retry && account !== "active") {
        // A first verified restriction still needs the regular setup screen.
        if (initialRetry) await openWelcome(accountService, provider);
        return;
      }
      if (!retry && accepted) return;
      return openWelcome(accountService, provider, undefined, review, retry);
    }
    await openWelcome(accountService, provider, usageConsentAccepted && !unavailable ? restored : undefined, review, unavailable);
  } else pendingInitializationPanel?.dispose();
}

function showInitializationWait(reuseWelcome = false): void {
  if (pendingInitializationPanel || (activeWelcomePanel && !reuseWelcome) || revealCapabilitySetup()) return;
  const locale = getInterfaceLocale();
  const title = homeText(locale, "preparingTitle");
  const panel = activeWelcomePanel ?? vscode.window.createWebviewPanel("editorlm.initializing",
    title, vscode.ViewColumn.Active, { enableScripts: false });
  if (panel === activeWelcomePanel) {
    // Retire the trust tab's actions and any outstanding welcome renders.
    // A new empty folder is already being set up, so a second Continue
    // setup would interrupt the operation the user is waiting for.
    activeWelcomePanel = undefined;
    welcomeRenderRevision++;
    panel.title = title;
  }
  pendingInitializationPanel = panel;
  panel.webview.html = initializationWaitHtml(locale);
  panel.onDidDispose(() => {
    if (pendingInitializationPanel === panel) pendingInitializationPanel = undefined;
  });
}

async function focusEntryNavigation(keepDocument?: () => boolean): Promise<void> {
  if (!getWorkspaceRoot() && cloudDocumentsRoot(process.platform, true, homedir())) {
    await vscode.commands.executeCommand("editorlm.manageProjectFolders");
    return;
  }
  await vscode.commands.executeCommand("workbench.view.extension.editorlm-activitybar");
  if (!keepDocument?.()) await vscode.commands.executeCommand("editorlm.home.focus");
}

async function openWelcome(accountService: EditorLmAccountService, provider: EditorLmPanelProvider,
  keepDocument?: () => boolean, reviewDocument?: () => boolean, unavailable = false): Promise<void> {
  if (keepDocument?.()) return;
  const inHome = reviewDocument && !pendingInitializationPanel && !activeWelcomePanel && typeof provider.showStartupUsageReview === "function"
    ? () => reviewDocument() && !provider.desktopInstallation?.some(row => row.phase === "failed") : undefined;
  if (!inHome) provider.endUsageReview?.(true);
  pendingInitializationPanel?.dispose();
  if (!inHome?.()) await focusEntryNavigation(keepDocument);
  // Editor groups can be restored while the side bar is opening.
  if (keepDocument?.()) return;
  if (revealCapabilitySetup()) return;
  if (!activeWelcomePanel && inHome?.()) {
    const result = await provider.showStartupUsageReview(inHome, unavailable);
    if (result === "presented" || result === "retired") return;
    if (result === "unconfirmed-warning") {
      if (inHome() && !pendingInitializationPanel && !activeWelcomePanel)
        void vscode.window.showWarningMessage(desktopText(provider.locale, "verifyConnection"));
      return;
    }
    // The view did not confirm presentation. Do not wait on its focus
    // command again or replace a setup surface opened in the meantime.
    if (pendingInitializationPanel || activeWelcomePanel || revealCapabilitySetup()) return;
  }
  if (activeWelcomePanel) {
    activeWelcomePanel.reveal(vscode.ViewColumn.Active);
    await refreshWelcomePanel(accountService, provider);
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    "editorlm.welcome",
    homeText(provider.locale, "setupTitle"),
    vscode.ViewColumn.Active,
    { enableScripts: true },
  );
  activeWelcomePanel = panel;
  panel.onDidDispose(() => {
    if (activeWelcomePanel === panel) activeWelcomePanel = undefined;
  });

  panel.webview.onDidReceiveMessage(async (message: UsageReviewMessage) => {
    if (activeWelcomePanel !== panel) return; // This tab may now belong to capability setup.
    if (message.command === "interface-language") {
      const doc = welcomeRenderStates.get(panel);
      if (panel.visible && doc && message.documentId === doc.documentId && doc.sessionRevision === accountService.displaySessionRevision)
        await provider.changeLanguage(message.language);
      return;
    }
    if (message.command === "desktop-installation-status" && provider.desktopInstallation) {
      void panel.webview.postMessage({type: "agent-installation", rows: provider.desktopInstallation});
      return;
    }
    if (message.command === "approve-desktop-starter") {
      const doc = welcomeRenderStates.get(panel), startup = provider.desktopStartup;
      if (!doc || doc.approvingStarter || doc.documentId !== message.documentId || doc.state.desktopStage !== "consent"
        || startup?.stage !== "consent" || !requiredDesktopAgentsReady(provider.desktopInstallation)) return;
      const current = () => activeWelcomePanel === panel && panel.visible && welcomeRenderStates.get(panel) === doc
        && doc.sessionRevision === accountService.displaySessionRevision && provider.desktopStartup === startup && startup.stage === "consent";
      doc.approvingStarter = true;
      try {
        if (!current() || !await startup.ownsCurrent()) return;
        const accepted = await hasUsageConsent();
        if (!current()) return;
        if (!accepted) await acceptUsageConsent();
        if (!current()) return;
        await acceptHostConsent([...desktopStarterHosts()]);
        if (current()) await startup.finish();
      } finally { doc.approvingStarter = false; }
      return;
    }
    if (message.command === "retry-desktop-agents" && provider.desktopInstallation) {
      if (provider.desktopStartup?.stage === "ready" && process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS)
        void provider.followBackgroundAgents(true);
      else void provider.prepareAgents();
      return;
    }
    if (await handleEditorGuideCommand(message.command)) return;
    switch (message.command) {
      case "accept-usage-consent":
        const review = welcomeRenderStates.get(panel)?.review;
        if (review) await provider.submitUsageReview(review, message, () =>
          activeWelcomePanel === panel && panel.visible && welcomeRenderStates.get(panel)?.review === review);
        break;
      case "explorer":
        await vscode.commands.executeCommand("workbench.view.extension.editorlm-activitybar");
        await vscode.commands.executeCommand("editorlm.home.focus");
        break;
      case "editorlm-sign-in":
        await provider.startSignIn();
        break;
      case "my-account":
        await vscode.commands.executeCommand("editorlm.myAccount");
        break;
      case "refresh-account":
        provider.refresh();
        break;
      case "manage-trust":
        if (provider.desktopStartup) await provider.requestDesktopTrust();
        else await vscode.commands.executeCommand("workbench.trust.manage");
        break;
      case "open-setup":
        await provider.startSetup();
        break;
      case "sign-out":
        await vscode.commands.executeCommand("editorlm.signOut");
        break;
    }
  });
  await refreshWelcomePanel(accountService, provider);
}

async function handleEditorGuideCommand(command: unknown): Promise<boolean> {
  if (command === "guide-open-folder") {
    await vscode.commands.executeCommand(cloudDocumentsRoot(process.platform, true, homedir()) ? "editorlm.openProjectFolder" : "workbench.action.files.openFolder");
    return true;
  }
  if (command === "guide-editor-settings") {
    await vscode.commands.executeCommand("workbench.action.openSettings");
    return true;
  }
  const host = guideAgentHost(command);
  if (!host) return false;
  await focusSelectedAgent(host);
  return true;
}

async function refreshWelcomePanel(accountService: EditorLmAccountService, provider: EditorLmPanelProvider): Promise<void> {
  if (!activeWelcomePanel) return;
  const panel = activeWelcomePanel;
  const revision = ++welcomeRenderRevision;
  const root = getWorkspaceRoot();
  const snapshot = await getInitializationSnapshot(root);
  const initialized = snapshot.initialized;
  const incompleteSetup = Boolean(root && !initialized && await readPartialSetup(root.fsPath).catch(() => undefined));
  const accountState = await accountService.state();
  const usageConsentAccepted = await hasUsageConsent();
  if (activeWelcomePanel !== panel || revision !== welcomeRenderRevision) return;
  if (root && initialized && accountState === "active" && usageConsentAccepted && !provider.desktopInstallation?.some(row => row.phase !== "ready")) {
    if (provider.desktopStartup) {
      if (provider.desktopStartup.stage === "ready") {
        activeWelcomePanel = undefined;
        welcomeRenderRevision++;
        panel.dispose();
        return;
      }
    } else {
    // Signing in again does not make an existing project a new installation.
    // Detach before opening the guide so concurrent refreshes cannot reopen it.
    activeWelcomePanel = undefined;
    welcomeRenderRevision++;
    panel.dispose();
    await vscode.commands.executeCommand("editorlm.gettingStarted");
    return;
    }
  }
  if (!initialized && accountState === "active" && usageConsentAccepted && vscode.workspace.isTrusted
    && cloudDocumentsRoot(process.platform, true, homedir())) {
    activeWelcomePanel = undefined;
    try { await vscode.commands.executeCommand("editorlm.manageCapabilities", panel); return; }
    catch { activeWelcomePanel = panel; } // Preserve a usable error/retry surface.
  }
  const state: Parameters<typeof getWelcomeHtml>[0] = {
    desktopInstallation: provider.desktopInstallation,
    desktopStage: provider.desktopStartup && await provider.desktopStartup.ownsCurrent() ? provider.desktopStartup.stage : undefined,
    workspaceOpen: Boolean(root),
    savedSetup: await provider.hasSavedSetup(),
    workspaceTrusted: vscode.workspace.isTrusted,
    initialized,
    accountState,
    incompleteSetup,
    usageConsentAccepted,
    signInForm: provider.signInFormState,
    interfaceLocale: provider.locale,
  };
  if (activeWelcomePanel !== panel || revision !== welcomeRenderRevision) return;
  renderWelcomeState(panel, provider, state, accountService.displaySessionRevision);
}

function renderWelcomeState(panel: vscode.WebviewPanel, provider: EditorLmPanelProvider,
  state: Parameters<typeof getWelcomeHtml>[0], sessionRevision: number): void {
  // Preserve button focus during background refreshes. Submission, feedback
  // and reset advance the controller's render revision.
  const signature = JSON.stringify({ ...state, signInForm: undefined, sessionRevision,
    signInFormRevision: provider.signInFormRevision });
  const previous = welcomeRenderStates.get(panel);
  if (previous?.signature === signature) return;
  const documentId = (previous?.documentId ?? 0) + 1;
  const review = state.usageConsentAccepted ? undefined : {documentId, accountState: state.accountState, sessionRevision};
  welcomeRenderStates.set(panel, {signature, state, documentId, sessionRevision, review});
  panel.title = homeText(provider.locale, "setupTitle");
  panel.webview.html = getWelcomeHtml(state, documentId);
}

class EditorLmPanelProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  desktopSignOutRequested = false;
  private homeReview?: {
    current(): boolean;
    finish(handled: boolean): void;
    document?: UsageReviewDocument;
    unavailable: boolean;
    sessionRevision: number;
    noticeId?: number;
    visible: boolean;
  };
  private submittingUsage = false;
  private readonly signInForm: SignInFormController;
  private renderRevision = 0;
  private panelLoadTimer: ReturnType<typeof setTimeout> | undefined;
  private lastRenderState: string | undefined;
  private lastPanelLayout: string | undefined;
  private panelDocument = 0;
  private pendingPanelData: ReturnType<typeof getPanelData> | undefined;
  private panelState?: { state: Parameters<typeof getEditorLmPanelHtml>[0]; sessionRevision: number };
  private checkingDesktopUpdate = false;
  private confirmedDesktopVersion?: string;
  private desktopUpdateState: Awaited<ReturnType<typeof desktopUpdateStatus>>;
  private accountPage: vscode.WebviewPanel | undefined;
  desktopStartup?: DesktopStartup;
  desktopActivation?: Promise<unknown>;
  private trustPrompt?: Promise<unknown>;
  requestDesktopTrust(): Promise<unknown> {
    if (vscode.workspace.isTrusted) return Promise.resolve();
    const workspace = vscode.workspace as typeof vscode.workspace & {
      requestWorkspaceTrust?(options: {message: string}): Thenable<boolean | undefined>;
    };
    const folder = vscode.workspace.workspaceFolders?.[0]?.name ?? "";
    // Identify the folder; the same prompt appears for a new starter and an existing project.
    const message = desktopText(this.locale, "trustFolder", {folder: isolatedName(folder)});
    this.trustPrompt ??= Promise.resolve().then(async () => {
      if (workspace.requestWorkspaceTrust) {
        try { return await workspace.requestWorkspaceTrust({message}); }
        catch { /* Earlier desktop builds provide the native trust settings instead. */ }
      }
      return vscode.commands.executeCommand("workbench.trust.manage");
    }).finally(() => { this.trustPrompt = undefined; });
    return this.trustPrompt;
  }
  get desktopInstallation() {
    return process.env.EDITORLM_DESKTOP_SESSION_FILE ? desktopAgentInstallation() : undefined;
  }
  private packageStatus?: vscode.StatusBarItem;
  async followBackgroundAgents(retry = false): Promise<void> {
    if (!process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS || !this.context) return;
    if (!this.packageStatus) {
      this.packageStatus = vscode.window.createStatusBarItem("editorlm.assistants", vscode.StatusBarAlignment.Left, 98);
      this.packageStatus.command = "editorlm.openWelcome";
      this.context.subscriptions.push(this.packageStatus);
    }
    await monitorDesktopAgents(rows => {
      void activeWelcomePanel?.webview.postMessage({type:"agent-installation",rows});
      this.updateBackgroundStatus(rows);
    }, retry);
    this.refresh();
  }
  private updateBackgroundStatus(rows: ReturnType<typeof desktopAgentInstallation>): void {
    const status = this.packageStatus;
    if (!status) return;
    const locale = this.locale;
    status.name = desktopText(locale, "installName");
    const active = rows.find(row => !["queued","ready","failed"].includes(row.phase)) ??
      rows.find(row => row.phase === "queued");
    const failed = rows.find(row => row.phase === "failed");
    if (active) {
      const fraction = active.total ? Math.min(99, Math.floor(100 * (active.received ?? 0) / active.total)) / 100 : undefined;
      const percent = fraction === undefined ? "" : " " + fraction.toLocaleString(locale, {style:"percent"});
      const task = desktopText(locale, active.phase === "extracting" || active.phase === "downloading" ? active.phase : "installing");
      status.text = "$(sync~spin) " + task + " " + isolatedName(active.name + percent);
      status.tooltip = desktopText(locale, "installInfo");
    } else if (failed) {
      status.text = "$(warning) " + failed.name;
      status.tooltip = desktopText(locale, "installInterrupted");
    } else { status.hide(); return; }
    status.show();
  }
  async prepareAgents(options?: {trustGranted: boolean; returningAgent?: Promise<string | undefined>}): Promise<void> {
    if (this.desktopStartup && !vscode.workspace.isTrusted) {
      this.desktopStartup.cancelPendingReview();
      await desktopSession("workspace-trust");
      await this.requestDesktopTrust();
      return;
    }
    // Do not hold an existing project behind a slow optional Copilot activation.
    // DesktopStartup still owns trust, first-project setup and the selected panel.
    let opening: Promise<void> | undefined;
    await prepareDesktopAgents(rows => {
      void activeWelcomePanel?.webview.postMessage({type: "agent-installation", rows});
      if (requiredDesktopAgentsReady(rows)) opening ??= this.desktopStartup?.finish();
    }, options);
    if (requiredDesktopAgentsReady(this.desktopInstallation)) await (opening ?? this.desktopStartup?.finish());
    const failed = this.desktopInstallation?.find(row => row.phase === "failed");
    if (this.desktopStartup && failed && !["ready", "consent", "trust"].includes(this.desktopStartup.stage)) {
      this.desktopStartup.cancelPendingReview();
      // An older desktop base has only the generic recovery screen.
      if (process.env.EDITORLM_DESKTOP_AGENT_RECOVERY === "1") {
        await desktopSession("workspace-agent-recovery");
        await vscode.commands.executeCommand("editorlm.openWelcome");
        const id = desktopAgentExtension(failed.name);
        if (id && failed.reason === "registration") {
          await vscode.commands.executeCommand("extension.open", id).then(undefined, () => undefined);
          const retry = desktopText(this.locale, "retry");
          void vscode.window.showWarningMessage(desktopText(this.locale, "retryRegistration", {agent:isolatedName(failed.name)}), retry)
            .then(choice => { if (choice === retry) void this.prepareAgents(); });
        }
        this.refresh();
        return;
      }
      await desktopSession("workspace-failed");
    }
    this.refresh();
    if (this.desktopInstallation?.some(row => row.phase === "failed") && !activeWelcomePanel?.visible) {
      const action = desktopText(this.locale, "viewInstallation");
      void vscode.window.showWarningMessage(desktopText(this.locale, "agentsFailed"), action)
        .then(choice => { if (choice === action) void vscode.commands.executeCommand("editorlm.openWelcome"); });
    }
  }
  constructor(
    private readonly accountService: EditorLmAccountService,
    private readonly onStateChanged: () => void = () => {},
    private readonly interfaceLocale: () => string = () => "en",
    private readonly context?: vscode.ExtensionContext,
    private readonly sourceFeedback?: () => SourceFeedbackSummary | undefined,
    private readonly pendingTransfers?: () => number,
    private readonly desktopFailures?: DesktopSourceFailures,
    private readonly chooseLocale?: (locale: InterfaceLocale) => Promise<void>,
  ) {
    this.signInForm = new SignInFormController(async () => {
      if (!await hasUsageConsent() || await this.accountService.state() !== "signed-out") {
        throw Error("sign_in_not_available");
      }
      await this.accountService.startWebsiteSignIn(websiteLocale(this.interfaceLocale()));
    }, () => this.refresh(), this.interfaceLocale);
  }

  get signInFormState() { return this.signInForm.state; }
  get signInFormRevision() { return this.signInForm.renderRevision; }
  get locale(): string { return this.interfaceLocale(); }
  async hasSavedSetup(): Promise<boolean> { return Boolean(this.context && await savedUserSetup(this.context, this.accountService)); }
  clearSignInForm(): void { this.signInForm.reset(); }

  async startSetup(): Promise<void> {
    if (getWorkspaceRoot() && !vscode.workspace.isTrusted) {
      await refreshWelcomePanel(this.accountService, this);
      const action = homeText(this.locale, "openTrust");
      const choice = await vscode.window.showWarningMessage(desktopText(this.locale, "trustNeeded"), action);
      if (choice === action) await vscode.commands.executeCommand("workbench.trust.manage");
      return;
    }
    const panel = activeWelcomePanel;
    activeWelcomePanel = undefined;
    welcomeRenderRevision++;
    try { await vscode.commands.executeCommand("editorlm.manageCapabilities", panel); }
    catch (error) {
      activeWelcomePanel = panel;
      await refreshWelcomePanel(this.accountService, this);
      void vscode.window.showErrorMessage(capabilityMessage(error, getInterfaceLocale()));
    }
  }

  async startSignIn(): Promise<void> { await this.signInForm.submit(); }

  accountSignedOut(): void {
    this.clearSignInForm();
    this.accountPage?.dispose();
  }

  private async openAccountMenu(): Promise<void> {
    if (this.accountPage) { this.accountPage.reveal(); return; }
    const page = vscode.window.createWebviewPanel("editorlm.account",
      homeText(this.interfaceLocale(), "accountTitle"), vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
    this.accountPage = page;
    let busy = false, disposed = false;
    let renderedActionPending = false;
    let renderedAdministrator = false, administratorRevision = 0;
    let emailRevision = 0, readingEmail = false;
    let localEmail: { email?: string } | undefined;
    type Snapshot = Awaited<ReturnType<EditorLmAccountService["getDisplayState"]>>["snapshot"];
    let localSnapshot: Snapshot;
    let sessionRevision = this.accountService.displaySessionRevision;
    const currentSnapshot = () => sessionRevision === this.accountService.displaySessionRevision &&
      localSnapshot && Date.parse(localSnapshot.expiresAt) > Date.now() ? localSnapshot : undefined;
    const updateEmail = async () => {
      const revision = ++emailRevision;
      readingEmail = true;
      const email = await this.accountService.getSignedInEmail();
      if (disposed || revision !== emailRevision) return;
      readingEmail = false;
      localEmail = {email};
      void page.webview.postMessage({ type: "account-email", email });
    };
    const accountChanges = this.accountService.onDidChangeAccount(() => {
      sessionRevision = this.accountService.displaySessionRevision;
      localEmail = localSnapshot = undefined;
      administrator = false;
      void page.webview.postMessage({ type: "account-summary" });
      void page.webview.postMessage({ type: "account-email" });
      void updateEmail();
      void updateAdministrator();
    });
    const renderAccountPage = () => {
      const locale = this.interfaceLocale();
      page.title = homeText(locale, "accountTitle");
      renderedActionPending = busy;
      renderedAdministrator = Boolean(currentSnapshot() && administrator);
      page.webview.html = accountPageHtml(locale, busy, renderedAdministrator);
    };
    let administrator = false;
    // Localize the last verified display values without a fresh account request.
    const postSummary = () => {
      if (!localSnapshot || !currentSnapshot()) return;
      const locale = this.interfaceLocale();
      try {
        const name = localSnapshot.planName ? "\u2068" + localSnapshot.planName + "\u2069" : undefined;
        const plan = [name, accountPlanStatus(locale, localSnapshot.planStatus)].filter(Boolean).join(" · ");
        const summary = { available: panelAmount(localSnapshot, "available", locale),
          used: panelAmount(localSnapshot, "used", locale), plan: plan || undefined };
        void page.webview.postMessage({ type: "account-summary", summary });
      } catch { /* Leave unverified values out. */ }
    };
    const updateAdministrator = async () => {
      const revision = ++administratorRevision;
      let snapshot: Snapshot;
      try {
        const display = await this.accountService.getDisplayState();
        if (display.state === "active" && !display.stale && display.snapshot?.accountStatus === "active") snapshot = display.snapshot;
      } catch { /* Unknown roles get no administrator action. */ }
      if (disposed || revision !== administratorRevision || sessionRevision !== this.accountService.displaySessionRevision) return;
      localSnapshot = snapshot;
      administrator = currentSnapshot()?.planStatus === "administrator";
      if (!busy && administrator !== renderedAdministrator) renderAccountPage();
      postSummary();
    };
    const languageChanges = onInterfaceLocaleChanged(renderAccountPage);
    renderAccountPage();
    void updateAdministrator();
    const usage = attachAccountUsage(page, getUsageWorkspaceRoot);
    const billingStatus = attachAccountBilling(page, this.accountService, () => this.interfaceLocale());
    page.onDidDispose(() => { disposed = true; languageChanges.dispose(); usage.dispose(); billingStatus.dispose(); accountChanges.dispose(); if (this.accountPage === page) this.accountPage = undefined; });
    page.webview.onDidReceiveMessage(async message => {
      if (message?.command === "account-page-ready") {
        // A pending action may have finished while the new language document loaded.
        if (renderedActionPending && !busy) void page.webview.postMessage({ type: "action-finished" });
        if (disposed || sessionRevision !== this.accountService.displaySessionRevision) return;
        postSummary();
        if (localEmail) void page.webview.postMessage({type: "account-email", ...localEmail});
        else if (!readingEmail) await updateEmail();
        return;
      }
      if (message?.command === "close") { page.dispose(); return; }
      if (disposed || busy || !["my-account", "refresh-account", "sign-out", "admin-dashboard"].includes(message?.command)) return;
      if (message.command === "admin-dashboard" && (!administrator || !currentSnapshot())) return;
      busy = true;
      let error: string | undefined;
      try {
        if (message.command === "my-account") await vscode.commands.executeCommand("editorlm.myAccount");
        else if (message.command === "admin-dashboard") await vscode.commands.executeCommand("editorlm.adminDashboard");
        else if (message.command === "sign-out") await vscode.commands.executeCommand("editorlm.signOut");
        else this.refresh();
      } catch { error = accountText(this.interfaceLocale(), "accountActionFailed"); }
      finally {
        busy = false;
        if (!disposed && renderedAdministrator !== administrator) renderAccountPage();
        if (!disposed) void page.webview.postMessage({ type: "action-finished", error });
      }
    });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    if (this.view && this.view !== view) this.endUsageReview(false);
    this.view = view;
    this.lastRenderState = undefined;
    this.lastPanelLayout = undefined;
    this.pendingPanelData = undefined;
    this.panelState = undefined;
    this.startPanelWatchdog(view);
    view.onDidDispose(() => {
      if (this.view !== view) return;
      clearTimeout(this.panelLoadTimer);
      this.panelLoadTimer = undefined;
      this.view = undefined;
      this.panelState = undefined;
      this.renderRevision++;
      this.endUsageReview(false);
    });
    view.show(true);
    view.webview.options = { enableScripts: true, enableCommandUris: ["workbench.action.reloadWindow"] };
    view.webview.onDidReceiveMessage(async (message: UsageReviewMessage & { command?: PanelAction | "panel-ready" | "account-retry-visible" | "usage-review-visible" | "accept-usage-consent"; language?: string; email?: unknown }) => {
      if (this.view !== view) return;
      if (message.command === "interface-language") {
        if (view.visible && this.panelState && message.documentId === this.panelDocument
          && this.panelState.sessionRevision === this.accountService.displaySessionRevision)
          await this.changeLanguage(message.language);
        return;
      }
      if (message.command === "account-retry-visible") {
        const request = this.homeReview;
        if (request?.unavailable && request.noticeId === this.panelDocument &&
            message.documentId === request.noticeId && view.visible && request.current()) {
          request.visible = true;
          request.finish(true);
        }
        return;
      }
      if (message.command === "usage-review-visible" || message.command === "accept-usage-consent") {
        const request = this.homeReview, review = request?.document;
        if (!request || !review || message.documentId !== review.documentId) return;
        const current = () => this.homeReview === request && request.document === review && this.view === view
          && this.panelDocument === review.documentId && view.visible && request.current();
        if (!current()) return;
        if (message.command === "usage-review-visible") {
          request.visible = true;
          request.finish(true);
        } else if (request.visible) await this.submitUsageReview(review, message, current);
        return;
      }
      if (message.command === "panel-ready") {
        if (this.view === view && message.documentId === this.panelDocument && this.pendingPanelData)
          void view.webview.postMessage({ type: "panel-data", documentId: this.panelDocument, ...this.pendingPanelData });
        return;
      }
      if (message.command === "show-source-failures") {
        if (this.desktopFailures?.available) await this.desktopFailures.showCurrent();
        return;
      }
      if (message.command === "connect-classroom") {
        if (this.context) await connectClassroom(this.context.extensionPath,this.interfaceLocale()==="he");
        this.refresh();
        return;
      }
      if (message.command === "install-school" || message.command === "disable-school") {
        if (this.context && desktopSessionFile() && vscode.workspace.isTrusted) {
          await manageSchool(this.context.extensionPath,message.command==="disable-school",this.interfaceLocale()==="he");
          this.refresh();
        }
        return;
      }
      if (message.command === "check-desktop-update" || message.command === "download-desktop-update" || message.command === "show-desktop-update") {
        try {
          if (!desktopSessionFile()) return;
          if (message.command === "check-desktop-update") await this.checkDesktopUpdates();
          else if (message.command === "show-desktop-update") await desktopSession("show-update");
          else await requestDesktopDownload(this.desktopUpdateState?.installerReady);
        } catch {
          void vscode.window.showWarningMessage(desktopText(this.interfaceLocale(), "reopen"));
        } finally {
          if (message.command === "download-desktop-update" && this.view === view) {
            // Re-enable the local button even on cancellation. While terms are
            // open, the update controls refresh in the same document.
            this.lastRenderState = undefined;
            if (!this.homeReview) this.lastPanelLayout = undefined;
            this.refresh();
          }
        }
        return;
      }
      if (message.command === "guide-codex" || message.command === "guide-claude" || message.command === "guide-copilot") {
        await handleEditorGuideCommand(message.command);
        return;
      }
      if (message.command === "help") {
        await vscode.commands.executeCommand("editorlm.gettingStarted");
        return;
      }
      if (message.command === "account-menu") {
        await this.openAccountMenu();
        return;
      }
      if (message.command === "start-sign-in") {
        await this.startSignIn();
        return;
      }
      if (message.command === "sign-out") {
        await vscode.commands.executeCommand("editorlm.signOut");
        return;
      }
      if (message.command === "my-account") {
        await vscode.commands.executeCommand("editorlm.myAccount");
        return;
      }
      if (message.command === "refresh-account") {
        this.refresh();
        return;
      }
      if (message.command === "receive-transfers") {
        await vscode.commands.executeCommand("editorlm.project.receive");
        return;
      }
      if (message.command === "upgrade-project" || message.command === "recover-project-upgrade") {
        await vscode.commands.executeCommand(message.command === "upgrade-project" ? "editorlm.upgradeProject" : "editorlm.recoverProjectUpgrade");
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
    });
    view.onDidChangeVisibility(() => {
      if (this.view !== view) return;
      if (view.visible) this.refresh();
      else this.endUsageReview(false);
    });
    if (desktopSessionFile()) {
      let polling = false, idleTicks = 0;
      const updateTimer = setInterval(async () => {
        if (polling || !view.visible || this.view !== view) return;
        if (!this.desktopUpdateState?.busy && idleTicks-- > 0) return;
        polling = true;
        try {
          const status = await desktopUpdateStatus();
          if (this.view !== view || !view.visible) return;
          if (status && !status.busy) idleTicks = 4;
          if (JSON.stringify(status) === JSON.stringify(this.desktopUpdateState)) return;
          if (status?.phase === "downloading" && this.desktopUpdateState?.phase === "downloading"
            && status.availableVersion === this.desktopUpdateState.availableVersion) {
            this.desktopUpdateState = status;
            const updateProgress = updateProgressText(status, this.interfaceLocale());
            if (this.pendingPanelData) this.pendingPanelData.texts.updateProgress = updateProgress;
            void view.webview.postMessage({type:"panel-data", documentId:this.panelDocument, texts:{updateProgress}});
          } else this.refresh();
        } finally { polling = false; }
      }, 1_000);
      updateTimer.unref?.();
      view.onDidDispose(() => clearInterval(updateTimer));
    }
    this.refresh();
  }

  beginDesktopSignOut(): void {
    if (!this.desktopStartup || this.accountService.displaySessionRevision !== 0) return;
    // Before the first snapshot there is no account revision to invalidate.
    // Retire the notice immediately, even if signing out later fails.
    this.desktopSignOutRequested = true;
    if (this.homeReview?.unavailable) this.endUsageReview(true);
  }

  // A successful focus command or panel-ready alone is insufficient. Require
  // the current document to confirm the terms or the separate retry message.
  showStartupUsageReview(restored: () => boolean, unavailable = false):
      Promise<"presented" | "retired" | "fallback" | "unconfirmed-warning"> {
    if (this.homeReview) return Promise.resolve("retired");
    const session = desktopSessionFile(), revision = this.accountService.displaySessionRevision;
    if (!session || !Number.isSafeInteger(revision)) return Promise.resolve("fallback");
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.homeReview !== request || request.visible) return;
        // A slow status check may still finish in the visible sidebar. Notify
        // without claiming it rendered or discarding the pending retry action.
        if (request.unavailable && this.view?.visible && request.current()) request.finish(false);
        else this.endUsageReview(false);
      }, 4_000);
      const request: NonNullable<EditorLmPanelProvider["homeReview"]> = this.homeReview = {
        unavailable,
        sessionRevision: revision,
        current: () => !activeWelcomePanel && !pendingInitializationPanel && restored() && desktopSessionFile() === session
          && this.accountService.displaySessionRevision === request.sessionRevision,
        finish: handled => {
          clearTimeout(timer);
          if (handled) resolve(request.visible ? "presented" : "retired");
          else resolve(request.unavailable ? "unconfirmed-warning" : "fallback");
        },
        visible: false,
      };
      const failed = () => { if (this.homeReview === request && !request.visible) this.endUsageReview(false); };
      try {
        // Reveal Retry without pulling focus from the document or a picker.
        // The ordinary consent review still takes focus.
        void vscode.commands.executeCommand("editorlm.home.focus", { preserveFocus: unavailable }).then(() => {
          if (this.homeReview !== request || request.visible) return;
          if (!request.current()) failed();
          else if (this.view) this.refresh();
        }, failed);
      } catch { failed(); }
    });
  }

  endUsageReview(handled: boolean): void {
    const request = this.homeReview;
    if (!request) return;
    this.homeReview = undefined;
    request.finish(handled);
    if ((request.document || request.noticeId !== undefined) && this.view) this.refresh();
  }

  async submitUsageReview(review: UsageReviewDocument, message: UsageReviewMessage, current: () => boolean): Promise<void> {
    if (message.command !== "accept-usage-consent" || message.documentId !== review.documentId ||
      message.localToolsAccepted !== true || message.editorLmTokenCostsAccepted !== true ||
      review.consumed || this.submittingUsage || !current()) return;
    this.submittingUsage = true;
    try {
      const account = await this.accountService.state();
      const accepted = await hasUsageConsent();
      if (!current() || this.accountService.displaySessionRevision !== review.sessionRevision || account !== review.accountState) return;
      review.consumed = true;
      if (!accepted) await acceptUsageConsent();
      if (this.homeReview?.document === review) this.endUsageReview(true);
    } catch {
      review.consumed = false;
      void vscode.window.showErrorMessage(desktopText(this.locale, "saveFailed"));
    } finally {
      this.submittingUsage = false;
      this.refresh();
    }
  }

  async checkDesktopUpdates(): Promise<void> {
    if (this.checkingDesktopUpdate) return;
    this.checkingDesktopUpdate = true;
    this.confirmedDesktopVersion = undefined;
    try {
      this.refresh();
      const result = await checkForDesktopUpdates();
      if (result?.state === "current") this.confirmedDesktopVersion = result.currentVersion;
    } finally {
      this.checkingDesktopUpdate = false;
      this.refresh();
    }
  }

  private startPanelWatchdog(view: vscode.WebviewView): void {
    // Anchor the deadline to opening/retrying, not background refresh events.
    clearTimeout(this.panelLoadTimer);
    this.panelLoadTimer = setTimeout(() => {
      this.panelLoadTimer = undefined;
      if (this.view === view) this.showPanelLoadError(view);
    }, 15_000);
    this.panelLoadTimer.unref?.();
  }

  private showPanelLoadError(view: vscode.WebviewView): void {
    this.endUsageReview(false);
    clearTimeout(this.panelLoadTimer);
    this.panelLoadTimer = undefined;
    this.lastRenderState = undefined;
    this.lastPanelLayout = undefined;
    this.pendingPanelData = undefined;
    this.panelState = undefined;
    this.panelDocument++;
    view.webview.html = getPanelLoadErrorHtml(this.interfaceLocale());
  }

  refresh(): void {
    this.onStateChanged();
    void this.render();
  }

  async changeLanguage(language: unknown): Promise<void> {
    if (!isLocale(language) || language === this.interfaceLocale()) return;
    try { await this.chooseLocale?.(language); }
    catch { void vscode.window.showWarningMessage(homeText(this.locale, "languageSaveFailed")); }
  }

  // Reuse the verified display state. Switching language performs no account,
  // project or installation checks and always retires the old review document.
  localeChanged(): void {
    const revision = this.accountService.displaySessionRevision;
    const locale = this.interfaceLocale();
    if (this.packageStatus && this.desktopInstallation) this.updateBackgroundStatus(this.desktopInstallation);
    if (this.view && this.panelState && this.panelState.sessionRevision === revision) {
      this.presentPanel(this.view, { ...this.panelState.state, interfaceLocale: locale,
        signInForm: this.signInForm.state, desktopUpdate: this.desktopUpdateState });
    }
    const panel = activeWelcomePanel;
    const doc = panel && welcomeRenderStates.get(panel);
    if (panel && doc && doc.sessionRevision === revision) {
      renderWelcomeState(panel, this, { ...doc.state, interfaceLocale: locale, signInForm: this.signInFormState }, revision);
    }
    if (pendingInitializationPanel) {
      pendingInitializationPanel.title = homeText(locale, "preparingTitle");
      pendingInitializationPanel.webview.html = initializationWaitHtml(locale);
    }
  }

  private async render(): Promise<void> {
    if (!this.view) {
      return;
    }
    const view = this.view;
    const revision = ++this.renderRevision;
    try {
      await this.renderState(view, revision);
    } catch {
      if (this.view === view && revision === this.renderRevision) this.showPanelLoadError(view);
    }
  }

  private async renderState(view: vscode.WebviewView, revision: number): Promise<void> {
    const [desktopUpdate, snapshot, usageConsentAccepted, accountDisplay, school] = await Promise.all([
      desktopUpdateStatus(), getInitializationSnapshot(), hasUsageConsent(), this.accountService.getDisplayState(), schoolStatus(()=>{ if (this.view===view) void this.render(); }),
    ]);
    if (revision !== this.renderRevision || this.view !== view) return;
    const accountState = accountDisplay.state;
    const root = getWorkspaceRoot();
    let sourceInventory: SourceInventory | undefined;
    let basicProcessing: Awaited<ReturnType<typeof getBasicProcessingSummary>> | undefined;
    let sourceRegistrationUnavailable = false;
    const migration = root ? await inspectProjectMigration(root.fsPath) : undefined;
    if (snapshot.initialized && root && migration?.state === "current") {
      try {
        sourceInventory = await discoverSourceInventory(root);
        basicProcessing = await getBasicProcessingSummary(root.fsPath,
          [...sourceInventory.unprocessed, ...sourceInventory.unsupported].map((source) => source.path));
      } catch {
        // A rejected registry must not hide account/help controls or invent counts.
        sourceInventory = undefined;
        sourceRegistrationUnavailable = true;
      }
    }
    const primaryAction = getPrimaryInitializationAction(snapshot);

    if (revision !== this.renderRevision || this.view !== view) return;
    this.desktopUpdateState = desktopUpdate;
    clearTimeout(this.panelLoadTimer);
    this.panelLoadTimer = undefined;
    const review = this.homeReview;
    if (review) {
      const unavailable = accountState === "unavailable" ||
        (accountState === "signed-out" && review.unavailable && review.sessionRevision === 0 &&
          this.accountService.displaySessionRevision === 0 && !this.desktopSignOutRequested &&
          Boolean(this.desktopStartup && desktopSessionFile()));
      // Revision zero has never had a billing snapshot or a consent form.
      // Bind only the first verified session to a fresh Home document. All
      // later identity changes retire the request, even after an outage.
      if (review.unavailable && !review.document && review.sessionRevision === 0 &&
          accountState === "active" && this.accountService.displaySessionRevision === 1) review.sessionRevision = 1;
      if (!review.current() || snapshot.initialized || (!unavailable && (accountState !== "active" || usageConsentAccepted))) {
        this.endUsageReview(usageConsentAccepted || review.unavailable);
        if (revision !== this.renderRevision) return;
      } else review.unavailable = unavailable;
    }
    const state: Parameters<typeof getEditorLmPanelHtml>[0] = {
      reviewUsageInPlace: Boolean(this.homeReview && !this.homeReview.unavailable),
      retryAccountInPlace: this.homeReview?.unavailable && accountState === "signed-out"
        ? "initial-session" : this.homeReview?.unavailable,
      desktopUpdate,
      school: accountState==="active" && usageConsentAccepted ? school : undefined,
      checkingDesktopUpdate: this.checkingDesktopUpdate,
      confirmedDesktopVersion: this.confirmedDesktopVersion,
      desktopInstallation: this.desktopInstallation,
      initialized: snapshot.initialized,
      usageConsentAccepted,
      accountState,
      accountDisplay,
      accountStatusError: this.accountService.statusError,
      signInForm: this.signInForm.state,
      interfaceLocale: this.interfaceLocale(),
      primaryAction: root ? (primaryAction ? "open-setup" : undefined) : "open-setup",
      sourceInventory,
      basicProcessing,
      sourceFeedback: migration?.state === "current" ? this.sourceFeedback?.() : undefined,
      sourceFailureAction: migration?.state === "current" ? this.desktopFailures?.available : undefined,
      sourceRegistrationUnavailable,
      pendingTransfers: this.pendingTransfers?.() || undefined,
      migration: migration && !["current", "uninitialized"].includes(migration.state) ? { ...migration, running: root ? isMigrationRunning(root.fsPath) : false } : undefined,
    };
    this.presentPanel(view, state);
  }

  private presentPanel(view: vscode.WebviewView, state: Parameters<typeof getEditorLmPanelHtml>[0]): void {
    const sessionRevision = this.accountService.displaySessionRevision;
    this.panelState = { state, sessionRevision };
    const signature = JSON.stringify({ ...state, signInForm: undefined, sessionRevision,
      signInFormRevision: this.signInForm.renderRevision });
    if (signature === this.lastRenderState) return;
    this.lastRenderState = signature;
    const layout = getPanelLayoutKey(state, this.signInForm.renderRevision);
    this.pendingPanelData = getPanelData(state);
    if (layout === this.lastPanelLayout) {
      void view.webview.postMessage({ type: "panel-data", documentId: this.panelDocument, ...this.pendingPanelData });
      return;
    }
    this.lastPanelLayout = layout;
    const documentId = ++this.panelDocument;
    if (this.homeReview) {
      this.homeReview.noticeId = this.homeReview.unavailable ? documentId : undefined;
      this.homeReview.document = this.homeReview.unavailable ? undefined
        : {documentId, accountState: state.accountState!, sessionRevision};
      this.homeReview.visible = false;
    }
    view.webview.html = getEditorLmPanelHtml(state, documentId);
  }
}

async function openEditorLmProjectFolder(beforeOpen: (project: string) => Promise<void>, choice?: string | SetupFolderChoice): Promise<boolean> {
  const cloudDocuments = cloudDocumentsRoot(process.platform, true, homedir());
  const scope = cloudProjectRoot(process.platform, true, homedir());
  let selectedPath = typeof choice === "string" ? choice : choice?.path;
  if (choice && typeof choice !== "string" && choice.parent !== undefined) {
    if (!scope || typeof choice.name !== "string" || !choice.name.trim() || choice.name !== choice.name.trim()
      || choice.name.length > 200 || choice.name.startsWith(".") || /[\\/\x00-\x1f]/.test(choice.name)) throw Error("project_folder_invalid");
    selectedPath = path.join(choice.parent, choice.name);
    await prepareSetupFolder(selectedPath, [], homedir(), false, scope, true);
  }
  if (selectedPath !== undefined && typeof selectedPath !== "string") throw Error("project_folder_invalid");
  if (selectedPath === undefined && cloudDocuments) {
    selectedPath = await vscode.commands.executeCommand<string>("editorlm.selectProjectFolder");
    if (selectedPath === undefined) return false;
    if (typeof selectedPath !== "string") throw Error("project_folder_invalid");
  }
  const selected = selectedPath !== undefined ? [vscode.Uri.file(selectedPath)] : await vscode.window.showOpenDialog({
    ...(cloudDocuments ? { defaultUri: vscode.Uri.file(cloudDocuments) } : {}),
    canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
    title: desktopText(getInterfaceLocale(), "chooseFolder"),
    openLabel: desktopText(getInterfaceLocale(), "openFolder"),
  });
  if (!selected?.length) return false;
  if (selected[0].scheme !== "file") throw Error("project_folder_invalid");
  const folderPath = selected[0].fsPath;
  const protectedPaths = [path.join(editorLmApplicationDataRoot(), "EditorLM"),
    path.resolve(__dirname, "../.."), path.join(homedir(), ".vscode"),
    ...[process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((value): value is string => Boolean(value))];
  const folder = vscode.Uri.file(await prepareSetupFolder(folderPath, protectedPaths, homedir(), true, scope));
  const request = getEditorLmOpenFolderCommand(folder, Boolean(cloudDocuments));
  await beforeOpen(folder.fsPath);
  await vscode.commands.executeCommand(request.command, request.folder, request.options);
  return true;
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
  let changed = false;
  for (const folder of populated) {
    if (acknowledged.has(folder)) continue;
    acknowledged.add(folder);
    changed = true;
    void vscode.window.showInformationMessage(`Files under sources/${folder}/ are not evidence. Move genuine evidence elsewhere under sources/.`);
  }
  if (!changed) return; // Rendering must not trigger its own filesystem refresh.
  settings.reservedFolderNotices = [...acknowledged].sort();
  await fs.writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

async function ensureCleanProjectFileVisibility(root: vscode.Uri): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("files", root);
  const inspected = configuration.inspect<FilesExcludeSetting>("exclude");
  const target = getFilesExcludeTarget();
  const local = getLocalFilesExclude(inspected);
  const updated = applyProjectFileVisibility(local, "clean");
  if (JSON.stringify(local) !== JSON.stringify(updated)) await configuration.update("exclude", updated, target);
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
  return vscode.workspace.workspaceFolders?.length === 1 ? vscode.workspace.workspaceFolders[0].uri : undefined;
}

function getUsageWorkspaceRoot(): string | undefined {
  const root = getWorkspaceRoot();
  return vscode.workspace.isTrusted && root?.scheme === "file" ? root.fsPath : undefined;
}

async function getInitializationSnapshot(root = getWorkspaceRoot()): Promise<{ initialized: boolean }> {
  if (!root) {
    return { initialized: false };
  }
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE)
    return { initialized: await pathExists(path.join(root.fsPath, ".editorlm", "PROJECT_MAP.md")) };
  const [shell, state] = await Promise.all([hasDesktopProjectShell(root.fsPath).catch(() => false),
    readProjectCapabilitiesOptional(root.fsPath).catch(() => undefined)]);
  return { initialized: Boolean(shell && state?.enabled["editorlm.core"] && !state.pendingReload) };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}
