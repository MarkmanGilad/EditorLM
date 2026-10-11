/** Strict, exact-unit contract shared by the account client and warning UI. */
export interface MonthlyCreditUsage {
  sourceId: string;
  periodStart: string;
  periodEnd: string;
  grantedUnits: bigint;
  usedUnits: bigint;
  thresholdReached: boolean;
}
export interface CreditUsageWarnings {
  observedAtMs: number;
  revision: number;
  monthlyPercent: number;
  remainingMinutes: number;
  inactiveMinutes: number;
  monthlyPeriods: MonthlyCreditUsage[];
  machineBalance: MachineCreditBalance;
}
export interface EstimatedMachineBalance {
  status: "estimated";
  basis: "plan" | "registered";
  resource: string;
  rateRevision: number;
  hourlyUnits: bigint;
  availableUnits: bigint;
  reservedUnits: bigint;
  thresholdReached: boolean;
}
export type MachineCreditBalance = EstimatedMachineBalance | { status: "not_applicable" | "unavailable" };

function keys(value: any, expected: string[]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).sort().join() === [...expected].sort().join();
}
function date(value: unknown): number {
  if (typeof value !== "string" || value.length > 40
    || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    || !Number.isFinite(Date.parse(value))) throw Error("editorlm_credit_warning_invalid");
  return Date.parse(value);
}
function amount(value: unknown, maximum = 1000000000000n): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(value)) throw Error("editorlm_credit_warning_invalid");
  const result = BigInt(value);
  if (result > maximum) throw Error("editorlm_credit_warning_invalid");
  return result;
}

function machineBalance(value: any, minutes: number): MachineCreditBalance {
  if (keys(value, ["status"]) && ["not_applicable", "unavailable"].includes(value.status)) return { status: value.status };
  if (!keys(value, ["status", "basis", "resource", "rate_revision", "hourly_units", "available_units", "reserved_units", "threshold_reached"])
    || value.status !== "estimated" || !["plan", "registered"].includes(value.basis)
    || typeof value.resource !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(value.resource)
    || !Number.isInteger(value.rate_revision) || value.rate_revision < 1 || value.rate_revision > 2147483647)
    throw Error("editorlm_credit_warning_invalid");
  const hourlyUnits = amount(value.hourly_units, 9223372036854775807n);
  const availableUnits = amount(value.available_units, 9223372036854775807n);
  const reservedUnits = amount(value.reserved_units, 9223372036854775807n);
  if (hourlyUnits <= 0n || typeof value.threshold_reached !== "boolean"
    || value.threshold_reached !== (availableUnits * 60n < hourlyUnits * BigInt(minutes))) throw Error("editorlm_credit_warning_invalid");
  return { status: "estimated", basis: value.basis, resource: value.resource, rateRevision: value.rate_revision,
    hourlyUnits, availableUnits, reservedUnits, thresholdReached: value.threshold_reached };
}

export function parseCreditUsageWarnings(value: any): CreditUsageWarnings {
  const invalid = () => { throw Error("editorlm_credit_warning_invalid"); };
  if (!keys(value, ["observed_at", "policy", "monthly_periods", "machine_balance"]) || !Array.isArray(value.monthly_periods)
    || !keys(value.policy, ["revision", "effective_at", "definition"])) return invalid();
  const observedAtMs = date(value.observed_at), policy = value.policy, definition = policy.definition;
  if (!Number.isInteger(policy.revision) || policy.revision < 1 || policy.revision > 2147483647
    || date(policy.effective_at) > observedAtMs
    || !keys(definition, ["monthly_percent", "remaining_minutes", "inactive_minutes"])) return invalid();
  for (const field of ["monthly_percent", "remaining_minutes", "inactive_minutes"]) {
    if (!Number.isInteger(definition[field]) || definition[field] < 1
      || definition[field] > (field === "monthly_percent" ? 100 : 35791394)) return invalid();
  }
  const seen = new Set<string>();
  let previousStart = -Infinity, previousSource = "";
  const monthlyPeriods = value.monthly_periods.map((item: any): MonthlyCreditUsage => {
    if (!keys(item, ["source_id", "period_start", "period_end", "granted_units", "used_units", "threshold_reached"])
      || typeof item.source_id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(item.source_id)
      || seen.has(item.source_id)) return invalid();
    const start = date(item.period_start), end = date(item.period_end);
    const grantedUnits = amount(item.granted_units), usedUnits = amount(item.used_units);
    if (start > observedAtMs || end <= observedAtMs || grantedUnits <= 0n || usedUnits > grantedUnits
      || typeof item.threshold_reached !== "boolean"
      || item.threshold_reached !== (usedUnits * 100n >= grantedUnits * BigInt(definition.monthly_percent))
      || start < previousStart || start === previousStart && item.source_id <= previousSource) return invalid();
    seen.add(item.source_id); previousStart = start; previousSource = item.source_id;
    return { sourceId: item.source_id, periodStart: item.period_start, periodEnd: item.period_end,
      grantedUnits, usedUnits, thresholdReached: item.threshold_reached };
  });
  return { observedAtMs, revision: policy.revision, monthlyPercent: definition.monthly_percent,
    remainingMinutes: definition.remaining_minutes, inactiveMinutes: definition.inactive_minutes, monthlyPeriods,
    machineBalance: machineBalance(value.machine_balance, definition.remaining_minutes) };
}
