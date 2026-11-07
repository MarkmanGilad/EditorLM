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

async function fixture(reply: () => Promise<unknown>, current?: string, options: { uiKind?: number; bound?: boolean; missingLockOnce?: boolean; consent?: boolean; newCloud?: boolean } = {}) {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const realRequire = createRequire(filename), exports: Record<string, any> = {};
  const secrets = new Map<string, string>();
  if (current) secrets.set("editorlm.accountSession", current);
  let locks = 0, refreshes = 0, approvals = 0;
  let redeemed = 0, change: ((e: { key: string }) => void) | undefined;
  runInNewContext(await readFile(filename, "utf8"), { exports, Error, Date, URL, setTimeout,
    require: (name: string) => name === "vscode" ? {
      env: { uiKind: options.uiKind ?? 2 },
      workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl"
        ? "https://kggaqypblwbpttlovtns.supabase.co" : "sb_publishable_fixture" }) },
    }
      : name === "./cloudAccountConnection.js" ? {
        readCloudAccountBinding: async () => options.bound === false ? undefined : {...binding, deploymentId: options.newCloud ? "test-owner-binding" : undefined},
        redeemCloudAccount: async () => { redeemed++; return reply(); },
      } : name === "node:fs/promises" ? { mkdir: async () => {} }
      : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "unused-fixture", hasUsageConsent: async () => Boolean(options.consent), acceptUsageConsent: async () => { approvals++; } }
      : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async (file: string) => {
        locks++;
        if (options.missingLockOnce && locks === 1)
          throw Object.assign(Error("guard removed by another window"), { code: "ENOENT", syscall: "stat", path: file + ".recovery" });
        return { release: async () => {} };
      } }
      : name === "./accountRefreshTransport.js" && options.missingLockOnce ? { accountRefreshResponse: async () => {
        refreshes++;
        return { response: { status: 200, ok: true }, values: { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 } };
      } }
      : realRequire(name),
  }, { filename });
  const service = new exports.EditorLmAccountService({
    get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); change?.({ key }); },
    delete: async (key: string) => { secrets.delete(key); change?.({ key }); },
    onDidChange: (fn: typeof change) => { change = fn; return { dispose() {} }; },
  });
  return { service, secrets, get redeemed() { return redeemed; }, get locks() { return locks; }, get refreshes() { return refreshes; }, get approvals() { return approvals; } };
}

test("cloud usage approval is adopted only from an explicit complete receipt and preserves existing host consent", async () => {
  const receipt = {schemaVersion: 3, localToolsAccepted: true, editorLmTokenCostsAccepted: true};
  for (const usageConsent of [undefined, {}, {...receipt, schemaVersion: 2}, {...receipt, localToolsAccepted: false}, {...receipt, editorLmTokenCostsAccepted: false}, receipt]) {
    const f = await fixture(async () => ({...session, usageConsent}));
    await f.service.connectCloudAccount();
    assert.equal(f.approvals, usageConsent === receipt ? 1 : 0);
    f.service.dispose();
  }
  const existing = await fixture(async () => ({...session, usageConsent: receipt}), undefined, {consent: true});
  await existing.service.connectCloudAccount();assert.equal(existing.approvals, 0);existing.service.dispose();
});

test("automatic connection stores one independently rotating session without browser prompts", async () => {
  const f = await fixture(async () => session);
  await Promise.all([f.service.connectCloudAccount(), f.service.connectCloudAccount()]);
  assert.equal(f.redeemed, 1);
  assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).userId, userId);
  f.service.dispose();
});

test("a prestarted editor retries pending handoff and adopts just its own approved starter", async () => {
  const usageConsent = {schemaVersion: 3, localToolsAccepted: true, editorLmTokenCostsAccepted: true};
  for (const owner of [userId, "other"]) {
    let calls = 0;
    const f = await fixture(async () => ++calls === 1 ? undefined : {...session, usageConsent,
      starterSetup: {version: 1, project: "project1", userId: owner, hosts: ["codex","claude-code"]}}, undefined, {newCloud:true});
    await Promise.all([f.service.connectCloudAccount(), f.service.connectCloudAccount()]);
    assert.equal(f.redeemed, 2);
    assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).starterSetup, owner === userId ? true : undefined);
    f.service.dispose();
  }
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


test("owner-bound code-server connects even when VS Code reports Desktop", async () => {
  const f = await fixture(async () => session, undefined, { uiKind: 1 });
  await f.service.connectCloudAccount();
  assert.equal(f.redeemed, 1);
  assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).userId, userId);
  f.service.dispose();
});

test("Desktop-reported cloud workspaces still reject another owner's session", async () => {
  const raw = JSON.stringify({ ...session, userId: "22222222-2222-4222-8222-222222222222", expiresAt: Date.now() + 3600000 });
  const f = await fixture(async () => undefined, raw, { uiKind: 1 });
  assert.equal(await f.service.readSession(), undefined);
  f.service.dispose();
});

test("sign-out disables reconnection in Desktop-reported cloud workspaces", async () => {
  const f = await fixture(async () => session, undefined, { uiKind: 1 });
  await f.service.connectCloudAccount();
  await f.service.signOut();
  assert.equal(f.secrets.get("editorlm.cloudAutoSignInDisabled"), "true");
  f.service.cloudConnection = undefined;
  await f.service.connectCloudAccount();
  assert.equal(f.redeemed, 1);
  assert.equal(await f.service.readSession(), undefined);
  f.service.dispose();
});

test("ordinary installations without an operator-owned binding never redeem a cloud session", async () => {
  for (const uiKind of [1, 2]) {
    const raw = JSON.stringify({ ...session, expiresAt: Date.now() + 3600000 });
    const f = await fixture(async () => session, raw, { uiKind, bound: false });
    await f.service.connectCloudAccount();
    assert.equal(f.redeemed, 0);
    assert.equal(f.secrets.get("editorlm.accountSession"), raw);
    assert.ok(await f.service.readSession());
    f.service.dispose();
  }
});


test("explicit sign-in resumes the managed cloud connection when code-server reports Desktop", async () => {
  const f = await fixture(async () => session, undefined, { uiKind: 1 });
  await f.service.signOut();
  assert.equal(f.secrets.get("editorlm.cloudAutoSignInDisabled"), "true");
  await f.service.startWebsiteSignIn();
  assert.equal(f.redeemed, 1);
  assert.equal(f.secrets.has("editorlm.cloudAutoSignInDisabled"), false);
  assert.equal((await f.service.readSession()).userId, userId);
  f.service.dispose();
});


test("cloud refresh retries a disappearing recovery lock before rotating the session exactly once", async () => {
  const raw = JSON.stringify({ ...session, expiresAt: 1 });
  const f = await fixture(async () => session, raw, { uiKind: 1, missingLockOnce: true });
  assert.equal(await f.service.getActiveAccessToken(), "new-access");
  assert.equal(f.locks, 2);
  assert.equal(f.refreshes, 1);
  assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).refreshToken, "new-refresh");
  f.service.dispose();
});
