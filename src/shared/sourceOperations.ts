import { randomUUID } from "node:crypto";
import { assertSourceRevision, sourceDomains, sourceRevision, type SourceDomain, type SourceLifecycle, type SourceRevision } from "./sourceState.js";

export interface SourceOperation extends SourceRevision {
  operationId: string;
  ownerId: string;
  ownerPid: number;
  startedAt: string;
  heartbeatAt: string;
}
export type ActiveSourceOperations = Partial<Record<SourceDomain, SourceOperation>>;

export function validActiveSourceOperations(value: unknown): value is ActiveSourceOperations {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([domain, item]) => sourceDomains.includes(domain as SourceDomain)
    && item && typeof item === "object" && !Array.isArray(item)
    && Object.keys(item).length === 9
    && ["operationId", "ownerId", "sourceId"].every(key => typeof item[key] === "string" && item[key].trim().length > 0 && item[key].length <= 128)
    && Number.isSafeInteger(item.ownerPid) && item.ownerPid > 0
    && /^v[1-9]\d*$/.test(item.versionId) && /^[a-f0-9]{64}$/.test(item.sourceSha256)
    && Number.isSafeInteger(item.canonicalRevision) && item.canonicalRevision >= 0
    && typeof item.startedAt === "string" && Number.isFinite(Date.parse(item.startedAt))
    && typeof item.heartbeatAt === "string" && Date.parse(item.heartbeatAt) >= Date.parse(item.startedAt));
}

/** Call only inside source-registry.lock. No timeout steals a live owner's slot.
 * The caller reaps confirmed-dead owners separately, then retries the claim. */
export function claimSourceOperation(record: SourceLifecycle, expected: SourceRevision, domain: SourceDomain,
  owner: { ownerId: string; ownerPid: number }, now = new Date().toISOString()): SourceOperation | undefined {
  assertSourceRevision(record, expected);
  if (!sourceDomains.includes(domain)) throw new Error("Unknown operation domain.");
  const active = record.activeOperations ?? {};
  const canonicalWriter = domain === "extraction" || domain === "completion";
  if (active[domain] || canonicalWriter && (active.extraction || active.completion)) return undefined;
  const operation: SourceOperation = { ...expected, ...owner, operationId: randomUUID(), startedAt: now, heartbeatAt: now };
  if (!validActiveSourceOperations({ [domain]: operation })) throw new Error("Invalid source operation owner or timestamp.");
  record.activeOperations = { ...active, [domain]: operation };
  return structuredClone(operation);
}

/** Fence publication before touching canonical files, under the same lock used
 * for the final registry commit. Matching content alone is never sufficient. */
export function assertSourceOperation(record: SourceLifecycle, domain: SourceDomain, expected: SourceOperation): void {
  const active = record.activeOperations?.[domain];
  if (!active || active.operationId !== expected.operationId || active.ownerId !== expected.ownerId
    || active.ownerPid !== expected.ownerPid) throw new Error("Source operation ownership changed; publication rejected.");
  assertSourceRevision(record, active);
  assertSourceRevision(record, expected);
}

export function heartbeatSourceOperation(record: SourceLifecycle, domain: SourceDomain, expected: SourceOperation,
  now = new Date().toISOString()): void {
  assertSourceOperation(record, domain, expected);
  const active = record.activeOperations![domain]!;
  if (!Number.isFinite(Date.parse(now)) || Date.parse(now) < Date.parse(active.heartbeatAt)) throw new Error("Invalid operation heartbeat.");
  active.heartbeatAt = now;
}

/** A close callback may release its own slot even after source replacement or
 * successful publication changed the revision. It never releases a newer run,
 * and does not set the current domain's outcome. */
export function releaseSourceOperation(record: SourceLifecycle, domain: SourceDomain, expected: SourceOperation): boolean {
  const active = record.activeOperations?.[domain];
  if (!active || active.operationId !== expected.operationId || active.ownerId !== expected.ownerId || active.ownerPid !== expected.ownerPid) return false;
  delete record.activeOperations![domain];
  if (!Object.keys(record.activeOperations!).length) delete record.activeOperations;
  return true;
}

export function operationMatchesCurrentRevision(record: SourceLifecycle, operation: SourceOperation): boolean {
  const revision = sourceRevision(record);
  return Object.entries(revision).every(([key, value]) => operation[key as keyof SourceRevision] === value);
}
