import { bridgeAncestorPids } from "./bridgeProcessAffinity.js";
import { defaultAgentHost, type AgentHost } from "../core/agentHosts.js";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as path from "node:path";

import { EmbeddingBridgeError, type EmbeddingBridge } from "../embedding/embeddingService.js";
import type { AccountAllowanceSnapshot } from "../embedding/models.js";
import type { SkillGatewayRequest, SkillGatewayResult, SkillReferenceGatewayRequest, SkillReferenceGatewayResult } from "../gateway/skillGatewayClient.js";
import type { ProjectWorkflowGatewayRequest, ProjectWorkflowGatewayResult } from "../gateway/projectWorkflowGatewayClient.js";
import type { ImpairmentScheduleGatewayRequest, ImpairmentScheduleGatewayResult } from "../gateway/impairmentScheduleGatewayClient.js";
import type { ManagedToolService } from "../tools/managedToolService.js";
import { sameWorkspace } from "../shared/workspaceIdentity.js";
import { managedReadOperation, MANAGED_READ_BRIDGE_TIMEOUT_MS } from "../gateway/managedReadDeadline.js";

interface BridgeDescriptor {
  pid?: number;
  schemaVersion: 1 | 2;
  workspaceRoot?: string | null;
  pipeName: string;
  secret: string;
  createdAt?: string;
  expiresAt: string;
}

interface BridgeResponse {
  ok?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
}

class BridgeConnectionUnavailableError extends EmbeddingBridgeError {}

export class LocalExtensionBridgeClient implements EmbeddingBridge {
  constructor(private readonly registryPath: string, private readonly host: AgentHost = defaultAgentHost,
    private readonly ancestorPids: () => Promise<readonly number[]> = bridgeAncestorPids) {}

  async extractLawProvision(projectRoot: string, request: import("../impairmentSchedule/sourceExtractor.js").LawSourceRequest): Promise<import("../impairmentSchedule/sourceExtractor.js").ExtractedLawProvision> {
    return this.request(projectRoot, "extract_law_provision", request) as Promise<import("../impairmentSchedule/sourceExtractor.js").ExtractedLawProvision>;
  }

  async accountSnapshot(projectRoot: string): Promise<AccountAllowanceSnapshot> {
    return this.request(projectRoot, "account_snapshot", {}) as Promise<AccountAllowanceSnapshot>;
  }

  async embed(projectRoot: string, request: { requestId: string; chunks: string[]; recoveryOfRequestId?: string }): Promise<{ embeddings: number[][]; usage: { totalTokens: number | null; basis: "measured" | "unknown"; chargedTokens: number } }> {
    return this.request(projectRoot, "embed", request) as Promise<{ embeddings: number[][]; usage: { totalTokens: number | null; basis: "measured" | "unknown"; chargedTokens: number } }>;
  }

  async openProjectFile(projectRoot: string, filePath: string): Promise<{ path: string }> {
    return this.request(projectRoot, "open_project_file", { path: filePath }) as Promise<{ path: string }>;
  }

  async getSkill(projectRoot: string, request: SkillGatewayRequest): Promise<SkillGatewayResult> {
    return this.request(projectRoot, "get_skill", request) as Promise<SkillGatewayResult>;
  }
  async getProjectWorkflow(projectRoot: string, request: ProjectWorkflowGatewayRequest): Promise<ProjectWorkflowGatewayResult> {
    return this.request(projectRoot, "get_project_workflow", request) as Promise<ProjectWorkflowGatewayResult>;
  }

  async getSkillReferences(projectRoot: string, request: SkillReferenceGatewayRequest): Promise<SkillReferenceGatewayResult> {
    return this.request(projectRoot, "get_skill_reference", request) as Promise<SkillReferenceGatewayResult>;
  }

  async lookupImpairmentSchedule(projectRoot: string, request: ImpairmentScheduleGatewayRequest): Promise<ImpairmentScheduleGatewayResult> {
    return this.request(projectRoot, "lookup_impairment_schedule", request) as Promise<ImpairmentScheduleGatewayResult>;
  }

  async managedTool(projectRoot: string, operation: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.request(projectRoot, "managed_tool", { operation, ...request }, signal);
  }
  async capabilities(projectRoot: string, request: Record<string, unknown>): Promise<unknown> {
    return this.request(projectRoot, "manage_capabilities", request);
  }
  async confirmIssueReport(projectRoot: string, summary: string): Promise<"accept" | "decline" | "unavailable"> {
    const reply = await this.request(projectRoot, "confirm_issue_report", { summary });
    return reply === "accept" || reply === "decline" ? reply : "unavailable";
  }

  async projectCapabilities(projectRoot: string): Promise<unknown> {
    return this.request(projectRoot, "project_capabilities", {});
  }

  private async request(projectRoot: string, method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const descriptors = await this.readDescriptors(projectRoot);
    if (descriptors.length === 0) {
      throw new EmbeddingBridgeError(
        "extension_unavailable",
        "No active EditorLM extension bridge is available for this workspace.",
      );
    }

    let lastConnectionError: unknown;
    for (const descriptor of descriptors) {
      try {
        signal?.throwIfAborted();
        return await this.requestDescriptor(descriptor, projectRoot, method, params, signal);
      } catch (error) {
        // Only a connection that never reached the extension may try another
        // descriptor. A lost reply is not permission to repeat work in a window.
        if (!(error instanceof BridgeConnectionUnavailableError)) throw error;
        lastConnectionError = error;
      }
    }
    throw new EmbeddingBridgeError(
      "extension_unavailable",
      lastConnectionError instanceof Error ? lastConnectionError.message : "EditorLM extension bridge is unavailable.",
    );
  }

  private async requestDescriptor(descriptor: BridgeDescriptor, projectRoot: string, method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    const payload = JSON.stringify({ secret: descriptor.secret, projectRoot, method, params, host: this.host });
    let connected = false;
    const response = await new Promise<BridgeResponse>((resolve, reject) => {
      const socket = net.createConnection(descriptor.pipeName);
      const abort = () => socket.destroy();
      signal?.addEventListener("abort", abort, { once: true });
      socket.once("close", () => signal?.removeEventListener("abort", abort));
      let buffer = "";
      // OCR of a long scanned record is intentionally one atomic local
      // operation. Its private-runtime limit is fifteen minutes; leave a
      // small margin so its final state and review queue reach the caller.
      // Other managed operations remain bounded at the normal short limit.
      const operation = typeof params === "object" && params !== null && "operation" in params
        ? (params as { operation?: unknown }).operation
        : undefined;
      const timeoutMs = method === "managed_tool" && operation === "start_source_ocr" ? 16 * 60_000
        : method === "managed_tool" && operation === "finalize_word" ? 270_000
        : method === "confirm_issue_report" ? 95_000
        : method === "managed_tool" ? 150_000
        : managedReadOperation(method) ? MANAGED_READ_BRIDGE_TIMEOUT_MS : 30_000;
      const timer = setTimeout(() => socket.destroy(new Error("EditorLM extension bridge timed out.")), timeoutMs);
      socket.setEncoding("utf8");
      socket.on("connect", () => { connected = true; socket.write(`${payload}\n`); });
      socket.on("data", (data: string) => {
        buffer += data;
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        clearTimeout(timer);
        socket.end();
        try { resolve(JSON.parse(buffer.slice(0, end)) as BridgeResponse); } catch { reject(new Error("EditorLM extension bridge returned invalid JSON.")); }
      });
      socket.on("error", (error) => { clearTimeout(timer); reject(error); });
      socket.on("close", () => { clearTimeout(timer); reject(new Error("EditorLM extension bridge closed before replying.")); });
    }).catch((error) => {
      const ErrorType = connected ? EmbeddingBridgeError : BridgeConnectionUnavailableError;
      throw new ErrorType("extension_unavailable", error instanceof Error ? error.message : "EditorLM extension bridge is unavailable.", false);
    });
    if (!response.ok) {
      throw new EmbeddingBridgeError(response.error?.code ?? "bridge_error", response.error?.message ?? "EditorLM extension bridge rejected the request.");
    }
    return response.result;
  }

  private async readDescriptors(projectRoot: string): Promise<BridgeDescriptor[]> {
    try {
      const stat = await fs.stat(this.registryPath);
      if (stat.isFile()) {
        const descriptor = await this.readDescriptorFile(this.registryPath);
        return descriptor && sameWorkspace(descriptor.workspaceRoot, projectRoot) ? [descriptor] : [];
      }
      if (!stat.isDirectory()) return [];
      const fileNames = await fs.readdir(this.registryPath);
      const descriptors = await Promise.all(fileNames
        .filter((name) => /^bridge-.+\.json$/i.test(name))
        .map((name) => this.readDescriptorFile(path.join(this.registryPath, name))));
      const matching = descriptors
        .filter((descriptor): descriptor is BridgeDescriptor => Boolean(descriptor))
        .filter((descriptor) => sameWorkspace(descriptor.workspaceRoot, projectRoot))
        .sort((left, right) => descriptorTime(right) - descriptorTime(left));
      const ancestors = await this.ancestorPids();
      const owner = ancestors.find(pid => matching.some(descriptor => descriptor.pid === pid));
      // A connected but detached browser host can still answer IPC while its
      // SecretStorage never replies. Never route this host's work to another tab,
      // even after connection failure; a lost reply must never replay an action.
      return owner === undefined ? matching : matching.filter(descriptor => descriptor.pid === owner);
    } catch {
      return [];
    }
  }

  private async readDescriptorFile(descriptorPath: string): Promise<BridgeDescriptor | undefined> {
    try {
      const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8")) as BridgeDescriptor;
      if (descriptor.schemaVersion !== 2
        || !descriptor.pipeName
        || !descriptor.secret
        || !Number.isFinite(Date.parse(descriptor.expiresAt)) || Date.parse(descriptor.expiresAt) <= Date.now()) {
        return undefined;
      }
      return descriptor;
    } catch {
      return undefined;
    }
  }
}

function descriptorTime(descriptor: BridgeDescriptor): number {
  const created = descriptor.createdAt ? Date.parse(descriptor.createdAt) : Number.NaN;
  return Number.isFinite(created) ? created : 0;
}
