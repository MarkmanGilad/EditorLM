/** Exact, user-scoped display data. Cached snapshots never authorize work. */
import { parseCreditUnits } from "./embeddingInput.js";
export type EditorLmAccountStatus = "invited" | "active" | "suspended" | "closing" | "deleted";
export type EditorLmAccountState = EditorLmAccountStatus | "unconfigured" | "signed-out" | "missing" | "unavailable";

interface AllowanceSnapshotBase {
  schemaVersion: 1;
  fetchedAt: string;
  expiresAt: string;
  accountStatus: EditorLmAccountStatus;
  model: string;
  pricingVersion: string;
  inputMicrousdPerMillionTokens?: number;
  planName?: string;
  planStatus?: "active" | "scheduled" | "expired" | "revoked" | "retrying" | "none" | "legacy" | "administrator";
  planEndsAt?: string;
  planActive?: boolean;
  managedSkillsAllowed?: boolean;
  unmeteredAccess?: boolean;
  desktopEdition?: boolean;
}

export type EditorLmAllowanceSnapshot = AllowanceSnapshotBase & ({
  balanceUnit?: "tokens";
  allowanceTokens: number; usedTokens: number; reservedTokens: number;
} | {
  balanceUnit: "microcredits";
  allowanceCreditUnits: string; usedCreditUnits: string; reservedCreditUnits: string;
});
export type TokenAllowanceSnapshot = Extract<EditorLmAllowanceSnapshot, { balanceUnit?: "tokens" }>;
export type CreditAllowanceSnapshot = Extract<EditorLmAllowanceSnapshot, { balanceUnit: "microcredits" }>;

export function snapshotUnits(snapshot: EditorLmAllowanceSnapshot, amount: "allowance" | "used" | "reserved" | "available"): bigint {
  if (amount === "available") return snapshotUnits(snapshot, "allowance") - snapshotUnits(snapshot, "used") - snapshotUnits(snapshot, "reserved");
  return BigInt(snapshot.balanceUnit === "microcredits" ? snapshot[`${amount}CreditUnits`] : snapshot[`${amount}Tokens`]);
}

export function formatSnapshotAmount(snapshot: EditorLmAllowanceSnapshot, amount: "allowance" | "used" | "reserved" | "available"): string {
  const value = snapshotUnits(snapshot, amount);
  if (snapshot.balanceUnit !== "microcredits") return value.toLocaleString("en-US");
  const fraction = (value % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (value / 1000000n).toLocaleString("en-US") + (fraction ? "." + fraction : "");
}

/** Counts remain token measurements; never subtract them from a credit balance. */
export function embeddingAllowance(snapshot: EditorLmAllowanceSnapshot, inputTokens: number): {
  balanceUnit?: "microcredits"; availableCreditUnits?: string;
  allowanceRemainingBefore?: number; allowanceRemainingAfterMaximum?: number;
} {
  const available = snapshotUnits(snapshot, "available");
  return snapshot.balanceUnit === "microcredits"
    ? { balanceUnit: "microcredits", availableCreditUnits: available.toString() }
    : { allowanceRemainingBefore: Number(available), allowanceRemainingAfterMaximum: Number(available) - inputTokens };
}

export interface EditorLmAccountDisplay {
  state: EditorLmAccountState;
  snapshot?: EditorLmAllowanceSnapshot;
  stale: boolean;
}

export function parseAccountSnapshot(rows: unknown, now?: number): TokenAllowanceSnapshot;
export function parseAccountSnapshot(rows: unknown, now: number | undefined, unit: "microcredits"): CreditAllowanceSnapshot;
export function parseAccountSnapshot(rows: unknown, now: number | undefined, unit: "tokens" | "microcredits"): EditorLmAllowanceSnapshot;
export function parseAccountSnapshot(rows: unknown, now = Date.now(), unit: "tokens" | "microcredits" = "tokens"): EditorLmAllowanceSnapshot {
  const invalid = (): never => { throw Error("editorlm_account_response_invalid"); };
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== "object" || Array.isArray(rows[0])) invalid();
  const row = (rows as Record<string, unknown>[])[0]!;
  if (!["invited", "active", "suspended", "closing", "deleted"].includes(row.status as string)) invalid();
  const integer = (key: string): number => {
    const value = row[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
  };
  let balances: Pick<EditorLmAllowanceSnapshot, "balanceUnit"> & Record<string, unknown>;
  if (unit === "microcredits") {
    if (["allowance_tokens", "used_tokens", "reserved_tokens"].some(key => Object.hasOwn(row, key))) invalid();
    try {
      balances = { balanceUnit: "microcredits", allowanceCreditUnits: parseCreditUnits(row.allowance_credit_units),
        usedCreditUnits: parseCreditUnits(row.used_credit_units), reservedCreditUnits: parseCreditUnits(row.reserved_credit_units) };
    } catch { return invalid(); }
    if (BigInt(balances.usedCreditUnits as string) + BigInt(balances.reservedCreditUnits as string) > BigInt(balances.allowanceCreditUnits as string)) invalid();
  } else {
    if (["allowance_credit_units", "used_credit_units", "reserved_credit_units"].some(key => Object.hasOwn(row, key))) invalid();
    const allowanceTokens = integer("allowance_tokens"), usedTokens = integer("used_tokens"), reservedTokens = integer("reserved_tokens");
    if (reservedTokens > allowanceTokens || usedTokens > allowanceTokens - reservedTokens) invalid();
    balances = { allowanceTokens, usedTokens, reservedTokens };
  }
  if (row.model !== "text-embedding-3-large" || typeof row.pricing_version !== "string" || !row.pricing_version.trim()
    || row.pricing_version.length > 100 || /[\x00-\x1f\x7f]/.test(row.pricing_version)) invalid();
  return { schemaVersion: 1, accountStatus: row.status as EditorLmAccountStatus,
    ...balances, model: row.model as string, pricingVersion: row.pricing_version as string,
    inputMicrousdPerMillionTokens: integer("input_microusd_per_million_tokens"),
    fetchedAt: new Date(now).toISOString(), expiresAt: new Date(now + 5 * 60_000).toISOString() } as EditorLmAllowanceSnapshot;
}

/** New billing RPC combines plan and expiry-aware totals in one SQL snapshot. */
export function parseBillingSnapshot(value: unknown, now?: number, elapsedMs?: number): TokenAllowanceSnapshot;
export function parseBillingSnapshot(value: unknown, now: number | undefined, elapsedMs: number | undefined, unit: "microcredits"): CreditAllowanceSnapshot;
export function parseBillingSnapshot(value: unknown, now: number | undefined, elapsedMs: number | undefined, unit: "tokens" | "microcredits"): EditorLmAllowanceSnapshot;
export function parseBillingSnapshot(value: unknown, now = Date.now(), elapsedMs = 0, unit: "tokens" | "microcredits" = "tokens"): EditorLmAllowanceSnapshot {
  const invalid = (): never => { throw Error("editorlm_account_response_invalid"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const data = value as Record<string, any>, plan = data.plan;
  if (unit === "microcredits" ? data.balance_unit !== "microcredits" || data.units_per_credit !== "1000000"
    : data.balance_unit !== undefined || data.units_per_credit !== undefined) invalid();
  const snapshot = parseAccountSnapshot([data.account], now, unit);
  if (!plan || typeof plan !== "object" || Array.isArray(plan) || typeof data.plan_active !== "boolean"
    || typeof plan.service_allowed !== "boolean" || typeof plan.legacy_fallback !== "boolean"
    || unit === "microcredits" && plan.legacy_fallback) invalid();
  const timestamp = (value: unknown): number => {
    if (typeof value !== "string" || value.length > 40 || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return invalid();
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : invalid();
  };
  const asOf = timestamp(plan.as_of);
  if (data.unmetered_access !== undefined && (unit !== "microcredits" || typeof data.unmetered_access !== "boolean")) invalid();
  const unmetered = data.unmetered_access === true;
  for (const flag of ["desktop_access", "desktop_trial"]) {
    if (data[flag] !== undefined && (unit !== "microcredits" || typeof data[flag] !== "boolean")) invalid();
  }
  if (unit === "microcredits" && (data.desktop_access === true || data.desktop_trial === true || unmetered)) snapshot.desktopEdition = true;
  if (unmetered && snapshot.accountStatus !== "active") invalid();
  if (data.unmetered_access !== undefined) snapshot.unmeteredAccess = unmetered;
  const administrator = plan.administrator_access === undefined ? false : plan.administrator_access;
  if (typeof administrator !== "boolean" || administrator && (snapshot.accountStatus !== "active"
    || plan.assignment !== null || plan.legacy_fallback)) invalid();
  snapshot.planActive = data.plan_active;
  snapshot.managedSkillsAllowed = plan.service_allowed;
  if (plan.assignment === null) snapshot.planStatus = administrator ? "administrator" : plan.legacy_fallback ? "legacy" : "none";
  else {
    const assignment = plan.assignment;
    if (!assignment || typeof assignment !== "object" || Array.isArray(assignment) || plan.legacy_fallback
      || typeof assignment.name !== "string" || !assignment.name.trim() || assignment.name.length > 120
      || /[\x00-\x1f\x7f]/.test(assignment.name)
      || !["active", "scheduled", "expired", "revoked", "retrying"].includes(assignment.status)) invalid();
    const start = timestamp(assignment.starts_at), end = timestamp(assignment.ends_at);
    if (start >= end || assignment.status === "active" && (start > asOf || end <= asOf)
      || assignment.status === "retrying" && (unit !== "microcredits" || assignment.kind !== "personal" || start > asOf)
      || assignment.status === "expired" && end > asOf || assignment.status === "scheduled" && start <= asOf) invalid();
    snapshot.planName = assignment.name;
    snapshot.planStatus = assignment.status;
    snapshot.planEndsAt = assignment.ends_at;
  }
  if (data.plan_active !== (snapshot.planStatus === "active" || snapshot.planStatus === "retrying" || snapshot.planStatus === "legacy" || administrator || unmetered)
    || plan.service_allowed && !data.plan_active) invalid();
  if (data.next_change_at !== null) {
    const remaining = timestamp(data.next_change_at) - asOf;
    if (remaining <= 0 || !Number.isFinite(elapsedMs) || elapsedMs < 0) invalid();
    snapshot.expiresAt = new Date(now + Math.max(0, Math.min(300000, remaining - elapsedMs))).toISOString();
  }
  return snapshot;
}
