import test from "node:test";
import assert from "node:assert/strict";
import { parseCreditUsageWarnings } from "../src/gateway/creditUsageWarnings.js";
import { CreditUsageWarningMonitor, monthlyCreditWarningText, machineBalanceWarningText } from "../src/ui/creditUsageWarnings.js";

const source = "bc000000-0000-4000-8000-000000000001";
const evidence = (used = "960000000", reached = true): any => ({ observed_at: "2026-10-09T12:00:00Z",
  machine_balance: { status: "not_applicable" },
  policy: { revision: 2, effective_at: "2026-10-08T12:00:00Z", definition: { monthly_percent: 80, remaining_minutes: 120, inactive_minutes: 60 } },
  monthly_periods: [{ source_id: source, period_start: "2026-10-01T00:00:00Z", period_end: "2026-11-01T00:00:00Z",
    granted_units: "1200000000", used_units: used, threshold_reached: reached }] });

test("credit warning parser uses exact integers and verifies the threshold and active period", () => {
  assert.equal(parseCreditUsageWarnings(evidence("959999999", false)).monthlyPeriods[0].thresholdReached, false);
  const value = parseCreditUsageWarnings(evidence());
  assert.equal(value.monthlyPeriods[0].usedUnits, 960000000n);
  assert.match(monthlyCreditWarningText(value.monthlyPeriods[0], false), /80%/);
  assert.match(monthlyCreditWarningText(value.monthlyPeriods[0], true), /נוצלו 80%/);
  for (const change of [
    (v: any) => v.monthly_periods[0].used_units = 960000000,
    (v: any) => v.monthly_periods[0].threshold_reached = false,
    (v: any) => v.monthly_periods[0].used_units = "1200000001",
    (v: any) => v.monthly_periods[0].granted_units = "0",
    (v: any) => v.monthly_periods[0].period_end = v.observed_at,
    (v: any) => v.monthly_periods.push({ ...v.monthly_periods[0] }),
    (v: any) => v.policy.definition.monthly_percent = 101,
    (v: any) => v.policy.effective_at = "2026-10-10T00:00:00Z",
    (v: any) => v.policy.changed_by = source,
    (v: any) => v.account_id = source,
  ]) { const invalid = evidence(); change(invalid); assert.throws(() => parseCreditUsageWarnings(invalid)); }
});

test("one monthly warning survives restart and unrelated policy changes but separates accounts and periods", async () => {
  let current = evidence(), scope = "owner-one", unavailable = false;
  const saved = new Map<string, unknown>(), notices: string[] = []; let writes = 0;
  const create = () => new CreditUsageWarningMonitor({
    read: async () => { if (unavailable) throw Error("unavailable"); return { scope, value: parseCreditUsageWarnings(current) }; },
    notifyMachine: () => {}, isCurrent: async candidate => candidate === scope,
    load: key => saved.get(key), save: async (key, value) => { writes++; saved.set(key, value); },
    notify: value => { notices.push(value.sourceId); },
  });
  let monitor = create(); await monitor.check(); await monitor.check(); assert.equal(notices.length, 1);
  monitor.dispose(); monitor = create(); await monitor.check(); assert.equal(notices.length, 1);
  unavailable = true; await monitor.check(); unavailable = false; await monitor.check(); assert.equal(notices.length, 1);
  current.policy.revision++; current.policy.definition.inactive_minutes++; await monitor.check(); assert.equal(notices.length, 1);
  assert.equal(writes, 1, "Repeated observations do not rewrite persistent state");
  current.monthly_periods[0].source_id = "bc000000-0000-4000-8000-000000000002";
  await monitor.check(); assert.equal(notices.length, 2);
  scope = "owner-two"; await monitor.check(); assert.equal(notices.length, 3);
  current.policy.definition.monthly_percent = 75; await monitor.check(); assert.equal(notices.length, 4);
  monitor.dispose(); await monitor.check(); assert.equal(notices.length, 4);
});

test("older observations cannot announce an old source and failed storage still deduplicates this session", async () => {
  let current = evidence(); const notices: string[] = [];
  const monitor = new CreditUsageWarningMonitor({ read: async () => ({ scope: "owner", value: parseCreditUsageWarnings(current) }),
    notifyMachine: () => {}, isCurrent: async () => true, load: () => undefined, save: async () => { throw Error("storage unavailable"); },
    notify: period => { notices.push(period.sourceId); } });
  await monitor.check(); await monitor.check(); assert.equal(notices.length, 1);
  current.observed_at = "2026-10-09T11:00:00Z";
  current.monthly_periods[0].source_id = "bc000000-0000-4000-8000-000000000002";
  await monitor.check(); assert.equal(notices.length, 1);
});

test("sign-out during persistence neither exposes another owner nor consumes their warning", async () => {
  let current = true, first = true, release!: () => void;
  const saved = new Map<string, unknown>(); let notices = 0, reads = 0;
  const monitor = new CreditUsageWarningMonitor({
    read: async () => { reads++; return { scope: "owner", value: parseCreditUsageWarnings(evidence()) }; },
    notifyMachine: () => {}, isCurrent: async () => current, load: key => saved.get(key),
    save: async (key, value) => { saved.set(key, value); if (first) { first = false; await new Promise<void>(resolve => { release = resolve; }); } },
    notify: () => { notices++; },
  });
  const pending = monitor.check();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await monitor.check(); assert.equal(reads, 1);
  current = false; release(); await pending; assert.equal(notices, 0);
  current = true; await monitor.check(); assert.equal(notices, 1);
});

test("disposal during the final identity check cannot emit a delayed warning", async () => {
  let release!: (value: boolean) => void, checks = 0, notices = 0;
  const monitor = new CreditUsageWarningMonitor({
    read: async () => ({ scope: "owner", value: parseCreditUsageWarnings(evidence()) }),
    notifyMachine: () => {}, isCurrent: async () => ++checks === 1 ? true : new Promise<boolean>(resolve => { release = resolve; }),
    load: () => undefined, save: async () => {}, notify: () => { notices++; },
  });
  const pending = monitor.check();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  monitor.dispose(); release(true); await pending;
  assert.equal(notices, 0);
});

const machineEvidence = (available = "79999999", reached = true): any => ({ ...evidence(), monthly_periods: [],
  machine_balance: { status: "estimated", basis: "registered", resource: "standard", rate_revision: 2,
    hourly_units: "40000000", available_units: available, reserved_units: "40000000", threshold_reached: reached } });

test("machine warning arithmetic is exact and held credit never masquerades as available money", () => {
  const value = parseCreditUsageWarnings(machineEvidence());
  assert.equal(value.machineBalance.status, "estimated");
  if (value.machineBalance.status !== "estimated") throw Error("expected estimate");
  assert.equal(value.machineBalance.availableUnits, 79999999n);
  assert.match(machineBalanceWarningText(value.machineBalance, value.remainingMinutes, false), /less than 120 additional machine minutes/);
  assert.match(machineBalanceWarningText(value.machineBalance, value.remainingMinutes, false), /40 credits per hour/);
  assert.match(machineBalanceWarningText(value.machineBalance, value.remainingMinutes, true), /זמן שכבר נשמר אינו כלול/);
  const exact = parseCreditUsageWarnings(machineEvidence("80000000", false));
  assert.equal(exact.machineBalance.status === "estimated" && exact.machineBalance.thresholdReached, false);
  for (const change of [{ available_units: 79999999 }, { hourly_units: "0" }, { threshold_reached: false },
    { reserved_units: "9223372036854775808" }, { resource: "<script>" }, { basis: "running" }, { rate_revision: true }]) {
    const invalid = machineEvidence(); Object.assign(invalid.machine_balance, change);
    assert.throws(() => parseCreditUsageWarnings(invalid));
  }
});

test("low balance warns once until funds recover and unknown observations never rearm it", async () => {
  let current = machineEvidence(), writes = 0, notices = 0;
  const saved = new Map<string, unknown>();
  const create = () => new CreditUsageWarningMonitor({
    read: async () => ({ scope: "owner", value: parseCreditUsageWarnings(current) }), isCurrent: async () => true,
    load: key => saved.get(key), save: async (key, value) => { writes++; saved.set(key, value); },
    notify: () => { throw Error("no monthly source"); }, notifyMachine: () => { notices++; },
  });
  let monitor = create(); await monitor.check(); await monitor.check();
  assert.equal(notices, 1); assert.equal(writes, 1);
  monitor.dispose(); monitor = create(); await monitor.check(); assert.equal(notices, 1);
  current.machine_balance = { status: "unavailable" }; await monitor.check();
  current = machineEvidence(); current.policy.revision++; current.machine_balance.rate_revision++;
  await monitor.check(); assert.equal(notices, 1);
  current = machineEvidence("80000000", false); await monitor.check(); assert.equal(notices, 1);
  current = machineEvidence(); await monitor.check(); assert.equal(notices, 2);
  current.machine_balance.hourly_units = "80000000"; await monitor.check(); assert.equal(notices, 3);
  assert.equal(writes, 4);
});

test("machine notice after an account change is suppressed and remains available on return", async () => {
  let identityChecks = 0, notices = 0;
  const saved = new Map<string, unknown>();
  const monitor = new CreditUsageWarningMonitor({ read: async () => ({ scope: "owner", value: parseCreditUsageWarnings(machineEvidence()) }),
    isCurrent: async () => ++identityChecks !== 2, load: key => saved.get(key),
    save: async (key, value) => { saved.set(key, value); }, notify: () => {}, notifyMachine: () => { notices++; } });
  await monitor.check(); assert.equal(notices, 0);
  await monitor.check(); assert.equal(notices, 1);
});
