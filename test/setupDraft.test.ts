import assert from "node:assert/strict";
import test from "node:test";

import { createPendingCapabilitySetup, readPendingCapabilitySetup, pendingSetupMatchesProject, canReviewPendingSetup } from "../src/capabilities/setupDraft.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { resolve } from "node:path";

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

test("folder handoff keeps languages and agents bound to the selected folder, not another window", () => {
  const project = resolve("test-selected-folder");
  const draft = createPendingCapabilitySetup({ accountSubject: "account-1", locale: "he", targetProject: project,
    ids: ["provider.codex", "provider.claude-code"], hosts: ["codex", "claude-code"], conversation: "Hebrew", artifact: "French" }, 1_000);
  const reloaded = readPendingCapabilitySetup(JSON.parse(JSON.stringify(draft)), "account-1", 2_000)!;
  assert.deepEqual(reloaded, draft);
  assert.equal(pendingSetupMatchesProject(reloaded, project), true);
  assert.equal(pendingSetupMatchesProject(reloaded, resolve("unrelated-window")), false);
  assert.equal(pendingSetupMatchesProject(reloaded, undefined), false);
  if (process.platform === "win32") assert.equal(pendingSetupMatchesProject(reloaded, project.toUpperCase()), true);
  assert.equal(readPendingCapabilitySetup({ ...draft, targetProject: "relative" }, "account-1", 2_000), undefined);
});

test("automatic review requires an explicit target, first-run state and available platform selections", () => {
  const project = resolve("review-folder");
  const draft = createPendingCapabilitySetup({ accountSubject: "a", locale: "he", targetProject: project,
    ids: ["provider.github-copilot"], hosts: ["github-copilot"], conversation: "Hebrew", artifact: "English" });
  const catalog = [{ id: "provider.github-copilot" }] as CapabilityRelease[];
  assert.equal(canReviewPendingSetup(draft, project, true, catalog, "win32"), true);
  assert.equal(canReviewPendingSetup({ ...draft, targetProject: undefined }, project, true, catalog), false);
  assert.equal(canReviewPendingSetup(draft, resolve("other-folder"), true, catalog), false);
  assert.equal(canReviewPendingSetup(draft, project, false, catalog), false);
  assert.throws(() => canReviewPendingSetup(draft, project, true, []), /capability_setup_selection_unavailable/);
  assert.equal(canReviewPendingSetup(draft, project, true, catalog, "darwin"), true);
  assert.throws(() => canReviewPendingSetup(draft, project, true, catalog, "linux"), /capability_setup_selection_unavailable/);
});
