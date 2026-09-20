import assert from "node:assert/strict";
import test from "node:test";
import { FULL_RESPONSE_TOKEN_BUDGET, estimateResponseTokens, responseFitsBudget } from "../src/shared/responseBudget.js";

test("response budget counts the escaped MCP text form conservatively", () => {
  const Hebrew = { text: "שורה \"מצוטטת\"\\\n".repeat(500) };
  const encoded = JSON.stringify(JSON.stringify(Hebrew));
  assert.ok(estimateResponseTokens(encoded) >= Math.ceil(Buffer.byteLength(encoded, "utf8") / 4));
  assert.equal(responseFitsBudget({ text: "small" }), true);
  assert.equal(responseFitsBudget({ text: "א ".repeat(FULL_RESPONSE_TOKEN_BUDGET + 100) }), false);
});
