import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { CapabilityService } from "../capabilities/service.js";
import { readBuildTrust } from "../capabilities/trust.js";
import { CapabilityGatewayClient } from "../gateway/capabilityGatewayClient.js";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import { editorLmApplicationDataRoot, hasUsageConsent, missingHostConsent, acceptHostConsent } from "../core/usageConsent.js";
import { installMcpRuntime } from "./mcpRuntime.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";
import { claudeMcpRegistration } from "./claudeMcpConfig.js";
import { persistClaudeMcpRegistration } from "./claudeMcpRegistration.js";
import { enableEditorLmMcp, disableEditorLmMcp, applyInstallationMcpRegistration } from "./codexMcpRegistration.js";
import { capabilitySetupHtml } from "../ui/capabilitySetup.js";
import { projectLanguage, setupOcrLanguages } from "../core/languages.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { readProjectCapabilities, writeProjectCapabilities, type AgentHost } from "../capabilities/projectState.js";
import { randomUUID, createHash } from "node:crypto";
import { CapabilityContractError, type CapabilityRelease } from "../capabilities/contracts.js";
import { capabilityMessage, capabilityEffectMessage, hostConsentText } from "../ui/capabilityMessages.js";
import { verifyOcrLanguage } from "./ocrReadiness.js";
import { trackRegistration, removeTrackedRegistration } from "./registrationInventory.js";
import { readAgentReadiness } from "../core/agentReadiness.js";
import { accessTokenSubject } from "../gateway/accountIdentity.js";

const services = new Map<string, CapabilityService>();
export async function capabilityService(context: vscode.ExtensionContext, account: EditorLmAccountService, project: string, registry: string): Promise<CapabilityService> {
  if (!vscode.workspace.isTrusted || !await hasUsageConsent()) throw new Error("capability_consent_required");
  const token = await account.getActiveAccessToken();
  const subject = accessTokenSubject(token);
  const scope = JSON.stringify([context.globalStorageUri.fsPath, subject, project]);
  const existing = services.get(scope);
  if (existing) return existing;
  const keys = await readBuildTrust(context.extensionPath);
  const gateway = new CapabilityGatewayClient({ serviceUrl: vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", ""),
    sessionProvider: {
      getActiveAccessToken: async (forceRefresh?: boolean) => {
        const current = await account.getActiveAccessToken(forceRefresh);
        if (accessTokenSubject(current) !== subject) throw new CapabilityContractError("capability_account_changed");
        return current;
      },
    }, trustedKeys: keys,
    target: { os: process.platform as "win32" | "darwin", arch: process.arch as "x64" | "arm64", clientVersion: String(context.extension.packageJSON.version) },
  });
  const service = new CapabilityService({
    root: join(editorLmApplicationDataRoot(), "EditorLM", "capabilities"), project, scope, keys, gateway,
    tessdata: join(editorLmApplicationDataRoot(), "EditorLM", "runtime", "ocr", "tesseract-5.5.3", "tessdata"),
    verifyOcrLanguage: async language => {
      const runtime = join(editorLmApplicationDataRoot(), "EditorLM", "runtime", "ocr", "tesseract-5.5.3");
      await verifyOcrLanguage(join(runtime, ...(process.platform === "win32" ? ["tesseract.exe"] : ["bin", "tesseract"])), join(runtime, "tessdata"), language);
    },
    confirm: async plan => {
      const locale = context.globalState.get<string>("editorlm.interfaceLocale", "en");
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
      const he = context.globalState.get<string>("editorlm.interfaceLocale", "en") === "he";
      const label = he ? "אשר" : "Confirm";
      const choice = await vscode.window.showWarningMessage(`${he ? "השבת יכולות" : "Disable capabilities"}: ${ids.join(", ")}\n${he ? "פרויקט" : "Project"}: ${project}\n${he ? "קבצים מקוריים וחבילות שמורות יישארו במחשב." : "Original files and cached packages are retained."}`, { modal: true }, label);
      const current = accessTokenSubject(await account.getActiveAccessToken());
      return choice === label && current === subject;
    },
    isHostReady: async (host, operationId) => {
      if (!vscode.extensions.getExtension(host === "codex" ? "openai.chatgpt" : "anthropic.claude-code")) return false;
      const observed = await readAgentReadiness(join(editorLmApplicationDataRoot(), "EditorLM", "agent-readiness"), project, host);
      return Boolean(observed && (!operationId || observed.operationId === operationId));
    },
    disableHost: async host => {
      if (host === "claude-code") await removeTrackedRegistration("claude-code", JSON.stringify([context.globalStorageUri.fsPath, project]));
      else await disableEditorLmMcp(context);
    },
    syncHosts: async () => {
      if ((await readProjectCapabilities(project)).enabled["provider.codex"] && vscode.extensions.getExtension("openai.chatgpt")) await applyInstallationMcpRegistration(context, registry);
    },
    installHost: async host => {
      if ((await missingHostConsent([host])).length) throw new CapabilityContractError("capability_consent_required");
      const extensionId = host === "codex" ? "openai.chatgpt" : "anthropic.claude-code";
      if (!vscode.extensions.getExtension(extensionId)) {
        try { await vscode.commands.executeCommand("workbench.extensions.installExtension", extensionId); }
        catch { throw new CapabilityContractError("provider_installation_pending"); }
      }
      if (!vscode.extensions.getExtension(extensionId)) throw new CapabilityContractError("provider_installation_pending");
      if (host === "codex") { await enableEditorLmMcp(context, registry); return; }
      await applyClaudeMcpRegistration(context, registry, project, true);
    },
  });
  services.set(scope, service);
  return service;
}

/** Reconcile Claude's project-local registration on install and every extension activation. */
export async function applyClaudeMcpRegistration(context: vscode.ExtensionContext, registry: string, project: string, approvedInstall = false): Promise<boolean> {
  const state = await readProjectCapabilities(project);
  if (!state.hosts.includes("claude-code") || !approvedInstall && !state.enabled["provider.claude-code"]) return false;
  const node = await findSqliteCapableNodeRuntime({ includeCodexRuntime: false });
  const runtime = await installMcpRuntime(context);
  const before = await fsReadOptional(join(project, ".mcp.json"));
  await trackRegistration({ host: "claude-code", owner: JSON.stringify([context.globalStorageUri.fsPath, project]), extensionPath: context.extensionPath, project },
    () => persistClaudeMcpRegistration(project, claudeMcpRegistration(node, runtime.serverPath, registry, project)));
  return runtime.changed || before !== await fsReadOptional(join(project, ".mcp.json"));
}

async function fsReadOptional(target: string): Promise<string | undefined> {
  try { return await fs.readFile(target, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export async function openCapabilitySetup(context: vscode.ExtensionContext, account: EditorLmAccountService, registry: string): Promise<void> {
  if (await account.state() !== "active") throw new Error(capabilityMessage("capability_account_unavailable", context.globalState.get<string>("editorlm.interfaceLocale", "en")));
  const roots = vscode.workspace.workspaceFolders;
  if (roots?.length !== 1 || roots[0].uri.scheme !== "file") throw new Error(capabilityMessage("capability_local_folder_required", context.globalState.get<string>("editorlm.interfaceLocale", "en")));
  const project = roots[0].uri.fsPath;
  const panel = vscode.window.createWebviewPanel("editorlm.capabilities", "EditorLM · Setup & capabilities", vscode.ViewColumn.Active, { enableScripts: true });
  let catalog: CapabilityRelease[] = [];
  let operationId = context.workspaceState.get<string>("editorlm.capabilityOperation");
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let locale = context.globalState.get<string>("editorlm.interfaceLocale", "en");
  let setupService: CapabilityService | undefined;
  let disposed = false;
  let confirmation: { id: string; resolve: (accepted: boolean) => void } | undefined;
  const status = (text: string) => { void panel.webview.postMessage({ status: text }); };
  function observe(service: CapabilityService, id: string) {
    if (timer) clearInterval(timer);
    const update = async () => {
      try {
        const current = await service.dispatch({ action: "status", operation_id: id }) as { state: string; error?: string; externalEffects?: string[] };
        const hosts = await service.hostStatus(id);
        const effects = [...new Set(current.externalEffects ?? [])].map(effect => capabilityEffectMessage(effect, locale));
        void panel.webview.postMessage({ state: current.state,
          error: current.error ? [capabilityMessage(current.error, locale), ...effects].join("\n") : undefined, hosts });
        // Readiness can change after a native sign-in while this page stays open.
        if ((["completed", "cancelled"].includes(current.state) || current.state === "failed" && !hosts.some(host => host.pending)) && timer) { clearInterval(timer); timer = undefined; }
      } catch (error) { status(capabilityMessage(error, locale)); if (timer) clearInterval(timer); timer = undefined; }
    };
    timer = setInterval(() => { void update(); }, 1500);
    void update();
  }
  async function refresh(nextLocale = locale, reloadCatalog = true) {
    locale = nextLocale;
    let defaults: Parameters<typeof capabilitySetupHtml>[3] = {};
    try {
      const service = await capabilityService(context, account, project, registry);
      const state = await readProjectCapabilities(project);
      const settings = await readProjectSettings(project);
      const subject = JSON.parse(Buffer.from((await account.getActiveAccessToken()).split(".")[1], "base64url").toString("utf8")).sub;
      const revision = createHash("sha256").update(JSON.stringify([subject, project, state, settings])).digest("hex");
      defaults = { ids: [...Object.keys(state.enabled), ...state.hosts.map(host => `provider.${host}`)], conversation: settings?.conversation, artifact: settings?.artifact, maintenance: Object.keys(state.enabled).length > 0 && !state.pendingReload, revision };
      if (reloadCatalog) catalog = await service.dispatch({ action: "catalog" }) as CapabilityRelease[];
      panel.webview.html = capabilitySetupHtml(catalog, "", locale, defaults);
      if (operationId) observe(service, operationId);
    } catch (error) {
      panel.webview.html = capabilitySetupHtml(catalog, capabilityMessage("capability_catalog_unavailable", locale), locale, defaults);
    }
  }
  panel.onDidDispose(() => { disposed = true; if (timer) clearInterval(timer); confirmation?.resolve(false); setupService?.setSetupConfirmation(undefined); });
  panel.webview.onDidReceiveMessage(async message => {
    try {
      if (message.action === "ready") {
        if (operationId) observe(await capabilityService(context, account, project, registry), operationId);
        return;
      }
      if (message.action === "confirmSetup") {
        if (confirmation && message.confirmationId === confirmation.id) { const pending = confirmation; confirmation = undefined; pending.resolve(message.accepted === true); }
        return;
      }
      if (message.action === "locale") {
        if (confirmation) return;
        locale = message.locale === "he" ? "he" : "en";
        await context.globalState.update("editorlm.interfaceLocale", locale);
        await refresh(locale, false);
        return;
      }
      if (message.action === "catalog") { if (!confirmation) await refresh(message.locale === "he" ? "he" : "en"); return; }
      if (busy) return;
      if (["resume", "repair", "update", "disable"].includes(message.action)) {
        busy = true;
        try {
          const service = await capabilityService(context, account, project, registry);
          if (message.action === "resume" && !operationId) throw new Error("capability_no_operation");
          const operation = await service.dispatch(message.action === "resume" ? { action: "resume", operation_id: operationId } : {
            action: message.action, ids: message.ids, idempotency_key: randomUUID(),
          }) as { operationId: string };
          operationId = operation.operationId;
          await context.workspaceState.update("editorlm.capabilityOperation", operationId);
          observe(service, operationId);
        } finally { busy = false; }
        return;
      }
      if (message.action === "deselectHost") {
        if (!operationId) throw Error("capability_no_operation");
        if (message.host !== "codex" && message.host !== "claude-code") throw Error("capability_request_invalid");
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
        if (!operationId) throw new Error("capability_not_ready");
        const service = await capabilityService(context, account, project, registry);
        await service.completeSetup(operationId);
        observe(service, operationId);
        return;
      }
      if (message.action !== "install") return;
      if (!Array.isArray(message.hosts) || !message.hosts.length || message.hosts.some((id: unknown) => id !== "provider.codex" && id !== "provider.claude-code")) throw new Error("capability_provider_required");
      const hosts: AgentHost[] = [...new Set<string>(message.hosts)].map(id => id === "provider.codex" ? "codex" : "claude-code");
      if (!Array.isArray(message.ids) || !message.ids.every((id: unknown) => typeof id === "string" && catalog.some(release => release.id === id))) throw new Error("capability_request_invalid");
      busy = true;
      try {
        const service = await capabilityService(context, account, project, registry);
        setupService = service;
        const accountSubject = () => account.getActiveAccessToken().then(token => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).sub);
        const approvedSubject = await accountSubject();
        service.setSetupConfirmation(async plan => {
          if (disposed) return false;
          const missing = await missingHostConsent(hosts);
          const accepted = await new Promise<boolean>(resolve => {
            confirmation?.resolve(false);
            confirmation = { id: randomUUID(), resolve };
            const summary = plan.releases.map(release => `${release.locales[locale]?.title ?? release.locales[release.defaultLocale].title} · ${release.version}`).join("\n")
              + `\n${locale === "he" ? "הורדה" : "Download"}: ${plan.totalBytes.toLocaleString()} bytes\n${locale === "he" ? "פרויקט" : "Project"}: ${project}\n${hostConsentText(missing, locale)}`;
            void panel.webview.postMessage({ confirmationId: confirmation.id, summary });
          });
          if (!accepted || await accountSubject() !== approvedSubject) return false;
          if (missing.length) await acceptHostConsent(missing);
          return true;
        });
        const languages = catalog.filter(release => message.ids.includes(release.id)).flatMap(release => release.components.filter(component => component.type === "ocr-language").map(component => component.config!.language!));
        const currentSettings = await readProjectSettings(project);
        const operation = await service.installSetup([...new Set<string>(["editorlm.core", ...message.ids])], {
          hosts, settings: { conversation: projectLanguage(message.conversation), artifact: projectLanguage(message.artifact), ocrLanguages: setupOcrLanguages(currentSettings?.ocrLanguages, languages) },
        }, randomUUID());
        operationId = operation.operationId;
        await context.workspaceState.update("editorlm.capabilityOperation", operationId);
        void panel.webview.postMessage({ state: operation.state });
        observe(service, operationId);
      } finally { busy = false; }
    } catch (error) { status(capabilityMessage(error, locale)); }
  });
  await refresh();
}
