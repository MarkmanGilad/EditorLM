import assert from "node:assert/strict";
import test from "node:test";
import { createSignOutAction } from "../src/ui/signOut.js";

test("account switching waits for local sign-out, rejects duplicate clicks and opens a fresh form", async () => {
  const events: string[] = [];
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const run = createSignOutAction({
    signOut: async () => { events.push("sign-out"); await gate; },
    resetViews: async () => { events.push("reset-form"); },
    openSignIn: async () => { events.push("open-sign-in"); },
    progress: async action => { events.push("progress"); await action(); },
    inform: message => { assert.match(message, /Signed out/); events.push("success"); },
    warn: message => assert.fail(message),
  });
  const first = run();
  assert.equal(run(), first);
  assert.deepEqual(events, ["progress", "sign-out"]);
  finish();
  await first;
  assert.deepEqual(events, ["progress", "sign-out", "reset-form", "open-sign-in", "success"]);
});

test("sign-out failures give safe actionable feedback and allow retry without claiming success", async () => {
  for (const failure of ["editorlm_account_refresh_busy", "private-secret-storage-detail"]) {
    let attempts = 0;
    const messages: string[] = [];
    const run = createSignOutAction({
      signOut: async () => { if (++attempts === 1) throw Error(failure); },
      resetViews: async () => { assert.equal(attempts, 2); },
      openSignIn: async () => { assert.equal(attempts, 2); },
      progress: action => action(),
      inform: message => { messages.push(message); },
      warn: message => { messages.push(message); },
    });
    await run();
    assert.equal(messages.length, 1);
    assert.match(messages[0], /could not finish signing out/);
    assert.doesNotMatch(messages[0], /private-secret-storage-detail/);
    if (failure.endsWith("busy")) assert.match(messages[0], /another account operation is busy/);
    await run();
    assert.match(messages[1], /^Signed out/);
  }
});

test("a view failure after sign-out does not falsely report an authenticated session", async () => {
  const messages: string[] = [];
  const run = createSignOutAction({
    signOut: async () => {}, resetViews: async () => {},
    openSignIn: async () => { throw Error("private-ui-error"); },
    progress: action => action(), inform: message => assert.fail(message),
    warn: message => { messages.push(message); },
  });
  await run();
  assert.match(messages[0], /^Signed out of EditorLM, but/);
  assert.match(messages[0], /Command Palette/);
  assert.doesNotMatch(messages[0], /private-ui-error/);
});
