import { trustedServiceUrl, transportOptions, requireFreshManagedBody, managedProjectContext, requireReturnedContextWithDrops, type ManagedProjectContext } from "./transportPolicy.js";
import { managedContentFetch, managedContentJson } from "./managedServiceTransport.js";
import { createHash } from "node:crypto";
import { requireCompatibleManagedContent } from "./managedContentCompatibility.js";

import type { SkillGatewaySessionProvider } from "./skillGatewayClient.js";

export interface ProjectToolGuideGatewayRequest extends ManagedProjectContext {
  platform: "windows" | "macos" | "linux";
  topic?: string;
  clientVersion: string;
  requestId: string;
}

export interface ProjectToolGuideGatewayResult {
  topic: string | null;
  version: string;
  minimumClientVersion: string;
  sha256: string;
  body: string;
  expiresAt: string;
  requestId: string;
  droppedCapabilities: { id: string; version: string; reason: string }[];
}

export class ProjectToolGuideGatewayHttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`EditorLM project-tool-guide request failed (${status}: ${code}).`);
  }
}

export class ProjectToolGuideGatewayClient {
  private readonly endpoint: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: { serviceUrl: string; sessionProvider: SkillGatewaySessionProvider; fetchImplementation?: typeof fetch }) {
    if (!options.serviceUrl.trim()) throw new Error("The EditorLM skill service is not configured yet.");
    const serviceUrl = trustedServiceUrl(options.serviceUrl, "skills", Boolean(options.fetchImplementation));
    this.endpoint = `${serviceUrl.toString().replace(/\/$/, "")}/v1/project-tools/get`;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async getProjectToolGuide(value: ProjectToolGuideGatewayRequest): Promise<ProjectToolGuideGatewayResult> {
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
    if (!response.ok) throw new ProjectToolGuideGatewayHttpError(response.status, errorCode(payload));
    if (!contentType.toLowerCase().startsWith("application/json")) throw new Error("EditorLM received an invalid project-tool-guide response type.");
    return validateResponse(payload, request);
  }

  private send(request: ProjectToolGuideGatewayRequest, token: string): Promise<Response> {
    return managedContentFetch(this.fetchImplementation, this.endpoint, { method: "POST", ...transportOptions(), headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Cache-Control": "no-store", "X-Client-Request-Id": request.requestId, "X-EditorLM-Client-Version": request.clientVersion }, body: JSON.stringify({ platform: request.platform, ...(request.topic === undefined ? {} : { topic: request.topic }), ...managedProjectContext(request) }) }, "guidance");
  }
}

function validateRequest(value: ProjectToolGuideGatewayRequest): ProjectToolGuideGatewayRequest {
  if (value.platform !== "windows" && value.platform !== "macos" && value.platform !== "linux") throw new Error("Invalid EditorLM platform.");
  if (value.topic !== undefined && !/^[a-z][a-z0-9-]{1,40}$/.test(value.topic)) throw new Error("Invalid EditorLM project-tool-guide topic.");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.clientVersion)) throw new Error("Invalid EditorLM client version.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) throw new Error("Invalid EditorLM project-tool-guide request ID.");
  return { ...value, host: value.host ?? "codex", capabilities: value.capabilities ?? [] };
}

function validateResponse(value: unknown, request: ProjectToolGuideGatewayRequest): ProjectToolGuideGatewayResult {
  if (!isRecord(value) || (value.topic !== null && (typeof value.topic !== "string" || !/^[a-z][a-z0-9-]{1,40}$/.test(value.topic))) || typeof value.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.version) || typeof value.minimumClientVersion !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.minimumClientVersion) || typeof value.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.sha256) || typeof value.body !== "string" || value.body.length === 0 || value.body.length > 131_072 || typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt)) || value.requestId !== request.requestId) throw new Error("EditorLM received an invalid project-tool-guide response.");
  requireReturnedContextWithDrops(value.context, value.droppedCapabilities, request);
  const result = value as unknown as ProjectToolGuideGatewayResult;
  if (result.topic !== (request.topic ?? null)) throw new Error("EditorLM received a mismatched project-tool-guide topic.");
  if (compareVersions(request.clientVersion, result.minimumClientVersion) < 0) throw new Error("EditorLM received an incompatible project-tool-guide response.");
  if (createHash("sha256").update(result.body, "utf8").digest("hex") !== result.sha256) throw new Error("EditorLM received a project-tool-guide response with an invalid digest.");
  requireFreshManagedBody(result.expiresAt);
  requireCompatibleManagedContent(result.topic === null ? "guide" : "guide-topic", result.version);
  return result;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split("-", 1)[0]!.split(".").map(Number);
  const rightParts = right.split("-", 1)[0]!.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) if (leftParts[index] !== rightParts[index]) return leftParts[index]! - rightParts[index]!;
  return 0;
}
function errorCode(value: unknown): string { return isRecord(value) && typeof value.error === "string" && value.error ? value.error : "project_tool_guide_gateway_error"; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
