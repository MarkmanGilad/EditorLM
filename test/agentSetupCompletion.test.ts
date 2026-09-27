import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hideChatForInstalledAgents, initializeEditorLmChatSetting, reconcileChatSettingOwner, type ChatSettingOwner } from "../src/ui/copilotDefault.js";
import { createSetupResume, type SetupResumeResult } from "../src/integrations/setupResume.js";
import { createOncePerOperation, followSetupInBackground, type FollowedState } from "../src/integrations/setupFollower.js";
import { agentPanelCommands, openAgentPanels } from "../src/integrations/agentPanels.js";
import { waitForExtensionRegistration } from "../src/integrations/extensionRegistration.js";
import { capabilityMessage } from "../src/ui/capabilityMessages.js";

function registry(initial: string[] = []) {
  const installed = new Set(initial);
  const listeners = new Set<() => void>();
  return {
    view: {
      present: (id: string) => installed.has(id),
      onDidChange: (listener: () => void) => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    },
    install(id: string) { installed.add(id); for (const listener of [...listeners]) listener(); },
    listenerCount: () => listeners.size,
  };
}

test("extension registration wait resolves on the registry change instead of requiring a reload", async () => {
  const already = registry(["openai.chatgpt"]);
  assert.equal(await waitForExtensionRegistration("openai.chatgpt", already.view, 50), true);

  const later = registry();
  const pending = waitForExtensionRegistration("anthropic.claude-code", later.view, 5_000);
  later.install("other.extension");
  setTimeout(() => later.install("anthropic.claude-code"), 20);
  assert.equal(await pending, true);
  assert.equal(later.listenerCount(), 0);

  const never = registry();
  const started = Date.now();
  assert.equal(await waitForExtensionRegistration("anthropic.claude-code", never.view, 60), false);
  assert.ok(Date.now() - started >= 50);
  assert.equal(never.listenerCount(), 0);
});

test("completion opens every ready assistant panel with the verified commands and tolerates a failure", async () => {
  assert.deepEqual(agentPanelCommands, { codex: "chatgpt.openSidebar", "claude-code": "claude-vscode.sidebar.open", "github-copilot": "workbench.action.chat.open" });
  const executed: string[] = [];
  const opened = await openAgentPanels(["claude-code", "codex", "codex"], async command => {
    executed.push(command);
    if (command === "claude-vscode.sidebar.open") throw new Error("not registered");
  });
  assert.deepEqual(executed, ["claude-vscode.sidebar.open", "chatgpt.openSidebar"]);
  assert.deepEqual(opened, ["codex"]);
  assert.deepEqual(await openAgentPanels([], async () => { throw new Error("unexpected"); }), []);
});

test("Chat is hidden once, only after an assistant exists, only in the EditorLM profile and never over a user's value", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-agent-chat-"));
  const registryPath = join(root, "User", "globalStorage", "storage.json");
  const editorStorage = join(root, "User", "globalStorage", "editorlm.editorlm");
  let writes = 0, applied = 0;
  const owners: ChatSettingOwner[] = [];
  const editorLmFalse: ChatSettingOwner = { owned: true, value: false };
  const base = { profileId: "editorlm-id", agentInstalled: true, globalValue: false as boolean | undefined, owner: editorLmFalse as ChatSettingOwner | undefined,
    applyToAllProfiles: [] as unknown, alreadyApplied: false,
    recordOwner: async (owner: ChatSettingOwner) => { owners.push(owner); },
    update: async () => { writes++; }, onApplied: async () => { applied++; } };
  try {
    await mkdir(join(root, "User", "globalStorage"), { recursive: true });
    await writeFile(registryPath, JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }, { location: "other-id", name: "Work" }] }));
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, agentInstalled: false }), false);
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, alreadyApplied: true }), false);
    for (const storage of [join(root, "OtherUser", "globalStorage", "editorlm.editorlm"), join(root, "User", "profiles", "other-id", "globalStorage", "editorlm.editorlm")]) {
      assert.equal(await hideChatForInstalledAgents(storage, base), false);
    }
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, applyToAllProfiles: ["chat.disableAIFeatures"] }), false);
    // An explicit false EditorLM did not write (no record, or ownership lost) is the user's choice.
    for (const owner of [undefined, { owned: false, value: false }, { owned: true, value: true }]) {
      assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, owner }), false);
    }
    for (const profileId of [undefined, "", "other-id", "missing-id", "../editorlm-id"]) {
      assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, profileId }), false);
    }
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, applyToAllProfiles: ["editorlm.installationProfileId"] }), false);
    assert.equal(writes, 0);
    assert.equal(applied, 0);
    // EditorLM's own false default is replaced once; ownership is recorded before the write.
    assert.equal(await hideChatForInstalledAgents(editorStorage, base), true);
    assert.deepEqual(owners, [{ owned: true, value: true }]);
    assert.equal(writes, 1);
    // No explicit value at all is also EditorLM's to set.
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, globalValue: undefined, owner: undefined }), true);
    assert.equal(writes, 2);
    // An existing true value is kept without another write.
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, globalValue: true, owner: undefined }), false);
    assert.equal(writes, 2);
    assert.equal(applied, 3);
    assert.equal(await hideChatForInstalledAgents(editorStorage, { ...base, update: async () => { throw new Error("policy"); } }), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("any change EditorLM did not make ends its ownership of the Chat setting", () => {
  const owned: ChatSettingOwner = { owned: true, value: false };
  assert.equal(reconcileChatSettingOwner(owned, false), owned);
  assert.deepEqual(reconcileChatSettingOwner(owned, true), { owned: false, value: false });
  assert.deepEqual(reconcileChatSettingOwner(owned, undefined), { owned: false, value: false });
  const lost = reconcileChatSettingOwner(owned, true)!;
  // Returning to the old value does not restore ownership.
  assert.equal(reconcileChatSettingOwner(lost, false), lost);
  assert.equal(reconcileChatSettingOwner(undefined, true), undefined);
});

test("saved setup resumes on a readiness event, including one that arrives during a check", async () => {
  let signal = () => {};
  let subscribed = 0, disposed = 0, attempts = 0, releaseFirst = () => {};
  const results: SetupResumeResult[] = ["blocked", "opened"];
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const resume = createSetupResume({
    attempt: async () => { attempts++; if (attempts === 1) await firstGate; return results.shift() ?? "none"; },
    subscribe: next => { subscribed++; signal = next; return [{ dispose: () => { disposed++; } }]; },
    onError: error => assert.fail(String(error)),
  });
  const first = resume.start();
  assert.equal(subscribed, 1, "listeners exist before the first check can fail");
  signal(); // Trust granted while the first (blocked) check is still running.
  releaseFirst();
  assert.equal(await first, "opened");
  assert.equal(attempts, 2);
  assert.equal(disposed, 1);
  signal();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 2, "no retries after the setup opened");

  let later = () => {};
  const blocked = createSetupResume({ attempt: async () => results.length ? results.shift()! : "blocked",
    subscribe: next => { later = next; return []; }, onError: () => {} });
  results.push("blocked");
  assert.equal(await blocked.start(), "blocked");
  results.push("opened");
  later(); // Account became active later.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(results.length, 0);

  const errors: unknown[] = [];
  const failing = createSetupResume({ attempt: async () => { throw new Error("capability_consent_required"); },
    subscribe: () => [], onError: error => errors.push(error) });
  assert.equal(await failing.start(), "none");
  assert.equal(errors.length, 1);
});

test("Continue in background completes the setup and opens the agents without the page", async () => {
  const run = async (states: FollowedState[], panelOpen = () => false) => {
    const calls: string[] = [];
    const result = await followSetupInBackground({
      read: async () => { const next = states.shift(); if (!next) throw new Error("status unavailable"); return next; },
      verify: async () => { calls.push("verify"); },
      panelOpen,
      onCompleted: async hosts => { calls.push(`completed:${hosts.join(",")}`); },
      onAttention: () => { calls.push("attention"); },
      wait: async () => {}, maxPolls: 20,
    });
    return { result, calls };
  };
  const ready = [{ host: "codex" as const, ready: true }, { host: "claude-code" as const, ready: false }];
  assert.deepEqual(await run([{ state: "applying", hosts: [] }, { state: "awaiting_host_reload", hosts: ready }, { state: "completed", hosts: ready }]),
    { result: "completed", calls: ["verify", "completed:codex"] });
  // A failed automatic check asks for attention instead of claiming success.
  assert.deepEqual(await run([{ state: "awaiting_host_reload", hosts: [] }, { state: "awaiting_host_reload", hosts: [] }]),
    { result: "attention", calls: ["verify", "attention"] });
  assert.deepEqual(await run([{ state: "failed", hosts: [] }]), { result: "attention", calls: ["attention"] });
  // A reopened setup page takes over.
  assert.deepEqual(await run([{ state: "applying", hosts: [] }], () => true), { result: "handed-over", calls: [] });
  // Transient read failures are retried, and a bounded wait ends with attention.
  assert.deepEqual(await run([]), { result: "timeout", calls: ["attention"] });
});

test("activation, user edits and agent setup together decide who owns the Chat setting", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-chat-owner-flow-"));
  const storage = join(root, "User", "globalStorage", "editorlm.editorlm");
  try {
    await mkdir(join(root, "User", "globalStorage"), { recursive: true });
    await writeFile(join(root, "User", "globalStorage", "storage.json"), JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }] }));
    // A fake profile: the settings value, EditorLM's ownership record and a configuration event on every write.
    const profile = (initial: boolean | undefined) => {
      const state = { value: initial, owner: undefined as ChatSettingOwner | undefined, migrated: false, hidden: false };
      const write = async (value: boolean) => { state.value = value; state.owner = reconcileChatSettingOwner(state.owner, value); };
      return {
        state,
        userSets: (value: boolean) => write(value),
        activate: () => initializeEditorLmChatSetting(storage, { profileId: "editorlm-id", globalValue: state.value, applyToAllProfiles: [], migrateExisting: !state.migrated,
          update: () => write(false), markMigrated: async () => { state.migrated = true; }, recordOwner: async owner => { state.owner = owner; } }),
        completeAgentSetup: () => hideChatForInstalledAgents(storage, { profileId: "editorlm-id", agentInstalled: true, globalValue: state.value, owner: state.owner,
          applyToAllProfiles: [], alreadyApplied: state.hidden, recordOwner: async owner => { state.owner = owner; },
          update: () => write(true), onApplied: async () => { state.hidden = true; } }),
      };
    };
    // Fresh installer profile (no key written by the installer): EditorLM owns false, then hides Chat.
    const fresh = profile(undefined);
    assert.equal(await fresh.activate(), true);
    assert.deepEqual(fresh.state.owner, { owned: true, value: false });
    assert.equal(await fresh.completeAgentSetup(), true);
    assert.equal(fresh.state.value, true);
    assert.deepEqual(fresh.state.owner, { owned: true, value: true });
    // Either explicit user value survives first activation and setup without being claimed.
    for (const value of [false, true]) {
      const explicit = profile(value);
      assert.equal(await explicit.activate(), false);
      assert.equal(explicit.state.value, value);
      assert.equal(explicit.state.owner, undefined);
      assert.equal(await explicit.completeAgentSetup(), false);
      assert.equal(explicit.state.value, value);
      assert.equal(explicit.state.owner, undefined);
    }
    // Ownership lost to a user change stays lost even if the value returns to false.
    const edited = profile(undefined);
    await edited.activate();
    await edited.userSets(true);
    await edited.userSets(false);
    assert.equal(await edited.completeAgentSetup(), false);
    assert.equal(edited.state.value, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("closing the page during the automatic check does not run the check twice", async () => {
  const once = createOncePerOperation();
  let checks = 0, finishCheck = () => {};
  const slowCheck = () => new Promise<void>(resolve => { checks++; finishCheck = resolve; });
  // The page started the automatic check; the user then closes the page.
  const pageCheck = once("operation", slowCheck);
  const states: FollowedState[] = [{ state: "awaiting_host_reload", hosts: [] }, { state: "completed", hosts: [{ host: "codex", ready: true }] }];
  const opened: string[] = [];
  const follower = followSetupInBackground({ read: async () => states.shift()!, verify: () => once("operation", slowCheck),
    panelOpen: () => false, onCompleted: async hosts => { opened.push(...hosts); }, onAttention: () => assert.fail("attention"), wait: async () => {} });
  await new Promise(resolve => setImmediate(resolve));
  finishCheck();
  await pageCheck;
  assert.equal(await follower, "completed");
  assert.equal(checks, 1);
  assert.deepEqual(opened, ["codex"]);
  // A different operation gets its own check.
  await once("other", async () => { checks++; });
  assert.equal(checks, 2);
});

test("closing a running setup page starts the background follower", async () => {
  const source = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  const dispose = source.slice(source.indexOf("panel.onDidDispose("), source.indexOf("panel.webview.onDidReceiveMessage("));
  assert.match(dispose, /activeSetupStates\.includes\(lastObservedState\)/);
  assert.match(dispose, /followSetupInBackground\(/);
  assert.match(dispose, /showInstalledAgents\(context, hosts\)/);
  assert.match(dispose, /verify: \(\) => automaticSetupCheck\(id,/);
  assert.match(source, /try \{ await automaticSetupCheck\(id, \(\) => service\.completeSetup\(id\)\); verificationError = undefined; \}/);
});

test("setup precondition failures carry codes and show their specific messages", async () => {
  const source = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  assert.doesNotMatch(source, /Error\(capabilityMessage\(/);
  const generic = capabilityMessage("capability_installation_failed", "en");
  for (const code of ["capability_account_unavailable", "capability_consent_required", "capability_local_folder_required"]) {
    assert.match(source, new RegExp(`throw new Error\\("${code}"\\)`));
    const message = capabilityMessage(new Error(code), "en");
    assert.notEqual(message, generic, code);
  }
});

test("running setup offers Continue in background instead of an ambiguous Close", async () => {
  const { capabilitySetupHtml } = await import("../src/ui/capabilitySetup.js");
  for (const locale of ["en", "he"] as const) {
    const html = capabilitySetupHtml([], "", locale, { preProject: false } as never);
    assert.match(html, /id="background-note"[^>]* hidden/);
    assert.match(html, /\['downloading','verifying','applying'\]\.includes\(state\);el\('background-note'\)\.hidden=!background;el\('close-page'\)\.textContent=background\?closeLabels\.background:closeLabels\.close/);
    assert.match(html, locale === "he" ? /המשך ברקע/ : /Continue in background/);
  }
});
