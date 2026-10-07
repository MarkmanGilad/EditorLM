import assert from "node:assert/strict";
import test from "node:test";
import { createUserSetup, readUserSetup, saveUserSetup, approveUserSetup, canReuseUserSetupApproval, userSetupKey } from "../src/capabilities/userSetup.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";
import { getEditorLmOpenFolderCommand } from "../src/core/editorLmProfile.js";
const chosen = { accountSubject: "owner", locale: "he" as const, ids: ["editorlm.core", "provider.codex", "provider.github-copilot"],
  hosts: ["codex", "github-copilot"] as ("codex" | "github-copilot")[], conversation: "Hebrew", artifact: "English" };
function store() { const values = new Map<string, unknown>(); return { get: <T>(key: string) => values.get(key) as T | undefined,
  update: async (key: string, value: unknown) => { values.set(key, value); } }; }
test("personal choices survive a fresh profile read without a folder or expiry and stay account-bound", async () => {
  const preferences = store();
  await saveUserSetup(preferences, chosen);
  const record = JSON.parse(JSON.stringify(preferences.get(userSetupKey("owner"))));
  assert.deepEqual(readUserSetup(record, "owner"), createUserSetup(chosen));
  assert.equal(readUserSetup(record, "other-account"), undefined);
  assert.notEqual(userSetupKey("owner"), userSetupKey("other-account"));
  assert.equal("createdAt" in record, false); assert.equal("targetProject" in record, false);
  await saveUserSetup(preferences, { ...chosen, ids: ["editorlm.core"], hosts: [] });
  assert.deepEqual(readUserSetup(preferences.get(userSetupKey("owner")), "owner")!.hosts, []);
});
test("unchanged approved settings can be reused, while new choices and versions require approval", async () => {
  const preferences = store(); const releases = chosen.ids.map(id => ({ id, version: "2.3.7" }));
  await saveUserSetup(preferences, chosen);
  assert.equal(canReuseUserSetupApproval(readUserSetup(preferences.get(userSetupKey("owner")), "owner"), chosen, releases), false);
  await approveUserSetup(preferences, chosen, releases);
  let saved = readUserSetup(preferences.get(userSetupKey("owner")), "owner")!;
  assert.equal(canReuseUserSetupApproval(saved, chosen, [...releases].reverse()), true);
  assert.equal(canReuseUserSetupApproval(saved, chosen, releases.map(item => ({ ...item, version: "2.3.8" }))), false);
  assert.equal(canReuseUserSetupApproval(saved, { ...chosen, artifact: "Hebrew" }, releases), false);
  await saveUserSetup(preferences, { ...chosen, conversation: "French" });
  saved = readUserSetup(preferences.get(userSetupKey("owner")), "owner")!;
  assert.equal(saved.approval, undefined);
});
test("returning users can open a folder directly and still change saved settings", () => {
  for (const workspaceOpen of [false, true]) {
    const html = getWelcomeHtml({ workspaceOpen, workspaceTrusted: true, initialized: false, accountState: "active", savedSetup: true });
    assert.match(html, /data-command="guide-open-folder">Open a folder/);
    assert.match(html, /data-command="open-setup">Change settings/);
    assert.doesNotMatch(html, /Choose your languages and AI assistant for this project/);
  }
  const html = getWelcomeHtml({ workspaceOpen: true, initialized: false, accountState: "active" });
  assert.match(html, /Open another folder/);
});
test("cloud folder opening preserves the user's current profile and saved defaults", () => {
  assert.deepEqual(getEditorLmOpenFolderCommand("folder", true).options, { forceReuseWindow: true });
  assert.equal(getEditorLmOpenFolderCommand("folder").options.forceProfile, "EditorLM");
});
