import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { BrowserLinkState } from "../src/gateway/browserLinkState.js";
import { locales, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import { windowLocale } from "../src/ui/windowLocale.js";

function memory() {
  const values = new Map<string, string>();
  return { values, get: async (key: string) => values.get(key),
    store: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); } };
}
const callback = (state: string) => ({ scheme: "vscode", authority: "editorlm.editorlm", path: "/account-browser-callback",
  query: `state=${state}&code=${"a".repeat(43)}`, fragment: "" });

test("browser proof uses a distinct purpose, rejects wrong callbacks and consumes once", async () => {
  const secrets = memory(), flow = new BrowserLinkState(secrets);
  await secrets.store("editorlm.pendingSignIn.v2", "unrelated sign-in state");
  const pending = await flow.start("admin"), uri = callback(pending.state);
  for (const altered of [{ ...uri, path: "/auth-callback" }, { ...uri, fragment: "access_token=unexpected" },
    { ...uri, query: `${uri.query}&state=${pending.state}` }, callback("0".repeat(64)),
    { ...uri, query: `${uri.query}&target=account` }, { ...uri, authority: "different.extension" }]) {
    await assert.rejects(flow.consume(altered), /browser_link_invalid/);
  }
  const proof = await flow.consume(uri);
  assert.equal(proof.target, "admin");
  assert.equal(createHash("sha256").update(proof.verifier).digest("base64url"), pending.challenge);
  await assert.rejects(flow.consume(uri), /browser_link_invalid/);
  assert.equal(await secrets.get("editorlm.pendingSignIn.v2"), "unrelated sign-in state");
});

test("expired, cleared and wrong-profile browser proofs cannot proceed", async () => {
  let now = 1000;
  const secrets = memory(), flow = new BrowserLinkState(secrets, () => now);
  const start = await flow.start("account");
  await assert.rejects(new BrowserLinkState(memory()).consume(callback(start.state)), /browser_link_invalid/);
  now += 120000;
  await assert.rejects(flow.consume(callback(start.state)), /browser_link_invalid/);
  assert.equal(secrets.values.size, 0);
  const fresh = await flow.start("account");
  await flow.clear();
  await assert.rejects(flow.consume(callback(fresh.state)), /browser_link_invalid/);
});

test("My Account validates hosted URL and confirms outside the session lock without sharing refresh tokens", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js"), source = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  for (const scenario of ["approve", "cancel", "sign-out", "bad-url", "bad-details", "wrong-purpose"] as const) {
    const secrets = memory();
    await secrets.store("editorlm.accountSession", JSON.stringify({ accessToken: "desktop-access", refreshToken: "desktop-refresh", expiresAt: Date.now() + 3600000 }));
    let locked = false, asked = 0, confirmations = 0, state = "";
    const exports: Record<string, any> = {};
    runInNewContext(source, { exports, Error, Date, URL, setTimeout,
      require: (name: string) => name === "vscode"
        ? { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } }
        : name === "node:fs/promises" ? { mkdir: async () => {} }
        : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "unused-fixture" }
        : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => {
          assert.equal(locked, false); locked = true; return { release: async () => { locked = false; } };
        } } : realRequire(name),
      fetch: async (url: string, init: RequestInit) => {
        assert.equal(init.redirect, "error");
        assert.equal(locked, false, "HTTP must not block desktop refresh ownership");
        if (url.endsWith("/healthz")) {
          assert.equal(JSON.stringify(init.headers), '{"Cache-Control":"no-store"}');
          return Response.json({ status: "ok", service: "editorlm-account" });
        }
        assert.equal((init.headers as Record<string, string>).Authorization, "Bearer desktop-access");
        assert.ok(!String(init.body).includes("desktop-refresh"));
        const body = JSON.parse(String(init.body));
        if (url.endsWith("/start")) {
          state = body.state;
          assert.equal(body.verifier, undefined);
          assert.equal(body.locale, "he");
          return Response.json({ url: `https://${scenario === "bad-url" ? "attacker.invalid" : "app.editorlm.com"}/auth/browser?state=${state}&code=${"b".repeat(43)}` });
        }
        assert.equal(body.state, state);
        assert.match(body.verifier, /^[A-Za-z0-9_-]{64}$/);
        assert.equal(body.target, undefined);
        if (url.endsWith("/inspect")) return Response.json({ number: scenario === "bad-details" ? "bad" : "123456",
          email: "fixture@example.invalid", target: scenario === "wrong-purpose" ? "admin" : "account", locale: "he" });
        assert.ok(url.endsWith("/confirm"));
        confirmations++;
        assert.equal(body.approved, scenario !== "cancel");
        return Response.json({ status: body.approved ? "approved" : "cancelled" });
      } }, { filename });
    const account = new exports.EditorLmAccountService(secrets);
    if (scenario === "bad-url") {
      await assert.rejects(account.startBrowserLink("account", "he"), /browser_link_invalid/);
      continue;
    }
    const url = await account.startBrowserLink("account", "he");
    assert.ok(url.startsWith("https://app.editorlm.com/auth/browser?"));
    const complete = () => account.completeBrowserLink(callback(state), async (details: { number: string; locale: string }) => {
      assert.equal(locked, false);
      assert.equal(details.number, "123456");
      assert.equal(details.locale, "he");
      asked++;
      if (scenario === "sign-out") await account.signOut();
      return scenario !== "cancel";
    });
    if (["sign-out", "bad-details", "wrong-purpose"].includes(scenario)) await assert.rejects(complete());
    else assert.equal(await complete(), scenario !== "cancel");
    await assert.rejects(complete(), /browser_link_invalid/);
    assert.equal(confirmations, ["approve", "cancel"].includes(scenario) ? 1 : 0);
    assert.equal(asked, ["approve", "cancel", "sign-out"].includes(scenario) ? 1 : 0);
    assert.equal(locked, false);
    if (scenario === "sign-out") assert.equal(await secrets.get("editorlm.accountSession"), undefined);
    else assert.equal(JSON.parse((await secrets.get("editorlm.accountSession"))!).refreshToken, "desktop-refresh");
  }
});

test("Office browser handoff retains its purpose and consumes only once", async () => {
  const flow = new BrowserLinkState(memory());
  const pending = await flow.start("office");
  assert.equal((await flow.consume(callback(pending.state))).target, "office");
  await assert.rejects(flow.consume(callback(pending.state)), /browser_link_invalid/);
});

test("only the post-login Desktop account URL carries the current explicit display choice", async () => {
  const filename = join(__dirname, "../src/gateway/accountService.js"), source = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  const origin = "https://account.example.invalid", base = origin + "/account";
  const secrets = memory(), exports: Record<string, any> = {};
  runInNewContext(source, { exports, Error, Date, URL, process: { env: {} },
    require: (name: string) => name === "vscode" ? {}
      : name === "./desktopSession.js" ? { desktopSessionFile: () => "synthetic" }
      : name === "./serviceDeployment.js" ? { accountWebOrigin: () => origin } : realRequire(name),
    fetch: () => assert.fail("Desktop display choices do not create browser requests"),
  }, { filename });
  const account = new exports.EditorLmAccountService(secrets);
  const values = new Map<string, unknown>();
  const store = { get<T>(key: string) { return values.get(key) as T | undefined; },
    async update(key: string, value: unknown) { values.set(key, value); } };
  const previous = process.env.EDITORLM_DESKTOP_DISPLAY_CHOICE;
  try {
    delete process.env.EDITORLM_DESKTOP_DISPLAY_CHOICE;
    let owner = "first";
    const display = await windowLocale({ workspaceState: store, globalState: store }, undefined, "en", true, () => owner);
    account.getActiveAccessToken = async () => "synthetic";
    assert.equal(await account.startBrowserLink("account", "he"), base, "the server locale is not a display choice");
    for (const locale of locales) {
      await display.choose(locale);
      assert.equal(await account.startBrowserLink("account", "en"), base + "#ui_lang=" + locale);
      assert.equal(await account.startBrowserLink("admin", "en"), origin + "/admin");
      assert.equal(await account.startBrowserLink("office", "en"), origin + "/account/office");
    }
    account.getActiveAccessToken = async () => {
      owner = "replacement";
      display.accountChanged();
      return "synthetic";
    };
    assert.equal(await account.startBrowserLink(), base, "authentication can retire the previous account before opening");
    await display.choose("en");
    assert.equal(await account.startBrowserLink(), base + "#ui_lang=en");
    account.getActiveAccessToken = async () => { throw Error("signed-out"); };
    await assert.rejects(account.startBrowserLink(), /signed-out/);
    assert.equal(secrets.values.size, 0);
  } finally {
    if (previous === undefined) delete process.env.EDITORLM_DESKTOP_DISPLAY_CHOICE;
    else process.env.EDITORLM_DESKTOP_DISPLAY_CHOICE = previous;
    account.dispose();
    setInterfaceLocale("en");
  }
});
