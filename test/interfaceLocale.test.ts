import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getInterfaceLocale, setInterfaceLocale, onInterfaceLocaleChanged } from "../src/ui/interfaceLocale.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";
import { capabilitySetupHtml } from "../src/ui/capabilitySetup.js";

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
      for (const html of [panel, welcome, setup]) assert.match(html, new RegExp(`lang="${locale}"`));
      assert.match(panel, locale === "he" ? /בחירת שפות וסוכנים/ : /Choose Languages and Agents/);
      assert.match(panel, locale === "he" ? /החשבון שלי/ : /My Account/);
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

test("legacy global language is never used and pending language is restored only after opening a folder", async () => {
  const integration = await readFile("src/integrations/capabilityIntegration.ts", "utf8");
  const extension = await readFile("src/extension.ts", "utf8");
  assert.doesNotMatch(integration + extension, /globalState\.get[^\n]+editorlm.interfaceLocale/);
  assert.match(integration, /firstRefresh && project && draft/);
  assert.match(extension, /onInterfaceLocaleChanged/);
  assert.match(extension, /workspaceState.update\(interfaceLocaleKey, getInterfaceLocale\(\)\)/);
});
