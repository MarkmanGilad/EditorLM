import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { SignInFormController, getSignInFormHtml, getSignInFormScript } from "../src/ui/signInForm.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

test("one pending website launch; reset ignores a late completion", async () => {
  let finish!: () => void, calls = 0, changes = 0;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const form = new SignInFormController(async () => { calls++; await wait; }, () => { changes++; });
  const operation = form.submit();
  await form.submit();
  assert.equal(calls, 1);
  assert.equal(form.state.busy, true);
  assert.equal(form.state.opened, undefined);
  form.reset(); finish(); await operation;
  assert.deepEqual(form.state, {});
  assert.equal(changes, 2);
});

test("launch success and safe bilingual failure feedback", async () => {
  const form = new SignInFormController(async () => {}, () => {});
  await form.submit();
  assert.equal(form.state.opened, true);
  for (const locale of ["en", "he"]) {
    const failed = new SignInFormController(async () => { throw Error("private-token-failure"); }, () => {}, () => locale);
    await failed.submit();
    assert.equal(failed.state.opened, undefined);
    assert.doesNotMatch(failed.state.error!, /private-token/);
    const wait = new SignInFormController(async () => { throw Error("Wait one minute"); }, () => {}, () => locale);
    await wait.submit();
    assert.match(wait.state.error!, /one minute|דקה/);
  }
});

test("both app surfaces have one website sign-in button and no email or registration form", () => {
  for (const interfaceLocale of ["en", "he"]) {
    const state = { initialized: false, accountState: "signed-out" as const, interfaceLocale };
    for (const html of [getWelcomeHtml({ ...state, workspaceOpen: false }), getEditorLmPanelHtml(state)]) {
      assert.match(html, /data-sign-in-command=/);
      assert.match(html, /type="submit"[^>]*>(?:Sign in|כניסה)</);
      assert.doesNotMatch(html, /type="email"|name="email"|mail.google|Send sign-in link|sent a sign-in link/i);
      assert.match(html, /role="status" aria-live="polite"/);
    }
  }
  const escaped = getSignInFormHtml("start-sign-in", { error: "<script>private</script>", busy: true }, "he");
  assert.match(escaped, /&lt;script&gt;/);
  assert.doesNotMatch(escaped, /<script>/);
  assert.match(escaped, /disabled/);
});

test("webview submits a command without account details or navigation and blocks double clicks", () => {
  const handlers: Record<string, (event: { preventDefault(): void }) => void> = {};
  const messages: unknown[] = [];
  const button = { disabled: false, textContent: "Sign in" };
  const feedback = { textContent: "", classList: { remove: () => {} } };
  const form = { dataset: { signInCommand: "editorlm-sign-in" }, setAttribute: () => {},
    querySelector: (selector: string) => selector.startsWith("button") ? button : feedback,
    addEventListener: (name: string, fn: (event: { preventDefault(): void }) => void) => { handlers[name] = fn; } };
  runInNewContext(getSignInFormScript(), { document: { querySelectorAll: () => [form] }, vscode: { postMessage: (v: unknown) => messages.push(v) } });
  handlers.submit!({ preventDefault() {} }); handlers.submit!({ preventDefault() {} });
  assert.equal(messages.length, 1);
  assert.equal(JSON.stringify(messages[0]), '{"command":"editorlm-sign-in"}');
  assert.equal(button.disabled, true);
  assert.match(feedback.textContent, /Opening the website/);
});
