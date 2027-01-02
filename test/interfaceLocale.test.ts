import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getInterfaceLocale, setInterfaceLocale, onInterfaceLocaleChanged } from "../src/ui/interfaceLocale.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";
import { accountPageHtml } from "../src/ui/accountPage.js";
import { gettingStartedHtml } from "../src/ui/gettingStarted.js";

test("new setup defaults to English and one explicit interface choice updates every surface", () => {
  setInterfaceLocale(undefined);
  assert.equal(getInterfaceLocale(), "en");
  let changes = 0;
  const subscription = onInterfaceLocaleChanged(() => { changes++; });
  try {
    for (const locale of ["en", "he", "en"] as const) {
      setInterfaceLocale(locale);
      const state = { initialized: false, workspaceOpen: false, accountState: "active" as const, primaryAction: "open-setup" as const, interfaceLocale: getInterfaceLocale() };
      const panel = getEditorLmPanelHtml(state);
      const welcome = getWelcomeHtml(state);
      const setup = capabilitySetupHtml([], "", getInterfaceLocale());
      const account = accountPageHtml(getInterfaceLocale());
      const help = gettingStartedHtml(getInterfaceLocale());
      for (const html of [panel, welcome, setup, account, help]) assert.match(html, new RegExp(`lang="${locale}"`));
      assert.match(account, locale === "he" ? /<h1>החשבון שלך<\/h1>/ : /<h1>Your account<\/h1>/);
      assert.match(panel, locale === "he" ? /הגדרות/ : /Settings/);
      assert.match(panel, /data-command="account-menu"/);
      assert.match(panel, locale === "he" ? /<\/svg>חשבון<\/button>/ : /<\/svg>Account<\/button>/);
      assert.match(panel, locale === "he" ? /title="אפשרויות החשבון"/ : /title="Account options"/);
      assert.match(welcome, locale === "he" ? /המשך הגדרה/ : /Continue setup/);
      assert.doesNotMatch(welcome, /data-command="sign-out"/);
      assert.doesNotMatch(setup, /id="sign-out"/);
      if (locale === "he") {
        assert.doesNotMatch(panel, /Project:|My Account|Account options|Choose Languages/);
        assert.doesNotMatch(welcome, /Let’s set up|Continue setup|Welcome to/);
      }
    }
    assert.equal(changes, 2);
  } finally { subscription.dispose(); setInterfaceLocale("en"); }
});

test("English copies cover all local pages and account states without Hebrew interface text", () => {
  const pages = [accountPageHtml("en"), accountPageHtml("en", true), gettingStartedHtml("en"),
    capabilitySetupHtml([], "", "en", { maintenance: true }), capabilitySetupHtml([], "", "en", { preProject: true })];
  for (const accountState of ["signed-out", "active", "missing", "unavailable", "unconfigured", "invited", "suspended", "closing", "deleted"] as const) {
    for (const initialized of [false, true]) {
      const state = { accountState, initialized, workspaceOpen: initialized, interfaceLocale: "en" };
      pages.push(getWelcomeHtml(state), getEditorLmPanelHtml(state));
    }
  }
  for (const html of pages) {
    const visible = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, "")
      .replace(/<option\b[^>]*>עברית<\/option>/g, ""); // Language names intentionally use native spelling.
    assert.doesNotMatch(visible, /[\u0590-\u05ff]/);
    assert.match(html, /lang="en" dir="ltr"/);
  }
});

test("legacy global language is never used and account-bound draft or personal language is restored", async () => {
  const integration = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  const extension = await readFile("src/extension.ts", "utf8");
  assert.doesNotMatch(integration + extension, /globalState\.get[^\n]+editorlm.interfaceLocale/);
  assert.match(integration, /accountDisplayChoice\(context.globalState, subject\)/);
  assert.match(integration, /draft\?\.locale \?\? personal\?\.locale/);
  assert.match(extension, /onInterfaceLocaleChanged/);
  assert.doesNotMatch(extension, /workspaceState.update\(interfaceLocaleKey, getInterfaceLocale\(\)\)/);
});
