import { defaultAgentHost } from "../core/agentHosts.js";
import { configuredServiceUrl, transportOptions, requireFreshManagedBody, managedProjectContext, requireReturnedContextWithDrops, type ManagedProjectContext } from "./transportPolicy.js";
import { managedContentFetch, managedContentJson } from "./managedServiceTransport.js";
import { createHash } from "node:crypto";
import { requireCompatibleManagedContent } from "./managedContentCompatibility.js";

import type { SkillGatewaySessionProvider } from "./skillGatewayClient.js";

export interface ProjectWorkflowGatewayRequest extends ManagedProjectContext {
  clientVersion: string;
  requestId: string;
}

export interface ProjectWorkflowGatewayResult {
  version: string;
  minimumClientVersion: string;
  sha256: string;
  body: string;
  expiresAt: string;
  requestId: string;
  droppedCapabilities: { id: string; version: string; reason: string }[];
}

export class ProjectWorkflowGatewayHttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`EditorLM project-workflow request failed (${status}: ${code}).`);
  }
}

export class ProjectWorkflowGatewayClient {
  private readonly endpoint: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: { serviceUrl: string; sessionProvider: SkillGatewaySessionProvider; fetchImplementation?: typeof fetch }) {
    if (!options.serviceUrl.trim()) throw new Error("The EditorLM skill service is not configured yet.");
    const serviceUrl = configuredServiceUrl(options.serviceUrl, "skills", Boolean(options.fetchImplementation));
    this.endpoint = `${serviceUrl.toString().replace(/\/$/, "")}/v1/project-workflow/get`;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async getProjectWorkflow(value: ProjectWorkflowGatewayRequest): Promise<ProjectWorkflowGatewayResult> {
    const request = validateRequest(value);
    let token = await this.options.sessionProvider.getActiveAccessToken();
    let response = await this.send(request, token);
    if (response.status === 401) {
      await response.body?.cancel();
      token = await this.options.sessionProvider.getActiveAccessToken(true);
      response = await this.send(request, token);
    }
    const contentType = response.headers.get("content-type") ?? "";
    const payload = await managedContentJson(response, "guidance").catch(error => { if (response.ok) throw error; return {}; }) as unknown;
    if (!response.ok) throw new ProjectWorkflowGatewayHttpError(response.status, errorCode(payload));
    if (!contentType.toLowerCase().startsWith("application/json")) throw new Error("EditorLM received an invalid project-workflow response type.");
    return validateResponse(payload, request);
  }

  private send(request: ProjectWorkflowGatewayRequest, token: string): Promise<Response> {
    return managedContentFetch(this.fetchImplementation, this.endpoint, { method: "POST", ...transportOptions(), headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Cache-Control": "no-store", "X-Client-Request-Id": request.requestId, "X-EditorLM-Client-Version": request.clientVersion }, body: JSON.stringify(managedProjectContext(request)) }, "guidance");
  }
}

function validateRequest(value: ProjectWorkflowGatewayRequest): ProjectWorkflowGatewayRequest {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.clientVersion)) throw new Error("Invalid EditorLM client version.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) throw new Error("Invalid EditorLM project-workflow request ID.");
  return { ...value, host: value.host ?? defaultAgentHost, capabilities: value.capabilities ?? [] };
}

function validateResponse(value: unknown, request: ProjectWorkflowGatewayRequest): ProjectWorkflowGatewayResult {
  if (!isRecord(value) || typeof value.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.version) || typeof value.minimumClientVersion !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.minimumClientVersion) || typeof value.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.sha256) || typeof value.body !== "string" || value.body.length === 0 || value.body.length > 131_072 || typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt)) || value.requestId !== request.requestId) throw new Error("EditorLM received an invalid project-workflow response.");
  requireReturnedContextWithDrops(value.context, value.droppedCapabilities, request);
  const result = value as unknown as ProjectWorkflowGatewayResult;
  if (compareVersions(request.clientVersion, result.minimumClientVersion) < 0) throw new Error("EditorLM received an incompatible project-workflow response.");
  if (createHash("sha256").update(result.body, "utf8").digest("hex") !== result.sha256) throw new Error("EditorLM received a project-workflow response with an invalid digest.");
  requireFreshManagedBody(result.expiresAt);
  requireCompatibleManagedContent("workflow", result.version);
  return result;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split("-", 1)[0]!.split(".").map(Number);
  const rightParts = right.split("-", 1)[0]!.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) if (leftParts[index] !== rightParts[index]) return leftParts[index]! - rightParts[index]!;
  return 0;
}
function errorCode(value: unknown): string { return isRecord(value) && typeof value.error === "string" && value.error ? value.error : "project_workflow_gateway_error"; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
