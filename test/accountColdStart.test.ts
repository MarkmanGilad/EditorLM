import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

// Run the compiled product flow, holding only its first public HTTP response.
// No real host, account, sleep, email, credentials or session files are used.
async function fixture(health: (init: RequestInit) => Promise<Response>, nativeUri = false) {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const realRequire = createRequire(filename), exports: Record<string, any> = {};
  const values = new Map<string, string>();
  let locked = false;
  const calls: string[] = [], budgets: number[] = [];
  const transport = realRequire("./transportPolicy.js");
  runInNewContext(await readFile(filename, "utf8"), { exports, Error, Date, URL, setTimeout,
    require: (name: string) => name === "vscode"
      ? { Uri: { parse: (value: string) => value }, env: { openExternal: async () => true, asExternalUri: async (value: string) => nativeUri
        ? { toString: (skipEncoding = false) => `${value}?windowId${skipEncoding ? "=" : "%3D"}7` }
        : `${value}?windowId=7` }, workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl"
        ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } }
      : name === "node:fs/promises" ? { mkdir: async () => {} }
      : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "unused-fixture" }
      : name === "./transportPolicy.js" ? { ...transport, transportOptions: (budget: number) => {
        budgets.push(budget); return transport.transportOptions(budget);
      } }
      : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => {
        assert.equal(locked, false); locked = true; return { release: async () => { locked = false; } };
      } } : realRequire(name),
    fetch: async (url: string, init: RequestInit) => {
      calls.push(url);
      assert.equal(locked, false, "Connecting must not block sign-out or session refresh");
      assert.equal(init.redirect, "error");
      if (url === "https://app.editorlm.com/healthz") {
        assert.equal(init.method, "GET");
        assert.equal(init.credentials, "omit");
        assert.equal(init.body, undefined);
        assert.equal(JSON.stringify(init.headers), '{"Cache-Control":"no-store"}', "No email, token or key on public readiness read");
        return health(init);
      }
      assert.equal(init.method, "POST");
      if (url === "https://app.editorlm.com/api/desktop/start") {
        const body = JSON.parse(String(init.body));
        assert.equal(body.callback_uri, "vscode://editorlm.editorlm/auth-callback?windowId=7");
        return Response.json({ url: `https://app.editorlm.com/auth/connect?state=${body.state}&code=${"b".repeat(43)}` });
      }
      assert.equal(url, "https://app.editorlm.com/api/browser/start");
      const body = JSON.parse(String(init.body));
      return Response.json({ url: `https://app.editorlm.com/auth/browser?state=${body.state}&code=${"b".repeat(43)}` });
    } }, { filename });
  const service = new exports.EditorLmAccountService({ get: async (key: string) => values.get(key),
    store: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); } });
  return { service, values, calls, budgets };
}

test("native VS Code URI serialization preserves window routing before opening website sign-in", async () => {
  // VS Code Uri.toString() escapes '=' in its query. A plain-string mock hid
  // the installed-client failure, which happened before the first HTTP request.
  const f = await fixture(async () => Response.json({ status: "ok", service: "editorlm-account" }), true);
  await f.service.startWebsiteSignIn();
  assert.deepEqual(f.calls, ["https://app.editorlm.com/healthz", "https://app.editorlm.com/api/desktop/start"]);
  assert.equal(JSON.parse(f.values.get("editorlm.pendingSignIn.v2")!).callbackUri,
    "vscode://editorlm.editorlm/auth-callback?windowId=7");
});

test("website launch accepts only the fixed origin, purpose and initiating state", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const realRequire = createRequire(filename), exports: Record<string, any> = {};
  runInNewContext(await readFile(filename, "utf8"), { exports, URL, Error,
    require: (name: string) => name === "vscode" ? {} : realRequire(name) }, { filename });
  const state = "a".repeat(64), valid = `https://app.editorlm.com/auth/connect?state=${state}&code=${"b".repeat(43)}`;
  assert.equal(exports.requireWebsiteSignInUrl(valid, state), valid);
  for (const url of [null, "bad-url", valid.replace("https:", "http:"), valid.replace("app.editorlm.com", "attacker.invalid"),
    valid.replace("/auth/connect", "/auth/website"), valid.replace(`state=${state}`, `state=${"c".repeat(64)}`),
    valid + "#fragment", valid + "&next=https://attacker.invalid", valid + `&state=${state}`, valid + "&code=other",
    valid.replace("https://", "https://user:password@"), valid.replace("b".repeat(43), "short")]) {
    assert.throws(() => exports.requireWebsiteSignInUrl(url, state), /editorlm_sign_in_response_invalid/);
  }
});

test("cold account hosting gets a public wait before either expiring proof is created", async () => {
  for (const action of ["sign-in", "browser"] as const) {
    let entered!: () => void, release!: (response: Response) => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const f = await fixture(async () => { entered(); return pending; });
    if (action === "browser") f.values.set("editorlm.accountSession", JSON.stringify({
      accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3600000 }));
    const operation = action === "sign-in" ? f.service.startWebsiteSignIn() : f.service.startBrowserLink();
    await started;
    assert.equal(f.values.has("editorlm.pendingSignIn.v2"), false);
    assert.equal(f.values.has("editorlm.pendingBrowserLink.v1"), false);
    assert.equal(f.calls.length, 1, "Do not submit the mutation until the public service is ready");
    assert.deepEqual(f.budgets, [90000]);
    const readyAt = Date.now();
    release(Response.json({ status: "ok", service: "editorlm-account" }));
    await operation;
    const proof = JSON.parse(f.values.get(action === "sign-in" ? "editorlm.pendingSignIn.v2" : "editorlm.pendingBrowserLink.v1")!);
    assert.ok(proof.expiresAt >= readyAt + (action === "sign-in" ? 900000 : 120000));
    assert.deepEqual(f.budgets, [90000, 15000], "Warmup must not extend mutation deadlines");
    assert.equal(f.calls.length, 2);
  }
});

test("failed readiness leaves session and existing proof intact and never retries or sends email", async () => {
  const failures = [
    async () => { throw Error("private-network-detail"); },
    async () => Response.json({ detail: "private-service-detail" }, { status: 503 }),
    async () => Response.json({ status: "ok", service: "another-service" }),
    async () => Response.json(null),
    async () => new Response("<html>Waking up</html>"),
    async () => Response.json({ status: "ok", service: "editorlm-account", extra: "x".repeat(5000) }),
    async () => { throw new DOMException("private-timeout-detail", "TimeoutError"); },
  ];
  for (const health of failures) {
    for (const locale of ["en", "he"]) {
      const f = await fixture(health);
      f.values.set("editorlm.accountSession", "existing-session");
      f.values.set("editorlm.pendingSignIn.v2", "existing-sign-in");
      f.values.set("editorlm.pendingBrowserLink.v1", "existing-browser-link");
      const before = [...f.values];
      await assert.rejects(f.service.startWebsiteSignIn(locale), (error: Error) => {
        assert.equal(error.message, locale === "he" ? "לא ניתן להתחבר ל־EditorLM כרגע. נסה שוב בעוד דקה."
          : "EditorLM could not connect. Try again in a minute.");
        return true;
      });
      assert.deepEqual([...f.values], before);
      assert.deepEqual(f.calls, ["https://app.editorlm.com/healthz"]);
    }
  }
});

test("sign-out during the connection wait prevents a browser mutation or new proof", async () => {
  let entered!: () => void, release!: (response: Response) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const f = await fixture(async () => { entered(); return pending; });
  f.values.set("editorlm.accountSession", JSON.stringify({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3600000 }));
  const result = f.service.startBrowserLink();
  await started;
  await f.service.signOut();
  release(Response.json({ status: "ok", service: "editorlm-account" }));
  await assert.rejects(result, /Sign in/);
  assert.equal(f.values.size, 0);
  assert.equal(f.calls.length, 1);
});

test("background signed-out status checks do not wake the account host", async () => {
  const f = await fixture(async () => { throw Error("Unexpected background wakeup"); });
  assert.equal(await f.service.state(), "signed-out");
  await assert.rejects(f.service.startBrowserLink(), /Sign in/);
  assert.deepEqual(f.calls, []);
});
