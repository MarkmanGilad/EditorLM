import assert from "node:assert/strict";
import test from "node:test";
import { parseBillingSnapshot } from "../src/gateway/accountSnapshot.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import { parseServiceDeployment } from "../src/gateway/serviceDeployment.js";

test("free unlimited desktop access is a credit entitlement, not an administrator role or infinite balance", () => {
  const data = { balance_unit: "microcredits", units_per_credit: "1000000", plan_active: true,
    unmetered_access: true, desktop_access: true, desktop_trial: false, next_change_at: null,
    account: { status: "active", allowance_credit_units: "0", used_credit_units: "0", reserved_credit_units: "0",
      model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000 },
    plan: { assignment: null, administrator_access: false, legacy_fallback: false,
      service_allowed: true, as_of: "2026-11-27T12:00:00Z" } };
  const snapshot = parseBillingSnapshot(data, Date.parse(data.plan.as_of), 0, "microcredits");
  assert.equal(snapshot.unmeteredAccess, true);
  assert.equal(snapshot.planActive, true);
  assert.equal(snapshot.planStatus, "none");
  assert.equal(snapshot.allowanceCreditUnits, "0");
  const html = getEditorLmPanelHtml({ initialized: true, accountState: "active",
    accountDisplay: { state: "active", snapshot, stale: false } });
  assert.match(html, /Free unlimited access/);
  assert.doesNotMatch(html, /Administrator account|No credits available/);
  for (const changed of [ { ...data, unmetered_access: "true" }, { ...data, desktop_access: 1 },
    { ...data, account: { ...data.account, status: "suspended" } }, { ...data, unmetered_access: false } ]) {
    assert.throws(() => parseBillingSnapshot(changed, undefined, undefined, "microcredits"));
  }
});

test("the main website is an explicit account destination and never an implicit skills destination", () => {
  const value = { schemaVersion: 1, target: "dedicated-test", publishableKey: "sb_publishable_fixture",
    accountDeployment: { name: "credits-new-azure", projectRef: "abcdefghijklmnopqrst", origin: "https://editorlm.com", ledgerUnit: "microcredits" },
    skillsOrigin: "https://managed.editorlm.com" };
  assert.equal(parseServiceDeployment(value).origins["account-web"], "https://editorlm.com");
  assert.throws(() => parseServiceDeployment({ ...value, skillsOrigin: "https://editorlm.com" }));
  for (const origin of ["http://editorlm.com", "https://editorlm.com/", "https://editorlm.com.evil.example", "https://editorlm.com:443"]) {
    assert.throws(() => parseServiceDeployment({ ...value, accountDeployment: { ...value.accountDeployment, origin } }));
  }
});
