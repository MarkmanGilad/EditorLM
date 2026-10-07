import assert from "node:assert/strict";
import test from "node:test";

import { createPendingCapabilitySetup, readPendingCapabilitySetup, pendingSetupMatchesProject, canReviewPendingSetup, preProjectSetupRevision, preProjectDraftFromSelection } from "../src/capabilities/setupDraft.js";
import type { CapabilityRelease } from "../src/capabilities/contracts.js";
import { resolve } from "node:path";

test("a core-only setup preserves an empty agent selection across folder handoff", () => {
  const project = resolve("core-only-folder");
  const draft = createPendingCapabilitySetup({ accountSubject: "account-1", locale: "en", targetProject: project,
    ids: ["editorlm.core"], hosts: [], conversation: "English", artifact: "Hebrew" }, 1_000);
  const restored = readPendingCapabilitySetup(JSON.parse(JSON.stringify(draft)), "account-1", 2_000)!;
  assert.deepEqual(restored.hosts, []);
  assert.equal(canReviewPendingSetup(restored, project, true, [{ id: "editorlm.core" }] as CapabilityRelease[]), true);
});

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
  assert.equal(canReviewPendingSetup(draft, project, true, catalog, "linux"), true);
});


test("editing first-run choices persists all hosts without granting setup approval", () => {
  const ids = ["provider.codex", "provider.claude-code", "provider.github-copilot"];
  const catalog = ids.map(id => ({ id })) as CapabilityRelease[];
  const selection = { revision: preProjectSetupRevision("owner"), ids, hosts: ids,
    locale: "he", conversation: "Hebrew", artifact: "French" };
  const draft = preProjectDraftFromSelection(selection, "owner", catalog);
  const restored = readPendingCapabilitySetup(JSON.parse(JSON.stringify(draft)), "owner")!;
  assert.deepEqual(restored.hosts, ["codex", "claude-code", "github-copilot"]);
  assert.equal(restored.locale, "he");
  assert.equal(restored.artifact, "French");
  assert.equal(restored.targetProject, undefined);
  assert.equal(canReviewPendingSetup(restored, resolve("unrelated-folder"), true, catalog), false);
  assert.throws(() => preProjectDraftFromSelection(selection, "other-account", catalog), /capability_account_changed/);
  assert.throws(() => preProjectDraftFromSelection({ ...selection, ids: [...ids, "unavailable.package"] }, "owner", catalog), /capability_request_invalid/);
  assert.throws(() => preProjectDraftFromSelection({ ...selection, hosts: [] }, "owner", catalog), /capability_provider_required/);
  const cleared = preProjectDraftFromSelection({ ...selection, ids: [], hosts: [] }, "owner", catalog);
  assert.deepEqual(cleared.hosts, []);
  assert.deepEqual(cleared.ids, ["editorlm.core"]);
});
