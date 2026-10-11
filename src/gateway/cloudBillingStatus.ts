import { parseCreditUnits } from "./embeddingInput.js";

const powers = ["not-created", "running", "deallocated", "absent", "unknown"] as const;
const operations = ["none", "starting", "stopping", "archiving", "restoring", "changing", "closing", "unknown"] as const;
export type CloudStopAction = "accepted" | "busy" | "unavailable";
export function parseCloudStop(input: unknown, userId: string): CloudStopAction {
  const v = input as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).sort().join() !== "action,schemaVersion,userId"
    || v.schemaVersion !== 1 || v.userId !== userId || !["accepted", "busy", "unavailable"].includes(v.action as string))
    throw Error("editorlm_cloud_stop_invalid");
  return v.action as CloudStopAction;
}
export interface CloudBillingStatus {
  schemaVersion: 1; userId: string; observedAtUs: string;
  power: typeof powers[number]; operation: typeof operations[number];
  funding: "inactive" | "unknown" | "funded" | "grace" | "draining";
  fundingReason: "funding_denied" | "account_service_unavailable" | null;
  hourlyCreditUnits: string | null; rateRevision: number | null; rateAppliesUntilUs: string | null;
  chargeMode: "inactive" | "unknown" | "reserved" | "operator-covered";
  stopBlocker: "not-running" | "operation" | "unknown" | "none" | "editor" | "background";
  workloadObservedAtUs: string | null;
}

export function parseCloudBillingStatus(input: unknown, userId: string): CloudBillingStatus {
  const invalid = (): never => { throw Error("editorlm_cloud_billing_status_invalid"); };
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
  const v = input as Record<string, unknown>;
  const fields = ["schemaVersion", "userId", "observedAtUs", "power", "operation", "funding", "fundingReason",
    "hourlyCreditUnits", "rateRevision", "rateAppliesUntilUs", "chargeMode", "stopBlocker", "workloadObservedAtUs"];
  if (Object.keys(v).sort().join() !== fields.sort().join() || v.schemaVersion !== 1 || v.userId !== userId
    || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(userId)) return invalid();
  const member = (key: string, values: readonly string[]) => typeof v[key] === "string" && values.includes(v[key] as string);
  if (!member("power", powers) || !member("operation", operations)
    || !member("funding", ["inactive", "unknown", "funded", "grace", "draining"])
    || !member("chargeMode", ["inactive", "unknown", "reserved", "operator-covered"])
    || !member("stopBlocker", ["not-running", "operation", "unknown", "none", "editor", "background"])) return invalid();
  const observed = BigInt(parseCreditUnits(v.observedAtUs));
  if (observed > 253402300799999999n) return invalid();
  if (["none", "editor", "background"].includes(v.stopBlocker as string)) {
    const workload = BigInt(parseCreditUnits(v.workloadObservedAtUs));
    if (v.power !== "running" || v.operation !== "none" || observed < workload || observed - workload > 90000000n) return invalid();
  } else if (v.workloadObservedAtUs !== null) return invalid();
  if (v.fundingReason !== null && (!member("fundingReason", ["funding_denied", "account_service_unavailable"])
    || v.funding !== "draining")) return invalid();
  if (v.chargeMode === "reserved") {
    if (v.power !== "running" || BigInt(parseCreditUnits(v.hourlyCreditUnits)) <= 0n
      || BigInt(parseCreditUnits(v.rateAppliesUntilUs)) <= observed || typeof v.rateRevision !== "number"
      || !Number.isInteger(v.rateRevision) || v.rateRevision < 1 || v.rateRevision > 2147483647) return invalid();
  } else if (v.hourlyCreditUnits !== null || v.rateRevision !== null || v.rateAppliesUntilUs !== null) return invalid();
  if (["not-created", "deallocated", "absent"].includes(v.power as string)) {
    if (v.chargeMode !== "inactive" || v.funding !== "inactive" || v.stopBlocker !== "not-running") return invalid();
  } else if (v.power === "unknown") {
    if (v.chargeMode !== "unknown" || v.funding !== "unknown" || v.stopBlocker !== "unknown") return invalid();
  } else if (v.chargeMode === "inactive" || v.funding === "inactive" || v.stopBlocker === "not-running") return invalid();
  if (v.funding === "funded" && v.chargeMode !== "reserved" || v.funding === "grace" && v.chargeMode !== "operator-covered"
    || v.funding === "draining" && v.fundingReason === null) return invalid();
  return { ...v } as unknown as CloudBillingStatus;
}
