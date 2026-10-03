/** Exact, user-scoped display data. Cached snapshots never authorize work. */
export type EditorLmAccountStatus = "invited" | "active" | "suspended" | "closing" | "deleted";
export type EditorLmAccountState = EditorLmAccountStatus | "unconfigured" | "signed-out" | "missing" | "unavailable";

export interface EditorLmAllowanceSnapshot {
  schemaVersion: 1;
  fetchedAt: string;
  expiresAt: string;
  accountStatus: EditorLmAccountStatus;
  allowanceTokens: number;
  usedTokens: number;
  reservedTokens: number;
  model: string;
  pricingVersion: string;
  inputMicrousdPerMillionTokens?: number;
  planName?: string;
  planStatus?: "active" | "scheduled" | "expired" | "revoked" | "none" | "legacy" | "administrator";
  planEndsAt?: string;
  planActive?: boolean;
  managedSkillsAllowed?: boolean;
}

export interface EditorLmAccountDisplay {
  state: EditorLmAccountState;
  snapshot?: EditorLmAllowanceSnapshot;
  stale: boolean;
}

export function parseAccountSnapshot(rows: unknown, now = Date.now()): EditorLmAllowanceSnapshot {
  const invalid = (): never => { throw Error("editorlm_account_response_invalid"); };
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== "object" || Array.isArray(rows[0])) invalid();
  const row = (rows as Record<string, unknown>[])[0]!;
  if (!["invited", "active", "suspended", "closing", "deleted"].includes(row.status as string)) invalid();
  const integer = (key: string): number => {
    const value = row[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
  };
  const allowanceTokens = integer("allowance_tokens"), usedTokens = integer("used_tokens"), reservedTokens = integer("reserved_tokens");
  if (reservedTokens > allowanceTokens || usedTokens > allowanceTokens - reservedTokens) invalid();
  if (row.model !== "text-embedding-3-large" || typeof row.pricing_version !== "string" || !row.pricing_version.trim()
    || row.pricing_version.length > 100 || /[\x00-\x1f\x7f]/.test(row.pricing_version)) invalid();
  return { schemaVersion: 1, accountStatus: row.status as EditorLmAccountStatus,
    allowanceTokens, usedTokens, reservedTokens, model: row.model as string, pricingVersion: row.pricing_version as string,
    inputMicrousdPerMillionTokens: integer("input_microusd_per_million_tokens"),
    fetchedAt: new Date(now).toISOString(), expiresAt: new Date(now + 5 * 60_000).toISOString() };
}

/** New billing RPC combines plan and expiry-aware totals in one SQL snapshot. */
export function parseBillingSnapshot(value: unknown, now = Date.now(), elapsedMs = 0): EditorLmAllowanceSnapshot {
  const invalid = (): never => { throw Error("editorlm_account_response_invalid"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const data = value as Record<string, any>, plan = data.plan;
  const snapshot = parseAccountSnapshot([data.account], now);
  if (!plan || typeof plan !== "object" || Array.isArray(plan) || typeof data.plan_active !== "boolean"
    || typeof plan.service_allowed !== "boolean" || typeof plan.legacy_fallback !== "boolean") invalid();
  const timestamp = (value: unknown): number => {
    if (typeof value !== "string" || value.length > 40 || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return invalid();
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : invalid();
  };
  const asOf = timestamp(plan.as_of);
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
      || !["active", "scheduled", "expired", "revoked"].includes(assignment.status)) invalid();
    const start = timestamp(assignment.starts_at), end = timestamp(assignment.ends_at);
    if (start >= end || assignment.status === "active" && (start > asOf || end <= asOf)
      || assignment.status === "expired" && end > asOf || assignment.status === "scheduled" && start <= asOf) invalid();
    snapshot.planName = assignment.name;
    snapshot.planStatus = assignment.status;
    snapshot.planEndsAt = assignment.ends_at;
  }
  if (data.plan_active !== (snapshot.planStatus === "active" || snapshot.planStatus === "legacy" || administrator)
    || plan.service_allowed && !data.plan_active) invalid();
  if (data.next_change_at !== null) {
    const remaining = timestamp(data.next_change_at) - asOf;
    if (remaining <= 0 || !Number.isFinite(elapsedMs) || elapsedMs < 0) invalid();
    snapshot.expiresAt = new Date(now + Math.max(0, Math.min(300000, remaining - elapsedMs))).toISOString();
  }
  return snapshot;
}
