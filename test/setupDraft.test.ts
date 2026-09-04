import assert from "node:assert/strict";
import test from "node:test";

import { createPendingCapabilitySetup, readPendingCapabilitySetup } from "../src/capabilities/setupDraft.js";

test("pre-project capability choices are account-bound, validated and expire", () => {
  const draft = createPendingCapabilitySetup({ accountSubject: "account-1", locale: "he",
    ids: ["provider.codex", "ocr.fra", "provider.codex"], hosts: ["codex"], conversation: "Hebrew", artifact: "French" }, 1_000);
  assert.deepEqual(draft.ids, ["provider.codex", "ocr.fra"]);
  assert.equal(readPendingCapabilitySetup(draft, "account-1", 2_000)?.artifact, "French");
  assert.equal(readPendingCapabilitySetup(draft, "account-2", 2_000), undefined);
  assert.equal(readPendingCapabilitySetup(draft, "account-1", 1_000 + 2 * 60 * 60 * 1000 + 1), undefined);
  assert.throws(() => createPendingCapabilitySetup({ accountSubject: "account-1", locale: "en",
    ids: ["provider.codex"], hosts: ["claude-code"], conversation: "English", artifact: "English" }, 1_000),
  (error: any) => error.code === "capability_provider_required");
});
