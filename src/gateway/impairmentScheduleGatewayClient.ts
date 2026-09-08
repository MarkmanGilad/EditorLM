import { trustedServiceUrl, transportOptions } from "./transportPolicy.js";
import { managedContentFetch, managedContentJson } from "./managedServiceTransport.js";
export interface ImpairmentScheduleSessionProvider {
  getActiveAccessToken(forceRefresh?: boolean): Promise<string>;
}

export type ImpairmentScheduleView = "structured" | "source" | "both";

export interface ImpairmentScheduleGatewayRequest {
  query?: string;
  chapter?: string;
  provisionId?: string;
  limit?: number;
  view?: ImpairmentScheduleView;
  clientVersion: string;
  requestId: string;
  capabilityVersion?: string;
}

export interface ImpairmentSourceLocator {
  sourceProvisionId: string;
  startAnchor: string;
  endAnchor?: string;
  fragmentSha256: string;
}

export interface ImpairmentScheduleGatewayResult {
  requestId: string;
  view: ImpairmentScheduleView;
  datasetVersion: string;
  sourceVersion: string;
  sourceSha256: string;
  currencyWarning: string;
  structuredInterpretation?: unknown;
  sourceLocator?: ImpairmentSourceLocator;
}

export class ImpairmentScheduleGatewayHttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`EditorLM impairment-schedule request failed (${status}: ${code}).`);
    this.name = "ImpairmentScheduleGatewayHttpError";
  }
}

export class ImpairmentScheduleGatewayClient {
  private readonly endpoint: string;
  private readonly fetchImplementation: typeof fetch;

  constructor(private readonly options: {
    serviceUrl: string;
    sessionProvider: ImpairmentScheduleSessionProvider;
    fetchImplementation?: typeof fetch;
  }) {
    if (!options.serviceUrl.trim()) throw new Error("The EditorLM managed service is not configured yet.");
    const serviceUrl = trustedServiceUrl(options.serviceUrl, "skills", Boolean(options.fetchImplementation));
    this.endpoint = `${serviceUrl.toString().replace(/\/$/, "")}/v1/impairment-schedule/lookup`;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  async lookup(value: ImpairmentScheduleGatewayRequest): Promise<ImpairmentScheduleGatewayResult> {
    let request: ImpairmentScheduleGatewayRequest;
    try { request = validateScheduleRequest(value); }
    catch (error) {
      // These messages are authored validation guidance, never request content.
      throw Object.assign(error instanceof Error ? error : new Error("Invalid schedule request."),
        { code: "invalid_schedule_request", publicMessage: true });
    }
    let token = await this.options.sessionProvider.getActiveAccessToken();
    let response = await this.send(request, token);
    if (response.status === 401) {
      await response.body?.cancel();
      token = await this.options.sessionProvider.getActiveAccessToken(true);
      response = await this.send(request, token);
    }
    const contentType = response.headers.get("content-type") ?? "";
    const payload = await managedContentJson(response, "schedule", 2_000_000).catch(error => { if (response.ok) throw error; return {}; }) as unknown;
    if (!response.ok) throw new ImpairmentScheduleGatewayHttpError(response.status, errorCode(payload));
    if (!contentType.toLowerCase().startsWith("application/json")) throw new Error("EditorLM received an invalid schedule response type.");
    return validateScheduleResponse(payload, request);
  }

  private send(request: ImpairmentScheduleGatewayRequest, token: string): Promise<Response> {
    const body: Record<string, unknown> = { view: request.view ?? "structured" };
    if (request.query !== undefined) body.query = request.query;
    if (request.chapter !== undefined) body.chapter = request.chapter;
    if (request.provisionId !== undefined) body.provision_id = request.provisionId;
    if (request.limit !== undefined) body.limit = request.limit;
    return managedContentFetch(this.fetchImplementation, this.endpoint, {
      method: "POST", ...transportOptions(),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Client-Request-Id": request.requestId,
        "X-EditorLM-Client-Version": request.clientVersion,
        ...(request.capabilityVersion ? { "X-EditorLM-Capability-Version": request.capabilityVersion } : {}),
      },
      body: JSON.stringify(body),
    }, "schedule");
  }
}

function validateScheduleRequest(value: ImpairmentScheduleGatewayRequest): ImpairmentScheduleGatewayRequest {
  const allowed = new Set(["query", "chapter", "provisionId", "limit", "view", "clientVersion", "requestId", "capabilityVersion"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error("Unsupported schedule request field.");
  const view = value.view ?? "structured";
  if (!["structured", "source", "both"].includes(view)) throw new Error("Invalid impairment-schedule view.");
  if (view !== "structured" && !value.provisionId?.trim()) throw new Error("A provision ID is required for source views. Search with view='structured' first, then use a returned provision_id with view='source' or 'both'.");
  if (!value.query?.trim() && !value.provisionId?.trim()) throw new Error("A query or provision ID is required.");
  if (value.query !== undefined && (value.query.length < 1 || value.query.length > 500)) throw new Error("Invalid schedule query.");
  if (value.chapter !== undefined && (value.chapter.length < 1 || value.chapter.length > 200)) throw new Error("Invalid schedule chapter.");
  if (value.provisionId !== undefined && (value.provisionId.length < 1 || value.provisionId.length > 500)) throw new Error("Invalid schedule provision ID.");
  if (value.limit !== undefined && (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 20)) throw new Error("Invalid schedule result limit.");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.clientVersion)) throw new Error("Invalid EditorLM client version.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)) throw new Error("Invalid schedule request ID.");
  return { ...value, view };
}

function validateScheduleResponse(value: unknown, request: ImpairmentScheduleGatewayRequest): ImpairmentScheduleGatewayResult {
  if (!isRecord(value)
    || value.requestId !== request.requestId
    || value.view !== request.view
    || !isVersion(value.datasetVersion)
    || typeof value.sourceVersion !== "string" || !value.sourceVersion
    || typeof value.sourceSha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.sourceSha256)
    || typeof value.currencyWarning !== "string") {
    throw new Error("EditorLM received an invalid schedule response.");
  }
  if ((value.view === "structured" || value.view === "both") && !isRecord(value.structuredInterpretation)) {
    throw new Error("EditorLM received an invalid structured schedule response.");
  }
  if ((value.view === "source" || value.view === "both") && !validLocator(value.sourceLocator)) {
    throw new Error("EditorLM received an invalid schedule source locator.");
  }
  return value as unknown as ImpairmentScheduleGatewayResult;
}

function validLocator(value: unknown): value is ImpairmentSourceLocator {
  return isRecord(value)
    && typeof value.sourceProvisionId === "string" && value.sourceProvisionId.length > 0
    && typeof value.startAnchor === "string" && /^Seif\d+$/.test(value.startAnchor)
    && (value.endAnchor === undefined || (typeof value.endAnchor === "string" && /^Seif\d+$/.test(value.endAnchor)))
    && typeof value.fragmentSha256 === "string" && /^[0-9a-f]{64}$/.test(value.fragmentSha256);
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value);
}

function errorCode(value: unknown): string {
  return isRecord(value) && typeof value.error === "string" && value.error ? value.error : "schedule_gateway_error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
