import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { initializeEditorLmChatSetting, reconcileChatSettingOwner, type ChatSettingOwner } from "../src/ui/copilotDefault.js";
import { desktopAgentSelected } from "../src/core/agentHosts.js";
import { createSetupResume, type SetupResumeResult } from "../src/integrations/setupResume.js";
import { createOncePerOperation, followSetupInBackground, type FollowedState } from "../src/integrations/setupFollower.js";
import { agentPanelCommands, openAgentPanels, hideUnselectedCopilotChat, syncCopilotChatVisibility } from "../src/integrations/agentPanels.js";
import { waitForExtensionRegistration, ensureExtensionRegistration } from "../src/integrations/extensionRegistration.js";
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

test("agent completion hides only unselected Copilot Chat and keeps AI features enabled", async () => {
  const source = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  assert.doesNotMatch(source, /disableAIFeatures", true|closeAuxiliaryBar|toggleAuxiliaryBar/);
  assert.match(source, /syncCopilotChatVisibility/);
  assert.match(source, /async function showInstalledAgents\(hosts: AgentHost\[\], context: vscode.ExtensionContext, automaticDesktop = false\)[\s\S]*openAgentPanels\(hosts,/);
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

test("temporary account unavailability resumes without reopening the folder and never installs twice", async () => {
  let n = 0, installed = 0;
  const resume = createSetupResume({
    attempt: async () => { if (++n < 3) return "retry"; installed++; return "opened"; },
    subscribe: () => [], onError: error => assert.fail(String(error)), retryDelays:[1,1],
  });
  assert.equal(await resume.start(), "retry");
  for (let i=0; !installed && i<50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(installed,1);
  assert.equal(await resume.start(), "none");
  let exhausted = 0;
  const offline = createSetupResume({attempt: async () => "retry", subscribe: () => [], onError: () => {},
    retryDelays:[], onRetryExhausted: () => { exhausted++; }});
  assert.equal(await offline.start(), "blocked");
  offline.dispose();
  assert.equal(exhausted,1);
});

test("background partial setup verifies and hands off ready assistants while Copilot waits", async () => {
  let checked = false;
  const attention: unknown[] = [];
  assert.equal(await followSetupInBackground({
    read: async () => ({ state: "failed", hosts: [{ host: "codex", ready: checked, pending: false }, { host: "github-copilot", ready: false, pending: true }] }),
    verify: async () => { assert.equal(checked, false); checked = true; }, panelOpen: () => false,
    onCompleted: async () => assert.fail("Must not complete pending setup"), onAttention: hosts => { attention.push(hosts); },
    wait: async () => {}, maxPolls: 3,
  }), "attention");
  assert.deepEqual(attention, [["codex"]]);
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

test("activation keeps Chat available and preserves explicit user settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-chat-owner-flow-"));
  const storage = join(root, "User", "globalStorage", "editorlm.editorlm");
  try {
    await mkdir(join(root, "User", "globalStorage"), { recursive: true });
    await writeFile(join(root, "User", "globalStorage", "storage.json"), JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }] }));
    // A fake profile: the settings value, EditorLM's ownership record and a configuration event on every write.
    const profile = (initial: boolean | undefined) => {
      const state = { value: initial, owner: undefined as ChatSettingOwner | undefined, migrated: false };
      const write = async (value: boolean) => { state.value = value; state.owner = reconcileChatSettingOwner(state.owner, value); };
      return {
        state,
        userSets: (value: boolean) => write(value),
        activate: () => initializeEditorLmChatSetting(storage, { profileId: "editorlm-id", globalValue: state.value, applyToAllProfiles: [], migrateExisting: !state.migrated,
          update: () => write(false), markMigrated: async () => { state.migrated = true; }, recordOwner: async owner => { state.owner = owner; } }),
      };
    };
    // Fresh installer profile (no key written by the installer): EditorLM enables Chat and leaves it visible.
    const fresh = profile(undefined);
    assert.equal(await fresh.activate(), true);
    assert.equal(fresh.state.value, false);
    assert.deepEqual(fresh.state.owner, { owned: true, value: false });
    // Either explicit user value survives first activation without being claimed.
    for (const value of [false, true]) {
      const explicit = profile(value);
      assert.equal(await explicit.activate(), false);
      assert.equal(explicit.state.value, value);
      assert.equal(explicit.state.owner, undefined);
    }
    // Ownership lost to a user change stays lost even if the value returns to false; activation does not reclaim it.
    const edited = profile(undefined);
    await edited.activate();
    await edited.userSets(true);
    await edited.userSets(false);
    assert.equal(await edited.activate(), false);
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
  assert.match(dispose, /showInstalledAgents\(hosts, context\)/);
  assert.match(dispose, /verify: \(\) => automaticSetupCheck\(id,/);
  assert.match(source, /try \{ await automaticSetupCheck\(id, \(\) => service\.checkSetup\(id\)\); verificationError = undefined; \}/);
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

test("unselected Chat removal uses only its own view and never toggles the sidebar", async () => {
  const commands = ["workbench.action.chat.open", "workbench.panel.chat.view.copilot.removeView"];
  const calls: string[] = [];
  const execute = async (command: string) => { calls.push(command); };
  assert.equal(await hideUnselectedCopilotChat(["codex", "claude-code"], commands, execute), true);
  assert.deepEqual(calls, commands);
  calls.length = 0;
  assert.equal(await hideUnselectedCopilotChat(["codex", "github-copilot"], commands, execute), false);
  assert.equal(await hideUnselectedCopilotChat([], commands, execute), false);
  assert.equal(await hideUnselectedCopilotChat(["codex"], [], execute), false);
  assert.deepEqual(calls, []);
  assert.equal(await hideUnselectedCopilotChat(["codex"], commands, async () => { throw new Error("unavailable"); }), false);
});

test("Chat layout is applied once per saved selection and reapplied only after a change", async () => {
  let previous: string | undefined;
  const calls: string[] = [];
  const commands = ["workbench.action.chat.open", "workbench.panel.chat.view.copilot.removeView"];
  const apply = (hosts: any[]) => syncCopilotChatVisibility(hosts, commands, async command => { calls.push(command); }, previous, async value => { previous = value; });
  assert.equal(await apply(["codex", "claude-code"]), true);
  calls.length = 0;
  assert.equal(await apply(["claude-code", "codex"]), false);
  assert.deepEqual(calls, []); // No panel opens and no focus/layout change on reload.
  assert.equal(await apply(["codex", "github-copilot"]), false);
  assert.equal(await apply(["codex", "claude-code"]), true);
  assert.deepEqual(calls, commands);
});


test("cloud preinstalled registration never downloads an absent agent", async () => {
  const image = registry(["openai.chatgpt"]), commands: string[] = [];
  const install = async (id: string) => { commands.push(id); image.install(id); };
  assert.equal(await ensureExtensionRegistration("openai.chatgpt", image.view, install, 10), true);
  assert.deepEqual(commands, []);
  assert.equal(await ensureExtensionRegistration("anthropic.claude-code", image.view, undefined, 10), false);
  assert.deepEqual(commands, []);
  const pending = ensureExtensionRegistration("anthropic.claude-code", image.view, undefined, 100);
  image.install("anthropic.claude-code");
  assert.equal(await pending, true);
  assert.deepEqual(commands, []);
  assert.equal(await ensureExtensionRegistration("desktop.extension", image.view, install, 10), true);
  assert.deepEqual(commands, ["desktop.extension"]);
});

test("automatic desktop setup leaves the native Claude tab available without selecting it for a Codex user", async () => {
  const commands: string[] = [];
  const execute = async (command: string) => { commands.push(command); };
  const extensions = { getExtension: (id: string) => {
    assert.equal(id, "anthropic.claude-code");
    return { packageJSON: { contributes: { views: {
      "claude-sidebar-secondary": [{ id: "claudeVSCodeSidebarSecondary" }],
    } } } };
  } } as unknown as NonNullable<Parameters<typeof openAgentPanels>[2]>;
  await openAgentPanels(["github-copilot", "claude-code", "codex"], execute, extensions);
  assert.deepEqual(commands, ["workbench.action.chat.open", "chatgpt.openSidebar"]);
  commands.length = 0;
  // An empty folder inherits the catalog order. On a narrow display Copilot's
  // actions can hide both native tabs when it is selected last.
  const saved = ["codex", "claude-code", "github-copilot"] as const;
  const opened = await openAgentPanels(saved, execute, extensions);
  assert.deepEqual(opened, ["github-copilot", "codex"]);
  assert.deepEqual(commands, ["workbench.action.chat.open", "chatgpt.openSidebar"]);
  assert.deepEqual(saved, ["codex", "claude-code", "github-copilot"]);
  commands.length = 0;
  await openAgentPanels(["claude-code"], execute, extensions);
  await openAgentPanels(["claude-code", "codex"], execute, {getExtension: () => undefined});
  assert.deepEqual(commands, ["claude-vscode.sidebar.open", "claude-vscode.sidebar.open", "chatgpt.openSidebar"]);
});

test("cloud completion opens all three preinstalled panels through the existing native commands", async () => {
  const source = await readFile("out/src/integrations/capabilityIntegration.js", "utf8");
  const start = source.indexOf("async function showInstalledAgents(");
  const end = source.indexOf("function revealCapabilitySetup(", start);
  assert.ok(start >= 0 && end > start);
  const hosts = ["codex", "claude-code", "github-copilot"];
  const calls: string[] = [];
  const show = runInNewContext(source.slice(start, end) + ";showInstalledAgents", {
    vscode: { workspace: { workspaceFolders: [{ uri: { fsPath: "/srv/editorlm/user/Documents/test" } }] },
      commands: { getCommands: async () => [], executeCommand: async (command: string) => calls.push(command) } },
    agentHosts_js_1: { desktopAgentSelected },
    projectState_js_1: { readProjectCapabilities: async () => ({ hosts }) },
    agentPanels_js_1: { openAgentPanels, syncCopilotChatVisibility, chatVisibilitySelectionKey: "visibility" },
  });
  await show(hosts, { workspaceState: { get: () => undefined, update: async () => {} } });
  assert.deepEqual(calls, ["chatgpt.openSidebar", "claude-vscode.sidebar.open", "workbench.action.chat.open"]);
});
