import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { agentHostIds, agentHosts, type AgentHost } from "../src/core/agentHosts.js";
import { agentNavigationMessages as texts } from "../src/ui/agentNavigationMessages.js";
import { direction, locales, type InterfaceLocale } from "../src/ui/interfaceLocale.js";

type Pick = { label: string; host: AgentHost };
type Action = (arg?: unknown) => Promise<unknown>;
const filename = resolve("out/src/integrations/agentNavigation.js");
const navigation = readFileSync(filename, "utf8");
const loadFromNavigation = createRequire(filename);

function desktop() {
  const commands = new Map<string, Action>();
  const calls: string[] = [], notices: { text: string; buttons: string[] }[] = [], errors: string[] = [];
  const project = { scheme: "file", fsPath: "/example" };
  const env = { EDITORLM_DESKTOP_SESSION_FILE: "example", EDITORLM_DESKTOP_BACKGROUND_AGENTS: "" };
  const state = {
    locale: "en" as InterfaceLocale, hosts: [...agentHostIds], unreadable: false, fail: "",
    choose: (_items: Pick[], _options: { title: string; placeHolder: string }): Pick | undefined => undefined,
    button: (_buttons: string[]): string | undefined => undefined,
    status: async (): Promise<{ id: string; phase: string }[]> => [],
  };
  const noop = () => ({ dispose() {} });
  const vscode = {
    workspace: {
      workspaceFolders: [{ uri: project }], onDidChangeWorkspaceFolders: noop,
      createFileSystemWatcher: () => ({ onDidCreate: noop, onDidChange: noop, onDidDelete: noop }),
    },
    extensions: { getExtension: () => undefined },
    commands: {
      registerCommand(id: string, actor: Action) { commands.set(id, actor); return noop(); },
      async executeCommand(id: string) {
        if (id === "setContext") return;
        calls.push(id);
        if (id === state.fail) throw Error("private-provider-error");
      },
    },
    window: {
      showQuickPick: async (...args: Parameters<typeof state.choose>) => state.choose(...args),
      showErrorMessage: async (text: string) => { errors.push(text); },
      showInformationMessage: async (text: string, ...buttons: string[]) => {
        notices.push({ text, buttons });
        return state.button(buttons);
      },
    },
  };
  const mocks: Record<string, unknown> = {
    vscode, "node:os": { homedir: () => "/example" },
    "../project/setupFolder.js": { cloudDocumentsRoot: () => undefined },
    "../ui/interfaceLocale.js": { getInterfaceLocale: () => state.locale },
    "../gateway/desktopSession.js": { desktopAgentStatus: () => state.status() },
    "../capabilities/projectState.js": {
      async readProjectCapabilitiesOptional() {
        if (state.unreadable) throw Error("private-project-error");
        return { enabled: { "editorlm.core": true }, hosts: state.hosts };
      },
    },
  };
  const api = {} as { registerAgentNavigation: (context: { subscriptions: unknown[] }) => void };
  runInNewContext(navigation, {
    exports: api, process: { env, platform: "win32" },
    require: (id: string) => mocks[id] ?? loadFromNavigation(id),
  });
  api.registerAgentNavigation({ subscriptions: [] });
  const run = (id: string, arg?: unknown) => commands.get("editorlm." + id)!(arg);
  return { state, project, env, calls, notices, errors, run };
}

test("agent navigation uses the current language and leaves every provider's English sign-in controls intact", async () => {
  const labels = { ChatGPT: "Sign in with ChatGPT", Claude: "Claude.ai Subscription", GitHub: "Continue with GitHub" };
  const h = desktop();
  for (const locale of locales) {
    h.state.locale = locale;
    const literal = (value: string) => direction(locale) === "rtl" ? "\u2066" + value + "\u2069" : value;
    for (const host of agentHostIds) {
      const agent = agentHosts[host];
      assert.equal(await h.run("focus" + agent.commandSuffix), true);
      assert.deepEqual(h.calls.splice(0), [agent.panelCommand]);
      h.state.fail = agent.panelCommand;
      assert.equal(await h.run("focusAgent", host), false);
      assert.deepEqual(h.calls.splice(0), [agent.panelCommand]);
      assert.deepEqual(h.notices.splice(0), [{
        text: texts.unavailable[locale].replace("{name}", literal(agent.label)).replace("{signIn}", literal(labels[agent.account])),
        buttons: [],
      }]);
      h.state.fail = "";
    }
  }
  assert.deepEqual(h.errors, []);
});

test("the picker localizes changes, respects cancellation and rejects stale or unavailable choices", async () => {
  for (const locale of locales) {
    const h = desktop();
    h.state.locale = locale;
    let shown = 0;
    h.state.choose = (items, options) => {
      shown++;
      assert.equal(options.title, texts.agents[locale]);
      assert.equal(options.placeHolder, texts.choose[locale]);
      assert.deepEqual(Array.from(items, item => item.label), agentHostIds.map(host => agentHosts[host].label));
      if (shown === 1) return;
      h.project.fsPath = "/changed";
      return items[0];
    };
    await h.run("showAgents");
    await h.run("showAgents");
    assert.equal(shown, 2);
    h.state.hosts = [];
    await h.run("showAgents");
    assert.deepEqual(h.notices, [{ text: texts.none[locale], buttons: [] }]);
    assert.equal(await h.run("focusAgent", agentHostIds[0]), false);
    assert.equal(await h.run("focusAgent", "workbench.action.terminal.new"), false);
    h.state.unreadable = true;
    await h.run("showAgents");
    assert.deepEqual(h.errors, [texts.unreadable[locale]]);
    assert.deepEqual(h.calls, []);
  }
});

test("background installation guidance opens details only on request in the same project", async () => {
  for (const locale of locales) for (const host of ["codex", "claude-code"] as const) {
    const h = desktop();
    const { extensionId: id, label } = agentHosts[host];
    h.env.EDITORLM_DESKTOP_BACKGROUND_AGENTS = id;
    h.state.locale = locale;
    const name = direction(locale) === "rtl" ? "\u2066" + label + "\u2069" : label;
    for (const phase of ["installing", "failed"]) {
      h.state.status = async () => [{ id, phase }];
      const row = phase === "failed" ? texts.stopped : texts.installing;
      assert.equal(await h.run("focusAgent", host), false);
      assert.deepEqual(h.notices.splice(0), [{ text: row[locale].replace("{name}", name), buttons: [texts.details[locale]] }]);
      assert.deepEqual(h.calls, []);
    }
    h.state.button = buttons => { h.project.fsPath = "/changed"; return buttons[0]; };
    await h.run("focusAgent", host);
    assert.deepEqual(h.calls, []);
    h.state.button = buttons => buttons[0];
    await h.run("focusAgent", host);
    assert.deepEqual(h.calls.splice(0), ["editorlm.openWelcome"]);
    h.notices.length = 0;
    h.state.status = async () => { h.state.hosts = []; return [{ id, phase: "ready" }]; };
    assert.equal(await h.run("focusAgent", host), false);
    assert.deepEqual([h.calls, h.notices, h.errors], [[], [], []]);
  }
});
