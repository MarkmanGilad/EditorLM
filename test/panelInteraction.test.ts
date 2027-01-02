import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import * as interfaceLocale from "../src/ui/interfaceLocale.js";
import * as homeMessages from "../src/ui/homeMessages.js";
import * as accountMessages from "../src/ui/accountMessages.js";
import * as panel from "../src/ui/panel.js";
import { accountPageHtml } from "../src/ui/accountPage.js";

test("Account page opens locally, reuses its tab and routes the existing actions", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async openAccountMenu()");
  const end = source.indexOf("resolveWebviewView(", start);
  assert.ok(start >= 0 && end > start);
  for (const locale of ["en", "he"]) {
    for (const selected of ["my-account", "refresh-account", "sign-out"]) {
      const commands: string[] = [];
      const pages: any[] = [];
      let refreshed = 0, reveals = 0;
      const open = runInNewContext(`({ ${source.slice(start, end)} }).openAccountMenu`, {
        accountBilling_js_1: { attachAccountBilling: () => ({ dispose() {} }) },
        homeMessages_js_1: homeMessages, accountMessages_js_1: accountMessages, panel_js_1: panel,
        interfaceLocale_js_1: interfaceLocale,
        accountPage_js_1: { accountPageHtml: (language: string) => { assert.equal(language, locale); return "account page"; } },
        usageService_js_1: { attachAccountUsage: () => ({ dispose() {} }) }, getUsageWorkspaceRoot: () => undefined,
        vscode: {
          ViewColumn: { Active: 1 },
          window: { createWebviewPanel: (id: string, title: string) => {
            assert.equal(id, "editorlm.account");
            assert.equal(title, locale === "he" ? "EditorLM · חשבון" : "EditorLM · Account");
            const page: any = { webview: { html: "", onDidReceiveMessage: (cb: any) => { page.receive = cb; },
              postMessage: (message: any) => page.messages.push(message) }, messages: [],
              reveal: () => { reveals++; }, onDidDispose: (cb: any) => { page.dispose = cb; } };
            pages.push(page); return page;
          } },
          commands: { executeCommand: async (id: string) => { commands.push(id); } },
        },
      });
      const provider = { accountPage: undefined, interfaceLocale: () => locale, refresh: () => { refreshed++; },
        accountService: { getSignedInEmail: async () => "user@example.com", onDidChangeAccount: () => ({ dispose() {} }) } };
      await open.call(provider);
      await open.call(provider);
      assert.equal(pages.length, 1);
      assert.equal(reveals, 1);
      assert.equal(refreshed, 0);
      assert.deepEqual(commands, []);
      await pages[0].receive({ command: "account-page-ready" });
      assert.equal(pages[0].messages.pop().email, "user@example.com");
      await pages[0].receive({ command: "unknown" });
      await pages[0].receive(null);
      assert.equal(pages[0].messages.length, 0);
      const action = pages[0].receive({ command: selected });
      if (selected !== "refresh-account") await pages[0].receive({ command: selected });
      await action;
      assert.deepEqual(commands, selected === "my-account" ? ["editorlm.myAccount"] : selected === "sign-out" ? ["editorlm.signOut"] : []);
      assert.equal(refreshed, selected === "refresh-account" ? 1 : 0);
      assert.equal(pages[0].messages.length, 1);
      assert.equal(pages[0].messages[0].type, "action-finished");
      await pages[0].receive({ command: "close" });
      assert.equal(provider.accountPage, undefined);
      await open.call(provider);
      assert.equal(pages.length, 2);
      pages[1].dispose();
    }
  }
});

test("account page rejects stale email reads after account changes and closes cleanly", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async openAccountMenu()");
  const end = source.indexOf("resolveWebviewView(", start);
  let changed!: () => void, disposePage!: () => void, receive!: (message: any) => Promise<void>;
  let detached = false;
  const pending: ((email: string) => void)[] = [], messages: any[] = [];
  const page = { webview: { html: "", onDidReceiveMessage: (cb: typeof receive) => { receive = cb; },
    postMessage: (value: unknown) => { messages.push(value); } },
    onDidDispose: (cb: () => void) => { disposePage = cb; } };
  const open = runInNewContext(`({ ${source.slice(start, end)} }).openAccountMenu`, {
        accountBilling_js_1: { attachAccountBilling: () => ({ dispose() {} }) },
    homeMessages_js_1: homeMessages, accountMessages_js_1: accountMessages, panel_js_1: panel,
    interfaceLocale_js_1: interfaceLocale,
    accountPage_js_1: { accountPageHtml: () => "local account page" },
    usageService_js_1: { attachAccountUsage: () => ({ dispose() {} }) }, getUsageWorkspaceRoot: () => undefined,
    vscode: { ViewColumn: { Active: 1 }, window: { createWebviewPanel: () => page } },
  });
  const provider = { accountPage: undefined, interfaceLocale: () => "en", accountService: {
    getSignedInEmail: () => new Promise<string>(resolve => pending.push(resolve)),
    onDidChangeAccount: (cb: () => void) => { changed = cb; return { dispose: () => { detached = true; } }; },
  } };
  await open.call(provider);
  assert.equal(page.webview.html, "local account page", "Page opens before local credential reads");
  const initial = receive({ command: "account-page-ready" });
  changed();
  assert.equal(messages.at(-1).email, undefined, "Account change clears the old label");
  pending[1]("new@example.com");
  await Promise.resolve();
  pending[0]("old@example.com");
  await initial;
  assert.equal(messages.at(-1).email, "new@example.com");
  changed();
  disposePage();
  const count = messages.length;
  pending[2]("closed@example.com");
  await Promise.resolve();
  assert.equal(messages.length, count);
  assert.equal(detached, true);
});

test("open account follows interface changes, preserves pending actions and detaches on close", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async openAccountMenu()"), end = source.indexOf("resolveWebviewView(", start);
  let receive!: (message: any) => Promise<void>, dispose!: () => void, finish!: () => void;
  let commands = 0, creates = 0, usageAttachments = 0;
  const messages: any[] = [];
  const page = { title: "", webview: { html: "", onDidReceiveMessage: (cb: any) => { receive = cb; },
    postMessage: (message: any) => { messages.push(message); } }, onDidDispose: (cb: any) => { dispose = cb; }, reveal() {} };
  const open = runInNewContext(`({ ${source.slice(start, end)} }).openAccountMenu`, {
        accountBilling_js_1: { attachAccountBilling: () => ({ dispose() {} }) },
    homeMessages_js_1: homeMessages, accountMessages_js_1: accountMessages, panel_js_1: panel,
    interfaceLocale_js_1: interfaceLocale, accountPage_js_1: { accountPageHtml },
    usageService_js_1: { attachAccountUsage: () => { usageAttachments++; return { dispose() {} }; } }, getUsageWorkspaceRoot: () => undefined,
    vscode: { ViewColumn: { Active: 1 }, window: { createWebviewPanel: () => { creates++; return page; } },
      commands: { executeCommand: () => { commands++; return new Promise<void>(resolve => { finish = resolve; }); } } },
  });
  const provider = { accountPage: undefined, interfaceLocale: interfaceLocale.getInterfaceLocale,
    accountService: { getSignedInEmail: async () => "user@example.com", onDidChangeAccount: () => ({ dispose() {} }) } };
  interfaceLocale.setInterfaceLocale("he");
  try {
    await open.call(provider);
    assert.match(page.webview.html, /<h1>החשבון שלך<\/h1>/);
    const action = receive({ command: "my-account" });
    interfaceLocale.setInterfaceLocale("en");
    assert.match(page.webview.html, /<h1>Your account<\/h1>/);
    assert.doesNotMatch(page.webview.html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ""), /[\u0590-\u05ff]/);
    assert.equal(page.title, "EditorLM · Account");
    assert.match(page.webview.html, /data-action="my-account" disabled/);
    await receive({ command: "my-account" });
    assert.equal(commands, 1, "Language change cannot start another account action");
    finish(); await action;
    messages.length = 0;
    await receive({ command: "account-page-ready" });
    assert.equal(messages[0].type, "action-finished", "Completion before document readiness is recovered");
    assert.equal(messages.at(-1).email, "user@example.com");
    interfaceLocale.setInterfaceLocale("he");
    assert.equal(page.title, "EditorLM · חשבון");
    assert.doesNotMatch(page.webview.html, /data-action="my-account" disabled/);
    await open.call(provider);
    assert.equal(creates, 1); assert.equal(usageAttachments, 1);
    const lastHtml = page.webview.html;
    dispose(); interfaceLocale.setInterfaceLocale("en");
    assert.equal(page.webview.html, lastHtml);
  } finally { dispose?.(); interfaceLocale.setInterfaceLocale("en"); }
});

test("switching display language reuses only the current session's local account values", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async openAccountMenu()"), end = source.indexOf("resolveWebviewView(", start);
  let receive!: (message: any) => Promise<void>, dispose!: () => void, changed!: () => void;
  let reads = 0, emails = 0, session = 1;
  const messages: any[] = [];
  const page = { title: "", webview: { html: "", onDidReceiveMessage: (cb: typeof receive) => { receive = cb; },
    postMessage: (message: any) => { messages.push(message); } }, onDidDispose: (cb: () => void) => { dispose = cb; } };
  const open = runInNewContext("({ " + source.slice(start, end) + " }).openAccountMenu", {
    accountBilling_js_1: { attachAccountBilling: () => ({ dispose() {} }) },
    homeMessages_js_1: homeMessages, accountMessages_js_1: accountMessages, panel_js_1: panel,
    interfaceLocale_js_1: interfaceLocale, accountPage_js_1: { accountPageHtml },
    usageService_js_1: { attachAccountUsage: () => ({ dispose() {} }) }, getUsageWorkspaceRoot: () => undefined,
    vscode: { ViewColumn: { Active: 1 }, window: { createWebviewPanel: () => page } },
  });
  const provider = { interfaceLocale: interfaceLocale.getInterfaceLocale, accountService: {
    get displaySessionRevision() { return session; },
    getDisplayState: async () => { reads++; return { state: "active", stale: false,
      snapshot: {accountStatus: "active", expiresAt: new Date(Date.now() + 60_000).toISOString(), planName: "Plan A", planStatus: "active",
      allowanceTokens: 100, usedTokens: 20, reservedTokens: 0} }; },
    getSignedInEmail: async () => { emails++; return "test-" + session + "@example.invalid"; },
    onDidChangeAccount: (callback: () => void) => { changed = callback; return { dispose() {} }; },
  }};
  try {
    await open.call(provider);
    for (const locale of interfaceLocale.locales) {
      interfaceLocale.setInterfaceLocale(locale);
      messages.length = 0;
      await receive({command:"account-page-ready"});
      assert.equal(page.title, homeMessages.homeText(locale, "accountTitle"));
      assert.equal(messages.at(-1).email, "test-1@example.invalid");
      assert.equal(messages.find(x=>x.type==="account-summary").summary.plan,
        "\u2068Plan A\u2069 · " + accountMessages.accountPlanStatus(locale, "active"));
      assert.equal(reads, 1);
      assert.equal(emails, 1);
    }
    session++;
    changed();
    await new Promise(resolve=>setImmediate(resolve));
    messages.length = 0;
    await receive({command:"account-page-ready"});
    assert.equal(messages.at(-1).email, "test-2@example.invalid");
    assert.equal(reads, 2);
    assert.equal(emails, 2);
  } finally { dispose?.(); interfaceLocale.setInterfaceLocale("en"); }
});

test("account button sends exactly one account-page command in English and Hebrew panels", () => {
  for (const locale of ["en", "he"]) {
    let click!: () => void;
    const messages: any[] = [];
    const button = { dataset: { command: "account-menu" }, addEventListener: (event: string, callback: () => void) => {
      assert.equal(event, "click"); click = callback;
    } };
    const html = getEditorLmPanelHtml({ initialized: true, accountState: "active", interfaceLocale: locale });
    assert.match(html, /data-command="account-menu"/);
    runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
      acquireVsCodeApi: () => ({ getState: () => undefined, postMessage: (value: unknown) => messages.push(value) }),
      document: { querySelectorAll: (selector: string) => selector === "button[data-command]" ? [button] : [] },
    });
    click();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].command, "account-menu");
    const signedOut = getEditorLmPanelHtml({ initialized: true, accountState: "signed-out", interfaceLocale: locale });
    assert.match(signedOut, /data-sign-in-command="start-sign-in"/);
    assert.doesNotMatch(signedOut, /data-command="account-menu"/);
  }
});

test("panel disclosures stay open across account refresh, language changes and document replacement", () => {
  let saved: any;
  function render(locale = "en") {
    const details = ["balance-details", "account-options"].map(id => ({ dataset: { disclosure: id }, open: false,
      toggle: () => {}, addEventListener(event: string, callback: () => void) { assert.equal(event, "toggle"); this.toggle = callback; } }));
    const html = getEditorLmPanelHtml({ initialized: true, interfaceLocale: locale, accountState: "active" });
    const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
    runInNewContext(script, {
      acquireVsCodeApi: () => ({ getState: () => saved, setState: (value: unknown) => { saved = JSON.parse(JSON.stringify(value)); } }),
      document: { querySelectorAll: (selector: string) => selector === "details[data-disclosure]" ? details : [] },
    });
    return details;
  }
  const initial = render();
  for (const item of initial) { item.open = true; item.toggle(); }
  const refreshed = render("he");
  assert.deepEqual(refreshed.map(item => item.open), [true, true]);
  refreshed[0].open = false;
  refreshed[0].toggle();
  assert.deepEqual(render().map(item => item.open), [false, true]);
  assert.deepEqual(Object.keys(saved), ["disclosures"]);
});

test("initialized panel exposes languages and add-ons without changing agent workflow direction", async () => {
  for (const locale of ["en", "he"]) {
    const html = getEditorLmPanelHtml({ initialized: true, accountState: "active", interfaceLocale: locale });
    assert.match(html, /data-command="open-setup"/);
    assert.match(html, locale === "he" ? /הגדרות/ : /Settings/);
    assert.match(html, /agent-direction/);
  }
  const extension = await readFile("src/extension.ts", "utf8");
  assert.match(extension, /if \(signature === this.lastRenderState\) return/);
  assert.match(extension, /message.command === "open-setup"[\s\S]*?await this.startSetup\(\)/);
  const setup = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  assert.match(setup, /\["completed", "cancelled"\].includes\(previous.state\)\) operationId = undefined/);
});

test("Account page offers the administrator dashboard only to administrator accounts", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async openAccountMenu()");
  const end = source.indexOf("resolveWebviewView(", start);
  for (const status of ["administrator", "active", "expired", "unavailable", "stale", "suspended", undefined]) {
    const commands: string[] = [], rendered: boolean[] = [], pages: any[] = [];
    const open = runInNewContext(`({ ${source.slice(start, end)} }).openAccountMenu`, {
        accountBilling_js_1: { attachAccountBilling: () => ({ dispose() {} }) },
      homeMessages_js_1: homeMessages, accountMessages_js_1: accountMessages, panel_js_1: panel,
      interfaceLocale_js_1: interfaceLocale,
      accountPage_js_1: { accountPageHtml: (_: string, __: boolean, administrator: boolean) => { rendered.push(administrator); return "account page"; } },
      usageService_js_1: { attachAccountUsage: () => ({ dispose() {} }) }, getUsageWorkspaceRoot: () => undefined,
      vscode: {
        ViewColumn: { Active: 1 },
        window: { createWebviewPanel: () => {
          const page: any = { webview: { html: "", onDidReceiveMessage: (cb: any) => { page.receive = cb; }, postMessage: () => {} },
            reveal: () => {}, onDidDispose: (cb: any) => { page.dispose = cb; } };
          pages.push(page); return page;
        } },
        commands: { executeCommand: async (id: string) => { commands.push(id); } },
      },
    });
    const provider = { accountPage: undefined, interfaceLocale: () => "en", refresh: () => {},
      accountService: { getSignedInEmail: async () => "admin@example.com", onDidChangeAccount: () => ({ dispose() {} }),
        getDisplayState: async () => status === undefined ? Promise.reject(Error("unavailable")) : ({
          state: status === "unavailable" ? "unavailable" : "active", stale: status === "stale",
          snapshot: { accountStatus: status === "suspended" ? "suspended" : "active",
            expiresAt: new Date(Date.now() + (status === "expired" ? -60_000 : 60_000)).toISOString(),
            planStatus: status === "active" ? "active" : "administrator" }
        }) } };
    await open.call(provider);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rendered.at(-1), status === "administrator");
    await pages[0].receive({ command: "admin-dashboard" });
    assert.deepEqual(commands, status === "administrator" ? ["editorlm.adminDashboard"] : []);
    pages[0].dispose();
  }
});

test("Account page discards stale administrator replies and applies role changes after a pending action", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async openAccountMenu()"), end = source.indexOf("resolveWebviewView(", start);
  const replies: Array<(value: unknown) => void> = [], rendered: boolean[] = [];
  let changed!: () => void, receive!: (message: unknown) => Promise<void>, dispose!: () => void, finish!: () => void;
  const page = { webview: { html: "", postMessage() {}, onDidReceiveMessage: (callback: typeof receive) => { receive = callback; } },
    onDidDispose: (callback: () => void) => { dispose = callback; }, reveal() {} };
  const open = runInNewContext(`({ ${source.slice(start, end)} }).openAccountMenu`, {
        accountBilling_js_1: { attachAccountBilling: () => ({ dispose() {} }) },
    homeMessages_js_1: homeMessages, accountMessages_js_1: accountMessages, panel_js_1: panel,
    interfaceLocale_js_1: interfaceLocale,
    accountPage_js_1: { accountPageHtml: (_locale: string, _busy: boolean, admin: boolean) => { rendered.push(admin); return "fixture"; } },
    usageService_js_1: { attachAccountUsage: () => ({ dispose() {} }) }, getUsageWorkspaceRoot: () => undefined,
    vscode: { ViewColumn: { Active: 1 }, window: { createWebviewPanel: () => page },
      commands: { executeCommand: () => new Promise<void>(resolve => { finish = resolve; }) } },
  });
  const provider = { accountPage: undefined, interfaceLocale: () => "en",
    accountService: { getSignedInEmail: async () => "fixture@example.invalid",
      getDisplayState: () => new Promise(resolve => replies.push(resolve)),
      onDidChangeAccount: (callback: () => void) => { changed = callback; return { dispose() {} }; } } };
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  await open.call(provider);
  try {
    const response = (planStatus: string) => ({ state: "active", stale: false, snapshot: {
      accountStatus: "active", expiresAt: new Date(Date.now() + 60_000).toISOString(), planStatus } });
    replies[0](response("administrator")); await flush();
    assert.equal(rendered.at(-1), true);
    const pending = receive({ command: "my-account" });
    changed(); replies[1](response("active")); await flush();
    finish(); await pending;
    assert.equal(rendered.at(-1), false, "Role change during an action must not be dropped");
    changed(); changed();
    replies[3](response("active")); await flush();
    replies[2](response("administrator")); await flush();
    assert.equal(rendered.at(-1), false, "Older account reply must not restore administrator UI");
  } finally { dispose(); }
});

test("panel retains all three native agent buttons before and after project initialization", async () => {
  for (const initialized of [false, true]) for (const locale of ["en", "he"]) {
    const html = getEditorLmPanelHtml({ initialized, interfaceLocale: locale });
    for (const command of ["guide-codex", "guide-claude", "guide-copilot"])
      assert.match(html, new RegExp('data-command="' + command + '"'));
  }
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf('if (message.command === "guide-codex"');
  const end = source.indexOf('if (message.command === "help")', start);
  assert.ok(start >= 0 && end > start);
  const opened: string[] = [];
  const receive = runInNewContext("(async message => {" + source.slice(start, end) + "})", {
    handleEditorGuideCommand: async (command: string) => { opened.push(command); },
  });
  for (const command of ["guide-codex", "guide-claude", "guide-copilot", "unknown"]) await receive({ command });
  assert.deepEqual(opened, ["guide-codex", "guide-claude", "guide-copilot"]);
});
