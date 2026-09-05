import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

test("chronological registration proceeds from signed-out through email, callback, activation and sign-out", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const code = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  const exports: Record<string, any> = {};
  const secrets = new Map<string, string>();
  let redirect = "", accountStatus = "pending", offline = false;
  const calls: string[] = [];
  runInNewContext(code, { exports, require: (name: string) => name === "vscode"
    ? { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public-key" }) } }
    : realRequire(name), Error, Date, fetch: async (url: string, init: RequestInit) => {
      calls.push(url);
      assert.equal(init.redirect, "error");
      if (url.endsWith("/auth/v1/otp")) {
        const body = JSON.parse(init.body as string);
        assert.equal(body.email, "fixture@example.invalid");
        assert.equal(body.create_user, true);
        redirect = body.options.email_redirect_to;
        return Response.json({});
      }
      assert.ok(url.endsWith("/rpc/get_current_editorlm_account"));
      if (offline) throw Error("fixture offline");
      return Response.json([{ status: accountStatus, allowance_tokens: 1000 }]);
    } }, { filename });
  const account = new exports.EditorLmAccountService({ get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); }, delete: async (key: string) => { secrets.delete(key); } });
  assert.equal(await account.state(), "signed-out");
  assert.equal(calls.length, 0);
  await account.startPasswordlessSignIn("fixture@example.invalid");
  assert.equal(await account.state(), "signed-out", "Sending an email must not sign in the user");
  const link = new URL(redirect);
  const callback = { scheme: link.protocol.slice(0, -1), authority: link.host, path: link.pathname, query: link.search.slice(1),
    fragment: "access_token=fixture-access&refresh_token=fixture-refresh&expires_in=3600" };
  assert.equal(await account.completePasswordlessSignIn(callback), "pending");
  await assert.rejects(account.completePasswordlessSignIn(callback), /state_invalid/);
  accountStatus = "active";
  assert.equal(await account.state(), "active");
  assert.equal((await account.getAllowanceSnapshot()).allowanceTokens, 1000);
  offline = true;
  assert.equal(await account.state(), "unavailable");
  offline = false;
  assert.equal(await account.state(), "active", "Temporary outage must preserve the account session");
  await account.signOut();
  assert.equal(await account.state(), "signed-out");
  assert.equal(secrets.size, 0);
});

// Execute the compiled account service; only VS Code, lock/time and HTTP are
// simulated. No real account, credentials or machine registration is touched.
test("refresh contention preserves a full request budget, observes rotation and bounds waiting", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const code = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  for (const scenario of ["late-winner", "rotated", "busy", "request-failure"] as const) {
    let now = 100_000, attempts = 0, requests = 0, releases = 0;
    let session: string | undefined = JSON.stringify({ accessToken: "expired", refreshToken: "original", expiresAt: 1 });
    const exports: Record<string, any> = {};
    const requireMock = (name: string): unknown => {
      if (name === "vscode") return { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public-key" }) } };
      if (name === "node:fs/promises") return { mkdir: async () => {} };
      if (name === "../core/usageConsent.js") return { editorLmApplicationDataRoot: () => "unused-fixture-root" };
      if (name === "../shared/ownedFileLock.js") return { acquireOwnedFileLock: async () => {
        attempts++;
        if (scenario === "rotated") session = JSON.stringify({ accessToken: "sibling-access", refreshToken: "sibling-refresh", expiresAt: now + 3600_000 });
        if (scenario === "busy" || attempts <= 140) throw Error("editorlm_registration_busy");
        return { release: async () => { releases++; } };
      } };
      if (name === "./accountRefreshTransport.js") return { accountRefreshResponse: async (_url: string, _headers: unknown, _body: string, timeout: number) => {
        requests++;
        assert.equal(timeout, 12_000, "Waiting fourteen seconds must not shorten the HTTP budget");
        if (scenario === "request-failure") throw Error("editorlm_account_refresh_timeout");
        return { response: { ok: true }, values: { access_token: "fresh-access", refresh_token: "fresh-refresh", expires_in: 3600 } };
      } };
      return realRequire(name);
    };
    runInNewContext(code, { exports, require: requireMock, Error, Date: class extends Date { static now() { return now; } },
      setTimeout: (callback: () => void, milliseconds: number) => { now += milliseconds; callback(); } }, { filename });
    const account = new exports.EditorLmAccountService({ get: async () => session, store: async (_key: string, value: string) => { session = value; }, delete: async () => { session = undefined; } });
    if (scenario === "busy" || scenario === "request-failure") {
      await assert.rejects(account.getActiveAccessToken(), new RegExp(scenario === "busy" ? "editorlm_account_refresh_busy" : "editorlm_account_refresh_timeout"));
      assert.equal(JSON.parse(session!).refreshToken, "original");
    } else {
      assert.equal(await account.getActiveAccessToken(), scenario === "rotated" ? "sibling-access" : "fresh-access");
    }
    assert.equal(requests, scenario === "busy" || scenario === "rotated" ? 0 : 1);
    assert.equal(releases, requests, "Owned lock is released on request success or failure");
    assert.equal(now - 100_000, scenario === "rotated" ? 100 : scenario === "busy" ? 15_000 : 14_000);
  }
});
