import assert from "node:assert/strict";
import test from "node:test";
import { parseBillingSnapshot, formatSnapshotAmount, snapshotUnits, embeddingAllowance } from "../src/gateway/accountSnapshot.js";
import { allowanceWarningLevel } from "../src/core/allowanceWarnings.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

const now = Date.parse("2026-10-09T12:00:00Z");
function billing() {
  return { balance_unit: "microcredits", units_per_credit: "1000000",
    account: { status: "active", allowance_credit_units: "9223372036854775807", used_credit_units: "1", reserved_credit_units: "2",
      model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000 },
    plan_active: true, next_change_at: "2026-10-09T12:00:10Z",
    plan: { service_allowed: true, legacy_fallback: false, as_of: new Date(now).toISOString(),
      assignment: { name: "Trial", status: "active", starts_at: "2026-10-08T00:00:00Z", ends_at: "2026-10-22T00:00:00Z" } } };
}
test("credit snapshots preserve int64 precision, expiry and independent token measurements", () => {
  const snapshot = parseBillingSnapshot(billing(), now, 250, "microcredits");
  assert.equal(snapshotUnits(snapshot, "available"), 9223372036854775804n);
  assert.equal(formatSnapshotAmount(snapshot, "available"), "9,223,372,036,854.775804");
  assert.equal(formatSnapshotAmount(snapshot, "used"), "0.000001");
  assert.equal(Date.parse(snapshot.expiresAt) - now, 9750);
  assert.deepEqual(embeddingAllowance(snapshot, 1000000), { balanceUnit: "microcredits", availableCreditUnits: "9223372036854775804" });
  assert.equal(allowanceWarningLevel(snapshot), "none");
  snapshot.usedCreditUnits = "6917529027641081856";
  assert.equal(allowanceWarningLevel(snapshot), "seventy-five-percent");
  snapshot.usedCreditUnits = "6917529027641081855";
  assert.equal(allowanceWarningLevel(snapshot), "none");
});
test("credit snapshots reject unit confusion, overdraw, floating-point loss and legacy authorization", () => {
  const value = billing();
  for (const invalid of [null, { ...value, balance_unit: "tokens" }, { ...value, units_per_credit: 1000000 },
    { ...value, account: { ...value.account, allowance_tokens: 100 } },
    ...[100, "01", "1.5", "-1", "9223372036854775808"].map(amount => ({ ...value, account: { ...value.account, allowance_credit_units: amount } })),
    { ...value, account: { ...value.account, allowance_credit_units: "2" } },
    { ...value, plan: { ...value.plan, assignment: null, legacy_fallback: true } },
  ]) assert.throws(() => parseBillingSnapshot(invalid, now, 0, "microcredits"), /editorlm_account_response_invalid/);
  assert.throws(() => parseBillingSnapshot(value, now), /editorlm_account_response_invalid/);
});
test("credit cloud panel does not promise access after expiry or label balances as tokens", () => {
  const value = billing(); value.account.allowance_credit_units = "400000000";
  for (const active of [true, false]) {
    value.plan_active = value.plan.service_allowed = active;
    value.plan.assignment.status = active ? "active" : "expired";
    value.plan.assignment.ends_at = active ? "2026-10-22T00:00:00Z" : "2026-10-09T00:00:00Z";
    const snapshot = parseBillingSnapshot(value, now, 0, "microcredits");
    const html = getEditorLmPanelHtml({ initialized: true, accountState: "active", interfaceLocale: "en",
      accountDisplay: { state: "active", snapshot, stale: false } });
    assert.match(html, /credits/i);
    assert.doesNotMatch(html, /cached results remain|embedding tokens|Running out of tokens/);
    if (!active) assert.match(html, /Cloud access requires an active plan/);
  }
});

test("retrying credit plans retain access without extending the paid date or inventing funding", () => {
  const value: any = billing();
  value.account.allowance_credit_units = "3";
  Object.assign(value.plan.assignment, {kind:"personal",status:"retrying",ends_at:"2026-10-09T00:00:00Z"});
  const snapshot=parseBillingSnapshot(value,now,0,"microcredits");
  assert.equal(snapshot.planActive,true);assert.equal(snapshot.managedSkillsAllowed,true);
  assert.equal(snapshotUnits(snapshot,"available"),0n);assert.equal(snapshot.planEndsAt,value.plan.assignment.ends_at);
  for(const interfaceLocale of ["en","he"] as const) {
    const html=getEditorLmPanelHtml({initialized:true,accountState:"active",interfaceLocale,
      accountDisplay:{state:"active",snapshot,stale:false}});
    assert.match(html,interfaceLocale==="en"?/Payment retry in progress/:/ניסיון גבייה בתהליך/);
    assert.match(html,interfaceLocale==="en"?/Paid through/:/שולם עד/);
    assert.doesNotMatch(html,/Cloud access requires an active plan/);
  }
  for(const change of [{kind:"trial"},{kind:"company"},{starts_at:"2026-10-10T00:00:00Z",ends_at:"2026-10-22T00:00:00Z"}]) {
    assert.throws(()=>parseBillingSnapshot({...value,plan:{...value.plan,assignment:{...value.plan.assignment,...change}}},now,0,"microcredits"),/editorlm_account_response_invalid/);
  }
  assert.throws(()=>parseBillingSnapshot({...value,plan_active:false},now,0,"microcredits"),/editorlm_account_response_invalid/);
});
