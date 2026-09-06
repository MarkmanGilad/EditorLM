import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { SignInFormController } from "../src/ui/signInForm.js";

test("background welcome refresh preserves input focus and draft, but feedback and reset render", async () => {
  const source = await readFile("out/src/extension.js", "utf8");
  const start = source.indexOf("async function refreshWelcomePanel(");
  const end = source.indexOf("class EditorLmPanelProvider", start);
  assert.ok(start >= 0 && end > start);
  let renders = 0, focused = false, html = "";
  const panel = { webview: { set html(value: string) { renders++; focused = false; html = value; } } };
  const form = new SignInFormController(async () => {}, () => {});
  const provider = { locale: "en", get signInFormState() { return form.state; }, get signInFormRevision() { return form.renderRevision; } };
  const account = { state: async () => "signed-out" };
  const context = { activeWelcomePanel: panel, welcomeRenderRevision: 0, welcomeRenderStates: new WeakMap(),
    getWorkspaceRoot: () => undefined, getInitializationSnapshot: async () => ({ initialized: false }),
    usageConsent_js_1: { hasUsageConsent: async () => true }, welcome_js_1: { getWelcomeHtml: JSON.stringify } };
  const refresh = runInNewContext(`${source.slice(start, end)}; refreshWelcomePanel`, context);
  await refresh(account, provider);
  focused = true;
  // Exercise focus before the first character and between every keystroke.
  for (const draft of ["", "t", "te", "test@example.com"]) {
    form.edit(draft);
    for (let i = 0; i < 3; i++) await refresh(account, provider);
    assert.equal(focused, true);
    assert.equal(renders, 1, "An unchanged background event replaced the input DOM");
    assert.equal(form.state.email, draft);
  }
  await form.submit("invalid");
  await refresh(account, provider);
  assert.equal(renders, 2);
  assert.match(html, /Enter a valid email/);
  focused = true;
  form.edit("valid@example.com");
  await refresh(account, provider);
  assert.equal(focused, true, "Locally clearing feedback must not replace the edited field");
  await form.submit("valid@example.com");
  await refresh(account, provider);
  assert.match(html, /valid@example.com/);
  form.reset();
  await refresh(account, provider);
  assert.doesNotMatch(html, /valid@example.com/);
  const last = renders;
  context.activeWelcomePanel = { webview: { set html(value: string) { renders++; html = value; } } };
  await refresh(account, provider);
  assert.equal(renders, last + 1, "Reopened panels need their own first render");
});
