import assert from "node:assert/strict";
import test from "node:test";
import { parseCloudBillingStatus } from "../src/gateway/cloudBillingStatus.js";
import { attachAccountBilling, cloudBillingLines } from "../src/ui/accountBilling.js";

const owner = "11111111-1111-4111-8111-111111111111";
export const evidence = () => ({ schemaVersion: 1, userId: owner, observedAtUs: "1000000", power: "running", operation: "none",
  funding: "funded", fundingReason: null, hourlyCreditUnits: "40000001", rateRevision: 2,
  rateAppliesUntilUs: "3601000000", chargeMode: "reserved", stopBlocker: "unknown", workloadObservedAtUs: null });

test("native status binds the owner, exact rate and coherent physical/financial state", () => {
  const value = parseCloudBillingStatus(evidence(), owner);
  assert.equal(value.hourlyCreditUnits, "40000001");
  for (const change of [{ userId: "another" }, { power: [] }, { schemaVersion: true }, { secret: "private" },
    { power: "deallocated" }, { chargeMode: "operator-covered" }, { hourlyCreditUnits: "0" }, { hourlyCreditUnits: 40 },
    { rateRevision: true }, { rateAppliesUntilUs: "1000000" }, { observedAtUs: "9223372036854775807" }, { stopBlocker: "not-running" },
    { funding: "grace" }, { funding: "draining" },
    { chargeMode: "operator-covered", hourlyCreditUnits: null, rateRevision: null, rateAppliesUntilUs: null }])
    assert.throws(() => parseCloudBillingStatus({ ...evidence(), ...change }, owner));
  assert.match(cloudBillingLines(value, false).join("\n"), /40\.000001 credits per hour/);
  assert.match(cloudBillingLines(value, true).join("\n"), /טרם אומתה/);
  const unknown = parseCloudBillingStatus({ ...evidence(), power: "unknown", funding: "unknown", chargeMode: "unknown",
    hourlyCreditUnits: null, rateRevision: null, rateAppliesUntilUs: null }, owner);
  assert.doesNotMatch(cloudBillingLines(unknown, false).join("\n"), /environment is running|40\.000001/);
});

function fixture() {
  let message!: (value: unknown) => void, change!: () => void;
  const posted: any[] = []; let reads = 0, current = true, he = false;
  const account: any = {
    getCloudBillingStatus: async () => { reads++; return { scope: "owner", value: parseCloudBillingStatus(evidence(), owner) }; },
    getAllowanceSnapshot: async () => { change(); return { balanceUnit: "microcredits", allowanceCreditUnits: "123456790", usedCreditUnits: "1", reservedCreditUnits: "0" }; },
    isCurrentCreditWarningScope: async () => current,
    onDidChangeAccount: (fn: () => void) => { change = fn; return { dispose() {} }; },
  };
  const page: any = { visible: true, webview: { postMessage: (v: unknown) => { posted.push(v); },
    onDidReceiveMessage: (fn: typeof message) => { message = fn; return { dispose() {} }; } } };
  const connection = attachAccountBilling(page, account, () => he ? "he" : "en");
  return { account, connection, posted, start: () => message({ command: "cloud-billing-ready" }),
    stop: () => message({ command: "stop-cloud-billing" }),
    refresh: () => message({ command: "refresh-cloud-billing" }),
    reads: () => reads, change: () => change(), foreign: () => { current = false; }, hebrew: () => { he = true; } };
}
test("workload detail is bounded and bound to a running machine without an operation", () => {
  for (const blocker of ["editor", "background", "none"]) {
    const value = { ...evidence(), stopBlocker: blocker, workloadObservedAtUs: "1000000" };
    const parsed = parseCloudBillingStatus(value, owner);
    assert.match(cloudBillingLines(parsed, false).join("\n"), /Workload checked/);
    if (blocker === "none") assert.match(cloudBillingLines(parsed, true).join("\n"), /בדיקה חוזרת ושמירת עריכות/);
    for (const change of [{ workloadObservedAtUs: null }, { workloadObservedAtUs: "1000001" },
      { observedAtUs: "91000001" }, { operation: "stopping" }])
      assert.throws(() => parseCloudBillingStatus({ ...value, ...change }, owner));
  }
  assert.throws(() => parseCloudBillingStatus({ ...evidence(), workloadObservedAtUs: "1000000" }, owner));
});
async function turn() { await new Promise(resolve => setImmediate(resolve)); }

test("native shutdown requires the displayed owner, suppresses duplicate clicks and never claims physical stop", async () => {
  const f = fixture(); let calls = 0, finish!: () => void;
  f.account.requestCloudStop = async (scope: string) => {
    calls++; assert.equal(scope, "owner"); await new Promise<void>(resolve => { finish = resolve; });
    return { scope, value: "accepted" };
  };
  try {
    f.stop(); await turn(); assert.equal(calls, 0);
    f.start(); await turn(); assert.equal(f.posted.at(-1).canStop, true);
    f.stop(); f.stop(); await turn(); assert.equal(calls, 1);
    finish(); await turn(); assert.match(f.posted.at(-1).lines.join("\n"), /Shutdown requested/);
    assert.equal(f.posted.at(-1).canStop, false);
    assert.equal(JSON.stringify(f.posted.at(-1)).includes("scope"), false);
    f.hebrew(); f.start(); await turn();
    assert.match(f.posted.at(-1).lines.join("\n"), /בקשת הכיבוי התקבלה/);
    assert.equal(f.posted.at(-1).canStop, false);
    f.stop(); await turn();
    assert.equal(calls, 1);
    assert.equal(f.reads(), 1);
  } finally { f.connection.dispose(); }
});

test("native shutdown rejects a stale account and suppresses late replies after account change or disposal", async () => {
  for (const when of ["before", "during", "disposed"]) {
    const f = fixture(); let calls = 0, finish!: () => void;
    f.account.requestCloudStop = async (scope: string) => {
      calls++; await new Promise<void>(resolve => { finish = resolve; }); return { scope, value: "accepted" };
    };
    try {
      f.start(); await turn();
      if (when === "before") f.foreign();
      f.stop(); await turn();
      if (when === "before") assert.equal(calls, 0);
      else {
        assert.equal(calls, 1);
        if (when === "disposed") f.connection.dispose(); else { f.foreign(); f.change(); }
        const before = f.posted.length; finish(); await turn();
        if (when === "disposed") assert.equal(f.posted.length, before);
      }
      assert.equal(f.posted.some(v => v.lines?.some((line: string) => line.includes("Shutdown requested"))), false);
    } finally { f.connection.dispose(); }
  }
});

test("native balance notifications do not recursively poll and rendering contains no owner or token", async () => {
  const f = fixture();
  try {
    f.start(); f.start(); await turn();
    assert.equal(f.reads(), 1);
    const message = f.posted.find(v => v.lines);
    assert.match(message.lines.join("\n"), /123\.456789/);
    assert.equal(JSON.stringify(message).includes(owner), false);
    assert.equal(JSON.stringify(message).includes("scope"), false);
    f.hebrew(); f.start(); await turn();
    assert.match(f.posted.at(-1).lines.join("\n"), /הסביבה פועלת/);
    assert.equal(f.reads(), 1, "replacing the language document reuses the last display");
    f.refresh(); await turn();
    assert.equal(f.reads(), 2, "a user refresh still retrieves current data");
  } finally { f.connection.dispose(); }
});

test("changing owner while balance loads clears all displayed status and drops the old result", async () => {
  const f = fixture(); let release!: () => void;
  f.account.getAllowanceSnapshot = async () => {
    await new Promise<void>(resolve => { release = resolve; });
    return { balanceUnit: "microcredits", allowanceCreditUnits: "1000000", usedCreditUnits: "0", reservedCreditUnits: "0" };
  };
  try {
    f.start(); await turn(); f.foreign(); f.change(); release(); await turn();
    assert.equal(f.reads(), 1); assert.equal(f.posted.some(v => v.lines), false);
    assert.equal(f.posted.at(-1).enabled, true);
    f.hebrew(); f.start(); await turn();
    assert.equal(f.reads(), 1);
    assert.equal(f.posted.at(-1).lines, undefined);
  } finally { f.connection.dispose(); }
});

test("disposing during the final identity check prevents late webview delivery", async () => {
  const f = fixture(); let release!: (value: boolean) => void;
  f.account.isCurrentCreditWarningScope = () => new Promise<boolean>(resolve => { release = resolve; });
  f.start(); await turn(); const count = f.posted.length;
  f.connection.dispose(); release(true); await turn();
  assert.equal(f.posted.length, count);
});
