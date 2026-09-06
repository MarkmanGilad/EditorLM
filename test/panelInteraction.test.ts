import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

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
