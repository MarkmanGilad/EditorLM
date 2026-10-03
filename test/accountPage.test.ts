import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { accountPageHtml } from "../src/ui/accountPage.js";

test("usage refresh uses the filled primary button style before hover in both languages", () => {
  for (const locale of ["en", "he"]) {
    const html = accountPageHtml(locale);
    const refresh = html.match(/<button\b[^>]*id="refresh-usage"[^>]*>/)?.[0];
    assert.ok(refresh);
    assert.doesNotMatch(refresh, /class="secondary"/);
    const normalButtonStyle = html.match(/(?:^|\})button\{([^}]+)\}/)?.[1];
    assert.ok(normalButtonStyle);
    assert.match(normalButtonStyle, /background:var\(--vscode-button-background\)/);
    assert.match(normalButtonStyle, /color:var\(--vscode-button-foreground\)/);
    assert.match(html, /button:hover\{background:var\(--vscode-button-hoverBackground\)\}/);
  }
});

test("account page is localized, dispatches only explicit choices and keeps Close available", () => {
  for (const locale of ["en", "he"]) {
    const html = accountPageHtml(locale);
    assert.ok(html.includes(`lang="${locale}" dir="${locale === "he" ? "rtl" : "ltr"}"`));
    for (const label of locale === "he" ? ["החשבון שלי", "רענן יתרה", "התנתק או החלף חשבון", "סגור"] : ["My Account", "Refresh balance", "Sign out or change account", "Close"]) assert.ok(html.includes(label));
    assert.doesNotMatch(html, /https?:\/\//);
    assert.match(html, /default-src 'none'/);
    const buttons = ["my-account", "refresh-account", "sign-out"].map(action => ({ dataset: { action }, disabled: false, onclick: () => {} }));
    const close = { onclick: () => {} }, status = { textContent: "" }, email = { textContent: "" };
    const messages: any[] = [];
    const receivers: ((event: any) => void)[] = [];
    const receive = (event: any) => receivers.forEach(callback => callback(event));
    runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
      acquireVsCodeApi: () => ({ postMessage: (message: any) => { messages.push(message); } }),
      document: { querySelectorAll: () => buttons, getElementById: (id: string) => id === "close" ? close : id === "account-email" ? email : status },
      window: { addEventListener: (_: string, cb: any) => { receivers.push(cb); } },
    });
    assert.equal(messages.length, 1);
    assert.equal(messages[0].command, "account-page-ready", "Opening requests only the local email label");
    receive({ data: { type: "account-email", email: "first@example.com" } });
    assert.equal(email.textContent, "first@example.com");
    receive({ data: { type: "account-email", email: "<img>@example.com" } });
    assert.equal(email.textContent, "<img>@example.com", "Email is assigned as text, never HTML");
    receive({ data: { type: "account-email" } });
    assert.equal(email.textContent, locale === "he" ? "כתובת המייל אינה זמינה" : "Account email unavailable");
    for (const button of buttons) {
      const before: number = messages.length;
      button.onclick();
      button.onclick();
      assert.equal(messages.length, before + 1);
      assert.equal(messages.at(-1).command, button.dataset.action);
      assert.ok(buttons.every(item => item.disabled));
      assert.ok(status.textContent.length > 0);
      close.onclick();
      assert.equal(messages.at(-1).command, "close", "Close remains usable during a pending action");
      receive({ data: { type: "action-finished" } });
      assert.ok(buttons.every(item => !item.disabled));
    }
    receive({ data: { type: "action-finished", error: "Try again" } });
    assert.equal(status.textContent, "Try again");
  }
});

test("changing language during an account action keeps the new document busy until completion", () => {
  for (const locale of ["en", "he"]) {
    const html = accountPageHtml(locale, true), messages: any[] = [], listeners: any[] = [];
    const button = { dataset: { action: "my-account" }, disabled: true, onclick() {} };
    const close = { onclick() {} }, status = { textContent: "" }, email = { textContent: "" };
    runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
      acquireVsCodeApi: () => ({ postMessage: (message: any) => messages.push(message) }),
      document: { querySelectorAll: () => [button], getElementById: (id: string) => id === "close" ? close : id === "account-email" ? email : status },
      window: { addEventListener: (_: string, cb: any) => listeners.push(cb) },
    });
    button.onclick();
    assert.deepEqual(messages.map(m => m.command), ["account-page-ready"]);
    close.onclick(); assert.equal(messages.at(-1).command, "close");
    for (const listener of listeners) listener({ data: { type: "action-finished" } });
    button.onclick(); assert.equal(messages.at(-1).command, "my-account");
  }
});

test("administrator dashboard action appears only for administrator accounts", () => {
  for (const locale of ["en", "he"]) {
    assert.doesNotMatch(accountPageHtml(locale), /data-action="admin-dashboard"/);
    const html = accountPageHtml(locale, false, true);
    assert.match(html, /data-action="admin-dashboard"/);
    assert.ok(html.includes(locale === "he" ? "לוח בקרה למנהל" : "Administrator dashboard"));
    assert.match(accountPageHtml(locale, true, true), /data-action="admin-dashboard" disabled/);
  }
});
