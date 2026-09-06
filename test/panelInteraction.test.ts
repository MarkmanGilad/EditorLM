import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

test("account button sends exactly one native-menu command in English and Hebrew panels", () => {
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
