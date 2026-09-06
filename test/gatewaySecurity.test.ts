import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { trustedServiceUrl, requireFreshManagedBody, boundedJson, requireReturnedContext } from "../src/gateway/transportPolicy.js";
import { SignInState } from "../src/gateway/signInState.js";
import { SkillGatewayClient } from "../src/gateway/skillGatewayClient.js";
import { ManagedServiceUnavailableError } from "../src/gateway/managedServiceTransport.js";
import { ProjectWorkflowGatewayClient } from "../src/gateway/projectWorkflowGatewayClient.js";
import { ProjectToolGuideGatewayClient } from "../src/gateway/projectToolGuideGatewayClient.js";
import { ImpairmentScheduleGatewayClient } from "../src/gateway/impairmentScheduleGatewayClient.js";
import { EditorLmEmbeddingGatewayClient } from "../src/gateway/embeddingGatewayClient.js";
import { CapabilityGatewayClient } from "../src/gateway/capabilityGatewayClient.js";
import { accessTokenSubject } from "../src/gateway/accountIdentity.js";
import { getEditorLmPanelHtml } from "../src/ui/panel.js";

const sessionProvider = { getActiveAccessToken: async () => "test-token" };
const request = { requestId: "f596d54d-b970-4cbc-91de-2cc43e3672ff", clientVersion: "1.4.2" };

test("production service origins are pinned before obtaining credentials and settings cannot be workspace scoped", async () => {
  for (const url of ["https://attacker.example", "http://localhost", "https://skills.editorlm.com.evil.test", "https://user:pass@skills.editorlm.com", "https://skills.editorlm.com/path", "https://skills.editorlm.com?x=1", "https://skills.editorlm.com#x", "https://skills.editorlm.com:444"]) {
    assert.throws(() => trustedServiceUrl(url, "skills"));
    assert.throws(() => new SkillGatewayClient({ serviceUrl: url, sessionProvider }));
  }
  assert.equal(trustedServiceUrl("https://skills.editorlm.com/", "skills").origin, "https://skills.editorlm.com");
  assert.throws(() => trustedServiceUrl("https://other.supabase.co", "account"));
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  for (const key of ["supabaseUrl", "supabasePublishableKey", "skillServiceUrl"]) assert.equal(manifest.contributes.configuration.properties[`editorlm.${key}`].scope, "machine");
});

test("every managed-content and embedding client refuses redirects and supplies a deadline", async () => {
  let calls = 0;
  const fetchImplementation: typeof fetch = async (_url, init) => {
    calls++;
    assert.equal(init?.redirect, "error");
    assert.ok(init?.signal instanceof AbortSignal);
    throw new DOMException("Request deadline exceeded", "TimeoutError");
  };
  const options = { serviceUrl: "https://skills.editorlm.com", sessionProvider, fetchImplementation };
  await assert.rejects(new SkillGatewayClient(options).getSkill({ ...request, name: "editorlm-draft" }), ManagedServiceUnavailableError);
  await assert.rejects(new ProjectWorkflowGatewayClient(options).getProjectWorkflow(request), ManagedServiceUnavailableError);
  await assert.rejects(new ProjectToolGuideGatewayClient(options).getProjectToolGuide({ ...request, platform: "windows" }), ManagedServiceUnavailableError);
  await assert.rejects(new ImpairmentScheduleGatewayClient(options).lookup({ ...request, query: "test", limit: 1, view: "structured" }), ManagedServiceUnavailableError);
  await assert.rejects(new EditorLmEmbeddingGatewayClient({ gatewayUrl: "https://kggaqypblwbpttlovtns.supabase.co", publishableKey: "public", sessionProvider, fetchImplementation }).embed({ requestId: request.requestId, model: "text-embedding-3-large", chunks: ["test"] }), /deadline/);
  assert.equal(calls, 5);
});

test("managed response freshness is enforced and oversized JSON is rejected", async () => {
  const context = { host: "codex" as const, capabilities: [] };
  assert.throws(() => requireReturnedContext(undefined, context), /context_mismatch/);
  assert.throws(() => requireReturnedContext({ host: "claude-code", capabilities: [] }, context), /context_mismatch/);
  requireReturnedContext(context, context);
  requireFreshManagedBody(new Date(Date.now() - 60_000).toISOString());
  requireFreshManagedBody(new Date(Date.now() + 3600_000).toISOString());
  assert.throws(() => requireFreshManagedBody(new Date(Date.now() - 10 * 60_000).toISOString()), /expired/);
  assert.throws(() => requireFreshManagedBody(new Date(Date.now() + 25 * 3600_000).toISOString()), /expired/);
  requireFreshManagedBody(new Date(Date.now() + 900_000).toISOString());
  await assert.rejects(boundedJson(new Response('"' + "x".repeat(100) + '"'), 64), /too_large/);
  const body = "complete skill";
  const client = new SkillGatewayClient({ serviceUrl: "https://skills.editorlm.com", sessionProvider, fetchImplementation: async () => Response.json({ ...request, name: "editorlm-draft", version: "1.0.0", minimumClientVersion: "1.4.0", body, sha256: createHash("sha256").update(body).digest("hex"), expiresAt: new Date(Date.now() - 10 * 60_000).toISOString() }) });
  await assert.rejects(client.getSkill({ ...request, name: "editorlm-draft" }), /expired/);
});

test("successful managed responses preserve bounded transport parse failures", async () => {
  const client = new SkillGatewayClient({ serviceUrl: "https://skills.editorlm.com", sessionProvider,
    fetchImplementation: async () => new Response("not-json", { headers: { "Content-Type": "application/json" } }) });
  await assert.rejects(client.getSkill({ ...request, name: "editorlm-draft" }), /JSON|Unexpected/i);
  const embedding = new EditorLmEmbeddingGatewayClient({ gatewayUrl: "https://kggaqypblwbpttlovtns.supabase.co", publishableKey: "public", sessionProvider,
    fetchImplementation: async () => new Response("{}", { headers: { "Content-Type": "text/plain" } }) });
  await assert.rejects(embedding.embed({ requestId: request.requestId, model: "text-embedding-3-large", chunks: ["test"] }), /response type/);
});

test("capability errors retain only bounded allowlisted service codes", async () => {
  for (const [status, code, expected] of [[409, "client_update_required", "client_update_required"], [403, "capability_release_revoked", "capability_release_revoked"], [429, "rate_limited", "rate_limited"], [500, "secret-token-path", "capability_service_unavailable"]] as const) {
    const client = new CapabilityGatewayClient({ serviceUrl: "https://skills.editorlm.com", sessionProvider, trustedKeys: new Map(), target: { os: "win32", arch: "x64", clientVersion: "1.4.2" }, fetchImplementation: async () => Response.json({ error: code }, { status }) });
    await assert.rejects(client.catalog(), (error: any) => error.code === expected && !error.message.includes("secret-token"));
  }
});

test("passwordless callback requires a fresh one-time local state and rejects replay or unsolicited tokens", async () => {
  const values = new Map<string, string>();
  const state = new SignInState({ get: async key => values.get(key), store: async (key, value) => { values.set(key, value); }, delete: async key => { values.delete(key); } });
  const uri = (pending: { state: string }) => ({ scheme: "vscode", authority: "editorlm.editorlm", path: "/auth-callback",
    query: `state=${pending.state}&code=${"a".repeat(43)}`, fragment: "" });
  const exchange = async (proof: { verifier: string }) => ({ verified: true, challenge: createHash("sha256").update(proof.verifier).digest("base64url") });
  await assert.rejects(state.consume(uri({ state: "" }), exchange), /state_invalid/);
  const old = await state.start();
  await assert.rejects(state.start(), /resend_wait/);
  const pendingKey = [...values.keys()][0];
  assert.equal(JSON.parse(values.get(pendingKey)!).state, old.state, "A rapid resend must preserve the first email's verifier");
  values.set(pendingKey, JSON.stringify({ ...JSON.parse(values.get(pendingKey)!), createdAt: Date.now() - 61_000 }));
  const current = await state.start();
  await assert.rejects(state.consume(uri(old), exchange), /state_invalid/);
  await assert.rejects(state.consume({ ...uri(current), authority: "different.extension" }, exchange), /state_invalid/);
  await assert.rejects(state.consume({ ...uri(current), fragment: "access_token=unsolicited&refresh_token=private" }, exchange), /state_invalid/);
  const outcomes = await Promise.allSettled([state.consume(uri(current), exchange), state.consume(uri(current), exchange)]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  const successful = outcomes.find(result => result.status === "fulfilled");
  assert.equal(successful?.status === "fulfilled" && successful.value.challenge, current.challenge);
  await assert.rejects(state.consume(uri(current), exchange), /state_invalid/);
  const expired = await state.start();
  const key = [...values.keys()][0];
  values.set(key, JSON.stringify({ ...JSON.parse(values.get(key)!), expiresAt: Date.now() - 1 }));
  await assert.rejects(state.consume(uri(expired), exchange), /state_invalid/);
  assert.equal(values.size, 0, "Expired pending verifier must be discarded");
});

test("account identity parsing fails closed and sign-out clears pending callback state", async () => {
  const jwt = (body: object) => `header.${Buffer.from(JSON.stringify(body)).toString("base64url")}.signature`;
  assert.equal(accessTokenSubject(jwt({ sub: "account-1" })), "account-1");
  for (const value of ["", "not-a-jwt", "a.invalid-json.c", jwt({}), jwt({ sub: 2 })]) {
    assert.throws(() => accessTokenSubject(value), /capability_account_unavailable/);
  }
  const values = new Map<string, string>();
  const state = new SignInState({ get: async key => values.get(key), store: async (key, value) => { values.set(key, value); }, delete: async key => { values.delete(key); } });
  await state.start();
  assert.equal(values.size, 1);
  await state.clear();
  assert.equal(values.size, 0);
  const panel = getEditorLmPanelHtml({ initialized: true, accountState: "active" });
  assert.match(panel, /data-command="account-menu"/);
  assert.doesNotMatch(panel, /data-command="sign-out"/);
});

test("account refresh is serialized and compare-and-set guarded in source", async () => {
  const source = await readFile("src/gateway/accountService.ts", "utf8");
  assert.match(source, /private refreshQueue: Promise<unknown>/);
  assert.match(source, /this\.refreshQueue\.then\(async \(\) =>/);
  assert.match(source, /account-refresh\.lock/);
  assert.match(source, /refreshRequestTimeoutMs = 12_000/);
  assert.match(source, /accountRefreshResponse\(/);
  assert.match(source, /editorlm_account_refresh_busy/);
  assert.match(source, /lockedCurrent\.refreshToken !== session\.refreshToken/);
  assert.match(source, /current\?\.refreshToken === session\.refreshToken/);
  assert.match(source, /current\.refreshToken !== session\.refreshToken/);
  assert.match(source, /Number\.isFinite\(session\.expiresAt\)/);
  assert.match(source, /Promise\.all\(\[this\.secrets\.delete\(sessionSecretKey\), this\.signInState\.clear\(\), this\.browserLinkState\.clear\(\)\]\)/);
});
