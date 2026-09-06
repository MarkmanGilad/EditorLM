import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { accountPageHtml } from "../src/ui/accountPage.js";

test("account page is localized, dispatches only explicit choices and keeps Close available", () => {
  for (const locale of ["en", "he"]) {
    const html = accountPageHtml(locale);
    assert.ok(html.includes(`lang="${locale}" dir="${locale === "he" ? "rtl" : "ltr"}"`));
    for (const label of locale === "he" ? ["החשבון שלי", "רענן יתרה", "התנתק או החלף חשבון", "סגור"] : ["My Account", "Refresh balance", "Sign out or change account", "Close"]) assert.ok(html.includes(label));
    assert.doesNotMatch(html, /https?:\/\//);
    assert.match(html, /default-src 'none'/);
    const buttons = ["my-account", "refresh-account", "sign-out"].map(action => ({ dataset: { action }, disabled: false, onclick: () => {} }));
    const close = { onclick: () => {} }, status = { textContent: "" };
    const messages: any[] = [];
    let receive!: (event: any) => void;
    runInNewContext(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1], {
      acquireVsCodeApi: () => ({ postMessage: (message: any) => { messages.push(message); } }),
      document: { querySelectorAll: () => buttons, getElementById: (id: string) => id === "close" ? close : status },
      window: { addEventListener: (_: string, cb: any) => { receive = cb; } },
    });
    assert.equal(messages.length, 0, "Opening the page does not trigger an account action");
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
