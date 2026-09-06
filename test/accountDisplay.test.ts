import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";

import { parseAccountSnapshot, type EditorLmAccountStatus } from "../src/gateway/accountSnapshot.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";

const row = { status: "active", allowance_tokens: 2000000, used_tokens: 100, reserved_tokens: 50,
  model: "text-embedding-3-large", pricing_version: "fixture", input_microusd_per_million_tokens: 130000 };

test("account snapshots require the full exact contract and distinguish each account state", () => {
  for (const status of ["invited", "active", "suspended", "closing", "deleted"]) {
    assert.equal(parseAccountSnapshot([{ ...row, status }]).accountStatus, status);
  }
  for (const invalid of [[], [row, row], null, [null], [[]], [{ status: "active" }], [{ ...row, status: "pending" }],
    [{ ...row, allowance_tokens: "2000000" }], [{ ...row, used_tokens: true }], [{ ...row, reserved_tokens: -1 }],
    [{ ...row, allowance_tokens: 100 }], [{ ...row, used_tokens: 0.1 }], [{ ...row, model: "other" }],
    [{ ...row, input_microusd_per_million_tokens: null }], [{ ...row, pricing_version: "" }]]) {
    assert.throws(() => parseAccountSnapshot(invalid), /editorlm_account_response_invalid/);
  }
});

async function fixture() {
  const filename = join(__dirname, "../src/gateway/accountService.js"), source = await readFile(filename, "utf8");
  const realRequire = createRequire(filename);
  let now = Date.now();
  const secrets = new Map([["editorlm.accountSession", JSON.stringify({ accessToken: "user-a", refreshToken: "refresh-a", expiresAt: now + 3600000 })]]);
  const secretListeners = new Set<(event: { key: string }) => void>();
  const state = { fetch: async (): Promise<Response> => Response.json([row]) };
  const exports: Record<string, any> = {};
  runInNewContext(source, { exports, require: (name: string) => name === "vscode"
    ? { workspace: { getConfiguration: () => ({ get: (key: string) => key === "supabaseUrl" ? "https://kggaqypblwbpttlovtns.supabase.co" : "fixture-public" }) } }
    : name === "node:fs/promises" ? { mkdir: async () => {} }
    : name === "../core/usageConsent.js" ? { editorLmApplicationDataRoot: () => "fixture" }
    : name === "../shared/ownedFileLock.js" ? { acquireOwnedFileLock: async () => ({ release: async () => {} }) }
    : realRequire(name), Error, Buffer, Date: class extends Date { static now() { return now; } }, setTimeout,
    fetch: async (url: string, init: RequestInit) => {
      assert.ok(url.endsWith("/rpc/get_current_editorlm_account"));
      assert.equal(init.redirect, "error");
      return state.fetch();
    } }, { filename });
  const account = new exports.EditorLmAccountService({
    onDidChange: (listener: (event: { key: string }) => void) => {
      secretListeners.add(listener); return { dispose: () => { secretListeners.delete(listener); } };
    }, get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key, value); }, delete: async (key: string) => { secrets.delete(key); } });
  return { account, secrets, state, advance: (milliseconds: number) => { now += milliseconds; },
    secretChanged: (key: string) => { for (const listener of secretListeners) listener({ key }); } };
}

test("account email is local display-only data and follows session replacement and sign-out", async () => {
  const { account, secrets, state } = await fixture();
  let requests = 0;
  state.fetch = async () => { requests++; throw Error("must not contact server for the label"); };
  const setEmail = (email: unknown) => secrets.set("editorlm.accountSession", JSON.stringify({
    accessToken: `header.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.signature`,
    refreshToken: "private-refresh", expiresAt: Date.now() + 10000,
  }));
  setEmail("first@example.com");
  assert.equal(await account.getSignedInEmail(), "first@example.com");
  setEmail("second@example.com");
  assert.equal(await account.getSignedInEmail(), "second@example.com");
  for (const invalid of [undefined, null, {}, "", "not-an-email", "bad\n@example.com", `${"x".repeat(254)}@example.com`]) {
    setEmail(invalid);
    assert.equal(await account.getSignedInEmail(), undefined);
  }
  secrets.set("editorlm.accountSession", "invalid-json");
  assert.equal(await account.getSignedInEmail(), undefined);
  secrets.delete("editorlm.accountSession");
  assert.equal(await account.getSignedInEmail(), undefined);
  assert.equal(requests, 0);
});

test("display cache is marked stale after outage and never substitutes for a fresh allowance", async () => {
  const { account, state, advance } = await fixture();
  const first = await account.getDisplayState();
  assert.equal(first.state, "active");
  assert.equal(first.stale, false);
  const fetchedAt = first.snapshot.fetchedAt;
  first.snapshot.usedTokens = 999999; // Callers cannot mutate the internal cache.
  advance(300001);
  state.fetch = async () => { throw Error("private-server-connection"); };
  const stale = await account.getDisplayState();
  assert.equal(stale.state, "unavailable");
  assert.equal(stale.stale, true);
  assert.equal(stale.snapshot.fetchedAt, fetchedAt);
  assert.equal(stale.snapshot.usedTokens, 100);
  assert.equal(account.statusError, "editorlm_account_unavailable");
  await assert.rejects(account.getAllowanceSnapshot(), /private-server-connection/);
  const html = getEditorLmPanelHtml({ initialized: true, accountState: stale.state, accountDisplay: stale });
  assert.match(html, /Last known balance — not refreshed/);
  assert.match(html, /1,999,850/);
  assert.match(html, /Last updated:/);
  assert.doesNotMatch(html, /private-server-connection/);
  state.fetch = async () => Response.json([{ ...row, used_tokens: 500 }]);
  const fresh = await account.getDisplayState();
  assert.equal(fresh.stale, false);
  assert.equal(fresh.snapshot.usedTokens, 500);
});

test("sign-out, account switching and stale in-flight responses cannot expose another balance", async () => {
  const { account, secrets, state } = await fixture();
  await account.getDisplayState();
  let complete!: (response: Response) => void, started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  state.fetch = () => { started(); return new Promise(resolve => { complete = resolve; }); };
  const pending = account.getDisplayState();
  await entered;
  secrets.set("editorlm.accountSession", JSON.stringify({ accessToken: "user-b", refreshToken: "refresh-b", expiresAt: Date.now() + 3600000 }));
  complete(Response.json([row]));
  assert.equal((await pending).snapshot, undefined);
  state.fetch = async () => { throw Error("offline"); };
  assert.equal((await account.getDisplayState()).snapshot, undefined);
  await account.signOut();
  const out = await account.getDisplayState();
  assert.equal(out.state, "signed-out");
  assert.equal(out.snapshot, undefined);
});

test("missing accounts direct users to sidebar sign-out and fresh sign-in, not owner contact or connection retry", () => {
  for (const interfaceLocale of ["en", "he"]) {
    const panel = getEditorLmPanelHtml({ initialized: false, accountState: "missing", interfaceLocale,
      accountDisplay: { state: "missing", stale: false } });
    const welcome = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "missing", interfaceLocale });
    for (const html of [panel, welcome]) {
      assert.match(html, /use the sign-out\/change-account button, then sign in again with your email/);
      assert.match(html, /Your local project files will not be deleted/);
      assert.match(html, /lang="en" dir="ltr"/);
      assert.doesNotMatch(html, /contact the beta owner|פנה למנהל הבטא|Retry connection|נסה להתחבר שוב|Embedding balance unavailable/);
    }
    assert.match(panel, /data-command="account-menu"/);
    assert.doesNotMatch(welcome, /data-command="sign-out"|data-command="refresh-account"/);
  }
});

test("absent accounts differ from missing configuration, invalid data and a legitimate zero balance", async () => {
  const { account, state } = await fixture();
  state.fetch = async () => Response.json({ message: "account_not_found" }, { status: 400 });
  assert.equal((await account.getDisplayState()).state, "missing");
  state.fetch = async () => Response.json({ message: "account_configuration_invalid" }, { status: 400 });
  assert.equal((await account.getDisplayState()).state, "unavailable");
  assert.equal(account.statusError, "editorlm_account_configuration_invalid");
  state.fetch = async () => Response.json([{ status: "active" }]);
  assert.equal((await account.getDisplayState()).snapshot, undefined);
  assert.equal(account.statusError, "editorlm_account_response_invalid");
  state.fetch = async () => Response.json([{ ...row, allowance_tokens: 0, used_tokens: 0, reserved_tokens: 0 }]);
  const display = await account.getDisplayState();
  assert.equal(display.state, "active");
  const html = getEditorLmPanelHtml({ initialized: true, accountState: "active", accountDisplay: display });
  assert.match(html, /No embedding tokens available/);
  assert.match(html, /Running out of tokens does not disable managed skills/);
  assert.match(html, /data-command="account-menu"/);
  assert.match(html, /Ask the agent how to continue/);
});

test("panel and welcome distinguish paused, closing and closed accounts without an invitation claim", () => {
  for (const status of ["invited", "suspended", "closing", "deleted"] as EditorLmAccountStatus[]) {
    const snapshot = parseAccountSnapshot([{ ...row, status }]);
    const panel = getEditorLmPanelHtml({ initialized: false, accountState: status, accountDisplay: { state: status, snapshot, stale: false }, primaryAction: "open-setup" });
    const welcome = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: status });
    for (const html of [panel, welcome]) {
      assert.doesNotMatch(html, /beta invitation|data-command="open-setup"/);
      if (status !== "invited") assert.match(html, new RegExp(status === "suspended" ? "paused" : status === "closing" ? "closing" : "closed"));
    }
    assert.match(panel, /data-command="account-menu"/);
    assert.match(panel, /Account options/);
  }
  const welcome = getWelcomeHtml({ workspaceOpen: false, initialized: false, accountState: "unavailable" });
  assert.match(welcome, /data-command="refresh-account"/);
  assert.doesNotMatch(welcome, /data-command="editorlm-sign-in"/);
});

test("newer account reads win and balance-change notifications do not loop on identical data", async () => {
  const { account, state } = await fixture();
  let notifications = 0;
  const subscription = account.onDidChangeAccount(() => { notifications++; });
  await account.getAllowanceSnapshot();
  await account.getAllowanceSnapshot();
  assert.equal(notifications, 1);
  let complete!: (response: Response) => void, started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  state.fetch = () => { started(); return new Promise(resolve => { complete = resolve; }); };
  const older = account.getAllowanceSnapshot();
  await entered;
  state.fetch = async () => Response.json([{ ...row, used_tokens: 500 }]);
  await account.getAllowanceSnapshot();
  complete(Response.json([row]));
  assert.equal((await older).usedTokens, 500);
  assert.equal(notifications, 2);
  state.fetch = async () => { throw Error("offline"); };
  assert.equal((await account.getDisplayState()).snapshot.usedTokens, 500);
  await account.signOut();
  assert.equal(notifications, 3);
  subscription.dispose();
});

test("native credential changes invalidate displayed balances and disposal detaches the listener", async () => {
  const { account, secrets, state, secretChanged } = await fixture();
  await account.getDisplayState();
  let notifications = 0;
  account.onDidChangeAccount(() => { notifications++; });
  secretChanged("unrelated-secret");
  assert.equal(notifications, 0);
  secrets.set("editorlm.accountSession", JSON.stringify({ accessToken: "user-b", refreshToken: "refresh-b", expiresAt: Date.now() + 3600000 }));
  secretChanged("editorlm.accountSession");
  assert.equal(notifications, 1);
  state.fetch = async () => { throw Error("offline"); };
  assert.equal((await account.getDisplayState()).snapshot, undefined);
  account.dispose();
  secretChanged("editorlm.accountSession");
  assert.equal(notifications, 1);
});

test("a displayed balance refreshes on expiry without repeatedly polling an already stale snapshot", () => {
  const snapshot = parseAccountSnapshot([row]);
  const html = getEditorLmPanelHtml({ initialized: true, accountState: "active",
    accountDisplay: { state: "active", snapshot, stale: false } });
  let timeout: (() => void) | undefined, delay = 0;
  const messages: unknown[] = [];
  runInNewContext([...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map(match => match[1]).join("\n"), {
    acquireVsCodeApi: () => ({ getState: () => undefined, postMessage: (message: unknown) => { messages.push(JSON.parse(JSON.stringify(message))); } }),
    document: { querySelectorAll: () => [] },
    window: { addEventListener() {} }, clearTimeout() {},
    setTimeout: (callback: () => void, milliseconds: number) => { timeout = callback; delay = milliseconds; },
  });
  assert.ok(delay > 290000 && delay <= 300001);
  timeout!();
  assert.deepEqual(messages, [{ command: "panel-ready", documentId: 0 }, { command: "refresh-account" }]);
  assert.doesNotMatch(getEditorLmPanelHtml({ initialized: true, accountState: "unavailable",
    accountDisplay: { state: "unavailable", snapshot, stale: true } }), /setTimeout/);
});
