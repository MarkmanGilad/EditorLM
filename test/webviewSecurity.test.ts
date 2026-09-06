import assert from "node:assert/strict";
import test from "node:test";

import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";

function assertStrictInlinePolicy(html: string): string {
  const policy = /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; form-action 'none'; style-src 'nonce-([^']+)'; script-src 'nonce-\1';">/.exec(html);
  assert.ok(policy, "webview must use one nonce for its strict style and script policy");
  const nonce = policy[1]!;
  assert.ok(html.includes(`<style nonce="${nonce}">`));
  assert.ok(html.includes(`<script nonce="${nonce}">`));
  assert.equal((html.match(/<style\b/g) ?? []).length, 1);
  const scripts = html.match(/<script\b[^>]*>/g) ?? [];
  assert.ok(scripts.length > 0);
  for (const script of scripts) assert.equal(script, `<script nonce="${nonce}">`, "every inline script must use the authorized nonce without external sources");
  assert.doesNotMatch(html, /\son(?:click|change)=/i);
  return nonce;
}

test("welcome and panel webviews authorize only their nonce-bound inline code", () => {
  const welcome = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "signed-out" });
  const panel = getEditorLmPanelHtml({ initialized: true });
  assertStrictInlinePolicy(welcome);
  assertStrictInlinePolicy(panel);
});

test("every webview render receives a fresh nonce", () => {
  const first = assertStrictInlinePolicy(getWelcomeHtml({ workspaceOpen: true, initialized: true, accountState: "active" }));
  const second = assertStrictInlinePolicy(getWelcomeHtml({ workspaceOpen: true, initialized: true, accountState: "active" }));
  assert.notEqual(first, second);
});
