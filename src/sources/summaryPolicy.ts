import type { RegistryRecord, SourceVersion } from "./sourceRegistry.js";

export interface ManagedSourceIdentity {
  packageId: string;
  packageVersion: string;
  sourceVersion: string;
  sha256: string;
}
export interface SummaryRequirement {
  status: "required" | "waived";
  decidedBy: "editorlm" | "agent" | "user";
  reason: "managed_source" | "law_default" | "user_decision";
  sourceSha256: string;
  decidedAt: string;
  explanation: string;
  userRequestQuote?: string;
  scope?: "source" | "version";
  classification?: { version: SourceVersion; lineRanges: string[] };
  managedAsset?: ManagedSourceIdentity;
}
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const nonempty = (v: unknown, max = 4000): v is string => typeof v === "string" && !!v.trim() && v.length <= max;
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const isoDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

/** Validate persisted metadata too: malformed or outdated policy never waives a gate. */
export function validSummaryRequirement(value: unknown): value is SummaryRequirement {
  if (!object(value) || Object.keys(value).some(k => !["status", "decidedBy", "reason", "sourceSha256", "decidedAt", "explanation", "userRequestQuote", "scope", "classification", "managedAsset"].includes(k))
    || !["required", "waived"].includes(value.status) || !hash(value.sourceSha256)
    || !isoDate(value.decidedAt) || !nonempty(value.explanation)) return false;
  if (value.decidedBy === "user") return value.reason === "user_decision" && nonempty(value.userRequestQuote)
    && value.classification === undefined && value.managedAsset === undefined && (value.scope === undefined || ["source", "version"].includes(value.scope));
  if (value.scope !== undefined) return false;
  if (value.decidedBy === "agent") {
    const c = value.classification;
    return value.reason === "law_default" && value.status === "waived" && value.userRequestQuote === undefined && value.managedAsset === undefined
      && object(c) && Object.keys(c).every(k => ["version", "lineRanges"].includes(k))
      && object(c.version) && Object.keys(c.version).every(k => ["sourceSha256", "canonicalTextSha256", "sourceId", "versionId", "canonicalRevision"].includes(k))
      && c.version.sourceSha256 === value.sourceSha256 && hash(c.version.canonicalTextSha256)
      && Array.isArray(c.lineRanges) && c.lineRanges.length > 0 && c.lineRanges.length <= 20
      && c.lineRanges.every((r: unknown) => typeof r === "string" && /^\[L[1-9][0-9]*(?:-L[1-9][0-9]*)?\]$/.test(r));
  }
  const a = value.managedAsset;
  return value.decidedBy === "editorlm" && value.reason === "managed_source" && value.status === "waived"
    && value.userRequestQuote === undefined && value.classification === undefined && object(a)
    && Object.keys(a).every(k => ["packageId", "packageVersion", "sourceVersion", "sha256"].includes(k))
    && a.packageId === "medical.il-disability" && typeof a.packageVersion === "string" && /^\d+\.\d+\.\d+$/.test(a.packageVersion)
    && nonempty(a.sourceVersion) && a.sha256 === value.sourceSha256;
}
export function currentSummaryRequirement(record: RegistryRecord): SummaryRequirement | undefined {
  const policy = record.navigation?.summaryRequirement;
  return validSummaryRequirement(policy) && (policy.sourceSha256 === record.sourceSha256
    || policy.decidedBy === "user" && policy.scope !== "version") ? policy : undefined;
}
export function summaryWaived(record: RegistryRecord): boolean {
  return currentSummaryRequirement(record)?.status === "waived";
}
export function invalidateSummaryRequirement(record: RegistryRecord): void {
  const nav = record.navigation;
  if (nav?.summaryRequirement && nav.summaryRequirement.sourceSha256 !== record.sourceSha256 && !currentSummaryRequirement(record)) {
    delete nav.summaryRequirement;
    nav.complete = false;
    nav.stale = true;
  }
}
export function retireSummaries(nav: NonNullable<RegistryRecord["navigation"]>): void {
  if (nav.generalSummaryPath || Object.keys(nav.contextSummaries ?? {}).length) {
    nav.retiredSummaries = [...(nav.retiredSummaries ?? []), {
      version: nav.version, generalSummaryPath: nav.generalSummaryPath, summaryHashes: nav.summaryHashes,
      context: nav.context, contextSummaries: nav.contextSummaries,
    }];
  }
  delete nav.generalSummaryPath;
  delete nav.summaryKind;
  delete nav.summaryHashes;
  delete nav.summaryPublication;
  delete nav.context;
  delete nav.contextSummaries;
}

/** Internal registration only; the caller supplies identity from the signed release reader. */
export function applyManagedSummaryRequirement(record: RegistryRecord, identity: ManagedSourceIdentity): boolean {
  invalidateSummaryRequirement(record);
  if (identity.sha256 !== record.sourceSha256 || currentSummaryRequirement(record)?.decidedBy === "user"
    || currentSummaryRequirement(record)?.decidedBy === "editorlm") return false;
  const policy: SummaryRequirement = { status: "waived", decidedBy: "editorlm", reason: "managed_source",
    sourceSha256: identity.sha256, decidedAt: new Date().toISOString(), explanation: "Managed Israeli disability regulations.", managedAsset: identity };
  if (!validSummaryRequirement(policy)) return false;
  const nav: NonNullable<RegistryRecord["navigation"]> = record.navigation ?? { version: { sourceSha256: identity.sha256, canonicalTextSha256: record.lastProcessed?.canonicalTextSha256 ?? null } };
  retireSummaries(nav);
  nav.summaryRequirement = policy;
  if (!nav.description?.trim()) nav.description = "Israeli disability regulations and impairment schedule; legal reference material, not patient evidence.";
  nav.complete = false;
  record.navigation = nav;
  return true;
}
