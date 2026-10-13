import assert from "node:assert/strict";
import test from "node:test";
import { ManagedToolError } from "../src/tools/managedToolService.js";
import { publicError } from "../src/shared/publicError.js";

test("public errors preserve curated EditorLM recovery guidance", () => {
  const result = publicError(new ManagedToolError("source_already_processed", "Continue with summaries and embedding; do not extract it again."), "tool_error");
  assert.deepEqual(result, {
    code: "source_already_processed",
    message: "Continue with summaries and embedding; do not extract it again.",
  });
});

test("public errors redact arbitrary exception text and retain a neutral code", () => {
  const result = publicError(Object.assign(new Error("ENOENT C:\\Users\\person\\private.txt"), { code: "source_missing" }), "tool_error");
  assert.deepEqual(result, { code: "source_missing", message: "EditorLM request failed (source_missing)." });
  assert.ok(!result.message.includes("Users"));
});

test("billing errors distinguish expiry from exhaustion without disclosing transport details", () => {
  for (const locale of ["he", "en"]) {
    for (const code of ["entitlement_required", "allowance_exhausted", "skill_entitlement_required"]) {
      const result = publicError(Object.assign(new Error("private-path-and-server-detail"), { code }), "tool_error", locale);
      assert.equal(result.code, code);
      assert.doesNotMatch(result.message, /private-path|request failed/);
      assert.match(result.message, locale === "he" ? /הקבצים/ : /files/);
      if (code === "allowance_exhausted") assert.match(result.message, locale === "he" ? /טוקני/ : /tokens/);
      else assert.match(result.message, locale === "he" ? /תוכנית/ : /plan/);
    }
  }
});

test("known plain-error codes preserve actionable guidance across the bridge", () => {
  for (const code of ["editorlm_registration_busy", "editorlm_account_refresh_busy", "editorlm_account_refresh_timeout", "capability_state_repair_required"]) {
    const result = publicError(new Error(code), "bridge_error");
    assert.equal(result.code, code);
    assert.doesNotMatch(result.message, /request failed|unavailable/);
  }
  assert.equal(publicError(new Error("private path C:\\secret"), "bridge_error").code, "bridge_error");
});

// The bridge returns an authored diagnostic; MCP must not replace it with its generic fallback.
test("bridge diagnostics survive the MCP error boundary without exposing arbitrary exceptions", () => {
  const detail = "Operation: get_source_review_queue; error type: TypeError; underlying code: unclassified. Local diagnostic: .editorlm/.logs/errors.log (error ID test).";
  assert.equal(publicError(Object.assign(new Error(detail), {code: "bridge_error", publicMessage: true}), "tool_error").message, detail);
  assert.doesNotMatch(publicError(new Error("private-token-and-source-content"), "bridge_error").message, /private-token/);
});
