import { validActiveSourceOperations, type ActiveSourceOperations } from "./sourceOperations.js";
import { createHash, randomUUID } from "node:crypto";
import { validateOcrLanguages } from "../core/languages.js";

export const sourceDomains = ["extraction", "completion", "summary", "embedding"] as const;
export type SourceDomain = typeof sourceDomains[number];
export type DomainStatus = "not_required" | "pending" | "processing" | "finished" | "failed";
export interface DomainState { status: DomainStatus; note: string }
export interface SourceVersionState {
  sourceSha256: string;
  canonicalRevision: number;
  canonicalTextSha256: string | null;
  locationMapSha256: string | null;
  locationsSha256: string | null;
  parsedTextPath?: string;
  locationMapPath?: string;
  domains: Record<SourceDomain, DomainState>;
}
export interface SourceLifecycle {
  ocrLanguageSelection?: string[];
  activeOperations?: ActiveSourceOperations;
  sourceId: string;
  currentVersion: string;
  versions: Record<string, SourceVersionState>;
  maintenance: { approvalRefs: Partial<Record<SourceDomain, string[]>> };
}
export interface SourceRevision {
  sourceId: string;
  versionId: string;
  sourceSha256: string;
  canonicalRevision: number;
}
export interface SourceApproval {
  approvedVersionId?: string;
  replacesApprovalIds?: string[];
  sourceId: string;
  domains: SourceDomain[];
  scope: { kind: "whole_source" } | { kind: "source_locations"; versionId: string; locations: string[] };
  contexts: string[];
  maintainOnUpdate: boolean;
  approvedAt: string;
  requestQuote: string;
}

const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
const statusValues = new Set<DomainStatus>(["not_required", "pending", "processing", "finished", "failed"]);
const state = (status: DomainStatus, note = ""): DomainState => ({ status, note });

export function validSourceLifecycle(value: unknown): value is SourceLifecycle {
  if (!object(value) || typeof value.sourceId !== "string" || !value.sourceId.trim() || value.sourceId.length > 128
    || !object(value.versions) || !Object.keys(value.versions).length || !/^v[1-9]\d*$/.test(value.currentVersion)
    || !object(value.maintenance) || !object(value.maintenance.approvalRefs)) return false;
  if (value.activeOperations !== undefined && !validActiveSourceOperations(value.activeOperations)) return false;
  if (value.ocrLanguageSelection !== undefined) {
    try { validateOcrLanguages(value.ocrLanguageSelection); } catch { return false; }
  }
  let maximum = 0;
  for (const [id, version] of Object.entries(value.versions)) {
    const match = /^v([1-9]\d*)$/.exec(id), number = Number(match?.[1]);
    if (!Number.isSafeInteger(number) || !object(version) || !hash(version.sourceSha256)
      || !Number.isSafeInteger(version.canonicalRevision) || version.canonicalRevision < 0
      || ![version.canonicalTextSha256, version.locationMapSha256, version.locationsSha256].every(v => v === null || hash(v))
      || !object(version.domains) || Object.keys(version.domains).length !== sourceDomains.length
      || sourceDomains.some(domain => !object(version.domains[domain]))) return false;
    try { for (const domain of sourceDomains) validateDomainState(version.domains[domain]); } catch { return false; }
    if ((version.canonicalTextSha256 === null) !== (version.canonicalRevision === 0)
      || version.parsedTextPath !== undefined && !relativeArtifactPath(version.parsedTextPath)
      || version.locationMapPath !== undefined && !relativeArtifactPath(version.locationMapPath)) return false;
    maximum = Math.max(maximum, number);
  }
  if (value.currentVersion !== `v${maximum}`) return false;
  return Object.entries(value.maintenance.approvalRefs).every(([domain, refs]) => sourceDomains.includes(domain as SourceDomain)
    && Array.isArray(refs) && new Set(refs).size === refs.length
    && refs.every(ref => typeof ref === "string" && !!ref.trim() && ref.length <= 128));
}

function relativeArtifactPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\\:\0]/.test(value)
    && value.split("/").every(part => !!part && part !== "." && part !== "..");
}
function freshVersion(sourceSha256: string, summaryNotRequired: boolean): SourceVersionState {
  if (!hash(sourceSha256)) throw new Error("A source version requires an observed SHA-256.");
  return { sourceSha256, canonicalRevision: 0, canonicalTextSha256: null, locationMapSha256: null, locationsSha256: null,
    domains: { extraction: state("pending"), completion: state("pending", "Completion needs have not been assessed."),
      summary: state(summaryNotRequired ? "not_required" : "pending", summaryNotRequired ? "Summary not selected." : "Selected summary is pending."), embedding: state("pending", "Awaiting an approved source scope.") } };
}

/** New identity only. Never call to upgrade an existing registry record. */
export function createSourceLifecycle(sourceSha256: string, summaryNotRequired = true, sourceId = `source-${randomUUID()}`): SourceLifecycle {
  if (!sourceId.trim() || sourceId.length > 128) throw new Error("Invalid source identity.");
  return { sourceId, currentVersion: "v1", versions: { v1: freshVersion(sourceSha256, summaryNotRequired) }, maintenance: { approvalRefs: {} } };
}

export function sourceContentBinding(record: SourceLifecycle) {
  const { sourceId, versionId, sourceSha256 } = sourceRevision(record);
  return { sourceId, versionId, sourceSha256 };
}

export function sameSourceContentBinding(value: any, binding: ReturnType<typeof sourceContentBinding>): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 3 && value.sourceId === binding.sourceId && value.versionId === binding.versionId && value.sourceSha256 === binding.sourceSha256;
}

export function sourceRevision(record: SourceLifecycle): SourceRevision {
  const version = record.versions[record.currentVersion];
  if (!version) throw new Error("Current source version is missing.");
  return { sourceId: record.sourceId, versionId: record.currentVersion, sourceSha256: version.sourceSha256, canonicalRevision: version.canonicalRevision };
}

/** Read-only status projection. A changed original awaiting registration has no
 * allocated new version yet, so retain the registered identity and say so. */
export function sourceStateSnapshot(record: SourceLifecycle & { observedSourceSha256?: string }) {
  const revision = sourceRevision(record);
  const registrationPending = !!record.observedSourceSha256 && record.observedSourceSha256 !== revision.sourceSha256;
  const domains = structuredClone(record.versions[record.currentVersion]!.domains);
  if (registrationPending) for (const domain of sourceDomains) domains[domain] = state("pending", "The changed original awaits version registration.");
  return { ...revision, domains, registrationPending };
}

/** Each publisher checks the revision it read, under the existing registry lock. */
export function assertSourceRevision(record: SourceLifecycle, expected: SourceRevision): void {
  const current = sourceRevision(record);
  if (Object.entries(current).some(([key, value]) => expected?.[key as keyof SourceRevision] !== value)) {
    throw new Error("Source identity, version or canonical revision changed; publication rejected.");
  }
}

export function advanceSourceVersion(record: SourceLifecycle, sourceSha256: string, summaryNotRequired = true): boolean {
  if (!hash(sourceSha256)) throw new Error("A source version requires an observed SHA-256.");
  if (sourceRevision(record).sourceSha256 === sourceSha256) return false;
  const numbers = Object.keys(record.versions).map(id => /^v([1-9]\d*)$/.exec(id)).map(match => Number(match?.[1]));
  if (numbers.some(number => !Number.isSafeInteger(number))) throw new Error("Invalid source version history.");
  const next = Math.max(...numbers) + 1;
  if (!Number.isSafeInteger(next)) throw new Error("Source version counter exhausted.");
  const versionId = `v${next}`;
  record.versions[versionId] = freshVersion(sourceSha256, summaryNotRequired);
  record.currentVersion = versionId;
  return true;
}

/** Review/status metadata alone does not change the canonical revision. Hash
 * the logical location coordinates, separately from the full map integrity hash. */
export function fingerprintCanonicalLocations(entries: ReadonlyArray<Record<string, unknown>>): string {
  const keys = ["elementId", "pageNumber", "parsedTextLineEnd", "parsedTextLineStart", "sourceLocation", "unitIndex", "unitKind"];
  const locations = entries.map(entry => Object.fromEntries(keys.filter(key => entry[key] !== undefined).map(key => [key, entry[key]])));
  return createHash("sha256").update(JSON.stringify(locations)).digest("hex");
}

export function publishCanonicalRevision(record: SourceLifecycle, expected: SourceRevision, publication: {
  canonicalTextSha256: string; locationMapSha256: string | null; locationsSha256: string | null;
  parsedTextPath: string; locationMapPath?: string;
}, completion: DomainState, renewRevision = false): boolean {
  assertSourceRevision(record, expected);
  if (!hash(publication.canonicalTextSha256) || ![publication.locationMapSha256, publication.locationsSha256].every(v => v === null || hash(v))) {
    throw new Error("Invalid canonical publication fingerprints.");
  }
  if (!relativeArtifactPath(publication.parsedTextPath)
    || publication.locationMapPath !== undefined && !relativeArtifactPath(publication.locationMapPath)
    || Object.keys(publication).some(key => !["canonicalTextSha256", "locationMapSha256", "locationsSha256", "parsedTextPath", "locationMapPath"].includes(key))) {
    throw new Error("Invalid canonical publication artifacts.");
  }
  validateDomainState(completion);
  const version = record.versions[record.currentVersion]!;
  const changed = renewRevision || version.canonicalTextSha256 !== publication.canonicalTextSha256 || version.locationsSha256 !== publication.locationsSha256;
  if (changed) {
    if (!Number.isSafeInteger(version.canonicalRevision + 1)) throw new Error("Canonical revision counter exhausted.");
    version.canonicalRevision++;
    if (version.domains.summary.status !== "not_required") version.domains.summary = state("pending", "Canonical publication changed.");
    version.domains.embedding = state("pending", "Canonical publication changed; reconcile the index.");
  }
  Object.assign(version, publication);
  if (publication.locationMapPath === undefined) delete version.locationMapPath;
  version.domains.extraction = state("finished");
  version.domains.completion = { ...completion };
  return changed;
}

function validateDomainState(value: DomainState): void {
  if (!value || !statusValues.has(value.status) || typeof value.note !== "string" || value.note.length > 4000
    || Object.keys(value).some(key => !["status", "note"].includes(key))) throw new Error("Invalid source domain state.");
}

/** Internal owner boundary, not an agent-provided generic status setter. */
export function publishDomainState(record: SourceLifecycle, expected: SourceRevision, domain: SourceDomain, value: DomainState): void {
  assertSourceRevision(record, expected);
  if (!sourceDomains.includes(domain)) throw new Error("Unknown source domain.");
  validateDomainState(value);
  record.versions[record.currentVersion]!.domains[domain] = { ...value };
}

export function validSourceApproval(value: any): value is SourceApproval {
  if (!value || typeof value !== "object" || typeof value.sourceId !== "string" || !value.sourceId.trim()
    || !Array.isArray(value.domains) || !value.domains.length || new Set(value.domains).size !== value.domains.length
    || value.domains.some((d: SourceDomain) => !sourceDomains.includes(d))
    || !Array.isArray(value.contexts) || value.contexts.some((c: unknown) => typeof c !== "string" || !c.trim())
    || new Set(value.contexts).size !== value.contexts.length || typeof value.maintainOnUpdate !== "boolean"
    || typeof value.approvedAt !== "string" || !Number.isFinite(Date.parse(value.approvedAt))
    || typeof value.requestQuote !== "string" || !value.requestQuote.trim() || value.requestQuote.length > 16000) return false;
  if (value.replacesApprovalIds !== undefined && (!Array.isArray(value.replacesApprovalIds) || !value.replacesApprovalIds.length
    || value.replacesApprovalIds.some((id: unknown) => typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id))
    || new Set(value.replacesApprovalIds).size !== value.replacesApprovalIds.length)) return false;
  if (value.approvedVersionId !== undefined && !/^v[1-9]\d*$/.test(value.approvedVersionId)) return false;
  const scope = value.scope;
  return scope?.kind === "whole_source" ? Object.keys(scope).length === 1
    : scope?.kind === "source_locations" && /^v[1-9]\d*$/.test(scope.versionId)
      && Array.isArray(scope.locations) && scope.locations.length > 0 && scope.locations.length <= 10000
      && scope.locations.every((location: unknown) => typeof location === "string" && location.trim().length > 0)
      && Object.keys(scope).every(key => ["kind", "versionId", "locations"].includes(key));
}

/** Selection is an applicable recorded approval, not a summary artifact or waiver. */
export function summaryApprovals(record: SourceLifecycle, approvals: Record<string, SourceApproval>) {
  return (record.maintenance?.approvalRefs?.summary ?? []).flatMap(id => {
    const approval = approvals[id];
    if (!validSourceApproval(approval) || approval.sourceId !== record.sourceId || !approval.domains.includes("summary")) return [];
    const sameVersion = approval.approvedVersionId === record.currentVersion
      || approval.scope.kind === "source_locations" && approval.scope.versionId === record.currentVersion;
    if (!approval.maintainOnUpdate && !sameVersion) return [];
    const requiresScopeMapping = approval.scope.kind === "source_locations" && approval.scope.versionId !== record.currentVersion;
    return [{ id, approval, requiresScopeMapping }];
  });
}

export function selectedSummaryApprovals(record: SourceLifecycle, approvals: Record<string, SourceApproval>) {
  return summaryApprovals(record, approvals).filter(item => !item.requiresScopeMapping);
}

/** Return exact approved scopes, never merge a bounded approval into whole-source
 * permission or infer consent from completion, a summary or a free-form note. */
export function maintenanceApprovals(record: SourceLifecycle, approvals: Record<string, SourceApproval>, domain: SourceDomain) {
  return (record.maintenance.approvalRefs[domain] ?? []).flatMap(id => {
    const approval = approvals[id];
    if (!validSourceApproval(approval) || approval.sourceId !== record.sourceId || !approval.maintainOnUpdate || !approval.domains.includes(domain)) return [];
    return [{ id, approval, requiresScopeMapping: approval.scope.kind !== "whole_source" && approval.scope.versionId !== record.currentVersion }];
  });
}


/** Read-only conversation handoff. Full scopes remain in the approval records;
 * never turn several bounded permissions into a whole-source instruction. */
export function agentMaintenanceTasks(record: SourceLifecycle & { navigation?: { contextSummaries?: Record<string, { complete: boolean; stale?: boolean }> } }, approvals: Record<string, SourceApproval>) {
  return (["completion", "summary"] as const).flatMap(domain => {
    const status = record.versions[record.currentVersion]!.domains[domain].status;
    if (status !== "pending" && !(domain === "summary" && (status === "finished" || maintenanceApprovals(record, approvals, domain).some(item => item.requiresScopeMapping)))) return [];
    return maintenanceApprovals(record, approvals, domain).flatMap(({ id, approval, requiresScopeMapping }) => {
      const contextIds = domain === "summary" ? approval.contexts.filter(contextId => {
        const summary = record.navigation?.contextSummaries?.[contextId];
        return !summary?.complete || summary.stale === true;
      }) : [];
      if (status === "finished" && !contextIds.length) return [];
      return [{ domain, approvalId: id,
        ...(status === "finished" ? { contextIds } : {}),
        nextAction: requiresScopeMapping ? "propose_scope_mapping" as const : "read_approved_scope" as const }];
    });
  });
}
