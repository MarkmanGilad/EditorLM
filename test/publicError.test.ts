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

test("known plain-error codes preserve actionable guidance across the bridge", () => {
  for (const code of ["editorlm_registration_busy", "editorlm_account_refresh_busy", "editorlm_account_refresh_timeout", "capability_state_repair_required"]) {
    const result = publicError(new Error(code), "bridge_error");
    assert.equal(result.code, code);
    assert.doesNotMatch(result.message, /request failed|unavailable/);
  }
  assert.equal(publicError(new Error("private path C:\\secret"), "bridge_error").code, "bridge_error");
});
