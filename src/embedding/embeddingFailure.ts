import type { DomainState } from "../shared/sourceState.js";

export interface EmbeddingGatewayDiagnostic {
  stage?: string;
  providerStatus?: number;
  providerCode?: string;
  providerType?: string;
  settlementCode?: string;
}
const gatewayStages = new Set(["authentication", "input_validation", "provider_configuration", "reservation", "dispatch", "provider_request", "provider_response", "usage_settlement"]);
const safeCode = (value: unknown): string | undefined => typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(value) ? value : undefined;
const httpStatus = (value: unknown): number | undefined => Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599 ? Number(value) : undefined;

/** Never retain provider messages, response bodies, paths, URLs or request text. */
export function safeEmbeddingGatewayDiagnostic(value: unknown): EmbeddingGatewayDiagnostic {
  if (!value || typeof value !== "object") return {};
  const d = value as Record<string, unknown>;
  return {
    ...(typeof d.stage === "string" && gatewayStages.has(d.stage) ? { stage: d.stage } : {}),
    ...(httpStatus(d.providerStatus) ? { providerStatus: httpStatus(d.providerStatus) } : {}),
    ...(safeCode(d.providerCode) ? { providerCode: safeCode(d.providerCode) } : {}),
    ...(safeCode(d.providerType) ? { providerType: safeCode(d.providerType) } : {}),
    ...(safeCode(d.settlementCode) ? { settlementCode: safeCode(d.settlementCode) } : {}),
  };
}

export type EmbeddingFailureStage = "account_snapshot" | "snapshot_write" | "quote" | "validation" | "request_checkpoint" | "gateway_request" | "vector_checkpoint" | "publication";
export interface EmbeddingFailureContext {
  stage: EmbeddingFailureStage;
  quoteId?: string;
  requestId?: string;
  recoveryRequestId?: string;
}
interface FailureDiagnostic extends EmbeddingFailureContext {
  code: string;
  errorType: string;
  httpStatus?: number;
  gateway?: EmbeddingGatewayDiagnostic;
  attempt: number;
  automaticRetry: boolean;
}
const contexts = new WeakMap<object, EmbeddingFailureContext>();
export function rememberEmbeddingFailure(error: unknown, context: EmbeddingFailureContext): void {
  if (error && typeof error === "object" && !contexts.has(error)) contexts.set(error, { ...context });
}
const marker = "\nEmbedding diagnostic: ";
const maximumTransientRetries = 3;
const stages = new Set<EmbeddingFailureStage>(["account_snapshot", "snapshot_write", "quote", "validation", "request_checkpoint", "gateway_request", "vector_checkpoint", "publication"]);
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** Stored in the existing bounded domain note; no record/schema conversion. */
export function readEmbeddingFailure(note: string): FailureDiagnostic | undefined {
  const index = note.lastIndexOf(marker);
  if (index < 0) return undefined;
  try {
    const d = JSON.parse(note.slice(index + marker.length)) as FailureDiagnostic;
    if (!d || !stages.has(d.stage) || !safeCode(d.code) || !safeCode(d.errorType)
      || !Number.isInteger(d.attempt) || d.attempt < 1 || d.attempt > maximumTransientRetries + 1
      || typeof d.automaticRetry !== "boolean" || d.quoteId !== undefined && !uuid(d.quoteId)
      || d.requestId !== undefined && !uuid(d.requestId)
      || d.recoveryRequestId !== undefined && !uuid(d.recoveryRequestId)) return undefined;
    return d;
  } catch { return undefined; }
}
/** Account preparation has not sent source text or created a paid request. A
 * fresh maintenance session or account event may safely recheck it. */
function recoverableAccountPreparation(d: FailureDiagnostic): boolean {
  return d.stage === "account_snapshot" && !d.requestId && !d.recoveryRequestId
    && ["unknown_error", "account_service_unavailable"].includes(d.code)
    && d.attempt <= maximumTransientRetries;
}
export function embeddingMaintenanceEligible(domain: DomainState, allowPreparationRecovery = false): boolean {
  const d = readEmbeddingFailure(domain.note);
  return domain.status === "pending" || domain.status === "failed" && Boolean(d && (
    d.automaticRetry && d.attempt <= maximumTransientRetries && transientFailure(d)
    || allowPreparationRecovery && recoverableAccountPreparation(d)));
}
const networkCodes = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_SOCKET"]);
function transientFailure(d: FailureDiagnostic): boolean {
  if (d.stage === "account_snapshot" && !d.requestId && d.code === "account_service_unavailable") return true;
  if (d.stage === "account_snapshot" && !d.requestId && d.code === "unknown_error" && d.errorType === "TypeError") return true;
  if (["TimeoutError", "AbortError"].includes(d.errorType) || networkCodes.has(d.code)) return true;
  if (["SQLITE_BUSY", "SQLITE_LOCKED", "ERR_SQLITE_BUSY", "ERR_SQLITE_LOCKED", "EBUSY"].includes(d.code)) return true;
  if (d.code === "request_in_progress" || d.code === "settlement_pending") return Boolean(d.requestId);
  if (!["embedding_unavailable", "account_service_unavailable", "gateway_error"].includes(d.code)
    || ![408, 429, 500, 502, 503, 504].includes(d.httpStatus ?? 0)) return false;
  // A permanent provider/configuration rejection must never become a timed retry.
  if (d.gateway?.stage === "provider_configuration") return false;
  if (d.gateway?.providerStatus !== undefined) return [408, 429, 500, 502, 503, 504].includes(d.gateway.providerStatus);
  // An unavailable embedding response without a stage is ambiguous (for
  // example an old gateway or permanent provider rejection). Do not retry it.
  return d.code === "account_service_unavailable" || ["authentication", "reservation", "dispatch", "provider_request", "usage_settlement"].includes(d.gateway?.stage ?? "");
}

export function embeddingFailureState(error: unknown, context: EmbeddingFailureContext = { stage: "validation" }, previousNote = ""): { status: "pending" | "failed"; note: string; retryAfterMs?: number } {
  const e = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const cause = e.cause && typeof e.cause === "object" ? e.cause as Record<string, unknown> : {};
  const code = e.code === "ERR_SQLITE_ERROR" && e.errcode === 5 ? "SQLITE_BUSY"
    : e.code === "ERR_SQLITE_ERROR" && e.errcode === 6 ? "SQLITE_LOCKED"
    : safeCode(e.code) ?? safeCode(cause.code) ?? "unknown_error";
  const c = error && typeof error === "object" ? contexts.get(error) ?? context : context;
  const previous = readEmbeddingFailure(previousNote);
  const attempt = Math.min((previous && (transientFailure(previous) || recoverableAccountPreparation(previous)) ? previous.attempt : 0) + 1, maximumTransientRetries + 1);
  const d: FailureDiagnostic = {
    stage: c.stage, code, errorType: ["Error", "TypeError", "TimeoutError", "AbortError", "EmbeddingBridgeError"].includes(String(e.name)) ? String(e.name) : "Error",
    ...(c.stage === "publication" && code === "ENOENT" && uuid(c.quoteId) ? { quoteId: c.quoteId } : {}),
    ...(uuid(c.requestId) ? { requestId: c.requestId } : {}),
    ...(uuid(c.recoveryRequestId) ? { recoveryRequestId: c.recoveryRequestId } : {}),
    ...(httpStatus(e.httpStatus) ? { httpStatus: httpStatus(e.httpStatus) } : {}),
    ...(e.diagnostic ? { gateway: safeEmbeddingGatewayDiagnostic(e.diagnostic) } : {}),
    attempt, automaticRetry: false,
  };
  const rateLimited = code === "rate_limit_exceeded";
  d.automaticRetry = !rateLimited && attempt <= maximumTransientRetries && transientFailure(d);
  const waiting = code === "allowance_exhausted" ? "Waiting for budget."
    : code === "storage_quota_exceeded" ? "Waiting for cloud storage capacity. Remove files or increase storage before embedding new material."
    : code === "storage_policy_unavailable" ? "Waiting for a verified cloud storage policy."
    : code === "entitlement_required" ? "Waiting for an active EditorLM plan. Open My Account to request an extension."
    : ["account_snapshot_required", "account_inactive", "usage_consent_required", "authentication_required", "unauthenticated", "account_unverified"].includes(code) ? "Waiting for a valid signed-in account and usage consent."
    : ["quote_expired", "requote_required", "maintenance_paused", "scope_mapping_required"].includes(code) ? "Waiting for current source reconciliation." : undefined;
  const action = d.automaticRetry ? "Automatic maintenance will retry this temporary failure."
    : d.requestId ? "Retry embedding for this source; its saved request and paid vectors will be recovered."
    : "No embedding request was created by this attempt. Resolve the preparation failure, then retry embedding for this source.";
  const note = rateLimited ? "Waiting for the embedding request rate limit; automatic maintenance will retry (rate_limit_exceeded)."
    : waiting ?? `Embedding failed (${code}). ${action}`;
  return { status: rateLimited || waiting ? "pending" : "failed", note: note + marker + JSON.stringify(d),
    ...(rateLimited ? { retryAfterMs: 65_000 } : d.automaticRetry ? { retryAfterMs: Math.min(30_000 * 2 ** (attempt - 1), 120_000) } : {}) };
}
