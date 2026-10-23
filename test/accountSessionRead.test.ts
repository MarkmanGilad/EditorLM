import assert from "node:assert/strict";
import test from "node:test";
import { readAccountSession } from "../src/gateway/accountSessionRead.js";
import { publicError } from "../src/shared/publicError.js";

test("a disconnected secret store returns an explicit error without resuming late authorization", async () => {
  let resolve!: (value: string) => void;
  const secret = new Promise<string>(done => { resolve = done; });
  let authorized = false;
  const operation = async () => { await readAccountSession(() => secret, 10); authorized = true; };
  await assert.rejects(operation(), error => {
    assert.equal(publicError(error, "bridge_error").code, "editorlm_account_session_timeout");
    assert.match(publicError(error, "bridge_error", "he").message, /לשונית העורך/);
    return true;
  });
  resolve("late-fixture-session");
  await new Promise<void>(done => setImmediate(done));
  assert.equal(authorized, false);
});

test("session absence, success and storage errors preserve their distinct meanings", async () => {
  assert.equal(await readAccountSession(async () => undefined), undefined);
  assert.equal(await readAccountSession(async () => "fixture-session"), "fixture-session");
  const failure = new Error("fixture-store-failure");
  await assert.rejects(readAccountSession(async () => { throw failure; }), error => error === failure);
});

test("a timed out reader does not block a fresh independent read", async () => {
  await assert.rejects(readAccountSession(() => new Promise(() => {}), 10), /editorlm_account_session_timeout/);
  assert.equal(await readAccountSession(async () => "new-fixture-session"), "new-fixture-session");
});
