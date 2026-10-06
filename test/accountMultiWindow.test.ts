import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

// One sign-in serves every project window of the same EditorLM profile. Each
// window loads its own copy of the compiled account service; they share only
// VS Code SecretStorage (with cross-window change events) and the real
// account-refresh file lock. HTTP is simulated with Auth's refresh rotation.
const KEY = "editorlm.accountSession";

class SharedSecrets {
  values = new Map<string, string>();
  listeners = new Set<(event: { key: string }) => void>();
  forWindow() {
    return {
      get: async (key: string) => this.values.get(key),
      store: async (key: string, value: string) => { this.values.set(key, value); this.fire(key); },
      delete: async (key: string) => { this.values.delete(key); this.fire(key); },
      onDidChange: (listener: (event: { key: string }) => void) => {
        this.listeners.add(listener);
        return { dispose: () => { this.listeners.delete(listener); } };
      },
    };
  }
  fire(key: string) { for (const listener of this.listeners) listener({ key }); }
  session() { const raw = this.values.get(KEY); return raw ? JSON.parse(raw) : undefined; }
}

class FakeAuth {
  // Auth rotates a refresh token once; reusing it is a definitive rejection.
  current = "original-refresh";
  requests = 0;
  failNext = false;
  generation = 0;
  async respond(body: string) {
    this.requests++;
    await new Promise(resolve => setTimeout(resolve, 40));  // Let other windows contend.
    if (this.failNext) { this.failNext = false; return { response: { status: 503, ok: false }, values: { message: "unavailable" } }; }
    const { refresh_token } = JSON.parse(body);
    if (refresh_token !== this.current) return { response: { status: 400, ok: false }, values: { error_code: "refresh_token_already_used" } };
    this.generation++;
    this.current = `refresh-${this.generation}`;
    return { response: { status: 200, ok: true }, values: { access_token: `access-${this.generation}`, refresh_token: this.current, expires_in: 3600 } };
  }
}

async function openWindow(secrets: SharedSecrets, auth: FakeAuth, dataRoot: string) {
  const filename = join(__dirname, "../src/gateway/accountService.js");
  const code = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  const exports: Record<string, any> = {};
  runInNewContext(code, { exports, Error, Date, URL, setTimeout, require: (name: string) => name === "vscode"
    ? { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } }
    : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => dataRoot }
    : name === "./accountRefreshTransport.js" ? { accountRefreshResponse: async (_url: string, _headers: object, body: string) => auth.respond(body) }
    : realRequire(name) }, { filename });
  return new exports.EditorLmAccountService(secrets.forWindow());
}

async function fixture(windows: number) {
  const dataRoot = await mkdtemp(join(tmpdir(), "editorlm-windows-"));
  const secrets = new SharedSecrets(), auth = new FakeAuth();
  secrets.values.set(KEY, JSON.stringify({ accessToken: "expired-access", refreshToken: "original-refresh", expiresAt: 1 }));
  const opened: any[] = [];
  for (let index = 0; index < windows; index++) opened.push(await openWindow(secrets, auth, dataRoot));
  return { dataRoot, secrets, auth, windows: opened, close: async () => {
    for (const window of opened) window.dispose();
    await rm(dataRoot, { recursive: true, force: true });
  } };
}

test("three project windows refresh an expired session once and never lose the rotating refresh token", async () => {
  const { secrets, auth, windows, close, dataRoot } = await fixture(3);
  try {
    const tokens = await Promise.all(windows.flatMap(window => [window.getActiveAccessToken(), window.getActiveAccessToken()]));
    assert.deepEqual(new Set(tokens), new Set(["access-1"]));
    assert.equal(auth.requests, 1, "Only one window spends the one-time refresh token");
    assert.equal(secrets.session().refreshToken, "refresh-1");
    // Opening another project and restarting the app reuse the stored session without email or refresh.
    const later = await openWindow(secrets, auth, dataRoot);
    assert.equal(await later.getActiveAccessToken(), "access-1");
    assert.equal(auth.requests, 1);
    later.dispose();
  } finally { await close(); }
});

test("a temporary refresh failure keeps the shared session for every window", async () => {
  const { secrets, auth, windows, close } = await fixture(3);
  try {
    auth.failNext = true;
    await assert.rejects(windows[0].getActiveAccessToken());
    assert.equal(secrets.session().refreshToken, "original-refresh");
    assert.equal(await windows[1].getActiveAccessToken(), "access-1");
    assert.equal(await windows[2].getActiveAccessToken(), "access-1");
  } finally { await close(); }
});

test("sign-out and account replacement in one window reach the other windows", async () => {
  const { secrets, windows, close } = await fixture(3);
  try {
    let notified = 0;
    windows[1].onDidChangeAccount(() => { notified++; });
    windows[2].onDidChangeAccount(() => { notified++; });
    await windows[0].signOut();
    assert.equal(secrets.session(), undefined);
    assert.ok(notified >= 2, "Other windows are told the account changed");
    await assert.rejects(windows[1].getActiveAccessToken());
    await assert.rejects(windows[2].getActiveAccessToken());
    // A replacement sign-in (code or link) stores one new session; every window uses it.
    await secrets.forWindow().store(KEY, JSON.stringify({ accessToken: "other-access", refreshToken: "other-refresh", expiresAt: Date.now() + 3600_000 }));
    assert.equal(await windows[1].getActiveAccessToken(), "other-access");
    assert.equal(await windows[2].getActiveAccessToken(), "other-access");
  } finally { await close(); }
});
