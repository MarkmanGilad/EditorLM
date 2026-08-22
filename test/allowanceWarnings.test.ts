import assert from "node:assert/strict";
import test from "node:test";

import { allowanceWarningLevel } from "../src/core/allowanceWarnings.js";
import type { EditorLmAllowanceSnapshot } from "../src/gateway/accountService.js";

function snapshot(usedTokens: number, allowanceTokens = 100): EditorLmAllowanceSnapshot {
  return {
    schemaVersion: 1,
    fetchedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    accountStatus: "active",
    allowanceTokens,
    usedTokens,
    reservedTokens: 0,
    model: "text-embedding-3-large",
    pricingVersion: "test-v1",
  };
}

test("EditorLM warns at 75 percent and exhaustion without early noise", () => {
  assert.equal(allowanceWarningLevel(snapshot(74)), "none");
  assert.equal(allowanceWarningLevel(snapshot(75)), "seventy-five-percent");
  assert.equal(allowanceWarningLevel(snapshot(99)), "seventy-five-percent");
  assert.equal(allowanceWarningLevel(snapshot(100)), "exhausted");
  assert.equal(allowanceWarningLevel(snapshot(0, 0)), "exhausted");
});
