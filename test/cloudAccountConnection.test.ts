import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { parseCloudAccountBinding, redeemCloudAccount } from "../src/gateway/cloudAccountConnection.js";

const userId = "11111111-1111-4111-8111-111111111111";
const binding = { userId, key: "a".repeat(43) };
const session = { userId, accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresIn: 3600, refreshKind: "account-oauth" };

test("cloud session goes only to the fixed HTTPS endpoint and validates workspace owner", async () => {
  assert.deepEqual(parseCloudAccountBinding(binding), binding);
  for (const invalid of [{ ...binding, key: "short" }, { ...binding, userId: "email@example.test" }, null]) {
    assert.throws(() => parseCloudAccountBinding(invalid));
  }
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, "https://app.editorlm.com/api/cloud/account/redeem");
    assert.equal(init?.redirect, "error"); assert.equal(init?.credentials, "omit");
    assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${binding.key}`);
    return Response.json(session);
  };
  assert.deepEqual(await redeemCloudAccount(binding, send), session);
  await assert.rejects(redeemCloudAccount(binding, async () => Response.json({ ...session, userId: "other" })), /mismatch/);
  assert.equal(await redeemCloudAccount(binding, async () => new Response(null, { status: 202 })), undefined);
});

async function fixture(reply: () => Promise<unknown>, current?: string) {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const realRequire = createRequire(filename), exports: Record<string, any> = {};
  const secrets = new Map<string, string>();
  if (current) secrets.set("editorlm.accountSession", current);
  let redeemed = 0, change: ((e: { key: string }) => void) | undefined;
  runInNewContext(await readFile(filename, "utf8"), { exports, Error, Date, URL, setTimeout,
    require: (name: string) => name === "vscode" ? { env: { uiKind: 2 } }
      : name === "./cloudAccountConnection.js" ? {
        readCloudAccountBinding: async () => binding,
        redeemCloudAccount: async () => { redeemed++; return reply(); },
      } : name === "node:fs/promises" ? { mkdir: async () => {} }
      : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "unused-fixture" }
      : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => ({ release: async () => {} }) }
      : realRequire(name),
  }, { filename });
  const service = new exports.EditorLmAccountService({
    get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); change?.({ key }); },
    delete: async (key: string) => { secrets.delete(key); change?.({ key }); },
    onDidChange: (fn: typeof change) => { change = fn; return { dispose() {} }; },
  });
  return { service, secrets, get redeemed() { return redeemed; } };
}

test("automatic connection stores one independently rotating session without browser prompts", async () => {
  const f = await fixture(async () => session);
  await Promise.all([f.service.connectCloudAccount(), f.service.connectCloudAccount()]);
  assert.equal(f.redeemed, 1);
  assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).userId, userId);
  f.service.dispose();
});

test("existing sessions and explicit sign-out are preserved", async () => {
  const saved = JSON.stringify({ ...session, expiresAt: Date.now() + 3600000 });
  const f = await fixture(async () => session, saved);
  await f.service.connectCloudAccount();
  assert.equal(f.redeemed, 0); assert.equal(f.secrets.get("editorlm.accountSession"), saved);
  await f.service.signOut();
  assert.equal(f.secrets.has("editorlm.accountSession"), false);
  assert.equal(f.secrets.get("editorlm.cloudAutoSignInDisabled"), "true");
  f.service.dispose();
});

test("late automatic response cannot sign back in after sign-out or disposal", async () => {
  for (const action of ["signOut", "dispose"]) {
    let finish!: (value: unknown) => void, started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const f = await fixture(() => new Promise(resolve => { finish = resolve; started(); }));
    const pending = f.service.connectCloudAccount(); await ready;
    await f.service[action](); finish(session); await pending;
    assert.equal(f.secrets.has("editorlm.accountSession"), false);
  }
});


test("a session from another account cannot be used inside an owner-bound workspace", async () => {
  const f = await fixture(async () => undefined, JSON.stringify({ ...session, userId: "22222222-2222-4222-8222-222222222222", expiresAt: Date.now() + 3600000 }));
  assert.equal(await f.service.readSession(), undefined);
  await f.service.connectCloudAccount();
  assert.equal(f.redeemed, 1);
  assert.equal(await f.service.readSession(), undefined);
  f.service.dispose();
});
