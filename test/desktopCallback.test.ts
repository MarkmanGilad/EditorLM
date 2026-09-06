import assert from "node:assert/strict";
import test from "node:test";
import { requireDesktopCallback } from "../src/gateway/desktopCallback.js";
import { SignInState } from "../src/gateway/signInState.js";

test("window routing accepts only the exact EditorLM desktop callback", () => {
  const base = "vscode://editorlm.editorlm/auth-callback";
  for (const id of ["1", "7", "2147483647"]) assert.equal(requireDesktopCallback(`${base}?windowId=${id}`), `${base}?windowId=${id}`);
  for (const uri of [base, `${base}?windowId=0`, `${base}?windowId=-1`, `${base}?windowId=07`, `${base}?windowId=2147483648`,
    `${base}?windowId=7&windowId=8`, `${base}?windowId=7#fragment`, `${base}?windowId=7&redirect=bad`,
    "https://attacker.invalid/?windowId=7", "vscode://other.extension/auth-callback?windowId=7"]) {
    assert.throws(() => requireDesktopCallback(uri), /routing_unavailable/);
  }
});

test("routed callbacks retain PKCE, reject mismatched windows and allow VS Code to consume its routing field", async () => {
  for (const retained of [true, false]) {
    const values = new Map<string, string>();
    const state = new SignInState({ get: async key => values.get(key), store: async (key, value) => { values.set(key, value); }, delete: async key => { values.delete(key); } });
    const pending = await state.start("vscode://editorlm.editorlm/auth-callback?windowId=7");
    const callback = { scheme: "vscode", authority: "editorlm.editorlm", path: "/auth-callback", fragment: "",
      query: `state=${pending.state}&code=${"a".repeat(43)}` };
    let exchanges = 0;
    const exchange = async () => { exchanges++; return true; };
    for (const suffix of ["&windowId=8", "&windowId=7&windowId=7", "&windowId=07", "&redirect=bad"]) {
      await assert.rejects(state.consume({ ...callback, query: callback.query + suffix }, exchange));
    }
    assert.equal(exchanges, 0);
    assert.equal(await state.consume({ ...callback, query: callback.query + (retained ? "&windowId=7" : "") }, exchange), true);
    assert.equal(exchanges, 1);
    await assert.rejects(state.consume(callback, exchange));
  }
});
