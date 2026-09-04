import * as vscode from "vscode";
import { join } from "node:path";
import { CapabilityService } from "../capabilities/service.js";
import { readBuildTrust } from "../capabilities/trust.js";
import { CapabilityGatewayClient } from "../gateway/capabilityGatewayClient.js";
import type { EditorLmAccountService } from "../gateway/accountService.js";
import { editorLmApplicationDataRoot, hasUsageConsent } from "../core/usageConsent.js";
import { installMcpRuntime } from "./mcpRuntime.js";
import { findSqliteCapableNodeRuntime } from "./nodeRuntime.js";
import { claudeMcpRegistration } from "./claudeMcpConfig.js";
import { persistClaudeMcpRegistration } from "./claudeMcpRegistration.js";
import { enableEditorLmMcp, disableEditorLmMcp, applyInstallationMcpRegistration } from "./codexMcpRegistration.js";
import { capabilitySetupHtml } from "../ui/capabilitySetup.js";
import { projectLanguage, setupOcrLanguages } from "../core/languages.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { readProjectCapabilities, writeProjectCapabilities, type AgentHost } from "../capabilities/projectState.js";
import { randomUUID } from "node:crypto";
import type { CapabilityRelease } from "../capabilities/contracts.js";
import { verifyOcrLanguage } from "./ocrReadiness.js";
import { trackRegistration, removeTrackedRegistration } from "./registrationInventory.js";
import { readAgentReadiness } from "../core/agentReadiness.js";

const services = new Map<string, CapabilityService>();
export async function capabilityService(context: vscode.ExtensionContext, account: EditorLmAccountService, project: string, registry: string): Promise<CapabilityService> {
  if (!vscode.workspace.isTrusted || !await hasUsageConsent()) throw new Error("Complete workspace trust and EditorLM usage consent first.");
  const token = await account.getActiveAccessToken();
  const subject = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).sub;
  if (typeof subject !== "string" || !subject) throw new Error("capability_account_unavailable");
  const scope = JSON.stringify([context.globalStorageUri.fsPath, subject, project]);
  const existing = services.get(scope);
  if (existing) return existing;
  const keys = await readBuildTrust(context.extensionPath);
  const gateway = new CapabilityGatewayClient({ serviceUrl: vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", ""),
    sessionProvider: account, trustedKeys: keys,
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
      const action = await vscode.window.showInformationMessage(`Install EditorLM capabilities?\n${plan.releases.map(release => `${release.id} ${release.version}`).join("\n")}\nDownload: ${plan.totalBytes.toLocaleString()} bytes.\nProject: ${project}`, { modal: true }, "Install");
      // Account changes while the modal was open invalidate the approved scope.
      const current = JSON.parse(Buffer.from((await account.getActiveAccessToken()).split(".")[1], "base64url").toString("utf8")).sub;
      return action === "Install" && current === subject;
    },
    confirmChange: async (action, ids) => {
      const choice = await vscode.window.showWarningMessage(`${action}: ${ids.join(", ")}\nProject: ${project}\nOriginal files and cached packages are retained.`, { modal: true }, "Confirm");
      const current = JSON.parse(Buffer.from((await account.getActiveAccessToken()).split(".")[1], "base64url").toString("utf8")).sub;
      return choice === "Confirm" && current === subject;
    },
    isHostReady: async host => {
      if (!vscode.extensions.getExtension(host === "codex" ? "openai.chatgpt" : "anthropic.claude-code")) return false;
      const state = await readProjectCapabilities(project);
      const observed = Date.parse((await readAgentReadiness(project, host))?.skillLoadedAt ?? "invalid");
      return Number.isFinite(observed) && observed >= Date.parse(state.enabled[`provider.${host}`]?.enabledAt ?? "invalid");
    },
    disableHost: async host => {
      if (host === "claude-code") await removeTrackedRegistration("claude-code", JSON.stringify([context.globalStorageUri.fsPath, project]));
      else await disableEditorLmMcp(context);
    },
    syncHosts: async () => {
      if ((await readProjectCapabilities(project)).hosts.includes("codex") && vscode.extensions.getExtension("openai.chatgpt")) await applyInstallationMcpRegistration(context, registry);
    },
    installHost: async host => {
      const extensionId = host === "codex" ? "openai.chatgpt" : "anthropic.claude-code";
      if (!vscode.extensions.getExtension(extensionId)) await vscode.commands.executeCommand("workbench.extensions.installExtension", extensionId);
      if (!vscode.extensions.getExtension(extensionId)) throw new Error(`provider_installation_pending:${host}:reload VS Code and retry`);
      if (host === "codex") { await enableEditorLmMcp(context, registry); return; }
      const node = await findSqliteCapableNodeRuntime({ includeCodexRuntime: false });
      const runtime = await installMcpRuntime(context);
      await trackRegistration({ host, owner: JSON.stringify([context.globalStorageUri.fsPath, project]), extensionPath: context.extensionPath, project },
        () => persistClaudeMcpRegistration(project, claudeMcpRegistration(node, runtime.serverPath, registry, project)));
    },
  });
  services.set(scope, service);
  return service;
}

export async function openCapabilitySetup(context: vscode.ExtensionContext, account: EditorLmAccountService, registry: string): Promise<void> {
  const roots = vscode.workspace.workspaceFolders;
  if (roots?.length !== 1 || roots[0].uri.scheme !== "file") throw new Error("Open one local project folder per VS Code window.");
  const project = roots[0].uri.fsPath;
  const panel = vscode.window.createWebviewPanel("editorlm.capabilities", "EditorLM · Setup & capabilities", vscode.ViewColumn.Active, { enableScripts: true });
  let catalog: CapabilityRelease[] = [];
  let operationId = context.workspaceState.get<string>("editorlm.capabilityOperation");
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  const status = (text: string) => { void panel.webview.postMessage({ status: text }); };
  function observe(service: CapabilityService, id: string) {
    if (timer) clearInterval(timer);
    const update = async () => {
      try {
        const current = await service.dispatch({ action: "status", operation_id: id }) as { state: string; error?: string };
        status(`${current.state}${current.error ? `: ${current.error}` : ""}`);
        if (["completed", "awaiting_host_reload", "failed", "cancelled"].includes(current.state) && timer) { clearInterval(timer); timer = undefined; }
      } catch (error) { status(String(error)); if (timer) clearInterval(timer); timer = undefined; }
    };
    timer = setInterval(() => { void update(); }, 1500);
    void update();
  }
  async function refresh(locale = "en") {
    try {
      const service = await capabilityService(context, account, project, registry);
      catalog = await service.dispatch({ action: "catalog" }) as CapabilityRelease[];
      const state = await readProjectCapabilities(project);
      const settings = await readProjectSettings(project);
      panel.webview.html = capabilitySetupHtml(catalog, "", locale, { ids: [...Object.keys(state.enabled), ...state.hosts.map(host => `provider.${host}`)], conversation: settings?.conversation, artifact: settings?.artifact });
      if (operationId) observe(service, operationId);
    } catch (error) {
      panel.webview.html = capabilitySetupHtml(catalog, `Catalog unavailable: ${error instanceof Error ? error.message : "Retry later"}. Selections are preserved; no packages were downloaded.`, locale);
    }
  }
  panel.onDidDispose(() => { if (timer) clearInterval(timer); });
  panel.webview.onDidReceiveMessage(async message => {
    try {
      if (message.action === "catalog") { await refresh(message.locale === "he" ? "he" : "en"); return; }
      if (busy) return;
      if (["resume", "repair", "update", "disable"].includes(message.action)) {
        busy = true;
        try {
          const service = await capabilityService(context, account, project, registry);
          if (message.action === "resume" && !operationId) throw new Error("There is no saved operation to resume.");
          const operation = await service.dispatch(message.action === "resume" ? { action: "resume", operation_id: operationId } : {
            action: message.action, ids: message.ids, idempotency_key: randomUUID(),
          }) as { operationId: string };
          operationId = operation.operationId;
          await context.workspaceState.update("editorlm.capabilityOperation", operationId);
          observe(service, operationId);
        } finally { busy = false; }
        return;
      }
      if (!Array.isArray(message.hosts) || !message.hosts.length || message.hosts.some((id: unknown) => id !== "provider.codex" && id !== "provider.claude-code")) throw new Error("Select at least one supported agent.");
      const hosts: AgentHost[] = [...new Set<string>(message.hosts)].map(id => id === "provider.codex" ? "codex" : "claude-code");
      if (message.action === "verify") {
        if (!operationId) throw new Error("Install the selected packages first.");
        const service = await capabilityService(context, account, project, registry);
        await service.completeSetup(operationId);
        status("Selected agent connections observed. Project is ready; ask the agent how to continue.");
        return;
      }
      if (message.action !== "install") return;
      if (!Array.isArray(message.ids) || !message.ids.every((id: unknown) => typeof id === "string" && catalog.some(release => release.id === id))) throw new Error("Refresh the catalog and select available packages.");
      busy = true;
      try {
        const service = await capabilityService(context, account, project, registry);
        const languages = catalog.filter(release => message.ids.includes(release.id)).flatMap(release => release.components.filter(component => component.type === "ocr-language").map(component => component.config!.language!));
        const currentSettings = await readProjectSettings(project);
        const operation = await service.installSetup([...new Set<string>(["editorlm.core", ...message.ids])], {
          hosts, settings: { conversation: projectLanguage(message.conversation), artifact: projectLanguage(message.artifact), ocrLanguages: setupOcrLanguages(currentSettings?.ocrLanguages, languages) },
        }, randomUUID());
        operationId = operation.operationId;
        await context.workspaceState.update("editorlm.capabilityOperation", operationId);
        status(operation.state);
        observe(service, operationId);
      } finally { busy = false; }
    } catch (error) { status(error instanceof Error ? error.message : String(error)); }
  });
  await refresh();
}
