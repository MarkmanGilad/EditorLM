import { writeLocalError, localErrorLogNotice } from "../shared/localErrorLog.js";
import { createBridgeEndpoint } from "./bridgeEndpoint.js";
import { cloudIdleSession } from "./cloudIdleSession.js";
import { assertProjectMigrationReady } from "../project/projectMigrationGate.js";
import { hasDesktopProjectShell } from "../project/setupFolder.js";
import { agentHosts, isAgentHost, parseAgentHost, type AgentHost } from "../core/agentHosts.js";
import { EmbeddingBridgeError, type EmbeddingBridge } from "../embedding/embeddingService.js";
import { randomBytes } from "node:crypto";
import { recordAgentReadiness } from "../core/agentReadiness.js";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as path from "node:path";
import * as vscode from "vscode";
import { issueQuestion } from "../shared/issueReport.js";
import { getInterfaceLocale, onInterfaceLocaleChanged } from "../ui/interfaceLocale.js";
import { desktopText } from "../ui/desktopMessages.js";

import { EditorLmAccountService } from "../gateway/accountService.js";
import { allowanceWarningLevel, type AllowanceWarningLevel } from "../core/allowanceWarnings.js";
import { hasUsageConsent, editorLmApplicationDataRoot } from "../core/usageConsent.js";
import { EditorLmEmbeddingGatewayClient, EditorLmEmbeddingGatewayHttpError } from "../gateway/embeddingGatewayClient.js";
import { SkillGatewayClient } from "../gateway/skillGatewayClient.js";
import { ProjectWorkflowGatewayClient } from "../gateway/projectWorkflowGatewayClient.js";
import { secureSecretMatch } from "./bridgeSecurity.js";
import { transcriptionAuthorization } from "../transcription/transcriptionTools.js";
import type { RequestControl } from "../transcription/transcriptionRequests.js";
import { ManagedToolService, type SourcePageOpener } from "../tools/managedToolService.js";
import { dispatchRenderedRequest } from "../tools/renderedSourcePage.js";
import { sameWorkspace } from "../shared/workspaceIdentity.js";
import { readProjectCapabilities, readProjectCapabilitiesOptional, requireProjectCapability, medicalCapabilityId, type ProjectCapabilities } from "../capabilities/projectState.js";
import { capabilityService } from "./capabilityIntegration.js";
import { publicError, fallbackErrorDiagnostic } from "../shared/publicError.js";
import { managedReadOperation, managedReadSignal, withManagedReadDeadline } from "../gateway/managedReadDeadline.js";

interface BridgeRequest {
  host?: AgentHost;
  secret?: string;
  projectRoot?: string;
  method?: string;
  params?: Record<string, unknown>;
}

export interface EditorLmBridgeHandle extends vscode.Disposable {
  registryPath: string;
}

export async function startEditorLmBridge(
  context: vscode.ExtensionContext,
  accountService: EditorLmAccountService,
  openSourcePage?: SourcePageOpener,
): Promise<EditorLmBridgeHandle> {
  await fs.mkdir(context.globalStorageUri.fsPath, { recursive: true });
  const bridgeId = `${process.pid}-${randomBytes(8).toString("hex")}`;
  const secret = randomBytes(32).toString("hex");
  const registryPath = path.join(editorLmApplicationDataRoot(), "EditorLM", "mcp-bridges");
  const descriptorPath = path.join(registryPath, `bridge-${bridgeId}.json`);
  await fs.mkdir(registryPath, { recursive: true });
  await pruneDeadBridgeDescriptors(registryPath);
  let disposed = false;
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (data: string) => {
      if (disposed) { socket.destroy(); return; }
      buffer += data;
      if (buffer.length > 20_000_000) {
        socket.destroy();
        return;
      }
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = "";
      const caller = new AbortController();
      const disconnect = () => caller.abort();
      socket.once("close", disconnect);
      void handleBridgeLine(line, secret, accountService, context, openSourcePage, caller.signal, () => !disposed).then(
        (result) => {
          // A normal pending response ends the foreground wait, not the authorized operation.
          socket.off("close", disconnect);
          // Closing a listener leaves existing pipe connections alive. A result
          // completed by a previous workspace must never leave the closed bridge.
          const reply = disposed
            ? { ok: false, error: { code: "extension_unavailable", message: "EditorLM is no longer active." } }
            : { ok: true, result };
          socket.end(JSON.stringify(reply) + "\n");
        },
        async (error) => {
          socket.off("close", disconnect);
          let phase: unknown;
          try { const request = JSON.parse(line); phase = request.params?.operation ?? request.method; } catch { /* malformed request */ }
          const diagnostic = fallbackErrorDiagnostic(error, "bridge_error", phase);
          if (diagnostic) {
            await fs.mkdir(context.logUri.fsPath, { recursive: true }).then(() => fs.appendFile(path.join(context.logUri.fsPath, "bridge-errors.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...diagnostic })}\n`)).catch(() => {});
          }
          socket.end(`${JSON.stringify({ ok: false, error: bridgeError(error, getInterfaceLocale()) })}\n`);
        },
      );
    });
  });
  const endpoint = await createBridgeEndpoint(bridgeId);
  const { pipeName } = endpoint;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(pipeName, () => { server.off("error", reject); resolve(); });
    });
    await fs.writeFile(descriptorPath, `${JSON.stringify({
      schemaVersion: 2,
      pid: process.pid,
      bridgeId,
      workspaceRoot: vscode.workspace.workspaceFolders?.length === 1 ? vscode.workspace.workspaceFolders[0].uri.fsPath : null,
      pipeName,
      secret,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
      ...(cloudIdleSession(context) ? { cloudIdle: { schemaVersion: 1, deploymentId: cloudIdleSession(context)!.deploymentId } } : {}),
    }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await endpoint.cleanup().catch(() => {});
    throw error;
  }

  return {
    registryPath,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      server.close(() => { void endpoint.cleanup().catch(() => {}); });
      void fs.unlink(descriptorPath).catch(() => {});
    },
  };
}

export async function pruneDeadBridgeDescriptors(registryPath: string): Promise<void> {
  for (const name of await fs.readdir(registryPath).catch(() => [])) {
    if (!/^bridge-[0-9]+-[a-f0-9]{16}\.json$/.test(name)) continue;
    const target = path.join(registryPath, name);
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const value = JSON.parse(await fs.readFile(target, "utf8")) as { pid?: unknown };
      const pid = Number(value.pid ?? name.match(/^bridge-([0-9]+)-/)?.[1]);
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) continue;
      let alive = true;
      try { process.kill(pid, 0); } catch (error) { alive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
      if (!alive) await fs.unlink(target);
    } catch { /* malformed or concurrently removed descriptors expire normally */ }
  }
}

async function handleBridgeLine(line: string, secret: string, accountService: EditorLmAccountService, context: vscode.ExtensionContext,
  openSourcePage: SourcePageOpener | undefined, signal: AbortSignal, connected: () => boolean): Promise<unknown> {
  const request = JSON.parse(line) as BridgeRequest;
  if (!secureSecretMatch(request.secret, secret)) throw codedError("bridge_unauthorized", "EditorLM bridge authentication failed.");
  const transcription = request.method === "managed_tool" &&
    (request.params?.operation === "transcribe_source" || request.params?.operation === "continue_transcription" ||
      request.params?.operation === "set_transcription_provider");
  const sameAccount = transcription ? transcriptionAuthorization({ signal }) : undefined;
  const idle = cloudIdleSession(context);
  if (typeof request.method === "string" && request.method.startsWith("cloud_idle_")) {
    if (!idle || Object.keys(request).sort().join() !== "method,params,secret")
      throw codedError("cloud_idle_unavailable", "Cloud idle evidence is unavailable.");
    // Private root-guard metadata on the existing authenticated local bridge;
    // these methods are never advertised as agent tools or general file access.
    return idle.dispatch(request.method, request.params);
  }
  const finishWork = idle?.beginWork();
  try {
    if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1) throw codedError("multi_root_workspace_unsupported", "Open each EditorLM project in its own VS Code window.");
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspace || !request.projectRoot || !sameWorkspace(request.projectRoot, workspace)) {
      throw codedError("workspace_mismatch", "The MCP request does not match the active VS Code workspace.");
    }
    if (!vscode.workspace.isTrusted) throw codedError("workspace_trust_required", "Trust this project before using EditorLM tools.");
    if (request.method === "confirm_issue_report") {
      // No account query or project content access. This is a local prompt only.
      const text = request.params?.summary;
      if (!isAgentHost(request.host) || (text !== issueQuestion.he && text !== issueQuestion.en)
          || Object.keys(request.params ?? {}).join() !== "summary") {
        throw codedError("invalid_tool_request", "Invalid report summary.");
      }
      const selection = await readProjectCapabilitiesOptional(workspace);
      if (selection && !selection.hosts.includes(request.host)) throw codedError("capability_provider_not_enabled", "This agent is not enabled for this project.");
      const locale = getInterfaceLocale();
      const action = desktopText(locale, "sendReport");
      let replaced = false;
      const language = onInterfaceLocaleChanged(() => { replaced = true; });
      try {
        const answer = await vscode.window.showInformationMessage(locale === "he" ? issueQuestion.he : issueQuestion.en,
          { modal: true }, action);
        return !replaced && answer === action ? "accept" : "decline";
      } finally { language.dispose(); }
    }
    if (request.method === "project_capabilities") {
      // Discovery, including the installer's own probe, is not an assistant readiness receipt.
      return await readProjectCapabilities(workspace);
    }
    const capabilities = await readProjectCapabilities(workspace);
    if (!isAgentHost(request.host) || !capabilities.hosts.includes(request.host)) {
      throw codedError("capability_provider_not_enabled", "This agent is not enabled for this project. Use EditorLM: Manage Capabilities.");
    }
    const tagRead = request.method === "managed_tool" &&
      (request.params?.operation === "list_tags" || request.params?.operation === "find_tagged");
    let sameTagProject: (() => boolean) | undefined;
    if (tagRead) {
      await checkTagReader(workspace, request.host, capabilities);
      const { pinTagProject } = await import("../tagging/editorState.js");
      try { sameTagProject = pinTagProject(workspace); }
      catch { throw codedError("workspace_mismatch", "Check the original project before reading tags."); }
    }
    const operation = managedReadOperation(request.method);
    const host = request.host;
    const authorization = sameAccount ? async () => {
      if (!connected() || !await sameAccount() || !getLocalWorkspaceMatch(workspace) || !vscode.workspace.isTrusted) return false;
      const selection = await readProjectCapabilities(workspace);
      return selection.hosts.includes(host) && await hasUsageConsent() && connected() && await sameAccount()
        && vscode.workspace.isTrusted && getLocalWorkspaceMatch(workspace);
    } : undefined;
    const run = () => handleWorkspaceBridgeRequest(request, workspace, accountService, context, openSourcePage,
      authorization ? { signal, authorized: authorization } : undefined);
    try {
      const result = await (operation ? withManagedReadDeadline(operation, run) : run());
      // Source verification may outlive the host's selection or workspace grant.
      if (sameTagProject) {
        await checkTagReader(workspace, request.host);
        // This is intentionally synchronous after the final asynchronous check.
        if (!sameTagProject()) throw codedError("workspace_mismatch", "The project changed. Check it before trying again.");
      }
      return result;
    } catch (error) {
      const failure = publicError(error, "bridge_error", getInterfaceLocale());
      const phase = typeof request.method === "string" && /^[a-z_]{1,80}$/.test(request.method) ? request.method : "bridge_dispatch";
      const diagnostic = fallbackErrorDiagnostic(error, "bridge_error", phase);
      if (!diagnostic) throw error;
      const saved = await writeLocalError(workspace, { operation: phase, phase: "bridge_dispatch" }, error);
      throw new EmbeddingBridgeError(failure.code,
        `${failure.message} Operation: ${phase}; error type: ${diagnostic.errorClass}; underlying code: ${diagnostic.code}.` + localErrorLogNotice(saved));
    }
  } finally { finishWork?.(); }
}

async function checkTagReader(workspace: string, host: AgentHost, initial?: ProjectCapabilities) {
  const desktop = !!process.env.EDITORLM_DESKTOP_SESSION_FILE;
  const [state, ready] = await Promise.all([initial ?? readProjectCapabilities(workspace),
    desktop ? hasDesktopProjectShell(workspace) : true]);
  if (!getLocalWorkspaceMatch(workspace) || (desktop && vscode.workspace.workspaceFolders?.[0]?.uri.scheme !== "file"))
    throw codedError("workspace_mismatch", "Open the original project in its own editor window.");
  if (!vscode.workspace.isTrusted)
    throw codedError("workspace_trust_required", "Trust this project before using EditorLM tools.");
  if (!state.hosts.includes(host))
    throw codedError("capability_provider_not_enabled", "This agent is no longer enabled for this project.");
  if (!ready || (desktop && (!state.enabled["editorlm.core"] || state.pendingReload)))
    throw codedError("capability_project_not_configured", "Finish setting up the project before reading tags.");
}

async function handleWorkspaceBridgeRequest(request: BridgeRequest, workspace: string, accountService: EditorLmAccountService,
  context: vscode.ExtensionContext, openSourcePage?: SourcePageOpener, control?: RequestControl): Promise<unknown> {
  if (request.method !== "account_snapshot") await assertProjectMigrationReady(workspace);
  if (request.method === "manage_capabilities") return (await capabilityService(context, accountService, workspace, path.join(editorLmApplicationDataRoot(), "EditorLM", "mcp-bridges"))).dispatch(request.params ?? {});
  if (request.method === "extract_law_provision") {
    const service = await capabilityService(context, accountService, workspace, path.join(editorLmApplicationDataRoot(), "EditorLM", "mcp-bridges"));
    return service.extractLawProvision(request.params as unknown as import("../impairmentSchedule/sourceExtractor.js").LawSourceRequest);
  }
  if (request.method === "account_snapshot") {
    const snapshot = await accountService.getAllowanceSnapshot();
    await notifyAllowanceLevel(context, allowanceWarningLevel(snapshot));
    return snapshot;
  }
  if (request.method === "embed") {
    if (!await hasUsageConsent()) {
      throw codedError("usage_consent_required", "Complete the two EditorLM usage acknowledgements before using smart search.");
    }
    const params = request.params ?? {};
    const configuration = vscode.workspace.getConfiguration("editorlm");
    const gatewayUrl = configuration.get<string>("supabaseUrl", "").replace(/\/$/, "");
    const publishableKey = configuration.get<string>("supabasePublishableKey", "");
    const client = new EditorLmEmbeddingGatewayClient({ gatewayUrl, publishableKey, sessionProvider: accountService });
    try {
      const result = await client.embed({
        requestId: params.requestId,
        model: "text-embedding-3-large",
        chunks: params.chunks,
        ...(params.recoveryOfRequestId ? { recoveryOfRequestId: params.recoveryOfRequestId } : {}),
      });
      void accountService.getAllowanceSnapshot()
        .then((snapshot) => notifyAllowanceLevel(context, allowanceWarningLevel(snapshot)))
        .catch(() => {});
      return result;
    } catch (error) {
      if (error instanceof EditorLmEmbeddingGatewayHttpError && error.code === "allowance_exhausted") {
        await notifyAllowanceLevel(context, "exhausted");
      }
      throw error;
    }
  }
  if (request.method === "get_skill" || request.method === "get_skill_reference") {
    if (!await hasUsageConsent()) {
      throw codedError("usage_consent_required", "Complete the EditorLM installation acknowledgements before loading managed skills.");
    }
    const serviceUrl = vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", "");
    const client = new SkillGatewayClient({ serviceUrl, sessionProvider: accountService });
    const params = request.params ?? {};
    const skillService = await capabilityService(context, accountService, workspace, path.join(editorLmApplicationDataRoot(), "EditorLM", "mcp-bridges"));
    const membership = await skillService.authorizeSkill(requiredBridgeString(params.name, "name"));
    const skillRequest = {
      capabilityVersion: membership.version,
      name: requiredBridgeString(params.name, "name"),
      clientVersion: requiredBridgeString(params.clientVersion, "clientVersion"),
      requestId: requiredBridgeString(params.requestId, "requestId"),
    };
    if (request.method === "get_skill_reference") {
      return client.getSkillReferences({ ...skillRequest,
        version: requiredBridgeString(params.version, "version"),
        referenceIds: requiredBridgeStringArray(params.referenceIds, "referenceIds"),
        capabilities: Object.entries((await readProjectCapabilities(workspace)).enabled).map(([id, entry]) => ({ id, version: entry.version })),
      });
    }
    const result = await client.getSkill(skillRequest);
    if (isAgentHost(request.host)) {
      const operationId = (await readProjectCapabilities(workspace)).enabled[agentHosts[request.host].providerId]?.operationId;
      managedReadSignal()?.throwIfAborted();
      if (operationId) await recordAgentReadiness(path.join(editorLmApplicationDataRoot(), "EditorLM", "agent-readiness"), workspace, request.host, String(params.name), operationId);
    }
    return result;
  }
  if (request.method === "get_project_workflow") {
    if (!await hasUsageConsent()) {
      throw codedError("usage_consent_required", "Complete the EditorLM installation acknowledgements before loading the managed project workflow.");
    }
    const serviceUrl = vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", "");
    const client = new ProjectWorkflowGatewayClient({ serviceUrl, sessionProvider: accountService });
    const params = request.params ?? {};
    return client.getProjectWorkflow({
      host: parseAgentHost(request.host, "capability_provider_not_enabled"),
      capabilities: Object.entries((await readProjectCapabilities(workspace)).enabled).map(([id, entry]) => ({ id, version: entry.version })),
      clientVersion: requiredBridgeString(params.clientVersion, "clientVersion"),
      requestId: requiredBridgeString(params.requestId, "requestId"),
    });
  }
  if (request.method === "lookup_impairment_schedule") {
    const capability = await requireProjectCapability(workspace, medicalCapabilityId);
    if (!await hasUsageConsent()) {
      throw codedError("usage_consent_required", "Complete the EditorLM installation acknowledgements before searching the managed impairment schedule.");
    }
    const serviceUrl = vscode.workspace.getConfiguration("editorlm").get<string>("skillServiceUrl", "");
    const { ImpairmentScheduleGatewayClient } = await import("../gateway/impairmentScheduleGatewayClient.js");
    const client = new ImpairmentScheduleGatewayClient({ serviceUrl, sessionProvider: accountService });
    const params = request.params ?? {};
    return client.lookup({
      capabilityVersion: capability.version,
      ...(params.action === undefined ? {} : { action: requiredBridgeScheduleAction(params.action) }),
      ...(params.cursor === undefined ? {} : { cursor: requiredBridgeString(params.cursor, "cursor") }),
      ...(params.query === undefined ? {} : { query: requiredBridgeString(params.query, "query") }),
      ...(params.chapter === undefined ? {} : { chapter: requiredBridgeString(params.chapter, "chapter") }),
      ...(params.provisionId === undefined ? {} : { provisionId: requiredBridgeString(params.provisionId, "provisionId") }),
      ...(params.limit === undefined ? {} : { limit: requiredBridgeInteger(params.limit, "limit") }),
      ...(params.view === undefined ? {} : { view: requiredBridgeView(params.view) }),
      clientVersion: requiredBridgeString(params.clientVersion, "clientVersion"),
      requestId: requiredBridgeString(params.requestId, "requestId"),
    });
  }
  if (request.method === "open_project_file") {
    return openProjectFile(workspace, request.params?.path);
  }
  if (request.method === "managed_tool") {
    if (!openSourcePage) throw codedError("extension_unavailable", "EditorLM local operations are unavailable.");
    const params = request.params ?? {};
    if (params.operation === "list_tags" || params.operation === "find_tagged") {
      const { readTagQuery } = await import("../tagging/query.js");
      return readTagQuery(workspace, params.operation, params.request, file => vscode.workspace.textDocuments
        .some(doc => doc.isDirty && doc.uri.scheme === "file" && path.relative(file, doc.uri.fsPath) === ""));
    }
    return dispatchManagedTool(new ManagedToolService(workspace, openSourcePage), params, control);
  }
  throw codedError("unknown_bridge_method", "Unknown EditorLM bridge method.");
}

async function dispatchManagedTool(service: ManagedToolService, params: Record<string, unknown>, control?: RequestControl): Promise<unknown> {
  const operation = requiredBridgeString(params.operation, "operation");
  switch (operation) {
    case "read_source_text": return service.readSourceText(requiredBridgeString(params.source, "source"), params);
    case "source_line_metadata": return service.getSourceLineMetadata(requiredBridgeString(params.source, "source"), params as unknown as import("../sources/sourceText.js").SourceLineMetadataRequest);
    case "check_references": return service.checkReferences(params.documents as string[]);
    case "correct_source_text": return service.correctDirectSourceText(requiredBridgeString(params.source, "source"), params.version as import("../sources/sourceRegistry.js").SourceVersion, requiredBridgeString(params.text, "text"), requiredBridgeString(params.text_origin, "text_origin"));
    case "update_source_record": return service.updateSourceRecord(requiredBridgeString(params.source, "source"), params.version as import("../sources/sourceRegistry.js").SourceVersion, params.fields as Record<string, unknown>);
    case "source_processing_status": return service.sourceProcessingStatus(params.source === undefined ? undefined : requiredBridgeString(params.source, "source"), { detail: params.detail, refresh: params.refresh });
    case "extract_source": return service.extractSource(requiredBridgeString(params.source, "source"), params.notebook_output_limits);
    case "transcription_status": return service.transcriptionStatus();
    case "set_transcription_provider":
      if (!control?.authorized) throw codedError("invalid_tool_request", "Missing transcription authorization.");
      return service.setTranscriptionProvider(params.provider, control);
    case "transcribe_source":
    case "continue_transcription": {
      if (!control || (operation === "continue_transcription") !== (typeof params.resume_id === "string")
          || (params.cancel !== undefined && operation !== "continue_transcription"))
        throw codedError("invalid_tool_request", "Invalid transcription request.");
      return service.transcribeSource(requiredBridgeString(params.source, "source"),
        { ...control, provider: params.provider, purpose: params.purpose, confirmCost: params.confirm_cost,
          language: params.language, resumeId: params.resume_id, cancel: params.cancel });
    }
    case "select_active_transcript": return service.selectActiveTranscript(requiredBridgeString(params.source, "source"), params.provider);
    case "start_source_ocr": return service.startSourceOcr(
      requiredBridgeString(params.source, "source"),
      params.mode === undefined ? "ocr" : requiredOcrMode(params.mode),
      params.pages === undefined ? undefined : requiredBridgeString(params.pages, "pages"),
      params.languages,
    );
    case "get_source_review_queue": return service.getSourceReviewQueue(requiredBridgeString(params.source, "source"), params.status ?? "pending", { item_type: params.item_type, view: params.view, cursor: params.cursor, limit: params.limit, context_id: params.context_id });
    case "submit_source_coverage": {
      const { operation, source, ...request } = params;
      return service.submitSourceCoverage(requiredBridgeString(source, "source"), request);
    }
    case "open_source_page": return service.openPage(requiredBridgeString(params.source, "source"), requiredBridgeInteger(params.page, "page"));
    case "get_rendered_source_page": return dispatchRenderedRequest(service, params);
    case "submit_source_page_review": {
      const { operation, source, ...request } = params;
      return service.submitSourceReview(requiredBridgeString(source, "source"), request);
    }
    case "complete_source_review": return service.completeSourceReview(requiredBridgeString(params.source, "source"));
    case "update_corpus_map": return service.updateCorpusMap();
    case "estimate_embedding_tokens": return service.estimateEmbeddingTokens(params.sources === undefined ? undefined : requiredBridgeStringArray(params.sources, "sources"), params.source_scopes);
    case "build_evidence_pdf": return service.buildEvidencePdf(requiredBridgeString(params.selectionPath, "selectionPath"));
    case "finalize_document": return service.finalizeDocument(
      requiredBridgeString(params.source, "source"), params.output === undefined ? undefined : requiredBridgeString(params.output, "output"), requiredFinalizeFormat(params.format), params.mode,
    );
    case "finalize_word": return service.finalizeWord(
      requiredBridgeString(params.source, "source"),
      params.output === undefined ? undefined : requiredBridgeString(params.output, "output"),
      params.template === undefined ? undefined : requiredBridgeString(params.template, "template"),
      params.openIn,
      params.renderOnly,
      params.prepareTemplate,
    );
    case "office_live": return service.officeLive(params.request);
    default: throw codedError("unknown_managed_operation", "Unknown EditorLM managed operation.");
  }
}

function requiredOcrMode(value: unknown): "ocr" | "agent_vision" | "agent_vision_pages" {
  if (value === "ocr" || value === "agent_vision" || value === "agent_vision_pages") return value;
  throw codedError("invalid_ocr_request", "mode must be ocr, agent_vision, or agent_vision_pages.");
}



function requiredFinalizeFormat(value: unknown): "html" | "pdf" {
  if (value === "html" || value === "pdf") return value;
  throw codedError("invalid_finalization", "format must be html or pdf.");
}

function requiredBridgeString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw codedError("invalid_skill_request", `${name} is required.`);
  return value;
}

function requiredBridgeStringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw codedError("invalid_project_file", `${name} must be an array of non-empty source paths.`);
  }
  return value;
}

function requiredBridgeInteger(value: unknown, name: string): number {
  if (!Number.isInteger(value)) throw codedError("invalid_schedule_request", `${name} must be an integer.`);
  return value as number;
}

function requiredBridgeScheduleAction(value: unknown): "lookup" | "list_chapters" | "list_sections" {
  if (value !== "lookup" && value !== "list_chapters" && value !== "list_sections") throw codedError("invalid_schedule_request", "Invalid schedule action.");
  return value;
}

function requiredBridgeView(value: unknown): "structured" | "source" | "both" {
  if (value !== "structured" && value !== "source" && value !== "both") {
    throw codedError("invalid_schedule_request", "view must be structured, source, or both.");
  }
  return value;
}

async function openProjectFile(workspace: string, requestedPath: unknown): Promise<{ path: string }> {
  if (typeof requestedPath !== "string") {
    throw codedError("invalid_project_file", "A workspace-relative project-file path is required.");
  }
  const normalized = requestedPath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (normalized.includes("\0") || segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw codedError("invalid_project_file", "The file must be an existing workspace-relative project file without traversal.");
  }
  const workspaceRoot = path.resolve(workspace);
  const targetPath = path.resolve(workspace, normalized);
  if (!targetPath.startsWith(`${workspaceRoot}${path.sep}`)) {
    throw codedError("invalid_project_file", "The file must remain in the project workspace.");
  }
  const target = vscode.Uri.file(targetPath);
  let stat: vscode.FileStat;
  try {
    stat = await vscode.workspace.fs.stat(target);
  } catch {
    throw codedError("project_file_not_found", "The requested project file does not exist.");
  }
  if ((stat.type & vscode.FileType.File) === 0) {
    throw codedError("invalid_project_file", "The requested project path is not a file.");
  }
  await vscode.commands.executeCommand("vscode.open", target, { preview: false });
  return { path: normalized };
}

const allowanceWarningStateKey = "editorlm.allowanceWarningLevel";

async function notifyAllowanceLevel(context: vscode.ExtensionContext, level: AllowanceWarningLevel): Promise<void> {
  const previous = context.globalState.get<AllowanceWarningLevel>(allowanceWarningStateKey, "none");
  if (level === "none") {
    if (previous !== "none") await context.globalState.update(allowanceWarningStateKey, "none");
    return;
  }
  if (level === previous) return;
  await context.globalState.update(allowanceWarningStateKey, level);
  if (level === "exhausted") {
    void vscode.window.showWarningMessage("Your EditorLM token allowance is used up. Smart search is paused.");
  } else {
    void vscode.window.showWarningMessage("You have used 75% of your EditorLM token allowance.");
  }
}

function codedError(code: string, message: string): Error & { code: string; publicMessage: true } {
  return Object.assign(new Error(message), { code, publicMessage: true as const });
}

function bridgeError(error: unknown, locale: string): { code: string; message: string } {
  return publicError(error, "bridge_error", locale);
}


/** The extension reuses the authenticated account/embedding route used by MCP. */
export function localEmbeddingBridge(context: vscode.ExtensionContext, accountService: EditorLmAccountService): EmbeddingBridge {
  const invoke = async (root: string, method: string, params?: Record<string, unknown>) => {
    if (!vscode.workspace.isTrusted || !getLocalWorkspaceMatch(root)) throw new EmbeddingBridgeError("maintenance_paused", "The project is no longer trusted or active.");
    const finishWork = cloudIdleSession(context)?.beginWork();
    try { return await handleWorkspaceBridgeRequest({ method, params }, root, accountService, context); }
    catch (error) {
      if (error instanceof EditorLmEmbeddingGatewayHttpError) throw new EmbeddingBridgeError(error.code, error.message, true, error.status, error.diagnostic);
      if (error instanceof Error && ["editorlm_account_unavailable", "editorlm_account_refresh_busy",
        "editorlm_account_refresh_timeout", "editorlm_account_session_timeout"].includes(error.message)) {
        throw new EmbeddingBridgeError("account_service_unavailable", "EditorLM account status is temporarily unavailable.");
      }
      if (error instanceof Error && ["Sign in to EditorLM to continue.", "editorlm_account_unauthorized", "editorlm_account_changed"].includes(error.message)) {
        throw new EmbeddingBridgeError("authentication_required", "Sign in to EditorLM before resuming maintenance.");
      }
      throw error;
    } finally { finishWork?.(); }
  };
  return {
    accountSnapshot: async root => await invoke(root, "account_snapshot") as Awaited<ReturnType<EmbeddingBridge["accountSnapshot"]>>,
    embed: async (root, request) => await invoke(root, "embed", request) as Awaited<ReturnType<EmbeddingBridge["embed"]>>,
  };
}
function getLocalWorkspaceMatch(root: string): boolean {
  const folders = vscode.workspace.workspaceFolders;
  return folders?.length === 1 && sameWorkspace(root, folders[0]!.uri.fsPath);
}
