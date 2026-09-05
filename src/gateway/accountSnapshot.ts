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
