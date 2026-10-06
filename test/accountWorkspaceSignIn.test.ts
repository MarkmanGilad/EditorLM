import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { WorkspaceSignIn } from "../src/gateway/workspaceSignIn.js";

async function fixture(reply: () => Promise<Response>) {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const realRequire = createRequire(filename), exports: Record<string, any> = {};
  const secrets = new Map<string, string>(), calls: string[] = [], messages: string[] = [];
  let start: any, lock = false, change: ((e: { key: string }) => void) | undefined;
  let launched!: () => void;
  const polled = new Promise<void>(r => { launched = r; });
  runInNewContext(await readFile(filename, "utf8"), { exports, Error, Date, URL, AbortSignal, setTimeout,
    require: (name: string) => name === "vscode" ? {
      env: { uiKind: 2, asExternalUri: () => { throw Error("Desktop callback must never be requested in a browser"); },
        openExternal: async (url: string) => { assert.match(url, /^https:\/\/app.editorlm.com\/auth\/connect\?/); return true; } },
      Uri: { parse: (url: string) => url },
      window: { showInformationMessage: (message: string) => messages.push(message), showWarningMessage: (message: string) => messages.push(message) },
      workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "public-fixture" }) },
    } : name === "./workspaceSignIn.js" ? { WorkspaceSignIn: class extends WorkspaceSignIn {
      constructor(deps: ConstructorParameters<typeof WorkspaceSignIn>[0]) { super({ ...deps, wait: async () => {} }); }
    } } : name === "node:fs/promises" ? { mkdir: async () => {} }
      : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "unused-fixture" }
      : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => {
        assert.equal(lock, false); lock = true; return { release: async () => { lock = false; } };
      } } : realRequire(name),
    fetch: async (url: string, init: RequestInit) => {
      calls.push(url); assert.equal(init.redirect, "error"); assert.equal(lock, false);
      if (url.endsWith("/healthz")) return Response.json({ status: "ok", service: "editorlm-account" });
      if (url.endsWith("/workspace/start")) {
        start = JSON.parse(String(init.body)); assert.equal(start.callback_uri, undefined);
        return Response.json({ url: `https://app.editorlm.com/auth/connect?state=${start.state}&code=${"b".repeat(43)}` });
      }
      assert.ok(url.endsWith("/workspace/poll")); launched(); return reply();
    },
  }, { filename });
  const service = new exports.EditorLmAccountService({
    get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); change?.({ key }); },
    delete: async (key: string) => { secrets.delete(key); change?.({ key }); },
    onDidChange: (listener: typeof change) => { change = listener; return { dispose() {} }; },
  });
  return { service, secrets, calls, messages, polled };
}

const session = { accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresIn: 3600,
  userId: "11111111-1111-4111-8111-111111111111", refreshKind: "account-oauth" };

test("web host uses polling, validates and stores OAuth session, then notifies the panel", async () => {
  const f = await fixture(async () => Response.json(session));
  let changes = 0; f.service.onDidChangeAccount(() => { changes++; });
  await f.service.startWebsiteSignIn(); await f.polled; await setImmediate();
  assert.equal(JSON.parse(f.secrets.get("editorlm.accountSession")!).refreshToken, session.refreshToken);
  assert.ok(changes > 0); assert.equal(f.calls.length, 3);
  assert.equal(f.secrets.has("editorlm.pendingSignIn.v2"), false);
  f.service.dispose();
});

test("sign-out and dispose reject a late approved response without saving credentials", async () => {
  for (const action of ["signOut", "dispose"] as const) {
    let finish!: (response: Response) => void;
    const f = await fixture(() => new Promise(r => { finish = r; }));
    await f.service.startWebsiteSignIn(); await f.polled; await f.service[action]();
    finish(Response.json(session)); await setImmediate();
    assert.equal(f.secrets.has("editorlm.accountSession"), false);
  }
});

test("malformed workspace sessions do not enter secret storage", async () => {
  const f = await fixture(async () => Response.json({ ...session, expiresIn: -1 }));
  await f.service.startWebsiteSignIn(); await f.polled; await setImmediate();
  assert.equal(f.secrets.has("editorlm.accountSession"), false);
  assert.ok(f.messages.some(message => message.includes("did not finish")));
  f.service.dispose();
});
