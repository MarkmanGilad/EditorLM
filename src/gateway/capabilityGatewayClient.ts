import { randomUUID, type KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CapabilityContractError, compareVersions, isCapabilityId, record, requireContract, versionParts, type CapabilityRelease, type SignedCapabilityRelease } from "../capabilities/contracts.js";
import { resolveCapabilityReleases, type CapabilityTarget } from "../capabilities/resolver.js";
import { verifyCapabilityRelease } from "../capabilities/signatures.js";
import type { SkillGatewaySessionProvider } from "./skillGatewayClient.js";
import { configuredServiceUrl, transportOptions } from "./transportPolicy.js";

/** Distinguish actual unavailable transport from arbitrary server error strings. */
export class CapabilityServiceUnavailableError extends CapabilityContractError {
  constructor() { super("capability_service_unavailable"); }
}

export interface ResolvedCapabilities {
  releases: CapabilityRelease[];
  totalBytes: number;
  envelopes?: SignedCapabilityRelease[];
}

export async function boundedResponse(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  requireContract(reader, "capability_response_invalid");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      requireContract(size <= limit, "capability_response_too_large");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}

export class CapabilityGatewayClient {
  private readonly base: URL;
  private readonly fetcher: typeof fetch;
  constructor(private readonly options: {
    serviceUrl: string;
    sessionProvider: SkillGatewaySessionProvider;
    target: CapabilityTarget;
    trustedKeys: ReadonlyMap<string, string | KeyObject>;
    fetchImplementation?: typeof fetch;
  }) {
    this.base = configuredServiceUrl(options.serviceUrl, "skills", Boolean(options.fetchImplementation));
    requireContract(this.base.protocol === "https:" && !this.base.username && !this.base.password
      && !this.base.search && !this.base.hash && this.base.pathname === "/", "capability_service_invalid");
    versionParts(options.target.clientVersion);
    this.fetcher = options.fetchImplementation ?? fetch;
  }

  async catalog(): Promise<CapabilityRelease[]> {
    const suffix = this.options.target.os === "linux" ? `?os=linux&arch=${this.options.target.arch}` : "";
    const payload = await this.json(`/v1/capabilities/catalog${suffix}`);
    requireContract(Array.isArray(payload.entries) && payload.entries.length <= 1000);
    const releases = payload.entries.map(entry => this.release(entry));
    requireContract(new Set(releases.map(item => `${item.id}@${item.version}`)).size === releases.length);
    // Verify every envelope first, including entries for other platforms.
    // Setup must not offer packages that this computer cannot install.
    return releases.filter(release => release.targets.some(target =>
      target.os === this.options.target.os && target.arch === this.options.target.arch));
  }

  async resolve(requested: readonly { id: string; version?: string }[]): Promise<ResolvedCapabilities> {
    requireContract(requested.length > 0 && requested.length <= 100);
    for (const item of requested) {
      requireContract(isCapabilityId(item.id));
      if (item.version !== undefined) versionParts(item.version);
    }
    const payload = await this.json("/v1/capabilities/resolve", {
      releases: requested.map(item => ({ id: item.id, ...(item.version ? { version: item.version } : {}) })),
      os: this.options.target.os, arch: this.options.target.arch,
    });
    requireContract(Array.isArray(payload.releases) && payload.releases.length <= 100);
    const releases = payload.releases.map(entry => this.release(entry));
    const roots = requested.map(item => {
      const candidates = releases.filter(release => release.id === item.id && (!item.version || item.version === release.version));
      requireContract(candidates.length === 1, "capability_resolution_mismatch");
      return { id: item.id, version: candidates[0].version };
    });
    const ordered = resolveCapabilityReleases(roots, releases, this.options.target);
    requireContract(ordered.length === releases.length, "capability_resolution_mismatch");
    const totalBytes = ordered.reduce((sum, release) => sum + release.assets.reduce((size, asset) => size + asset.size, 0), 0);
    requireContract(Number.isSafeInteger(totalBytes) && totalBytes === payload.totalBytes, "capability_resolution_mismatch");
    // Download URLs are derived from verified identities and paths, never accepted from the response.
    return { releases: ordered, totalBytes, envelopes: ordered.map(release => {
      const entry = (payload.releases as { id: string; version: string; envelope: SignedCapabilityRelease }[]).find(entry => entry.id === release.id && entry.version === release.version)!;
      return entry.envelope;
    }) };
  }

  /** Read-only portability for core skill declarations, never native packages or project state.
   * Both exact releases must still be signed, published and authorized now. */
  async equivalentCoreSkillRelease(projectVersion: string): Promise<CapabilityRelease> {
    versionParts(projectVersion);
    const catalogs = await Promise.all([
      this.json("/v1/capabilities/catalog?category=core"),
      this.json("/v1/capabilities/catalog?category=core&os=linux&arch=x64"),
    ]);
    const releases = catalogs.flatMap(payload => {
      requireContract(Array.isArray(payload.entries) && payload.entries.length <= 1000);
      const verified = payload.entries.map(entry => this.release(entry));
      requireContract(new Set(verified.map(item => `${item.id}@${item.version}`)).size === verified.length);
      return verified;
    });
    const identities = new Map<string, CapabilityRelease>();
    for (const release of releases) {
      const key = `${release.id}@${release.version}`;
      requireContract(!identities.has(key) || isDeepStrictEqual(identities.get(key), release), "capability_resolution_mismatch");
      identities.set(key, release);
    }
    const eligible = (release: CapabilityRelease) => release.id === "editorlm.core" && release.category === "core"
      && release.assets.length === 0 && release.dependencies.length === 0 && release.components.length === 1
      && release.components[0].type === "managed-skills" && release.components[0].handlerVersion === 1
      && compareVersions(this.options.target.clientVersion, release.minimumClientVersion) >= 0;
    const source = releases.find(release => release.id === "editorlm.core" && release.version === projectVersion);
    requireContract(source && eligible(source), "capability_core_equivalence_unavailable");
    const native = releases.filter(release => eligible(release)
      && release.targets.some(target => target.os === this.options.target.os && target.arch === this.options.target.arch)
      && isDeepStrictEqual(release.components, source.components))
      .sort((a, b) => compareVersions(b.version, a.version))[0];
    requireContract(native, "capability_core_equivalence_unavailable");
    // Separate requests retain the server's one-version-per-package authorization contract.
    await this.authorize([source]);
    if (source.version !== native.version) await this.authorize([native]);
    return native;
  }

  async authorize(releases: readonly CapabilityRelease[]): Promise<void> {
    const expected = releases.map(({ id, version }) => ({ id, version }));
    const payload = await this.json("/v1/capabilities/authorize", { releases: expected });
    requireContract(payload.authorized === true && JSON.stringify(payload.releases) === JSON.stringify(expected), "capability_authorization_invalid");
  }

  async asset(release: CapabilityRelease, asset: CapabilityRelease["assets"][number]): Promise<Response> {
    requireContract(release.assets.some(item => item.path === asset.path && item.sha256 === asset.sha256 && item.size === asset.size));
    const suffix = `/v1/capabilities/assets/${release.id}/${release.version}/${asset.path.split("/").map(encodeURIComponent).join("/")}`;
    return this.request(suffix);
  }

  private release(entry: unknown): CapabilityRelease {
    record(entry);
    const release = verifyCapabilityRelease(entry.envelope, this.options.trustedKeys);
    requireContract(entry.id === release.id && entry.version === release.version && entry.category === release.category
      && ["published", "superseded"].includes(String(entry.releaseStatus)), "capability_resolution_mismatch");
    return release;
  }

  private async json(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await this.request(path, body);
    requireContract(response.headers.get("content-type")?.startsWith("application/json"), "capability_response_invalid");
    let bytes: Uint8Array;
    try { bytes = await boundedResponse(response, 16 * 1024 * 1024); }
    catch (error) {
      if (error instanceof CapabilityContractError) throw error;
      throw new CapabilityServiceUnavailableError();
    }
    const payload: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
    record(payload);
    requireContract(payload.schemaVersion === 1, "capability_schema_unsupported");
    return payload;
  }

  private async request(path: string, body?: unknown): Promise<Response> {
    const requestId = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.options.sessionProvider.getActiveAccessToken(attempt === 1);
      const policy = transportOptions();
      let response: Response;
      try { response = await this.fetcher(new URL(path, this.base), {
        method: body === undefined ? "GET" : "POST", ...policy,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Client-Request-Id": requestId,
          "X-EditorLM-Client-Version": this.options.target.clientVersion, "Cache-Control": "no-store" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }); } catch { throw new CapabilityServiceUnavailableError(); }
      if (response.status >= 500 || response.status === 408) {
        await response.body?.cancel().catch(() => {});
        throw new CapabilityServiceUnavailableError();
      }
      if (response.status === 401 && attempt === 0) { await response.body?.cancel(); continue; }
      if (!response.ok) {
        const known = new Set(["capability_dependency_conflict", "client_update_required", "capability_release_revoked", "skill_entitlement_required", "entitlement_required", "skill_rate_limited", "rate_limited", "capability_entitlement_required", "capability_release_not_found", "capability_release_unavailable", "capability_target_incompatible", "unauthenticated"]);
        let code: unknown;
        try {
          const payload = JSON.parse(Buffer.from(await boundedResponse(response, 16_384)).toString("utf8"));
          code = payload?.error;
        } catch { /* Unknown or oversized errors never expose server diagnostics. */ }
        requireContract(false, typeof code === "string" && known.has(code) ? code : response.status === 403 ? "capability_not_authorized" : "capability_service_unavailable");
      }
      return response;
    }
    throw new Error("capability_service_unavailable");
  }
}
