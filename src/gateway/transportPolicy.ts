import { isAgentHost, type AgentHost } from "../core/agentHosts.js";
import { managedReadSignal } from "./managedReadDeadline.js";
import { serviceDeployment, type ServiceKind } from "./serviceDeployment.js";

/** Production credentials may only leave for these product-owned origins.
 * Tests may inject a transport, but workspace settings cannot opt out. */
export function trustedServiceUrl(value: string, kind: "account" | "skills" | "account-web", injectedTransport = false): URL {
  const url = new URL(value);
  const expected = injectedTransport ? undefined : serviceDeployment().origins[kind];
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/"
    || (!injectedTransport && url.origin !== expected)) throw Error("editorlm_service_origin_invalid");
  return url;
}

/** Protected cloud configuration overrides workspace-supplied endpoints. */
export function configuredServiceUrl(value: string, kind: ServiceKind, injectedTransport = false): URL {
  const operator = injectedTransport ? undefined : serviceDeployment();
  return trustedServiceUrl(operator?.name === "credits-new-azure" ? operator.origins[kind] : value, kind, injectedTransport);
}

export function transportOptions(timeoutMs = 120_000): Pick<RequestInit, "redirect" | "signal"> {
  const operation = managedReadSignal();
  operation?.throwIfAborted();
  const request = AbortSignal.timeout(timeoutMs);
  return { redirect: "error", signal: operation ? AbortSignal.any([operation, request]) : request };
}

export async function boundedJson(response: Response, limit = 1024 * 1024): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw Error("editorlm_response_invalid");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error("editorlm_response_too_large");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function requireFreshManagedBody(expiresAt: string): void {
  const expiry = Date.parse(expiresAt);
  // This limits acceptance, not how long already-read instructions stay in an
  // agent's context. Bodies are fetched anew and never cached by the extension.
  // Five minutes covers ordinary client/server clock skew. The generous upper
  // bound prevents a server TTL adjustment becoming a client-wide outage while
  // still rejecting an effectively permanent response.
  if (!Number.isFinite(expiry) || expiry < Date.now() - 5 * 60_000 || expiry > Date.now() + 24 * 60 * 60_000) throw Error("managed_content_expired");
}

export interface ManagedProjectContext {
  host?: AgentHost;
  capabilities?: { id: string; version: string }[];
}
export function managedProjectContext(value: ManagedProjectContext): ManagedProjectContext {
  if (value.host !== undefined && !isAgentHost(value.host)) throw Error("invalid_agent_host");
  if (value.capabilities !== undefined && (!Array.isArray(value.capabilities) || value.capabilities.length > 100
    || value.capabilities.some(item => !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(item.id) || !/^\d+\.\d+\.\d+$/.test(item.version)))) throw Error("invalid_capabilities");
  return { ...(value.host ? { host: value.host } : {}), ...(value.capabilities ? { capabilities: value.capabilities.map(({ id, version }) => ({ id, version })) } : {}) };
}

export function requireReturnedContext(value: unknown, request: ManagedProjectContext): void {
  if (request.host === undefined && request.capabilities === undefined) return;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || JSON.stringify(managedProjectContext(value as ManagedProjectContext)) !== JSON.stringify(managedProjectContext(request))) throw Error("managed_context_mismatch");
}

export function requireReturnedContextWithDrops(value: unknown, dropped: unknown, request: ManagedProjectContext): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("managed_context_mismatch");
  const context = managedProjectContext(value as ManagedProjectContext);
  if (context.host !== request.host || !Array.isArray(context.capabilities) || !Array.isArray(dropped)) throw Error("managed_context_mismatch");
  const rejected = dropped.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("managed_context_mismatch");
    const record = item as Record<string, unknown>;
    if (typeof record.reason !== "string" || !["capability_entitlement_required", "capability_release_not_found", "capability_release_revoked", "capability_release_unavailable"].includes(record.reason)) throw Error("managed_context_mismatch");
    return managedProjectContext({ capabilities: [{ id: String(record.id), version: String(record.version) }] }).capabilities![0]!;
  });
  const key = (item: { id: string; version: string }) => `${item.id}@${item.version}`;
  const actual = [...context.capabilities, ...rejected].map(key).sort();
  const expected = (request.capabilities ?? []).map(key).sort();
  if (new Set(actual).size !== actual.length || JSON.stringify(actual) !== JSON.stringify(expected)) throw Error("managed_context_mismatch");
}
