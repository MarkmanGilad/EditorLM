import { assertProjectMigrationReady } from "../project/projectMigrationGate.js";
import { inspectSetupLocation, setupLocationBranches, createSetupLocation, deleteSetupLocation } from "../project/setupFolderTree.js";
import { hasDesktopProjectShell, hasExistingEditorLmProject, cloudDocumentsRoot, cloudProjectRoot, prepareSetupFolder, type SetupFolderChoice } from "../project/setupFolder.js";
import { isTranscriptionProvider, type TranscriptionProviderId } from "../transcription/transcriptModel.js";
import { readTranscriptionSettings, setDefaultTranscriptionProvider } from "../transcription/transcriptionSettings.js";
import { desktopSessionFile, desktopAgentStatus, addDesktopAgent, desktopStartupAgents, saveDesktopStartupAgents, noteDesktopIssue } from "../gateway/desktopSession.js";
import { portableGuidanceInvocation } from "./claudePortableLauncher.js";
import { registerClaudeGuidance } from "./claudeGuidanceRegistration.js";
import { refreshManagedProjectAssets } from "../project/projectAssets.js";
import { readProjectLayoutVersion } from "../core/projectLayout.js";
import { claudeAgentHost, codexAgentHost, copilotAgentHost, cloudStarterHosts, desktopAgentSelected, desktopStarterHosts, hostAvailableOnPlatform, initialProviderIds } from "../core/agentHosts.js";
import { applyCopilotMcpRegistration, disableCopilotMcp, verifyCopilotDefinition } from "./copilotMcpProvider.js";
import { agentHosts, agentHostIds, hostExtensionIdsForPlatform, hostFromProviderId, isAgentHost, isAgentHostList, unhandledAgentHost } from "../core/agentHosts.js";
import * as vscode from "vscode";
import { registerMedicalSource } from "../capabilities/medicalSource.js";
import * as fs from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { getInterfaceLocale, setInterfaceLocale } from "../ui/interfaceLocale.js";
import { readSetupProgress } from "../capabilities/setupProgress.js";
import type { CapabilityOperation } from "../capabilities/manager.js";
import { CapabilityService } from "../capabilities/service.js";
import { readBuildTrust } from "../capabilities/trust.js";
import { CapabilityGatewayClient } from "../gateway/capabilityGatewayClient.js";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import { editorLmApplicationDataRoot, hasUsageConsent, missingHostConsent, acceptHostConsent } from "../core/usageConsent.js";
import { installMcpRuntime } from "./mcpRuntime.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";
import { persistClaudeMcpRegistration } from "./claudeMcpRegistration.js";
import { enableEditorLmMcp, disableEditorLmMcp, applyInstallationMcpRegistration } from "./codexMcpRegistration.js";
import { capabilitySetupHtml } from "../ui/capabilitySetup.js";
import { desktopAgentVerified } from "../ui/desktopAgents.js";
import { openProjectAgentExtension } from "./projectAgentExtension.js";
import { openCopilotSetup } from "./copilotSetup.js";
import { waitForExtensionRegistration, ensureExtensionRegistration, type ExtensionRegistryView } from "./extensionRegistration.js";
import { openAgentPanels, syncCopilotChatVisibility, chatVisibilitySelectionKey } from "./agentPanels.js";
import { activeSetupStates, createOncePerOperation, followSetupInBackground } from "./setupFollower.js";
import { chatSettingOwnerKey, enableChatForSelectedCopilot, type ChatSettingOwner } from "../ui/copilotDefault.js";
import { projectLanguage, setupOcrLanguages, validateOcrLanguages } from "../core/languages.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { readProjectCapabilities, writeProjectCapabilities, type AgentHost } from "../capabilities/projectState.js";
import { readUserSetup, saveUserSetup, approveUserSetup, canReuseUserSetupApproval, userSetupKey, type UserSetup } from "../capabilities/userSetup.js";
import { matchesDisplayedReleases } from "../capabilities/directSetupApproval.js";
import { createHash, randomUUID } from "node:crypto";
import { CapabilityContractError, compareVersions, type CapabilityRelease } from "../capabilities/contracts.js";
import { capabilityMessage, capabilityEffectMessage, hostConsentText, setupConfirmationText, assistantProgressText } from "../ui/capabilityMessages.js";
import { verifyOcrLanguage } from "./ocrReadiness.js";
import { hostMcpConfigPath, trackRegistration, removeTrackedRegistration } from "./registrationInventory.js";
import { verifyInstalledHostSetup } from "./mcpSetupCheck.js";
import { homedir } from "node:os";
import { accessTokenSubject } from "../gateway/accountIdentity.js";
import { isGeneratedCloudStarter } from "../gateway/serviceDeployment.js";
import { loadCapabilitySetupModel, readCapabilitySetupDefaults } from "../capabilities/setupDefaults.js";
import { readPartialSetup } from "../capabilities/partialSetup.js";
import { createPendingCapabilitySetup, readPendingCapabilitySetup, pendingSetupMatchesProject, canReviewPendingSetup, preProjectSetupRevision, preProjectDraftFromSelection, type PendingCapabilitySetup } from "../capabilities/setupDraft.js";
import { installationStep, installationFailureMessage } from "../shared/installationDiagnostics.js";

import { resolveCapabilityReleases } from "../capabilities/resolver.js";

const services = new Map<string, CapabilityService>();
const pendingSetupKey = "editorlm.pendingCapabilitySetup";
const existingProjectHandoffKey = "editorlm.existingProjectHandoff";
const automaticSetupCheck = createOncePerOperation();
const vscodeExtensionRegistry: ExtensionRegistryView = {
  present: extensionId => Boolean(vscode.extensions.getExtension(extensionId)),
  onDidChange: listener => vscode.extensions.onDidChange(listener),
};
let activeCapabilityPanel: vscode.WebviewPanel | undefined;
let activeCapabilityMode: "new" | "current" | undefined;
export function closeCapabilitySetup(): void { activeCapabilityPanel?.dispose(); }
async function revealEditorLmSidebar(): Promise<void> {
  try {
    await vscode.commands.executeCommand("workbench.view.extension.editorlm-activitybar");
    await vscode.commands.executeCommand("editorlm.home.focus");
  } catch { /* A visibility failure must not change the completed installation result. */ }
}
/** Cloud offers selected assistants without hiding Chat; retain the desktop setup behavior. */
async function showInstalledAgents(hosts: AgentHost[], context: vscode.ExtensionContext, automaticDesktop = false): Promise<void> {
  hosts = hosts.filter(desktopAgentSelected);
  if (!hosts.length) return;
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const selected = root ? await readProjectCapabilities(root) : undefined;
  if (selected) await syncCopilotChatVisibility(selected.hosts.filter(desktopAgentSelected), await vscode.commands.getCommands(true), (command, ...args) => vscode.commands.executeCommand(command, ...args),
    context.workspaceState.get<string>(chatVisibilitySelectionKey), selection => context.workspaceState.update(chatVisibilitySelectionKey, selection));
  await openAgentPanels(hosts, (command, ...args) => vscode.commands.executeCommand(command, ...args),
    automaticDesktop ? vscode.extensions : undefined);
}
export function revealCapabilitySetup(): boolean {
  if (!activeCapabilityPanel) return false;
  activeCapabilityPanel.reveal(vscode.ViewColumn.Active);
  return true;
}

async function capabilityGateway(context: vscode.ExtensionContext, account: EditorLmAccountService, subject: string): Promise<CapabilityGatewayClient> {
  const keys = await readBuildTrust(context.extensionPath);
  return new CapabilityGatewayClient({ serviceUrl: vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", ""),
    sessionProvider: {
      getActiveAccessToken: async (forceRefresh?: boolean) => {
        const current = await account.getActiveAccessToken(forceRefresh);
        if (accessTokenSubject(current) !== subject) throw new CapabilityContractError("capability_account_changed");
        return current;
      },
    }, trustedKeys: keys,
    target: { os: process.platform as "win32" | "darwin" | "linux", arch: process.arch as "x64" | "arm64", clientVersion: String(context.extension.packageJSON.version) },
  });
}

export async function savedUserSetup(context: vscode.ExtensionContext, account: EditorLmAccountService): Promise<UserSetup | undefined> {
  if (!cloudDocumentsRoot(process.platform, true, homedir()) && !process.env.EDITORLM_DESKTOP_SESSION_FILE) return undefined;
  if (await account.state() !== "active") return undefined;
  const subject = accessTokenSubject(await account.getActiveAccessToken());
  return savedUserSetupForSubject(context, subject);
}

async function savedUserSetupForSubject(context: vscode.ExtensionContext, subject: string): Promise<UserSetup | undefined> {
  const saved = readUserSetup(context.globalState.get(userSetupKey(subject)), subject);
  if (saved) { setInterfaceLocale(saved.locale); return saved; }
  // Reuse current valid choices; never scan or rewrite other projects.
  const pending = readPendingCapabilitySetup(context.globalState.get(pendingSetupKey), subject);
  if (pending) return saveUserSetup(context.globalState, pending);
  const current = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (current?.scheme !== "file") return undefined;
  try {
    const model = await readCapabilitySetupDefaults(current.fsPath, subject);
    if (model.maintenance && model.conversation && model.artifact) {
      const hosts = agentHostIds.filter(host => model.ids.includes(agentHosts[host].providerId));
      return saveUserSetup(context.globalState, { accountSubject: subject, locale: getInterfaceLocale(), ids: model.ids,
        hosts, conversation: model.conversation, artifact: model.artifact });
    }
  } catch { /* An invalid project does not establish personal defaults. */ }
  return undefined;
}

export async function saveDesktopLocalePreference(context: vscode.ExtensionContext, account: EditorLmAccountService,
  locale: "en" | "he"): Promise<void> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE) return;
  const saved = await savedUserSetup(context, account);
  if (!saved || saved.locale === locale) return;
  const choice = { ...saved, locale };
  if (saved.approval) await approveUserSetup(context.globalState, choice, saved.approval.releases);
  else await saveUserSetup(context.globalState, choice);
}

/** An empty desktop folder uses the account's choices, or the English base. */
export async function autoInitializeDesktopProject(context: vscode.ExtensionContext, account: EditorLmAccountService,
  project: string, registry: string, preparing?: () => void): Promise<"not_new" | "completed" | "needs_settings" | "retry"> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE || !vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1
    || vscode.workspace.workspaceFolders[0].uri.scheme !== "file"
    || vscode.workspace.workspaceFolders[0].uri.fsPath !== project || activeCapabilityPanel) return "not_new";
  await prepareSetupFolder(project, [], homedir(), true);
  if (await hasExistingEditorLmProject(project)) return await hasDesktopProjectShell(project) ? "not_new" : "needs_settings";
  // Native folder pickers can put metadata in a brand new folder. Treat
  // only ordinary OS metadata files as empty, never links or directories.
  const entries = await fs.readdir(project, {withFileTypes:true});
  if (entries.some(entry => !entry.isFile() || !/^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(entry.name))) return "needs_settings";
  if (context.workspaceState.get("editorlm.capabilityOperation")) return "needs_settings";
  // Only retry before a setup operation exists. A reconnecting broker must
  // never be mistaken for a new account without saved project preferences.
  const state = await account.state().catch(() => "unavailable" as const);
  if (state === "unavailable" || state === "signed-out") return "retry";
  if (state !== "active" || !await hasUsageConsent()) return "needs_settings";
  const token = await account.getActiveAccessToken().catch(() => undefined);
  if (!token) return "retry";
  const subject = accessTokenSubject(token);
  const saved = await savedUserSetupForSubject(context, subject);
  const hosts: AgentHost[] = saved?.hosts ?? [...desktopStarterHosts()];
  // A previously approved setup may belong to a wider selection. Keep the
  // preferences intact and ask in Settings before installing another agent.
  if (!hosts.every(desktopAgentSelected)) return "needs_settings";
  const baseIds = ["editorlm.core", ...hosts.map(host => agentHosts[host].providerId)];
  const ids = saved?.ids ?? baseIds;
  const locale: "en" | "he" = saved?.locale ?? "en";
  const chosen = { accountSubject: subject, locale, ids, hosts,
    conversation: saved?.conversation ?? "English", artifact: saved?.artifact ?? "English" };
  if ((saved && saved.accountSubject !== subject) || (await missingHostConsent(hosts)).length) return "needs_settings";
  preparing?.();
  const permitted = async () => vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1
    && vscode.workspace.workspaceFolders[0].uri.fsPath === project
    && accessTokenSubject(await account.getActiveAccessToken()) === subject && await hasUsageConsent();
  const service = await capabilityService(context, account, project, registry);
  const optionalIds = ids.filter(id => !baseIds.includes(id));
  const optionalCatalog = optionalIds.length ? await (await capabilityGateway(context, account, subject)).catalog() : [];
  const ocrLanguages = setupOcrLanguages(undefined, optionalCatalog.filter(release => optionalIds.includes(release.id))
    .flatMap(release => release.components.filter(component => component.type === "ocr-language")
      .map(component => component.config!.language!)));
  let approved = false;
  const operation = await service.installSetup(ids, { hosts, settings: { conversation: projectLanguage(chosen.conversation), artifact: projectLanguage(chosen.artifact),
    ocrLanguages } }, randomUUID(), false, async plan => {
    if (!await permitted() || await hasExistingEditorLmProject(project)) return false;
    const latest = await fs.readdir(project, {withFileTypes:true});
    if (latest.some(entry => !entry.isFile() || !/^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(entry.name))) return false;
    const baseOnly = ids.length === baseIds.length && ids.every(id => baseIds.includes(id))
      && plan.totalBytes === 0 && plan.releases.length === baseIds.length
      && plan.releases.every(release => baseIds.includes(release.id) && !release.assets.length
        && release.components.every(component => component.type === "provider"
          ? hosts.some(host => release.id === agentHosts[host].providerId && component.config?.host === host)
          : ["managed-skills", "project-assets"].includes(component.type)));
    approved = baseOnly || Boolean(saved && canReuseUserSetupApproval(saved, chosen, plan.releases));
    return approved;
  });
  await context.workspaceState.update("editorlm.capabilityOperation", operation.operationId);
  try {
    await service.verifySetupWhenSettled(operation.operationId);
    if (!await hasDesktopProjectShell(project)) throw Error("desktop_starter_incomplete");
  }
  catch (error) {
    if (approved) {
      void noteDesktopIssue("project_setup_failed");
      console.error("EditorLM automatic project setup:", error);
    }
    return "needs_settings";
  }
  const pending = readPendingCapabilitySetup(context.globalState.get(pendingSetupKey), subject);
  if (pending?.targetProject && pendingSetupMatchesProject(pending, project)) await context.globalState.update(pendingSetupKey, undefined);
  setInterfaceLocale(chosen.locale);
  await revealEditorLmSidebar();
  try {
    await showInstalledAgents(hosts, context, true);
    await vscode.commands.executeCommand("workbench.view.explorer");
    await vscode.commands.executeCommand("workbench.files.action.focusFilesExplorer");
  } catch { /* A panel layout failure does not change the completed setup. */ }
  return "completed";
}

export async function openFolderWithSavedSetup(context: vscode.ExtensionContext, account: EditorLmAccountService,
  chooseProject: (beforeOpen: (project: string) => Promise<void>) => Promise<boolean>): Promise<boolean> {
  const saved = await savedUserSetup(context, account);
  return chooseProject(async targetProject => {
    if (!saved) return;
    const subject = accessTokenSubject(await account.getActiveAccessToken());
    if (subject !== saved.accountSubject) throw Error("capability_account_changed");
    const existing = await hasExistingEditorLmProject(targetProject) && !await readPartialSetup(targetProject);
    await context.globalState.update(pendingSetupKey, existing ? undefined : createPendingCapabilitySetup({ ...saved, targetProject }));
    await context.globalState.update(existingProjectHandoffKey, existing ? { accountSubject: subject, targetProject, createdAt: Date.now(), locale: saved.locale } : undefined);
  });
}

export async function hasPendingCapabilitySetup(context: vscode.ExtensionContext, account: EditorLmAccountService): Promise<boolean> {
  if (await account.state() !== "active") return false;
  const subject = accessTokenSubject(await account.getActiveAccessToken());
  const stored = context.globalState.get(pendingSetupKey);
  const draft = readPendingCapabilitySetup(stored, subject);
  if (stored !== undefined && !draft) await context.globalState.update(pendingSetupKey, undefined);
  if (draft?.targetProject && pendingSetupMatchesProject(draft, vscode.workspace.workspaceFolders?.[0]?.uri.fsPath)) return true;
  const project = vscode.workspace.workspaceFolders?.[0]?.uri;
  const root = cloudProjectRoot(process.platform, true, homedir());
  const saved = readUserSetup(context.globalState.get(userSetupKey(subject)), subject);
  // Opening through native VS Code can bypass the folder-selection handoff.
  // Restore choices for review; installation still requires its own approval.
  if (!saved || !root || project?.scheme !== "file" || vscode.workspace.workspaceFolders?.length !== 1) return false;
  await prepareSetupFolder(project.fsPath, [], homedir(), true, root);
  const model = await readCapabilitySetupDefaults(project.fsPath, subject);
  if (!model.firstRun || model.incompleteSetup) return false;
  await context.globalState.update(pendingSetupKey, createPendingCapabilitySetup({ ...saved, targetProject: project.fsPath }));
  return true;
}

/** Consume only a deliberate, account-bound folder handoff; ordinary opens stay unchanged. */
export async function consumeExistingProjectHandoff(context: vscode.ExtensionContext, account: EditorLmAccountService): Promise<boolean> {
  const roots = vscode.workspace.workspaceFolders;
  const notice = context.globalState.get<{ accountSubject: string; targetProject: string; createdAt: number; locale: "he" | "en" }>(existingProjectHandoffKey);
  const storedDraft = context.globalState.get(pendingSetupKey);
  if ((!notice && !storedDraft) || roots?.length !== 1 || roots[0].uri.scheme !== "file") return false;
  const project = roots[0].uri.fsPath;
  // Fresh folders belong to the retryable setup path. A transient account
  // failure in this notification check used to prevent that path from running.
  if (!await hasExistingEditorLmProject(project) || await account.state() !== "active") return false;
  const subject = accessTokenSubject(await account.getActiveAccessToken());
  const validNotice = notice && notice.accountSubject === subject && typeof notice.targetProject === "string"
    && isAbsolute(notice.targetProject) && ["he", "en"].includes(notice.locale)
    && Number.isFinite(notice.createdAt) && notice.createdAt <= Date.now() && Date.now() - notice.createdAt <= 2 * 60 * 60 * 1000
    && pendingSetupMatchesProject({ targetProject: notice.targetProject } as PendingCapabilitySetup, project);
  const draft = readPendingCapabilitySetup(storedDraft, subject);
  const matchingDraft = draft?.targetProject && pendingSetupMatchesProject(draft, project) ? draft : undefined;
  if (!validNotice && !matchingDraft) return false;
  if (await readPartialSetup(project)) {
    if (validNotice) await context.globalState.update(existingProjectHandoffKey, undefined);
    return false;
  }
  if (matchingDraft) await context.globalState.update(pendingSetupKey, undefined);
  if (validNotice) await context.globalState.update(existingProjectHandoffKey, undefined);
  setInterfaceLocale(validNotice ? notice.locale : matchingDraft!.locale);
  return true;
}

/** Reopen unfinished setup after a VS Code/provider reload; never install automatically. */
export async function hasIncompleteCapabilitySetup(context: vscode.ExtensionContext, account: EditorLmAccountService, registry: string): Promise<boolean> {
  const project = vscode.workspace.workspaceFolders?.[0]?.uri;
  const id = context.workspaceState.get<string>("editorlm.capabilityOperation");
  if (!id || project?.scheme !== "file" || await account.state() !== "active") return false;
  const service = await capabilityService(context, account, project.fsPath, registry);
  try {
    const operation = await service.dispatch({ action: "status", operation_id: id }) as { state: string };
    return !["completed", "cancelled"].includes(operation.state);
  } catch (error) {
    // A workspace's last operation may belong to the previous account.
    if (error instanceof Error && error.message === "capability_operation_scope_mismatch") return false;
    throw error;
  }
}

/** The native account screen authorizes only the base tools and the bundled agent registrations. */
export async function installDesktopStarter(context: vscode.ExtensionContext, account: EditorLmAccountService,
  project: string, registry: string, owner: string, stillOwned: () => Promise<boolean>): Promise<void> {
  const hosts = [...desktopStarterHosts()];
  const ids = ["editorlm.core", ...hosts.map(host => agentHosts[host].providerId)];
  const permitted = async () => vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1
    && vscode.workspace.workspaceFolders[0].uri.fsPath === project && await stillOwned()
    && accessTokenSubject(await account.getActiveAccessToken()) === owner && await hasUsageConsent()
    && (process.env.EDITORLM_DESKTOP_STARTER_OWNER === owner || !(await missingHostConsent(hosts)).length);
  if (!await permitted()) throw Error("capability_consent_required");
  const service = await capabilityService(context, account, project, registry);
  const operation = await service.installSetup(ids,
    {hosts, settings: {conversation: "English", artifact: "English", ocrLanguages: ["eng", "heb"]}}, hosts.includes(copilotAgentHost) ? "desktop-first-project-v2" : "desktop-first-project-v1", false,
    async plan => {
      if (!await permitted() || plan.totalBytes !== 0 || !plan.releases.some(item => item.id === "editorlm.core")
        || !hosts.every(host => plan.releases.some(item => item.id === agentHosts[host].providerId))
        || !plan.releases.every(item => ids.includes(item.id) && !item.assets.length)
        || plan.releases.some(item => item.components.some(component => component.type === "provider"
          ? !hosts.some(host => item.id === agentHosts[host].providerId && component.config?.host === host)
          : !["managed-skills", "project-assets"].includes(component.type)))) return false;
      await acceptHostConsent(hosts);
      return true;
    }, true);
  await context.workspaceState.update("editorlm.capabilityOperation", operation.operationId);
  await service.verifySetupWhenSettled(operation.operationId);
}

/** Complete a website-approved setup only on the operator-created first folder. */
export async function startApprovedCloudStarter(context: vscode.ExtensionContext, account: EditorLmAccountService,
  project: string, registry: string): Promise<boolean> {
  if (project !== "/srv/editorlm/user/Documents/project1" || !vscode.workspace.isTrusted
    || vscode.workspace.workspaceFolders?.length !== 1 || activeCapabilityPanel
    || context.workspaceState.get("editorlm.capabilityOperation") || context.globalState.get(pendingSetupKey)) return false;
  const subject = await account.approvedStarterOwner();
  if (!subject || !isGeneratedCloudStarter(project, subject)) return false;
  const initial = await readProjectCapabilities(project);
  const settings = await readProjectSettings(project);
  if (initial.hosts.length || Object.keys(initial.enabled).length || initial.pendingReload || initial.lastOperationId
    || !settings || settings.conversation !== "English" || settings.artifact !== "English") return false;
  const hosts = [...cloudStarterHosts];
  const ids = ["editorlm.core", ...hosts.map(host => agentHosts[host].providerId)];
  const service = await capabilityService(context, account, project, registry);
  const operation = await service.installSetup(ids, {hosts, settings}, "cloud-first-project-v1", true, async plan => {
    if (!vscode.workspace.isTrusted || vscode.workspace.workspaceFolders?.length !== 1
      || vscode.workspace.workspaceFolders[0].uri.fsPath !== project || activeCapabilityPanel
      || await account.approvedStarterOwner() !== subject || accessTokenSubject(await account.getActiveAccessToken()) !== subject
      || !isGeneratedCloudStarter(project, subject)
      || JSON.stringify(await readProjectCapabilities(project)) !== JSON.stringify(initial)
      || JSON.stringify(await readProjectSettings(project)) !== JSON.stringify(settings)
      || plan.totalBytes !== 0 || plan.releases.length !== ids.length
      || !ids.every(id => plan.releases.some(release => release.id === id && !release.assets.length))
      || plan.releases.some(release => release.components.some(component =>
        component.type === "provider" ? !hosts.some(host => agentHosts[host].providerId === release.id && component.config?.host === host)
          : !["managed-skills", "project-assets"].includes(component.type)))) return false;
    await acceptHostConsent(hosts);
    return true;
  });
  await context.workspaceState.update("editorlm.capabilityOperation", operation.operationId);
  await service.verifySetupWhenSettled(operation.operationId);
  return true;
}

// The launcher alone owns a pending native install. Prepare its MCP and
// project assets now, but keep the assistant unavailable until VS Code has
// actually registered the expected version. Never infer a queue from a
// missing/disabled extension, or skip a newly declared runtime dependency.
async function preparingDesktopExtension(id: string): Promise<boolean> {
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE || !process.env.EDITORLM_DESKTOP_FIRST_AGENT) return false;
  if (id === "openai.codex-audio") {
    const manifest = vscode.extensions.getExtension("openai.chatgpt")?.packageJSON;
    const deps = manifest?.extensionDependencies ?? [];
    return Array.isArray(deps) && !deps.some(dep => typeof dep === "string" && dep.toLowerCase() === id);
  }
  if (!process.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS?.split(",").includes(id) ||
      vscode.extensions.getExtension(id)) return false;
  return (await desktopAgentStatus()).some(item => item.id === id && item.phase !== "ready" && item.phase !== "failed");
}

// Called only inside the already approved provider installation. Startup
// checks and the Settings preview must never start a marketplace request.
async function addSelectedDesktopAgent(host: AgentHost, show?: (message?: string) => void): Promise<void> {
  const selected = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  const item = agentHosts[host];
  if (!process.env.EDITORLM_DESKTOP_SESSION_FILE || !selected ||
      selected.split(",").includes(item.extensionId.toLowerCase())) return;
  const he = getInterfaceLocale() === "he";
  const title = he ? `מכינים את ${item.label}` : `Setting up ${item.label}`;
  try {
    await vscode.window.withProgress({location:vscode.ProgressLocation.Window, title}, async progress => {
      await addDesktopAgent(host, (step, percent) => {
        const message = assistantProgressText(step, percent, he);
        progress.report({message});
        show?.(`${title} · ${message}`);
      });
    });
  } finally { show?.(); }
  // Remember only this profile's successful choices in the current process.
  // The launcher persists them for future sessions. Project selection stays separate.
  const current = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS ?? selected;
  process.env.EDITORLM_DESKTOP_SELECTED_AGENTS = [...new Set([...current.split(","),item.extensionId.toLowerCase()])].join(",");
}

// Use the existing Settings observer. A different project or account must
// never see an in-progress installation from another service instance.
const agentProgress = new WeakMap<CapabilityService, string>();
export async function capabilityService(context: vscode.ExtensionContext, account: EditorLmAccountService, project: string, registry: string): Promise<CapabilityService> {
  if (!vscode.workspace.isTrusted || !await hasUsageConsent()) throw new Error("capability_consent_required");
  const token = await account.getActiveAccessToken();
  const subject = accessTokenSubject(token);
  const scope = JSON.stringify([context.globalStorageUri.fsPath, subject, project]);
  const existing = services.get(scope);
  if (existing) return existing;
  const keys = await readBuildTrust(context.extensionPath);
  const gateway = await capabilityGateway(context, account, subject);
  const service = new CapabilityService({
    root: join(editorLmApplicationDataRoot(), "EditorLM", "capabilities"), project, scope, keys, gateway,
    registerMedicalSource: () => registerMedicalSource(project, {
      capabilityCacheRoot: join(editorLmApplicationDataRoot(), "EditorLM", "capabilities"), extensionRoot: context.extensionPath,
    }),
    tessdata: join(editorLmApplicationDataRoot(), "EditorLM", "runtime", "ocr", "tesseract-5.5.3", "tessdata"),
    verifyOcrLanguage: async language => {
      const runtime = join(editorLmApplicationDataRoot(), "EditorLM", "runtime", "ocr", "tesseract-5.5.3");
      await verifyOcrLanguage(join(runtime, ...(process.platform === "win32" ? ["tesseract.exe"] : ["bin", "tesseract"])), join(runtime, "tessdata"), language);
    },
    requiresConfirmation: async plan => {
      const hosts = plan.releases.flatMap(release => release.components.flatMap(component => component.type === "provider" && component.config?.host ? [component.config.host] : []));
      return !hosts.every(desktopAgentSelected) || (await missingHostConsent(hosts)).length > 0;
    },
    confirm: async plan => {
      const locale = getInterfaceLocale();
      const hosts = plan.releases.flatMap(release => release.components.flatMap(component => component.type === "provider" && component.config?.host ? [component.config.host] : []));
      const missing = await missingHostConsent(hosts);
      const label = locale === "he" ? "התקן ואשר" : "Install and approve";
      const action = await vscode.window.showInformationMessage(`${locale === "he" ? "להתקין יכולות EditorLM?" : "Install EditorLM capabilities?"}\n${plan.releases.map(release => `${release.locales[locale]?.title ?? release.locales[release.defaultLocale].title} ${release.version}`).join("\n")}\n${locale === "he" ? "הורדה" : "Download"}: ${plan.totalBytes.toLocaleString()} bytes\n${locale === "he" ? "פרויקט" : "Project"}: ${project}\n${hostConsentText(missing, locale)}`, { modal: true }, label);
      // Account changes while the modal was open invalidate the approved scope.
      const current = accessTokenSubject(await account.getActiveAccessToken());
      if (action !== label || current !== subject) return false;
      if (missing.length) await acceptHostConsent(missing);
      return true;
    },
    confirmChange: async (action, ids) => {
      const he = getInterfaceLocale() === "he";
      const label = he ? "אשר" : "Confirm";
      const choice = await vscode.window.showWarningMessage(`${he ? "השבת יכולות" : "Disable capabilities"}: ${ids.join(", ")}\n${he ? "פרויקט" : "Project"}: ${project}\n${he ? "קבצים מקוריים וחבילות שמורות יישארו במחשב." : "Original files and cached packages are retained."}`, { modal: true }, label);
      const current = accessTokenSubject(await account.getActiveAccessToken());
      return choice === label && current === subject;
    },
    isHostConfigured: async host => {
      if (!desktopAgentSelected(host)) return false;
      for (const extensionId of hostExtensionIdsForPlatform(host, process.platform, vscode.extensions.getExtension(agentHosts[host].extensionId)?.packageJSON)) {
        if (await preparingDesktopExtension(extensionId)) continue;
        if (!await waitForExtensionRegistration(extensionId, vscodeExtensionRegistry, 10_000)) throw Error(`setup_check:${host}:extension`);
      }
      const command = await findSqliteCapableNodeRuntime({ includeCodexRuntime: host === "codex" }).catch(() => { throw Error(`setup_check:${host}:runtime`); });
      const server = join(context.globalStorageUri.fsPath, "mcp-runtimes", String(context.extension.packageJSON.version), "mcp", "server.js");
      const state = await readProjectCapabilities(project);
      await verifyInstalledHostSetup(host, { command, server, registry, project,
        configPath: hostMcpConfigPath(host, project, join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml")),
        medical: Boolean(state.enabled["medical.il-disability"]),
          verifyNativeRegistration: () => verifyCopilotDefinition(project, command, server, registry) });
      if (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath === project)
        desktopAgentVerified(agentHosts[host].extensionId);
      return true;
    },
    disableHost: async host => {
      switch (host) {
        case "claude-code": await removeTrackedRegistration(host, JSON.stringify([context.globalStorageUri.fsPath, project])); break;
        case "codex": await disableEditorLmMcp(context); break;
          case copilotAgentHost: await disableCopilotMcp(context, project); break;
        default: unhandledAgentHost(host);
      }
    },
    syncHosts: async () => {
      if (desktopAgentSelected(codexAgentHost) && (await readProjectCapabilities(project)).enabled[agentHosts.codex.providerId] && vscode.extensions.getExtension(agentHosts.codex.extensionId)) await applyInstallationMcpRegistration(context, registry);
    },
    installHost: async (host, reason) => {
      // Restoring a project receipt is not permission to expand the current profile.
      if (reason === "rollback" && !desktopAgentSelected(host)) return;
      if ((await missingHostConsent([host])).length) throw new CapabilityContractError("capability_consent_required");
      const extensionId = agentHosts[host].extensionId;
      await installationStep(`${host}.extension`, async () => {
        await addSelectedDesktopAgent(host, message => {
          if (message) agentProgress.set(service, message);
          else agentProgress.delete(service);
        });
        if (host === copilotAgentHost) {
            const chat = vscode.workspace.getConfiguration("chat");
            if (!hostAvailableOnPlatform(copilotAgentHost, process.platform)) throw new CapabilityContractError("copilot_unavailable");
            const enabled = await enableChatForSelectedCopilot({
              globalValue: chat.inspect<boolean>("disableAIFeatures")?.globalValue,
              effectiveDisabled: chat.get<boolean>("disableAIFeatures", false),
              owner: context.globalState.get<ChatSettingOwner>(chatSettingOwnerKey),
              recordOwner: owner => context.globalState.update(chatSettingOwnerKey, owner),
              update: () => chat.update("disableAIFeatures", false, vscode.ConfigurationTarget.Global),
              isDisabled: () => vscode.workspace.getConfiguration("chat").get<boolean>("disableAIFeatures", false),
            });
            if (!enabled) throw new CapabilityContractError("copilot_unavailable");
            // Restoring the owned Chat setting can register the built-in extension asynchronously.
            // Never install or enable an independently disabled Copilot extension here.
            if (!await waitForExtensionRegistration(extensionId, vscodeExtensionRegistry)) throw new CapabilityContractError("copilot_unavailable");
            if (process.env.EDITORLM_DESKTOP_SELECTED_AGENTS)
              await vscode.commands.executeCommand("setContext", "editorlm.copilotSelected", true);
            return;
          }
          const preinstalledOnly = Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE || cloudDocumentsRoot(process.platform, true, homedir()));
          if (preinstalledOnly && await preparingDesktopExtension(extensionId)) return;
          if (preinstalledOnly && !await ensureExtensionRegistration(extensionId, vscodeExtensionRegistry)) {
            throw new CapabilityContractError("provider_installation_pending");
          }
          // Cloud images already contain agents; only registration may be pending.
          // Desktop setup can still install a missing extension with consent.
          for (const requiredExtensionId of hostExtensionIdsForPlatform(host, process.platform, vscode.extensions.getExtension(agentHosts[host].extensionId)?.packageJSON)) {
            if (await preparingDesktopExtension(requiredExtensionId)) continue;
            try {
              const registered = await ensureExtensionRegistration(requiredExtensionId, vscodeExtensionRegistry,
                preinstalledOnly ? undefined : async id => { await vscode.commands.executeCommand("workbench.extensions.installExtension", id); });
              if (!registered) throw new CapabilityContractError("provider_installation_pending");
            } catch (error) { throw new CapabilityContractError("provider_installation_pending", { cause: error }); }
          }
      });
      switch (host) {
        case "codex": await enableEditorLmMcp(context, registry); return;
          case copilotAgentHost: await installationStep(`${host}.registration`, () => applyCopilotMcpRegistration(context, registry, project, true)); return;
        case "claude-code": await installationStep(`${host}.registration`, () => applyClaudeMcpRegistration(context, registry, project, true)); return;
        default: unhandledAgentHost(host);
      }
    },
  });
  services.set(scope, service);
  return service;
}

/** Reconcile Claude's project-local registration on install and every extension activation. */
export async function applyClaudeMcpRegistration(context: vscode.ExtensionContext, registry: string, project: string, approvedInstall = false): Promise<boolean> {
  if (!desktopAgentSelected(claudeAgentHost) || !vscode.workspace.isTrusted || !await hasUsageConsent()
    || (await missingHostConsent([claudeAgentHost])).length) return false;
  const state = await readProjectCapabilities(project);
  if (!state.hosts.includes("claude-code") || !approvedInstall && !state.enabled[agentHosts["claude-code"].providerId]) return false;
  const node = await findSqliteCapableNodeRuntime({ includeCodexRuntime: false });
  const runtime = await installMcpRuntime(context);
  const before = await fsReadOptional(join(project, ".mcp.json"));
  const mode = vscode.workspace.getConfiguration("editorlm", vscode.Uri.file(project)).get<string>("claudeSkillDelivery", "native");
  if (mode !== "native" && mode !== "mcp") throw new Error("claude_guidance_mode_invalid");
  let guidanceChanged = false;
  await trackRegistration({ host: "claude-code", owner: JSON.stringify([context.globalStorageUri.fsPath, project]), extensionPath: context.extensionPath, project }, async () => {
    guidanceChanged = await registerClaudeGuidance(project, { mode, node, loader: join(runtime.serverPath, "..", "claudeGuidance.js"), registry, project });
    return persistClaudeMcpRegistration(project, { type: "stdio", ...portableGuidanceInvocation("mcp") });
  });
  if (guidanceChanged) {
    await refreshManagedProjectAssets(project, await readProjectLayoutVersion(project));
    // On a new desktop project there is no Claude session to restart. Its
    // own help card explains both prompts when the user chooses Claude.
    const firstDesktopInstall = approvedInstall && !before && Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE);
    if (mode === "native" && !firstDesktopInstall) void vscode.window.showInformationMessage(getInterfaceLocale() === "he"
      ? "הנחיות EditorLM נרשמו לקלוד. אשר את ההוק אם קלוד יבקש, והתחל שיחה חדשה להפעלתו."
      : "EditorLM guidance registered for Claude. Approve the hook if Claude requests it, then start a new conversation to activate it.");
  }
  return runtime.changed || guidanceChanged || before !== await fsReadOptional(join(project, ".mcp.json"));
}

async function fsReadOptional(target: string): Promise<string | undefined> {
  try { return await fs.readFile(target, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export async function openCapabilitySetup(context: vscode.ExtensionContext, account: EditorLmAccountService, registry: string, chooseProject?: (beforeOpen: (project: string) => Promise<void>, choice?: SetupFolderChoice) => Promise<boolean>, reusePanel?: vscode.WebviewPanel, newProject = false): Promise<void> {
  if (await account.state() !== "active") throw new Error("capability_account_unavailable");
  if (!vscode.workspace.isTrusted || !await hasUsageConsent()) throw new Error("capability_consent_required");
  const roots = vscode.workspace.workspaceFolders;
  if ((roots?.length ?? 0) > 1 || roots?.length === 1 && roots[0].uri.scheme !== "file") throw new Error("capability_local_folder_required");
  const project = newProject ? undefined : roots?.[0]?.uri.fsPath;
  const documents = cloudDocumentsRoot(process.platform, true, homedir());
  if (project && documents) await prepareSetupFolder(project, [], homedir(), true, cloudProjectRoot(process.platform, true, homedir()));
  if (project) await assertProjectMigrationReady(project);
  const mode = newProject ? "new" : "current";
  if (activeCapabilityPanel && activeCapabilityMode !== mode) activeCapabilityPanel.dispose();
  if (revealCapabilitySetup()) { reusePanel?.dispose(); return; }
  const panel = reusePanel ?? vscode.window.createWebviewPanel("editorlm.capabilities", "EditorLM · Setup", vscode.ViewColumn.Active, { enableScripts: true });
  panel.webview.options = { ...panel.webview.options, enableScripts: true };
  panel.title = "EditorLM · Setup";
  activeCapabilityPanel = panel;
  activeCapabilityMode = mode;
  let catalog: CapabilityRelease[] = [];
  let selectedLocation = documents;
  let selectedExisting: string | undefined;
  let folderTreeSelection = documents;
  let operationId = project ? context.workspaceState.get<string>("editorlm.capabilityOperation") : undefined;
  let operationInspected = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let locale = getInterfaceLocale();
  let firstRefresh = true;
  let draftWrites: Promise<void> = Promise.resolve();
  let operationStartedHere = false;
  let observation = 0;
  let setupService: CapabilityService | undefined;
  let disposed = false;
  let verificationError: string | undefined;
  let lastObservedState: string | undefined;
  let checkingConnection = false;
  let verificationAttempted: string | undefined;
  let completionRevealedFor: string | undefined;
  let showGettingStartedOnDone = false;
  let settingsRevision: string | undefined;
  let transcriptionOrder: { subject: string; first: TranscriptionProviderId; accountRevision: number } | undefined;
  let startupChoice: { subject:string; current:string; hosts:AgentHost[] } | undefined;
  let confirmation: { id: string; resolve: (accepted: boolean) => void } | undefined;
  let firstRun = false;
  let reviewAttempted = false;
  let reviewToken: string | undefined;
  let reviewDraft: PendingCapabilitySetup | undefined;
  let reviewOperation: CapabilityOperation | undefined;
  const status = (text: string) => { void panel.webview.postMessage({ status: text }); };
  function observe(service: CapabilityService, id: string) {
    if (timer) clearInterval(timer);
    const generation = ++observation;
    let polling = false;
    const update = async () => {
      if (polling || checkingConnection || disposed || generation !== observation) return;
      polling = true;
      try {
        let current = await readSetupProgress(service, id);
        if (disposed || generation !== observation) return;
        if ((current.state === "awaiting_host_reload" || current.state === "failed" && current.hosts.some(host => host.pending)) && verificationAttempted !== id) {
          verificationAttempted = id;
          checkingConnection = true;
          void panel.webview.postMessage({ state: "checking_setup", hosts: [] });
          try { await automaticSetupCheck(id, () => service.checkSetup(id)); verificationError = undefined; }
          catch (error) { verificationError = capabilityMessage(error, locale); }
          finally { checkingConnection = false; }
          current = await readSetupProgress(service, id);
        }
        if (checkingConnection || disposed || generation !== observation) return;
        lastObservedState = current.state;
        const hosts = current.hosts;
        if (current.state !== "awaiting_host_reload" && !hosts.some(host => host.pending)) verificationError = undefined;
        const effects = [...new Set(current.externalEffects ?? [])].map(effect => capabilityEffectMessage(effect, locale));
        const failure = current.state === "failed" ? [...(current.failures ?? [])].reverse().find(item => item.phase !== "recovery") ?? current.failures?.at(-1) : undefined;
        void panel.webview.postMessage({ state: current.state,
          agentProgress: current.state === "applying" ? agentProgress.get(service) : undefined,
          canResume: !operationStartedHere && ["awaiting_confirmation", "downloading", "verifying", "applying"].includes(current.state),
          error: current.error ? capabilityMessage(current.error, locale) : verificationError,
          details: [...(failure ? [installationFailureMessage(failure)] : []), ...effects, ...(verificationError ? [verificationError] : []), ...(current.hostError ? [capabilityMessage(current.hostError, locale)] : [])].join("\n"), hosts });
        if ((current.state === "completed" || current.state === "failed" && hosts.some(host => host.pending) && hosts.some(host => host.ready)) && completionRevealedFor !== id) {
          completionRevealedFor = id;
          await revealEditorLmSidebar();
          await showInstalledAgents(hosts.filter(host => host.ready).map(host => host.host), context);
          if (current.state === "completed" && showGettingStartedOnDone && documents) {
            await vscode.commands.executeCommand("workbench.view.explorer");
            await vscode.commands.executeCommand("workbench.files.action.focusFilesExplorer");
            panel.dispose();
            await vscode.commands.executeCommand("editorlm.gettingStarted");
          }
        }
        // Local verification is automatic once per operation; errors require an explicit retry.
        if ((["completed", "cancelled"].includes(current.state) || current.state === "failed" && !hosts.some(host => host.pending)) && timer) { clearInterval(timer); timer = undefined; }
      } catch (error) {
        if (!disposed && generation === observation) status(capabilityMessage(error, locale));
        // A transient status failure must not strand disabled confirmation buttons.
        // Keep observing the same transaction until it reports a terminal state.
      } finally { polling = false; }
    };
    timer = setInterval(() => { void update(); }, 1500);
    void update();
  }
  async function refresh(nextLocale = locale, reloadCatalog = true) {
    locale = nextLocale;
    transcriptionOrder = undefined;
    reviewToken = undefined; reviewDraft = undefined; reviewOperation = undefined;
    const preinstalledAgents = Boolean(cloudDocumentsRoot(process.platform, true, homedir()));
    let defaults: Parameters<typeof capabilitySetupHtml>[3] = { preProject: !project, preinstalledAgents };
    try {
      const subject = accessTokenSubject(await account.getActiveAccessToken());
      const personal = await savedUserSetup(context, account);
      if (personal) defaults = { ...defaults, ids: personal.ids, conversation: personal.conversation, artifact: personal.artifact };
      const storedDraft = readPendingCapabilitySetup(context.globalState.get(pendingSetupKey), subject);
      const draft = storedDraft && pendingSetupMatchesProject(storedDraft, project) ? storedDraft : undefined;
      if (firstRefresh && (draft || personal)) { locale = (draft || personal)!.locale; setInterfaceLocale(locale); }
      firstRefresh = false;
      panel.title = locale === "he" ? "EditorLM · הגדרה" : "EditorLM · Setup";
      if (!project) {
        defaults = { ids: draft?.ids ?? personal?.ids ?? initialProviderIds(), conversation: draft?.conversation ?? personal?.conversation, artifact: draft?.artifact ?? personal?.artifact,
          maintenance: false, revision: preProjectSetupRevision(subject), preProject: true };
        if (reloadCatalog) catalog = await (await capabilityGateway(context, account, subject)).catalog();
        if (!catalog.some(release => release.category === "provider")) throw new CapabilityContractError(process.platform === "linux" ? "capability_platform_unavailable" : "capability_catalog_unavailable");
      } else {
        const service = await capabilityService(context, account, project, registry);
        if (operationId && (!operationInspected || !reviewAttempted)) {
          try {
            const previous = await service.dispatch({ action: "status", operation_id: operationId }) as CapabilityOperation;
            if (previous.state === "awaiting_confirmation" && !previous.approvalDigest && previous.setup) reviewOperation = previous;
            // Completed/cancelled operations must not hide editable settings.
            if (["completed", "cancelled"].includes(previous.state)) operationId = undefined;
          } catch (error) {
            if (error instanceof Error && error.message === "capability_operation_scope_mismatch") operationId = undefined;
            else throw error;
          }
          operationInspected = true;
        }
        const model = await loadCapabilitySetupModel(project, subject, async () => reloadCatalog
          ? await service.dispatch({ action: "catalog" }) as CapabilityRelease[]
          : catalog, localDefaults => {
            defaults = localDefaults;
            if (localDefaults.firstRun && personal) defaults = { ...defaults, ids: personal.ids, conversation: personal.conversation, artifact: personal.artifact };
            if (localDefaults.firstRun && draft) defaults = { ...defaults, ids: draft.ids, conversation: draft.conversation, artifact: draft.artifact };
          });
        defaults = model.defaults;
        if (model.defaults.firstRun && personal) defaults = { ...defaults, ids: personal.ids, conversation: personal.conversation, artifact: personal.artifact };
        firstRun = model.defaults.firstRun;
        if (model.defaults.firstRun && draft) defaults = { ...defaults, ids: draft.ids, conversation: draft.conversation, artifact: draft.artifact };
        else if (draft) await context.globalState.update(pendingSetupKey, undefined);
        catalog = model.catalog;
        if (!reviewAttempted && reviewOperation?.setup) {
          defaults = { ...defaults, ids: reviewOperation.requested.map(item => item.id),
            conversation: reviewOperation.setup.settings.conversation, artifact: reviewOperation.setup.settings.artifact };
          reviewToken = randomUUID();
        } else if (!defaults.incompleteSetup && !operationId && !reviewAttempted && draft && canReviewPendingSetup(draft, project, firstRun, catalog)) {
          reviewDraft = draft; reviewToken = randomUUID();
        }
        if (reviewToken) defaults = { ...defaults, reviewToken };
      }
      defaults.projectLocation = selectedLocation;
      defaults.documentsRoot = documents;
      defaults.existingLocation = selectedExisting;
      defaults.preinstalledAgents = preinstalledAgents;
      defaults.saveUserDefaults = preinstalledAgents;
      defaults.userDefaultsRevision = preProjectSetupRevision(subject);
      if (process.platform === "linux") {
        // Availability is established by authenticated OCR admission, not a local language probe.
        defaults.includedOcrAvailable = false;
        catalog = catalog.filter(release => release.category !== "ocr-language");
      }
      if (!defaults.maintenance) showGettingStartedOnDone = true;
      settingsRevision = defaults.maintenance ? defaults.revision : undefined;
      startupChoice = undefined;
      if (project && settingsRevision && !operationId && !reviewToken && !defaults.incompleteSetup &&
          process.env.EDITORLM_DESKTOP_AGENT_PREFERENCES === "1") {
        const current = await desktopStartupAgents().catch(() => undefined);
        if (current && current.hosts.every(host => catalog.some(item => item.id === agentHosts[host].providerId))) {
          startupChoice = { subject, ...current };
          defaults.startupAgentIds = current.hosts.map(host => agentHosts[host].providerId);
        }
      }
      if (desktopSessionFile() && project && settingsRevision && !firstRun && !operationId && !reviewToken &&
          !defaults.saveUserDefaults && !defaults.preProject && !defaults.incompleteSetup) {
        // An unreadable preference must never be overwritten while editing other project settings.
        const saved = await readTranscriptionSettings(project).catch(() => undefined);
        if (saved) {
          defaults.transcriptionFirst = saved.defaultProvider;
          transcriptionOrder = { subject, first: saved.defaultProvider, accountRevision: account.transcriptionAccountRevision };
        }
      }
      panel.webview.html = capabilitySetupHtml(catalog, "", locale, defaults);
      if (project && operationId && !reviewToken) observe(await capabilityService(context, account, project, registry), operationId);
    } catch (error) {
      reviewToken = undefined; reviewDraft = undefined; reviewOperation = undefined;
      panel.webview.html = capabilitySetupHtml(catalog, capabilityMessage(error, locale), locale, { ...defaults,
        selectionUnavailable: error instanceof CapabilityContractError && error.code === "capability_setup_selection_unavailable" });
    }
  }
  function displayedReleases(ids: string[]) {
    return resolveCapabilityReleases([...new Set(["editorlm.core", ...ids])].map(id => {
      const release = catalog.filter(item => item.id === id).sort((a,b) => compareVersions(b.version, a.version))[0];
      if (!release) throw new CapabilityContractError("capability_setup_selection_unavailable");
      return { id, version: release.version };
    }), catalog, { clientVersion: context.extension.packageJSON.version, os: process.platform as "linux", arch: process.arch as "x64" | "arm64" });
  }
  async function beginSetup(selection: { ids: string[]; hosts: string[]; conversation: string; artifact: string; revision?: string; approved?: boolean }, resumeId?: string, savedDraft?: PendingCapabilitySetup) {
    if (!project) throw new Error("capability_local_folder_required");
    if (!Array.isArray(selection.hosts) || selection.hosts.some((id: unknown) => !agentHostIds.some(host => agentHosts[host].providerId === id))) throw new Error("capability_provider_required");
    const hosts: AgentHost[] = [...new Set<string>(selection.hosts)].map(id => hostFromProviderId(id, "capability_provider_required"));
    if (!Array.isArray(selection.ids) || !selection.ids.every((id: unknown) => typeof id === "string" && catalog.some(release => release.id === id))) throw new Error("capability_request_invalid");
    busy = true;
    try {
      const service = await capabilityService(context, account, project, registry);
      setupService = service;
      const accountSubject = () => account.getActiveAccessToken().then(token => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).sub);
      const approvedSubject = await accountSubject();
      if (savedDraft && !canReviewPendingSetup(readPendingCapabilitySetup(savedDraft, approvedSubject), project, firstRun, catalog)) {
        throw new CapabilityContractError("capability_setup_selection_unavailable");
      }
      if (firstRun && !savedDraft && !resumeId) {
        await context.globalState.update(pendingSetupKey, createPendingCapabilitySetup({ accountSubject: approvedSubject, locale,
          ids: [...new Set(["editorlm.core", ...selection.ids])], hosts, conversation: selection.conversation, artifact: selection.artifact, targetProject: project }));
      }
      if (settingsRevision && !resumeId) {
        const current = await readCapabilitySetupDefaults(project, approvedSubject);
        if (selection.revision !== settingsRevision || current.revision !== settingsRevision) throw new CapabilityContractError("capability_project_changed");
      }
      const directApproval = Boolean(documents && firstRun && !settingsRevision && !resumeId && !savedDraft && selection.approved === true);
      if (directApproval) {
        await approveUserSetup(context.globalState, { accountSubject: approvedSubject, locale,
          ids: [...new Set(["editorlm.core", ...selection.ids])], hosts, conversation: selection.conversation, artifact: selection.artifact }, displayedReleases(selection.ids));
        await acceptHostConsent(hosts);
      }
      service.setSetupConfirmation(async (plan, setup) => {
        if (disposed) return false;
        const missing = await missingHostConsent(hosts);
        const managed = Boolean(cloudDocumentsRoot(process.platform, true, homedir()) || process.env.EDITORLM_DESKTOP_SESSION_FILE);
        const chosen = { accountSubject: approvedSubject, locale, ids: [...new Set(["editorlm.core", ...selection.ids])], hosts,
          conversation: selection.conversation, artifact: selection.artifact };
        const saved = readUserSetup(context.globalState.get(userSetupKey(approvedSubject)), approvedSubject);
        const selected = hosts.every(desktopAgentSelected);
        const reuse = (selected || directApproval) && managed && firstRun && !settingsRevision && missing.length === 0
          && canReuseUserSetupApproval(saved, chosen, plan.releases);
        let directMaintenance = false;
        if (selected && process.env.EDITORLM_DESKTOP_SESSION_FILE && settingsRevision && selection.approved === true
          && !resumeId && !savedDraft && missing.length === 0) {
          try { directMaintenance = matchesDisplayedReleases(displayedReleases(selection.ids), plan.releases); }
          catch { /* An unavailable or changed release requires review. */ }
        }
        const accepted = reuse || directMaintenance || await new Promise<boolean>(resolve => {
          confirmation?.resolve(false);
          confirmation = { id: randomUUID(), resolve };
          void panel.webview.postMessage({ confirmationId: confirmation.id, ...setupConfirmationText(plan, project, missing, locale, setup, catalog) });
        });
        if (!accepted || await accountSubject() !== approvedSubject) return false;
        if (!vscode.workspace.isTrusted) return false;
        if (missing.length) await acceptHostConsent(missing);
        if (managed) await approveUserSetup(context.globalState, chosen, plan.releases);
        const currentDraft = readPendingCapabilitySetup(context.globalState.get(pendingSetupKey), approvedSubject);
        if (currentDraft && pendingSetupMatchesProject(currentDraft, project)) await context.globalState.update(pendingSetupKey, undefined);
        return true;
      });
      const languages = catalog.filter(release => selection.ids.includes(release.id)).flatMap(release => release.components.filter(component => component.type === "ocr-language").map(component => component.config!.language!));
      const currentSettings = await readProjectSettings(project);
      const operation = resumeId ? await service.dispatch({ action: "resume", operation_id: resumeId }) as CapabilityOperation : await service.installSetup([...new Set<string>(["editorlm.core", ...selection.ids])], {
        hosts, settings: { conversation: projectLanguage(selection.conversation), artifact: projectLanguage(selection.artifact), ocrLanguages: settingsRevision ? validateOcrLanguages([...new Set(["eng", "heb", ...languages])]) : setupOcrLanguages(currentSettings?.ocrLanguages, languages) },
      }, randomUUID(), Boolean(settingsRevision));
      operationId = operation.operationId;
      operationStartedHere = true;
      await context.workspaceState.update("editorlm.capabilityOperation", operationId);
      void panel.webview.postMessage({ state: operation.state });
      observe(service, operationId);
    } finally { busy = false; }
  }
  panel.onDidDispose(() => {
    disposed = true; if (activeCapabilityPanel === panel) activeCapabilityPanel = undefined; if (timer) clearInterval(timer); confirmation?.resolve(false); setupService?.setSetupConfirmation(undefined);
    // Closing the page ("Continue in background") must not strand a running setup.
    if (project && operationId && lastObservedState && activeSetupStates.includes(lastObservedState)) {
      const id = operationId, he = locale === "he";
      void (async () => {
        const service = await capabilityService(context, account, project, registry);
        await followSetupInBackground({
          read: () => readSetupProgress(service, id),
          verify: () => automaticSetupCheck(id, () => service.checkSetup(id)),
          panelOpen: () => Boolean(activeCapabilityPanel),
          onCompleted: async hosts => {
            await revealEditorLmSidebar();
            await showInstalledAgents(hosts, context);
            void vscode.window.showInformationMessage(he ? "ההגדרה של EditorLM הושלמה." : "EditorLM setup is complete.");
          },
          onAttention: hosts => {
            void showInstalledAgents(hosts ?? [], context);
            const open = he ? "פתח הגדרות" : "Open Settings";
            void vscode.window.showWarningMessage(he ? "ההגדרה של EditorLM דורשת את תשומת לבך." : "EditorLM setup needs your attention.", open)
              .then(choice => { if (choice === open) void vscode.commands.executeCommand("editorlm.manageCapabilities"); });
          },
          wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
        });
      })().catch(() => { /* A reopened Settings page shows the transaction state. */ });
    }
  });
  panel.webview.onDidReceiveMessage(async message => {
    if (message?.action === "desktopDiagnostics" && process.env.EDITORLM_DESKTOP_SESSION_FILE) {
      await vscode.commands.executeCommand("editorlm.desktopDiagnostics");
      return;
    }
    try {
      if (message.action === "saveTranscriptionOrder") {
        const report = (transcriptionSaved: boolean) => { void panel.webview.postMessage({ transcriptionSaved }); };
        const before = transcriptionOrder;
        const provider = message.provider;
        if (busy || confirmation || operationId || reviewToken || firstRun || !before || !project || !settingsRevision ||
            !isTranscriptionProvider(provider) || provider === before.first || message.previous !== before.first ||
            message.revision !== settingsRevision || Object.keys(message).sort().join() !== "action,previous,provider,revision")
          return report(false);
        const current = () => !disposed && panel.visible && panel.active && transcriptionOrder === before && desktopSessionFile() &&
          vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length === 1 &&
          vscode.workspace.workspaceFolders[0].uri.scheme === "file" && vscode.workspace.workspaceFolders[0].uri.fsPath === project &&
          account.transcriptionAccountRevision === before.accountRevision;
        busy = true;
        try {
          if (!current() || !await hasUsageConsent() || await account.state() !== "active" ||
              accessTokenSubject(await account.getTranscriptionAccessToken()) !== before.subject) return report(false);
          const model = await readCapabilitySetupDefaults(project, before.subject);
          if (!model.maintenance || model.revision !== settingsRevision || !current()) return report(false);
          await setDefaultTranscriptionProvider(project, provider, before.first);
          transcriptionOrder = { ...before, first: provider };
          report(true);
        } catch { report(false); }
        finally { busy = false; }
        return;
      }
      if (message.action === "saveStartupAgents") {
        const report = (startupResult: string, missing?: AgentHost[]) => {
          void panel.webview.postMessage({startupResult, startupHostIds:missing?.map(host => agentHosts[host].providerId)});
        };
        const before = startupChoice;
        if (busy || confirmation || operationId) return report("busy");
        if (!before || !project || !settingsRevision || message.confirmed !== true || message.revision !== settingsRevision ||
            !Array.isArray(message.hosts) || !vscode.workspace.isTrusted) return report("changed");
        busy = true;
        try {
          const hosts = message.hosts.map((id: unknown) => agentHostIds.find(host => agentHosts[host].providerId === id));
          if (!isAgentHostList(hosts, {allowEmpty:false, duplicates:"reject", maxLength:agentHostIds.length}) ||
              !hosts.every(host => catalog.some(item => item.id === agentHosts[host].providerId))) return report("changed");
          // A launch preference never accepts new provider terms or installs tools.
          const missing = await missingHostConsent(hosts);
          if (missing.length) return report("consent", missing);
          const currentSubject = accessTokenSubject(await account.getActiveAccessToken());
          if (disposed || startupChoice !== before || !vscode.workspace.isTrusted || !panel.visible ||
              vscode.workspace.workspaceFolders?.length !== 1 || vscode.workspace.workspaceFolders[0].uri.fsPath !== project ||
              before.subject !== currentSubject) return report("changed");
          const next = await saveDesktopStartupAgents(before.current, hosts);
          if (typeof next === "string") return report(next);
          if (next.missing) return report("missing", next.missing);
          startupChoice = {subject:before.subject, ...next};
          report("saved");
        } catch { report("changed"); }
        finally { busy = false; }
        return;
      }
      if (message.action === "saveDraft") {
        if (busy || confirmation || project && !cloudDocumentsRoot(process.platform, true, homedir())) return;
        const write = draftWrites.then(async () => {
          const subject = accessTokenSubject(await account.getActiveAccessToken());
          const draft = preProjectDraftFromSelection({ ...message, revision: message.userDefaultsRevision ?? message.revision }, subject, catalog);
          if (cloudDocumentsRoot(process.platform, true, homedir())) await saveUserSetup(context.globalState, draft);
          if (!project) await context.globalState.update(pendingSetupKey, draft);
          if (!disposed && locale !== draft.locale) {
            setInterfaceLocale(draft.locale);
            await refresh(draft.locale, false);
          }
        });
        draftWrites = write.catch(() => {});
        await write;
        return;
      }
      // A folder handoff must not be overwritten by an earlier checkbox write.
      await draftWrites;
      if (message.action === "dismiss") {
        panel.dispose(); // Same as closing the tab; not installation completion.
        await revealEditorLmSidebar();
        return;
      }
      if (message.action === "close") {
        panel.dispose(); // Done closes only the setup tab, not the EditorLM sidebar.
        await revealEditorLmSidebar();
        if (showGettingStartedOnDone) {
          await vscode.commands.executeCommand("editorlm.gettingStarted");
          if (lastObservedState === "completed" && cloudDocumentsRoot(process.platform, true, homedir()))
            await vscode.commands.executeCommand("editorlm.setupAgentsReady");
        }
        return;
      }
      if (message.action === "ready") {
        if (reviewToken && message.reviewToken === reviewToken && !reviewAttempted && !busy) {
          reviewAttempted = true;
          const draft = reviewDraft, previous = reviewOperation;
          try {
            if (previous?.setup) await beginSetup({ ids: previous.requested.map(item => item.id), hosts: previous.setup.hosts.map(host => agentHosts[host].providerId),
              conversation: previous.setup.settings.conversation, artifact: previous.setup.settings.artifact }, previous.operationId);
            else if (draft) await beginSetup({ ids: draft.ids, hosts: draft.hosts.map(host => agentHosts[host].providerId), conversation: draft.conversation, artifact: draft.artifact }, undefined, draft);
          } catch (error) { void panel.webview.postMessage({ reviewFailed: capabilityMessage(error, locale) }); }
          return;
        }
        if (operationId && project) observe(await capabilityService(context, account, project, registry), operationId);
        return;
      }
      if (message.action === "confirmSetup") {
        if (confirmation && message.confirmationId === confirmation.id) { const pending = confirmation; confirmation = undefined; pending.resolve(message.accepted === true); }
        return;
      }
      if (message.action === "locale") {
        if (confirmation || busy || reviewToken && !reviewAttempted) return;
        locale = message.locale === "he" ? "he" : "en";
        await saveDesktopLocalePreference(context, account, locale);
        setInterfaceLocale(locale);
        await refresh(locale, false);
        return;
      }
      if (message.action === "catalog") { if (!confirmation && !busy) await refresh(message.locale === "he" ? "he" : "en"); return; }
      // Desktop settings: open an assistant's own panel (its sign-in lives there) or the Office settings.
      if (message.action === "focusAgent") { if (isAgentHost(message.host)) await vscode.commands.executeCommand("editorlm.focusAgent", message.host); return; }
      if (message.action === "officeSettings") { await vscode.commands.executeCommand("workbench.action.openSettings", "editorlm.office"); return; }
      if (busy) return;
      if (message.action === "openAgentExtension") {
        const currentRoots = vscode.workspace.workspaceFolders;
        const currentProject = currentRoots?.length === 1 && currentRoots[0].uri.scheme === "file" ? currentRoots[0].uri.fsPath : undefined;
        await openProjectAgentExtension(message.host, project, currentProject,
          extensionId => vscode.commands.executeCommand("extension.open", extensionId));
        return;
      }
      if (message.action === "configureCopilot") {
        if (!project || !operationId) throw Error("capability_not_ready");
        busy = true;
        try {
          const service = await capabilityService(context, account, project, registry);
          const hosts = await service.hostStatus(operationId);
          const roots = vscode.workspace.workspaceFolders;
          const configured = await openCopilotSetup({ project,
            currentProject: roots?.length === 1 && roots[0].uri.scheme === "file" ? roots[0].uri.fsPath : undefined,
            pending: hosts.some(host => host.host === copilotAgentHost && host.pending),
            commands: () => vscode.commands.getCommands(true),
            execute: (command, ...args) => vscode.commands.executeCommand(command, ...args),
          });
          if (configured && await waitForExtensionRegistration(agentHosts[copilotAgentHost].extensionId, vscodeExtensionRegistry)) {
            const operation = await service.dispatch({ action: "resume", operation_id: operationId }) as { operationId: string };
            operationId = operation.operationId;
            operationStartedHere = true;
            await context.workspaceState.update("editorlm.capabilityOperation", operationId);
          }
          observe(service, operationId);
        } finally { busy = false; }
        return;
      }
      if (["openSetupLocations", "browseSetupLocation", "selectSetupLocation", "createSetupLocation", "deleteSetupLocation"].includes(message.action)) {
        if (project || !documents || confirmation || !Number.isSafeInteger(message.requestId)) return;
        busy = true;
        const existing = message.folderMode === "existing";
        try {
          const root = documents;
          const subject = accessTokenSubject(await account.getActiveAccessToken());
          if (!subject) throw Error("capability_auth_required");
          let focus = message.action === "openSetupLocations" ? (existing ? selectedExisting : selectedLocation) ?? documents : message.path;
          let removed: string | undefined;
          if (message.action === "createSetupLocation") focus = await createSetupLocation(root, message.path, message.name, existing);
          if (message.action === "deleteSetupLocation") {
            focus = await deleteSetupLocation(root, message.path);
            removed = message.path;
            if (selectedExisting === removed) selectedExisting = undefined;
            if (selectedLocation === removed) selectedLocation = focus;
          }
          const branch = await inspectSetupLocation(root, focus, existing);
          const select = message.action !== "browseSetupLocation";
          if (select) {
            folderTreeSelection = branch.path;
            if (branch.canSelect) {
              if (existing) selectedExisting = branch.path;
              else selectedLocation = branch.path;
            }
          }
          const selected = folderTreeSelection ?? documents;
          const branches = new Map((await setupLocationBranches(root, selected, existing)).map(row => [row.path, row]));
          for (const row of await setupLocationBranches(root, branch.path, existing)) branches.set(row.path, row);
          if (disposed || accessTokenSubject(await account.getActiveAccessToken()) !== subject) throw Error("capability_account_changed");
          void panel.webview.postMessage({ folderMode: existing ? "existing" : "new",
            ...(select ? { location: (existing ? selectedExisting : selectedLocation) ?? "" } : {}),
            folderTree: { requestId: message.requestId, selected, branches: [...branches.values()], removed, reset: message.action === "openSetupLocations" } });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : "");
          const text = code === "EEXIST" ? ["A folder with this name already exists.", "כבר קיימת תיקייה בשם זה."]
            : ["ENOTEMPTY", "project_folder_not_empty"].includes(code) ? ["Only empty folders can be deleted.", "אפשר למחוק רק תיקיות ריקות."]
            : ["The folder could not be selected or changed. Refresh the tree and try again.", "לא ניתן לבחור או לשנות את התיקייה. רענן את העץ ונסה שוב."];
          void panel.webview.postMessage({ folderTree: { requestId: message.requestId, error: text[locale === "he" ? 1 : 0] } });
        } finally { busy = false; }
        return;
      }
      if (message.action === "chooseLocation") {
        if (project || !documents) return;
        busy = true;
        try {
          const existing = message.folderMode === "existing";
          const selected = await vscode.window.showOpenDialog({ defaultUri: vscode.Uri.file(selectedLocation ?? documents),
            canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
            title: locale === "he" ? "בחירת תיקייה" : "Choose folder",
            openLabel: existing ? (locale === "he" ? "פתח תיקיית פרויקט" : "Open project folder") : (locale === "he" ? "בחר מיקום" : "Select location") });
          if (selected?.[0]?.scheme === "file") {
            if (existing) selectedExisting = await prepareSetupFolder(selected[0].fsPath, [], homedir(), true, cloudProjectRoot(process.platform, true, homedir()));
            else {
              const branch = await inspectSetupLocation(documents, selected[0].fsPath, false);
              if (!branch.canSelect) throw Error("project_folder_protected");
              selectedLocation = branch.path;
            }
            void panel.webview.postMessage({ location: selected[0].fsPath, folderMode: existing ? "existing" : "new" });
          }
        } catch (error) { void panel.webview.postMessage({ folderError: capabilityMessage(error, locale) }); }
        finally { busy = false; }
        return;
      }
      if (message.action === "chooseProject") {
        busy = true;
        try {
        if (project || !chooseProject) throw new Error("capability_local_folder_required");
        if (!Array.isArray(message.hosts) || message.hosts.some((id: unknown) => !agentHostIds.some(host => agentHosts[host].providerId === id))) throw new Error("capability_provider_required");
        if (!Array.isArray(message.ids) || !message.ids.every((id: unknown) => typeof id === "string" && catalog.some(release => release.id === id))) throw new Error("capability_request_invalid");
        if (!message.hosts.every((id: string) => message.ids.includes(id))) throw new Error("capability_provider_required");
        const subject = accessTokenSubject(await account.getActiveAccessToken());
        const hosts: AgentHost[] = [...new Set<string>(message.hosts)].map(id => hostFromProviderId(id, "capability_provider_required"));
        const draft: PendingCapabilitySetup = createPendingCapabilitySetup({ accountSubject: subject, locale,
          ids: [...new Set<string>(["editorlm.core", ...message.ids])], hosts, conversation: message.conversation, artifact: message.artifact });
        if (cloudDocumentsRoot(process.platform, true, homedir())) await saveUserSetup(context.globalState, draft);
        if (disposed) return;
        const unified = Boolean(documents && message.approved === true);
        const folderChoice: SetupFolderChoice | undefined = !unified ? undefined : message.folderMode === "existing"
          ? { path: selectedExisting } : { parent: selectedLocation, name: message.projectName };
        if (unified && message.folderMode === "existing" && !selectedExisting) throw Error("project_folder_invalid");
        const approvedReleases = unified ? displayedReleases(draft.ids) : undefined;
        if (!await chooseProject(async targetProject => {
          if (disposed || accessTokenSubject(await account.getActiveAccessToken()) !== subject) throw Error("capability_account_changed");
          const existing = await hasExistingEditorLmProject(targetProject) && !await readPartialSetup(targetProject);
          if (!existing && approvedReleases) {
            await approveUserSetup(context.globalState, draft, approvedReleases);
            await acceptHostConsent(hosts);
          }
          await context.globalState.update(pendingSetupKey, existing ? undefined : createPendingCapabilitySetup({ ...draft, targetProject }));
          await context.globalState.update(existingProjectHandoffKey, existing ? { accountSubject: subject, targetProject, createdAt: Date.now(), locale } : undefined);
        }, folderChoice)) {
          void panel.webview.postMessage({ resumeChoices: true });
        }
        }
        catch (error) { void panel.webview.postMessage({ folderError: capabilityMessage(error, locale) }); }
        finally { busy = false; }
        return;
      }
      if (["resume", "repair", "update", "disable"].includes(message.action)) {
        if (!project) throw new Error("capability_local_folder_required");
        busy = true;
        try {
          const service = await capabilityService(context, account, project, registry);
          if (message.action === "resume" && !operationId) throw new Error("capability_no_operation");
          const operation = await service.dispatch(message.action === "resume" ? { action: "resume", operation_id: operationId } : {
            action: message.action, ids: message.ids, idempotency_key: randomUUID(),
          }) as { operationId: string };
          operationId = operation.operationId;
          operationStartedHere = true;
          await context.workspaceState.update("editorlm.capabilityOperation", operationId);
          observe(service, operationId);
        } finally { busy = false; }
        return;
      }
      if (message.action === "deselectHost") {
        if (!project) throw new Error("capability_local_folder_required");
        if (!operationId) throw Error("capability_no_operation");
        if (!isAgentHost(message.host)) throw Error("capability_request_invalid");
        const service = await capabilityService(context, account, project, registry);
        const hosts = await service.hostStatus(operationId);
        if (hosts.find(item => item.host === message.host)?.pending) {
          operationId = await service.deselectPendingHost(operationId, message.host);
          await context.workspaceState.update("editorlm.capabilityOperation", operationId);
        }
        else {
          const operation = await service.dispatch({ action: "disable", ids: [`provider.${message.host}`], idempotency_key: randomUUID() }) as { operationId: string };
          operationId = operation.operationId;
          await context.workspaceState.update("editorlm.capabilityOperation", operationId);
        }
        observe(service, operationId);
        return;
      }
      if (message.action === "verify") {
        if (!project) throw new Error("capability_local_folder_required");
        if (!operationId) throw new Error("capability_not_ready");
        const service = await capabilityService(context, account, project, registry);
        busy = true;
        checkingConnection = true;
        verificationAttempted = operationId;
        void panel.webview.postMessage({ state: "checking_setup", hosts: [] });
        try {
          await service.checkSetup(operationId);
          verificationError = undefined;
        } catch (error) {
          verificationError = capabilityMessage(error, locale);
        } finally { checkingConnection = false; busy = false; }
        observe(service, operationId);
        return;
      }
      if (message.action !== "install") return;
      reviewAttempted = true;
      await beginSetup({ ...message, approved: Boolean(process.env.EDITORLM_DESKTOP_SESSION_FILE && settingsRevision) });
    } catch (error) { status(capabilityMessage(error, locale)); }
  });
  await refresh();
}
