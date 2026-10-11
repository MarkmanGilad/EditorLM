import { configuredServiceUrl, transportOptions, requireFreshManagedBody } from "./transportPolicy.js";
import { managedContentFetch, managedContentJson } from "./managedServiceTransport.js";
import { createHash } from "node:crypto";
import { requireCompatibleManagedContent } from "./managedContentCompatibility.js";

export interface SkillGatewaySessionProvider {
  getActiveAccessToken(forceRefresh?: boolean): Promise<string>;
}

export interface SkillGatewayRequest {
  name: string;
  clientVersion: string;
  requestId: string;
  capabilityVersion?: string;
}

export interface SkillGatewayResult {
  name: string;
  version: string;
  minimumClientVersion: string;
  sha256: string;
  body: string;
  expiresAt: string;
  requestId: string;
}

export interface SkillReferenceGatewayRequest extends SkillGatewayRequest {
  version: string;
  referenceIds: string[];
  capabilities: { id: string; version: string }[];
}

export interface SkillReferenceGatewayResult {
  name: string;
  version: string;
  minimumClientVersion: string;
  references: { id: string; sha256: string; body: string }[];
  remaining_reference_ids: string[];
  expiresAt: string;
  requestId: string;
}

export class SkillGatewayHttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`EditorLM skill request failed (${status}: ${code}).`);
    this.name = "SkillGatewayHttpError";
  }
}

export class SkillGatewayClient {
  private readonly endpoint: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: {
    serviceUrl: string;
    sessionProvider: SkillGatewaySessionProvider;
    fetchImplementation?: typeof fetch;
  }) {
    if (!options.serviceUrl.trim()) throw new Error("The EditorLM skill service is not configured yet.");
    const serviceUrl = configuredServiceUrl(options.serviceUrl, "skills", Boolean(options.fetchImplementation));
    this.endpoint = `${serviceUrl.toString().replace(/\/$/, "")}/v1/skills/get`;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async getSkill(value: SkillGatewayRequest): Promise<SkillGatewayResult> {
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
    if (!response.ok) throw new SkillGatewayHttpError(response.status, errorCode(payload));
    if (!contentType.toLowerCase().startsWith("application/json")) throw new Error("EditorLM received an invalid skill response type.");
    return validateResponse(payload, request);
  }

  async getSkillReferences(value: SkillReferenceGatewayRequest): Promise<SkillReferenceGatewayResult> {
    const request = validateRequest(value) as SkillReferenceGatewayRequest;
    if (!/^\d+\.\d+\.\d+$/.test(request.version) || !Array.isArray(request.referenceIds)
      || request.referenceIds.length < 1 || request.referenceIds.length > 100
      || new Set(request.referenceIds).size !== request.referenceIds.length
      || request.referenceIds.some(id => typeof id !== "string" || !/^[a-z][a-z0-9.-]*$/.test(id))) {
      throw new Error("invalid_reference_ids");
    }
    let token = await this.options.sessionProvider.getActiveAccessToken();
    let response = await this.send(request, token, true);
    if (response.status === 401) {
      await response.body?.cancel();
      token = await this.options.sessionProvider.getActiveAccessToken(true);
      response = await this.send(request, token, true);
    }
    const payload: unknown = await managedContentJson(response, "guidance").catch(error => { if (response.ok) throw error; return {}; });
    if (!response.ok) throw new SkillGatewayHttpError(response.status, errorCode(payload));
    if (!(response.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")
      || !isRecord(payload) || payload.name !== request.name || payload.version !== request.version
      || typeof payload.minimumClientVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(payload.minimumClientVersion)
      || compareVersions(request.clientVersion, payload.minimumClientVersion) < 0
      || payload.requestId !== request.requestId || typeof payload.expiresAt !== "string"
      || !Number.isFinite(Date.parse(payload.expiresAt)) || !Array.isArray(payload.references)
      || payload.references.length === 0 || !Array.isArray(payload.remaining_reference_ids)) {
      throw new Error("EditorLM received an invalid skill-reference response.");
    }
    const result = payload as unknown as SkillReferenceGatewayResult;
    for (const reference of result.references) {
      if (!isRecord(reference) || typeof reference.id !== "string" || typeof reference.body !== "string"
        || !reference.body || reference.body.length > 131_072 || typeof reference.sha256 !== "string"
        || !/^[a-f0-9]{64}$/.test(reference.sha256)
        || createHash("sha256").update(reference.body, "utf8").digest("hex") !== reference.sha256) {
        throw new Error("EditorLM received an invalid skill-reference body.");
      }
    }
    const returnedIds = [...result.references.map(item => item.id), ...result.remaining_reference_ids];
    if (JSON.stringify(returnedIds) !== JSON.stringify(request.referenceIds)) {
      throw new Error("EditorLM received an invalid skill-reference order.");
    }
    requireFreshManagedBody(result.expiresAt);
    requireCompatibleManagedContent(request.name, result.version);
    return result;
  }

  private send(request: SkillGatewayRequest, token: string, references = false): Promise<Response> {
    const referenceRequest = request as SkillReferenceGatewayRequest;
    return managedContentFetch(this.fetchImplementation, references ? this.endpoint.replace(/\/get$/, "/references/get") : this.endpoint, {
      method: "POST", ...transportOptions(),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Client-Request-Id": request.requestId,
        "X-EditorLM-Client-Version": request.clientVersion,
        ...(request.capabilityVersion ? { "X-EditorLM-Capability-Version": request.capabilityVersion } : {}),
      },
      body: JSON.stringify({ name: request.name, ...(references ? {
        version: referenceRequest.version, reference_ids: referenceRequest.referenceIds, capabilities: referenceRequest.capabilities,
      } : {}) }),
    }, "guidance");
  }
}

function validateRequest(value: SkillGatewayRequest): SkillGatewayRequest {
  if (!/^editorlm-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name)) throw new Error("Invalid EditorLM skill name.");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.clientVersion)) throw new Error("Invalid EditorLM client version.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) {
    throw new Error("Invalid EditorLM skill request ID.");
  }
  return value;
}

function validateResponse(value: unknown, request: SkillGatewayRequest): SkillGatewayResult {
  if (!isRecord(value)
    || value.name !== request.name
    || typeof value.version !== "string"
    || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.version)
    || typeof value.minimumClientVersion !== "string"
    || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.minimumClientVersion)
    || typeof value.sha256 !== "string"
    || !/^[0-9a-f]{64}$/.test(value.sha256)
    || typeof value.body !== "string"
    || value.body.length === 0
    || value.body.length > 131_072
    || typeof value.expiresAt !== "string"
    || !Number.isFinite(Date.parse(value.expiresAt))
    || value.requestId !== request.requestId) {
    throw new Error("EditorLM received an invalid skill response.");
  }
  const result = value as unknown as SkillGatewayResult;
  if (compareVersions(request.clientVersion, result.minimumClientVersion) < 0) {
    throw new Error("EditorLM received an incompatible skill response.");
  }
  const actualDigest = createHash("sha256").update(result.body, "utf8").digest("hex");
  if (actualDigest !== result.sha256) throw new Error("EditorLM received a skill response with an invalid digest.");
  requireFreshManagedBody(result.expiresAt);
  requireCompatibleManagedContent(request.name, result.version);
  return result;
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split("-", 1)[0]!.split(".").map(Number);
  const rightParts = right.split("-", 1)[0]!.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index]! - rightParts[index]!;
  }
  return 0;
}

function errorCode(value: unknown): string {
  return isRecord(value) && typeof value.error === "string" && value.error ? value.error : "skill_gateway_error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
