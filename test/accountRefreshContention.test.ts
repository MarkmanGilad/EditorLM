import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

function billing(account: object) {
  return { account, plan_active: true, next_change_at: null,
    plan: { assignment: null, service_allowed: true, legacy_fallback: true, as_of: new Date().toISOString() } };
}

test("refresh erases only a definitively rejected session and never accepts malformed replacements", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js"), code = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  const valid = { access_token: "fresh-access", refresh_token: "fresh-refresh", expires_in: 3600 };
  const scenarios = [
    ...["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_banned"]
      .map(error_code => ({ status: 400, values: { error_code }, cleared: true })),
    ...[400, 401, 403, 429, 500].map(status => ({ status, values: { message: "private-server-detail" }, cleared: false })),
    { status: 401, values: { error_code: "bad_jwt" }, cleared: false },
    ...[null, [], {}, { ...valid, expires_in: "3600" }, { ...valid, expires_in: 0.5 },
      { ...valid, access_token: "a b" }, { ...valid, refresh_token: "a".repeat(16385) }]
      .map(values => ({ status: 200, values, cleared: false })),
  ];
  for (const scenario of scenarios) {
    let saved: string | undefined = JSON.stringify({ accessToken: "old-access", refreshToken: "old-refresh", expiresAt: 1 });
    let released = false;
    const exports: Record<string, any> = {};
    runInNewContext(code, { exports, Error, Date, setTimeout, require: (name: string) => name === "vscode"
      ? { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } }
      : name === "node:fs/promises" ? { mkdir: async () => {} }
      : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "fixture" }
      : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => ({ release: async () => { released = true; } }) }
      : name === "./accountRefreshTransport.js" ? { accountRefreshResponse: async () => ({
        response: { status: scenario.status, ok: scenario.status === 200 }, values: scenario.values }) }
      : realRequire(name) }, { filename });
    const account = new exports.EditorLmAccountService({ get: async () => saved,
      store: async (_key: string, value: string) => { saved = value; }, delete: async () => { saved = undefined; } });
    await assert.rejects(account.getActiveAccessToken(), (error: Error) => {
      assert.doesNotMatch(error.message, /private-server-detail|TypeError/);
      return true;
    });
    assert.equal(saved === undefined, scenario.cleared, JSON.stringify(scenario));
    if (saved) assert.equal(JSON.parse(saved).refreshToken, "old-refresh");
    assert.equal(released, true);
  }
});

test("OAuth desktop refresh uses the account relay and preserves session ownership across rotation", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js"), code = await readFile(filename, "utf8");
  const realRequire = createRequire(filename), userId = "77000000-0000-4000-8000-000000000001";
  for (const status of [200, 401, 503]) {
    let saved: string | undefined = JSON.stringify({ accessToken: "old-access", refreshToken: "old-refresh", expiresAt: 1,
      refreshKind: "account-oauth", userId });
    const exports: Record<string, any> = {};
    runInNewContext(code, { exports, Error, Date, URL, setTimeout, require: (name: string) => name === "vscode"
      ? { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } }
      : name === "node:fs/promises" ? { mkdir: async () => {} }
      : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "fixture" }
      : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => ({ release: async () => {} }) }
      : name === "./accountRefreshTransport.js" ? { accountRefreshResponse: async (url: string, headers: object, body: string) => {
        assert.equal(url, "https://app.editorlm.com/api/desktop/refresh");
        assert.equal(JSON.stringify(headers), '{"Content-Type":"application/json"}');
        assert.deepEqual(JSON.parse(body), { refresh_token: "old-refresh", user_id: userId });
        return { response: { status, ok: status === 200 }, values: status === 200
          ? { access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }
          : { error_code: status === 401 ? "session_expired" : "account_service_unavailable" } };
      } } : realRequire(name) }, { filename });
    const account = new exports.EditorLmAccountService({ get: async () => saved,
      store: async (_key: string, value: string) => { saved = value; }, delete: async () => { saved = undefined; } });
    if (status === 200) {
      assert.equal(await account.getActiveAccessToken(), "new-access");
      const rotated = JSON.parse(saved!);
      assert.equal(rotated.refreshKind, "account-oauth");
      assert.equal(rotated.userId, userId);
      assert.equal(rotated.refreshToken, "new-refresh");
    } else {
      await assert.rejects(account.getActiveAccessToken());
      assert.equal(saved === undefined, status === 401);
      if (saved) assert.equal(JSON.parse(saved).refreshToken, "old-refresh");
    }
  }
});

test("website sign-in proceeds from signed-out through approved callback and sign-out", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const code = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  const exports: Record<string, any> = {};
  const secrets = new Map<string, string>();
  let state = "", accountStatus = "active", offline = false;
  const calls: string[] = [];
  runInNewContext(code, { exports, require: (name: string) => name === "vscode"
    ? { Uri: { parse: (value: string) => value }, env: { openExternal: async () => true, asExternalUri: async (value: string) => `${value}?windowId=7` }, workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public-key" }) } }
    : name === "node:fs/promises" ? { mkdir: async () => {} }
    : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "unused-fixture-root" }
    : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => ({ release: async () => {} }) }
    : realRequire(name), Error, Date, URL, fetch: async (url: string, init: RequestInit) => {
      calls.push(url);
      assert.equal(init.redirect, "error");
      if (url === "https://app.editorlm.com/healthz") return Response.json({ status: "ok", service: "editorlm-account" });
      if (url === "https://app.editorlm.com/api/desktop/start") {
        const body = JSON.parse(init.body as string);
        assert.equal(body.email, undefined, "Email is entered only on the website");
        assert.equal(body.locale, "en");
        assert.equal(body.callback_uri, "vscode://editorlm.editorlm/auth-callback?windowId=7");
        assert.match(body.challenge, /^[A-Za-z0-9_-]{43}$/);
        assert.equal(body.verifier, undefined);
        state = body.state;
        return Response.json({ url: `https://app.editorlm.com/auth/connect?state=${state}&code=${"b".repeat(43)}` });
      }
      if (url === "https://app.editorlm.com/api/desktop/redeem") {
        const body = JSON.parse(init.body as string);
        assert.equal(body.state, state);
        assert.match(body.verifier, /^[A-Za-z0-9_-]{64}$/);
        assert.equal(body.code, "a".repeat(43));
        return Response.json({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresIn: 3600, userId: "77000000-0000-4000-8000-000000000001", refreshKind: "account-oauth" });
      }
      assert.ok(url.endsWith("/rpc/get_current_editorlm_billing_v2"));
      if (offline) throw Error("fixture offline");
      return Response.json(billing({ status: accountStatus, allowance_tokens: 1000, used_tokens: 0, reserved_tokens: 0,
        model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000 }));
    } }, { filename });
  const account = new exports.EditorLmAccountService({ get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); }, delete: async (key: string) => { secrets.delete(key); } });
  assert.equal(await account.state(), "signed-out");
  assert.equal(calls.length, 0);
  await account.startWebsiteSignIn();
  assert.equal(await account.state(), "signed-out", "Opening the website must not sign in the user");
  const callback = { scheme: "vscode", authority: "editorlm.editorlm", path: "/auth-callback", query: `state=${state}&code=${"a".repeat(43)}`, fragment: "" };
  assert.equal(await account.completePasswordlessSignIn(callback), "active");
  await assert.rejects(account.completePasswordlessSignIn(callback), /state_invalid/);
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

test("sign-out and replacement sign-in share refresh ownership; failed or wrong-profile callbacks preserve credentials", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js"), source = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  for (const scenario of ["sign-out", "replacement", "failed", "wrong-profile"] as const) {
    const secrets = new Map<string, string>([["editorlm.accountSession", JSON.stringify({ accessToken: "old-access", refreshToken: "old-refresh", expiresAt: 1 })]]);
    let locked = false, state = "", exchangeCalls = 0;
    let finishRefresh!: () => void, refreshEntered!: () => void;
    const refreshStarted = new Promise<void>(resolve => { refreshEntered = resolve; });
    const refreshGate = new Promise<void>(resolve => { finishRefresh = resolve; });
    const exports: Record<string, any> = {};
    const requireMock = (name: string): unknown => {
      if (name === "vscode") return { Uri: { parse: (value: string) => value }, env: { openExternal: async () => true, asExternalUri: async (value: string) => `${value}?windowId=7` }, workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } };
      if (name === "node:fs/promises") return { mkdir: async () => {} };
      if (name === "../core/usageConsent.js") return { editorLmApplicationDataRoot: () => "fixture" };
      if (name === "../shared/ownedFileLock.js") return { acquireOwnedFileLock: async () => {
        if (locked) throw Error("editorlm_registration_busy");
        locked = true;
        return { release: async () => { locked = false; } };
      } };
      if (name === "./accountRefreshTransport.js") return { accountRefreshResponse: async () => {
        refreshEntered(); await refreshGate;
        return { response: { ok: true }, values: { access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600 } };
      } };
      return realRequire(name);
    };
    runInNewContext(source, { exports, require: requireMock, Error, Date, URL, setTimeout, fetch: async (url: string, init: RequestInit) => {
      if (url.endsWith("/healthz")) return Response.json({ status: "ok", service: "editorlm-account" });
      if (url.endsWith("/api/desktop/start")) { state = JSON.parse(init.body as string).state; return Response.json({ url: `https://app.editorlm.com/auth/connect?state=${state}&code=${"b".repeat(43)}` }); }
      if (url.endsWith("/api/desktop/redeem")) {
        exchangeCalls++;
        return scenario === "failed" ? Response.json({ error: "sign_in_expired" }, { status: 410 })
          : Response.json({ accessToken: "replacement-access", refreshToken: "replacement-refresh", expiresIn: 3600, userId: "77000000-0000-4000-8000-000000000001", refreshKind: "account-oauth" });
      }
      return Response.json(billing({ status: "active", allowance_tokens: 1000, used_tokens: 0, reserved_tokens: 0,
        model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000 }));
    } }, { filename });
    const service = new exports.EditorLmAccountService({ get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => { secrets.set(key, value); }, delete: async (key: string) => { secrets.delete(key); } });
    if (scenario !== "wrong-profile") await service.startWebsiteSignIn();
    const callback = { scheme: "vscode", authority: "editorlm.editorlm", path: "/auth-callback", query: `state=${state || "a".repeat(64)}&code=${"b".repeat(43)}`, fragment: "" };
    if (scenario === "failed" || scenario === "wrong-profile") {
      await assert.rejects(service.completePasswordlessSignIn(callback));
      assert.equal(JSON.parse(secrets.get("editorlm.accountSession")!).refreshToken, "old-refresh");
      assert.equal(exchangeCalls, scenario === "failed" ? 1 : 0);
    } else {
      const refresh = service.getActiveAccessToken();
      await refreshStarted;
      const mutation = scenario === "sign-out" ? service.signOut() : service.completePasswordlessSignIn(callback);
      finishRefresh();
      await Promise.all([refresh, mutation]);
      if (scenario === "sign-out") assert.equal(secrets.has("editorlm.accountSession"), false);
      else assert.equal(JSON.parse(secrets.get("editorlm.accountSession")!).refreshToken, "replacement-refresh");
    }
    assert.equal(locked, false);
  }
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
