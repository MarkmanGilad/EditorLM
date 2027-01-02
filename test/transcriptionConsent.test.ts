import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processExistingBasicTextSources } from "../src/sources/basicProcessing.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { ManagedToolService, disposeSourceProcessingQueues } from "../src/tools/managedToolService.js";
import { AudioExtractor } from "../src/transcription/audioExtraction.js";
import { configureTranscription } from "../src/transcription/transcriptionTools.js";
import { recordingId, transcriptionDirectory } from "../src/transcription/transcriptionWork.js";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { TranscriptionProviderId } from "../src/transcription/transcriptModel.js";

// Run the compiled UI and account service together. No broker, real VS Code, filesystem project or network.
function load(file: string, modules: Record<string, unknown>, globals: Record<string, unknown>) {
  const filename = join(__dirname, "../src", file + ".js");
  const real = createRequire(filename);
  const exports: Record<string, any> = {};
  runInNewContext(readFileSync(filename, "utf8"), { exports, Buffer, AbortController, AbortSignal, URL, Date, Error,
    require: (id: string) => Object.hasOwn(modules, id) ? modules[id] : real(id), ...globals }, { filename });
  return exports;
}

function fixture(provider: TranscriptionProviderId = "openai", he = false) {
  const owner = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
  const env = { EDITORLM_DESKTOP_OWNER: owner, EDITORLM_DESKTOP_SESSION_FILE: "mock-broker" };
  let locale = he ? "he" : "en";
  let languageListener: undefined | (() => void);
  const state = {
    active: true, desktop: true, enabled: true, owner, subject: owner, configured: true,
    access: true, project: "A", consent: true, source: true, expired: false,
    prompts: 0, decisions: 0, status: 0, renewals: 0, retired: 0, decision: "approve",
    refresh: false, unverified: false, badReceipt: false, accepted: false, timeout: false,
    policy: "audio-v1:" + provider + ":1", failRead: false, failWrite: 0, open: false,
    detail: "", title: "", allow: "", cancel: "", info: "", linkLabel: "", onPrompt: () => {}, onLatest: () => {}, onStatus: () => {},
  };
  const calls: { name: string; body: string; method: string; redirect: string }[] = [], links: string[] = [];
  const controller = new AbortController();
  let expiry = new AbortController();
  const session = {
    desktopSessionFile: () => env.EDITORLM_DESKTOP_SESSION_FILE,
    desktopSession: async (action: string) => {
      if (action === "refresh") state.renewals++;
      return { userId: state.owner, accessToken: `local.${Buffer.from(JSON.stringify({ sub: state.subject })).toString("base64url")}.${state.renewals}`,
        expiresAt: Date.now() + (state.expired ? -1 : 100_000) };
    },
  };
  const deployment = {
    serviceDeployment: () => ({ id: "fixture", name: "credits-new-azure", origins: { "account-web": "https://test.invalid" } }),
    protectedAccountConfiguration: () => state.configured ? { url: "https://db.invalid", publishableKey: "dummy" } : undefined,
    accountWebOrigin: () => "https://test.invalid",
  };
  const workspace = { isTrusted: true, workspaceFolders: [{ uri: { fsPath: "/p", scheme: "file" } }] };
  const window = {
    state: { focused: true },
    returned: undefined as undefined | (() => void),
    onDidChangeWindowState: (listener: (state: {focused: boolean}) => void) => {
      window.returned = () => { window.state.focused = true; listener(window.state); };
      return { dispose: () => { window.returned = undefined; } };
    },
    showWarningMessage: async (title: string, options: any, yes: any, no: any) => {
      state.prompts++;
      state.title = title;
      state.allow = yes.title;
      state.cancel = no.title;
      state.detail = title + " " + options.detail;
      assert.equal(options.modal, true);
      assert.equal(no.isCloseAffordance, true);
      state.onPrompt();
      if (state.timeout) expiry.abort();
      return state.decision === "approve" ? yes : state.decision === "copy" ? { ...yes } :
        state.decision === "text" ? yes.title : state.decision === "cancel" ? no : undefined;
    },
    showInformationMessage: async (title: string, item: any) => {
      state.info = title;
      state.linkLabel = item.title;
      return state.open ? item : undefined;
    },
  };
  const vscode = { window, workspace, Uri: { parse: (url: string) => url },
    env: { openExternal: async (url: string) => { links.push(url); } } };
  const globals = { process: { env }, setTimeout, clearTimeout, fetch: async (url: string, options: any) => {
    const name = url.split("/").pop()!;
    calls.push({ name, body: options.body, method: options.method, redirect: options.redirect });
    assert.equal(url, "https://db.invalid/rest/v1/rpc/" + name);
    assert.equal(options.signal.aborted, false);
    assert.equal(options.headers.apikey, "dummy");
    if (name === "get_editorlm_transcription_status") {
      state.status++;
      if (state.failRead) throw Error("offline");
      if (state.refresh && state.status === 1) return new Response(null, { status: 401 });
      if (state.status === 2) state.onLatest();
      state.onStatus();
      return Response.json({ balanceUnit: "microcredits", providers: {
        [provider]: { enabled: state.enabled, policy: state.policy, consented: state.accepted, microcreditsPerMinute: "1000000" },
      } });
    }
    assert.equal(name, "accept_editorlm_transcription_consent");
    state.decisions++;
    if (state.failWrite) return new Response(null, { status: state.failWrite });
    if (!state.unverified) state.accepted = true;
    return Response.json({ accepted: true, provider: state.badReceipt ? "other" : provider, policy: state.policy });
  } };
  const { EditorLmAccountService } = load("gateway/accountService", {
    vscode, "./serviceDeployment.js": deployment, "./desktopSession.js": session,
  }, globals);
  const account = new EditorLmAccountService({}, () => { state.retired++; controller.abort(); });
  account.getAllowanceSnapshot = async () => ({ accountStatus: state.active ? "active" : "suspended", desktopEdition: state.desktop });
  const { desktopTranscriptionConsent } = load("ui/transcriptionConsent", {
    vscode, "../gateway/desktopSession.js": session, "../gateway/serviceDeployment.js": deployment,
    "./interfaceLocale.js": { getInterfaceLocale: () => locale, onInterfaceLocaleChanged: (listener: () => void) => {
      assert.equal(languageListener, undefined);
      languageListener = listener;
      return { dispose: () => { languageListener = undefined; } };
    } },
    "../core/usageConsent.js": { hasUsageConsent: async () => state.consent },
    "../capabilities/projectState.js": { readProjectCapabilitiesOptional: async () => ({ hosts: [state.project] }) },
    "../transcription/transcriptionTools.js": { isCurrentTranscriptionSource: async () => state.source },
  }, { ...globals, AbortSignal: { timeout: () => expiry.signal, any: (signals: AbortSignal[]) => AbortSignal.any(signals) } });
  const ask = desktopTranscriptionConsent(account);
  const request = (authorization = true, signal = controller.signal) => ask({ projectRoot: "/p", sourceId: "sample", sourcePath: "sources/voice.wav", provider,
    signal, authorized: authorization ? async () => state.access : undefined, mediaSha256: "a".repeat(64) });
  return { request, state, calls, links, controller, workspace, window, env, account, other, deployment,
    changeLocale: (next: string) => { if (locale !== next) { locale = next; languageListener?.(); } },
    pendingLocale: () => !!languageListener,
    expire: () => expiry.abort(), resetDeadline: () => { expiry = new AbortController(); } };
}

for (const provider of ["openai", "azure"] as const) {
  test(`${provider} permission is provider specific, checked before and after the native decision and reused only by status`, async () => {
    const { request, state, calls } = fixture(provider, provider === "azure");
    assert.equal(await request(), true);
    assert.equal(await request(), true);
    assert.equal(state.prompts, 1);
    assert.equal(state.decisions, 1);
    assert.match(state.detail, provider === "openai" ? /OpenAI.*only the audio.*future requests.*policy changes.*encrypted.*72 hours/ :
      /Microsoft Azure Speech.*only the audio.*future requests.*policy changes.*encrypted.*72 hours/);
    assert.doesNotMatch(state.detail, /price|charge|credit|מחיר|עלות|חיוב/i);
    assert.deepEqual(calls.map(row => row.body), ["{}", "{}", JSON.stringify({ p_provider: provider, p_policy: state.policy }), "{}", "{}"]);
    assert(calls.every(row => row.method === "POST" && row.redirect === "error" && !row.body.includes("voice")));
  });
}
type Fixture = ReturnType<typeof fixture>;
const blocked: Record<string, (f: Fixture) => void> = {
  cancel: f => { f.state.decision = "cancel"; },
  dismiss: f => { f.state.decision = ""; },
  "matching text": f => { f.state.decision = "text"; },
  "forged object": f => { f.state.decision = "copy"; },
  "session owner": f => { f.state.owner = f.other; f.state.subject = f.other; },
  "token owner": f => { f.state.subject = f.other; },
  "missing broker": f => { f.env.EDITORLM_DESKTOP_SESSION_FILE = ""; },
  "expired token": f => { f.state.expired = true; },
  "dialog expired": f => { f.state.timeout = true; },
  abort: f => { f.controller.abort(); },
  "cancel on dispose": f => { f.account.dispose(); },
  "workspace replaced": f => { f.workspace.workspaceFolders[0].uri.fsPath = "/different"; },
  "trust lost": f => { f.workspace.isTrusted = false; },
  "window hidden": f => { f.window.state.focused = false; },
  "project modified": f => { f.state.project = "B"; },
  "source replaced": f => { f.state.source = false; },
  "late source change": f => { f.state.onLatest = () => { f.state.source = false; }; },
  "agent revoked": f => { f.state.access = false; },
  "usage revoked": f => { f.state.consent = false; },
  "suspended account": f => { f.state.active = false; },
  "desktop access revoked": f => { f.state.desktop = false; },
  "provider disabled": f => { f.state.enabled = false; },
  "policy revised": f => { f.state.policy = "audio-v1:openai:2"; },
  "other policy": f => { f.state.policy = "audio-v1:azure:1"; },
  "failed recheck": f => { f.state.failRead = true; },
};
for (const [name, mutate] of Object.entries(blocked)) {
  test(`First-use approval cannot survive ${name}`, async () => {
    const f = fixture();
    f.state.onPrompt = () => mutate(f);
    assert.equal(await f.request(), false);
    assert.equal(f.state.prompts, 1);
    assert.equal(f.state.decisions, 0);
    assert.deepEqual(f.links, []);
  });
}
test("A native modal may return focus shortly after the decision. Every other check still applies", async () => {
  for (const state of ["same", "source", "cancel", "authorization", "policy", "window"]) {
    const f = fixture();
    f.state.onPrompt = () => {
      f.window.state.focused = false;
      setImmediate(() => {
        if (state === "source") f.state.source = false;
        if (state === "cancel") f.controller.abort();
        if (state === "authorization") f.state.access = false;
        if (state === "policy") f.state.policy = "audio-v1:openai:2";
        if (state === "window") f.workspace.workspaceFolders = [];
        f.window.returned?.();
      });
    };
    assert.equal(await f.request(), state === "same");
    assert.equal(f.state.prompts, 1);
    assert.equal(f.state.decisions, state === "same" ? 1 : 0);
    assert.equal(f.window.returned, undefined);
  }
});


for (const dialog of ["approval", "account link"] as const) for (const reason of ["timeout", "abort"] as const) {
  test(`An unanswered ${dialog} releases its lock on ${reason} and ignores its late answer`, async () => {
    const f = fixture();
    let answer!: () => void;
    const hold = (item: unknown) => new Promise(resolve => { answer = () => resolve(item); });
    const { showWarningMessage, showInformationMessage } = f.window;
    if (dialog === "approval") f.window.showWarningMessage = async (_t, _o, yes) => hold(yes);
    else { f.state.failRead = true; f.window.showInformationMessage = async (_, item) => hold(item); }
    const first = f.request();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof answer, "function");
    assert.equal(await f.request(), false, "one unresolved choice per controller");
    if (reason === "abort") f.controller.abort();
    else f.expire();
    assert.equal(await Promise.race([first, new Promise(resolve => setImmediate(() => resolve("still waiting")))]), false);
    f.window.showWarningMessage = showWarningMessage;
    f.window.showInformationMessage = showInformationMessage;
    f.state.failRead = false;
    f.state.decision = "cancel";
    f.resetDeadline();
    assert.equal(await f.request(true, new AbortController().signal), false);
    assert.equal(f.state.prompts, 1, "a new operation can reach its own decision");
    const calls = f.calls.length;
    answer();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, calls);
    assert.equal(f.state.decisions, 0);
    assert.deepEqual(f.links, []);
  });
}

test("Invalid context cannot present the native decision or fall back to workspace credentials", async () => {
  const unbound = fixture();
  assert.equal(await unbound.request(false), false);
  assert.equal(unbound.state.prompts, 0);
  assert.deepEqual(unbound.calls, []);
  for (const key of ["configured", "access", "active", "consent", "source", "enabled"] as const) {
    const f = fixture(); f.state[key] = false;
    assert.equal(await f.request(), false);
    assert.equal(f.state.prompts, 0);
    assert.equal(f.state.decisions, 0);
  }
});
test("Failure offers only a user-opened, fixed protected account link and never resumes submission", async () => {
  const f = fixture("azure");
  f.state.failRead = true;
  assert.equal(await f.request(), false);
  assert.deepEqual(f.links, []);
  f.state.open = true;
  assert.equal(await f.request(), false);
  assert.deepEqual(f.links, ["https://test.invalid/account/transcription-consent"]);
  assert.equal(f.state.decisions, 0);
});
test("A successful status cannot cross a broker owner change during the first or last read", async () => {
  for (const turn of [1, 3]) {
    const f = fixture();
    f.state.accepted = turn === 1;
    f.state.onStatus = () => {
      if (f.state.status === turn) f.state.subject = f.state.owner = f.other;
    };
    assert.equal(await f.request(), false);
    assert.equal(f.state.decisions, turn === 1 ? 0 : 1);
    assert.deepEqual(f.links, []);
  }
});

test("Safe read refresh is bounded and cannot replay approval or skip verification", async () => {
  const f = fixture();
  f.state.refresh = true;
  assert.equal(await f.request(), true);
  assert.equal(f.state.renewals, 1);
  assert.equal(f.state.decisions, 1);
  for (const row of [{ failWrite: 401 }, { failWrite: 503 }, { badReceipt: true }, { unverified: true }]) {
    const bad = fixture();
    Object.assign(bad.state, row);
    assert.equal(await bad.request(), false);
    assert.equal(bad.state.renewals, 0);
    assert.equal(bad.state.decisions, 1);
  }
});

for (const at of ["start", "token", "admitted", "put token", "renewal"]) {
  test(`A cancelled admission cannot PUT audio even if transport ignores abort at ${at}`, async () => {
    const { deployment, controller } = fixture();
    const { TranscriptionGatewayClient } = load("gateway/transcriptionGatewayClient", { "./serviceDeployment.js": deployment }, {});
    const methods: string[] = [];
    let tokenCount = 0;
    const client = new TranscriptionGatewayClient({
      getActiveAccessToken: async (refresh: boolean) => {
        tokenCount++;
        if (at === "token" || at === "put token" && tokenCount === 2 || at === "renewal" && refresh) controller.abort();
        return "dummy";
      },
    }, async (_: string, init: any) => {
      methods.push(init.method);
      if (at === "admitted") controller.abort();
      if (at === "renewal") return new Response(null, {status:401});
      return Response.json({ status: "admitted", balanceUnit:"microcredits" });
    });
    if (at === "start") controller.abort();
    await assert.rejects(client.submit({ provider:"openai", jobId:"a".repeat(36), bytes:Buffer.of(0) }, controller.signal));
    assert(!methods.includes("PUT"));
    assert.equal(methods.length, at === "start" || at === "token" ? 0 : 1);
  });
}

test("Revalidate permission after admission and token retrieval, including a transport retry", async () => {
  for (const blocked of [1, 3]) {
    const { deployment, controller } = fixture();
    const { TranscriptionGatewayClient } = load("gateway/transcriptionGatewayClient", { "./serviceDeployment.js": deployment }, {});
    const events: string[] = [];
    const client = new TranscriptionGatewayClient({
      getActiveAccessToken: async (refresh: boolean) => { events.push(refresh ? "refresh" : "token"); return "dummy"; },
    }, async (_: string, init: any) => {
      events.push(init.method);
      return init.method === "PUT" ? new Response(null, {status:401}) :
        Response.json({ status: "admitted", balanceUnit: "microcredits" });
    });
    let checks = 0;
    await assert.rejects(client.submit({ provider: "openai", jobId: "a".repeat(36), bytes: Buffer.of(0) },
      controller.signal, async () => { events.push("check"); if (++checks === blocked) throw Error("revoked"); }));
    assert.deepEqual(events, ["token", "POST", "token", "check", ...(blocked === 1 ? [] : ["token", "check", "PUT", "refresh", "POST", "token", "check"])]);
  }
});

for (const scenario of ["401", "token rotated", "change during check", "different owner", "denied", "aborted", "revoked", "second 401", "changed twice", "admission 401"] as const) {
  test(`Audio always requires admission under the exact current authorization: ${scenario}`, async () => {
    const { deployment, controller } = fixture();
    const { TranscriptionGatewayClient } = load("gateway/transcriptionGatewayClient", { "./serviceDeployment.js": deployment }, {});
    const token = (n: number) => "mock." + Buffer.from(JSON.stringify({sub: scenario === "different owner" && n ? "other" : "owner"})).toString("base64url") + "." + n;
    const id = "a".repeat(36);
    const methods: string[] = [];
    let identity = 0, checks = 0, refreshes = 0;
    const client = new TranscriptionGatewayClient({
      getActiveAccessToken: async (refresh: boolean) => {
        if (refresh) { refreshes++; identity++; }
        return token(identity);
      },
    }, async (url: string, init: any) => {
      const admission = init.method === "POST";
      assert.equal(url, "https://test.invalid/editorlm-transcription/v1/transcriptions/" + id + (admission ? "/admission" : ""));
      assert.equal(init.headers["X-Transcription-Provider"], "azure");
      assert.equal(init.headers.Authorization, "Bearer " + token(identity));
      methods.push(init.method + identity);
      if (admission) {
        assert.equal(init.body, undefined);
        if (!identity && scenario === "admission 401") return new Response(null, { status: 401 });
        if (identity && scenario === "denied") return Response.json({code:"transcription_consent_required"}, {status:403});
        if (identity && scenario === "aborted") controller.abort();
        if (scenario === "token rotated" && !identity || scenario === "changed twice") identity++;
        return Response.json({status:"admitted",balanceUnit:"microcredits"});
      }
      assert.equal(init.body.length, 1);
      if (!identity || scenario === "second 401") return new Response(null, {status:401});
      return Response.json({status:"running"});
    });
    const send = client.submit({provider:"azure",jobId:id,bytes:Buffer.of(0)}, controller.signal, async () => {
      checks++;
      if (scenario === "change during check" && !identity) identity++;
      if (scenario === "revoked" && identity) throw Error("revoked");
    });
    if (["different owner", "denied", "aborted", "revoked", "second 401", "changed twice"].includes(scenario)) {
      await assert.rejects(send, (error: any) => {
        if (scenario === "denied") assert.equal(error.code, "transcription_consent_required");
        if (scenario === "second 401") assert.equal(error.retryable, false);
        return true;
      });
    } else assert.equal((await send).status, "running");
    const rotated = ["token rotated","change during check","changed twice"].includes(scenario);
    assert.deepEqual(methods, [
      "POST0", ...(rotated || scenario === "admission 401" ? [] : ["PUT0"]),
      ...(scenario === "different owner" ? [] : ["POST1"]),
      ...(["different owner", "denied", "aborted", "revoked", "changed twice"].includes(scenario) ? [] : ["PUT1"]),
    ]);
    assert.equal(refreshes, rotated ? 0 : 1);
    assert(checks >= methods.filter(m => m.startsWith("PUT")).length);
  });
}

test("Losing local access during the final broker check prevents upload even with unchanged credentials", async () => {
  const { deployment, controller } = fixture();
  const { TranscriptionGatewayClient } = load("gateway/transcriptionGatewayClient", { "./serviceDeployment.js": deployment }, {});
  let reads = 0;
  const methods: string[] = [];
  const client = new TranscriptionGatewayClient({
    getActiveAccessToken: async () => { reads++; return "fixed"; },
  }, async (_: string, init: any) => {
    methods.push(init.method);
    return Response.json(init.method === "PUT" ? {status:"running"} : {status:"admitted",balanceUnit:"microcredits"});
  });
  await assert.rejects(client.submit({provider:"openai",jobId:"b".repeat(36),bytes:Buffer.of(0)}, controller.signal,
    async () => { if (reads >= 3) throw Error("revoked"); }), /revoked/);
  assert.deepEqual(methods, ["POST"]);
});


test("Only final job or upload responses establish a definitive audio rejection", async () => {
  for (const operation of ["poll", "put", "admission", "ack", "rates"]) {
    for (const status of [400, 403, 408, 409, 415, 422, 429, 500, 503]) {
      const { deployment } = fixture();
      const { TranscriptionGatewayClient } = load("gateway/transcriptionGatewayClient", { "./serviceDeployment.js": deployment }, {});
      const jobId = "b".repeat(36);
      const requests: string[] = [];
      const client = new TranscriptionGatewayClient({ getActiveAccessToken: async () => "unchanged" },
        async (url: string, init: any) => {
          requests.push(init.method);
          if (operation === "put" && url.endsWith("/admission")) return Response.json({status:"admitted", balanceUnit:"microcredits"});
          return Response.json({code:"transcription_audio_rejected"}, {status});
        });
      const response = operation === "poll" ? client.poll(jobId) : operation === "ack" ? client.acknowledge(jobId, "a".repeat(64)) :
        operation === "rates" ? client.creditRates() : client.submit({provider:"azure", jobId, bytes:Buffer.of(0)});
      const final = operation === "poll" && status === 422 || operation === "put" && [400,415,422].includes(status);
      await assert.rejects(response, (error: any) => {
        assert.equal(error.code, final ? "transcription_audio_rejected" : "transcription_unavailable", operation + " " + status);
        assert.equal(error.retryable, !final);
        return true;
      });
      assert.deepEqual(requests, operation === "put" ? ["POST", "PUT"] : [operation === "poll" || operation === "rates" ? "GET" : "POST"]);
    }
  }
});

// Exercise the compiled Desktop account service, real gateway client, request lock and on-disk job journal
// together. Only the broker, transport and audio extraction are synthetic.
for (const phase of ["permission lost", "access unavailable", "audio rejected", "conflicting reply", "lost response"] as const) {
  test(`Provider recovery records an uncertain upload only at dispatch: ${phase}`, async () => {
    const root = await fs.mkdtemp(join(tmpdir(), "elm-dispatch-"));
    const source = "sources/fixture.webm";
    const { account, deployment } = fixture();
    const { TranscriptionGatewayClient } = load("gateway/transcriptionGatewayClient", { "./serviceDeployment.js": deployment }, {});
    const puts: string[] = [], admissions: string[] = [];
    let startQuote!: (signal: AbortSignal) => void, releaseQuote!: () => void, quotes = 0;
    const waitingForPrice = new Promise<AbortSignal>(resolve => { startQuote = resolve; });
    let active = true, readsAfterAdmission = 0, markerAtPut: boolean | undefined;
    try {
      await initializeTestProject(root);
      await fs.writeFile(join(root, source), "fixture media");
      await processExistingBasicTextSources(root);
      const row = (await readSourceRegistry(root)).sources[source]!;
      const id = recordingId({ sourceId: row.sourceId!, mediaSha256: row.sourceSha256!, provider: "openai" });
      const journal = join(transcriptionDirectory(root, id), "piece-00000.json");
      const marker = async () => {
        try { return JSON.parse(await fs.readFile(journal, "utf8")).remotePossible; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
      };
      const client = new TranscriptionGatewayClient({
        getActiveAccessToken: async (refresh: boolean) => {
          const token = await account.getTranscriptionAccessToken(refresh);
          if (admissions.at(-1) === "openai" && ++readsAfterAdmission === 2) {
            if (phase === "permission lost") active = false;
            if (phase === "access unavailable") throw Error("session unavailable");
          }
          return token;
        },
      }, async (url: string, init: any) => {
        if (url.endsWith("/v1/status")) {
          quotes++;
          startQuote(init.signal);
          return new Promise<Response>((resolve, reject) => {
            releaseQuote = () => resolve(Response.json({balanceUnit:"microcredits",providers:{openai:{enabled:false},azure:{enabled:false}}}));
            init.signal.addEventListener("abort", () => reject(init.signal.reason), {once:true});
          });
        }
        if (init.method === "GET") return Response.json({code:"transcription_request_not_found"}, {status:404});
        const provider = init.headers["X-Transcription-Provider"];
        if (url.endsWith("/admission")) {
          admissions.push(provider);
          return Response.json({status:"admitted", balanceUnit:"microcredits"});
        }
        if (url.endsWith("/ack")) return Response.json({status:"acknowledged"});
        puts.push(provider);
        if (provider === "openai") {
          markerAtPut = await marker();
          if (phase === "audio rejected" || phase === "conflicting reply")
            return Response.json({ code: "transcription_audio_rejected" }, { status: phase === "audio rejected" ? 415 : 503 });
          throw Error("lost transport reply");
        }
        return Response.json({status:"succeeded", result:{ phrases:[{text:"test fixture"}] }, resultSha256:"a".repeat(64)});
      });
      configureTranscription(client, new AudioExtractor(async args => {
        if (args.includes("flac")) await fs.writeFile(args.at(-1)!, "synthetic");
        if (args.includes("flac") || args.some(arg => arg.startsWith("silencedetect"))) return {code:0, stderr:""};
        return {code:1, stderr:"Duration: 00:00:08.00, start: 0\n  Stream #0:0: Audio: opus, 48000 Hz\n"};
      }), {accountRevision: () => account.transcriptionAccountRevision});
      const service = new ManagedToolService(root, async () => {});
      const attempt = await service.transcribeSource(source, {provider:"openai", authorized:async () => active}) as {status:string;resumeId?:string};
      assert.equal(attempt.status, phase === "permission lost" ? "cancelled" : phase === "audio rejected" ? "failed" : "pending");
      if (phase === "audio rejected") assert.equal((attempt as {code?:string}).code, "transcription_audio_rejected");
      assert.equal(readsAfterAdmission, 2);
      const uncertain = phase === "lost response" || phase === "conflicting reply";
      const attempted = uncertain || phase === "audio rejected";
      assert.deepEqual(puts, attempted ? ["openai"] : []);
      assert.equal(markerAtPut, attempted ? true : undefined);
      const saved = await marker();
      if (phase === "access unavailable" || phase === "audio rejected") assert.equal(saved, false);
      active = true;
      if (attempt.status === "pending") {
        assert.ok(attempt.resumeId);
        const stop = await service.transcribeSource(source, { provider:"openai", cancel:true, resumeId:attempt.resumeId }) as {status:string};
        assert.equal(stop.status, "cancelled");
      }
      const alternate = await service.transcribeSource(source, {provider:"azure"}) as {status:string};
      assert.deepEqual({ remotePossible: saved === true, status: alternate.status },
        { remotePossible: uncertain, status: uncertain ? "comparison_required" : "transcribed" });
      assert.deepEqual(admissions, uncertain ? ["openai"] : ["openai","azure"]);
      assert.deepEqual(puts, phase === "audio rejected" ? ["openai","azure"] : [uncertain ? "openai" : "azure"]);
      assert.equal(quotes, 0, "ordinary transcription never asks for a price");
      if (phase === "access unavailable") {
        // The active Azure transcript exists. Only the explicit comparison may request prices.
        const cancelled = new AbortController();
        const quote = service.transcribeSource(source, { provider:"openai", purpose:"comparison", signal:cancelled.signal });
        const signal = await Promise.race([waitingForPrice, quote.then(() => undefined)]);
        cancelled.abort();
        const interrupted = signal?.aborted;
        releaseQuote?.();
        assert.equal((await quote as {status:string}).status, "cancelled");
        assert.equal(quotes, 1);
        assert.equal(interrupted, true, "cancel must reach the in-flight comparison price request");
        assert.deepEqual(puts, ["azure"]);
      }
    } finally {
      configureTranscription(undefined);
      disposeSourceProcessingQueues();
      await fs.rm(root, {recursive:true, force:true});
    }
  });
}

test("transcription approval uses localized controls with one unchanged English privacy policy in every language", async () => {
  const details = new Set<string>();
  for (const [locale, question, allow, cancel, link] of [
    ["en", "Allow transcription", "Allow and continue", "Cancel", "Review permissions in account"],
    ["fr", "Autoriser la transcription", "Autoriser et continuer", "Annuler", "Vérifier les autorisations du compte"],
    ["es", "¿Permitir la transcripción", "Permitir y continuar", "Cancelar", "Revisar permisos de la cuenta"],
    ["ar", "هل تسمح", "السماح والمتابعة", "إلغاء", "مراجعة أذونات الحساب"],
    ["he", "לאפשר תמלול", "אישור והמשך", "ביטול", "בדיקת הרשאות בחשבון"],
  ]) {
    const f = fixture("azure");
    f.changeLocale(locale);
    f.state.decision = "cancel";
    assert.equal(await f.request(), false);
    assert.equal(f.pendingLocale(), false);
    assert(f.state.title.startsWith(question));
    assert.match(f.state.title, /Microsoft Azure Speech/);
    assert.equal(f.state.allow, allow);
    assert.equal(f.state.cancel, cancel);
    details.add(f.state.detail.slice(f.state.title.length));
    f.state.failRead = true;
    assert.equal(await f.request(), false);
    assert.equal(f.state.linkLabel, link);
    assert.match(f.state.info, /Microsoft Azure Speech/);
    assert.equal(f.state.decisions, 0);
    assert.deepEqual(f.links, []);
  }
  assert.equal(details.size, 1);
  assert.match([...details][0], /only the audio.*future requests.*72 hours/);
});

test("changing language A to B to A retires the pending decision or account link, even with a late response", async () => {
  for (const fallback of [false, true]) {
    const f = fixture();
    let complete!: () => void;
    let opened!: () => void;
    const shown = new Promise<void>(resolve => { opened = resolve; });
    f.state.failRead = fallback;
    const delay = (item: any): Promise<any> => new Promise(resolve => {
      complete = () => resolve(item);
      opened();
    });
    if (fallback) f.window.showInformationMessage = async (_, item) => delay(item);
    else f.window.showWarningMessage = async (_, options, yes) => delay(yes);
    const waiting = f.request();
    await shown;
    assert(f.pendingLocale());
    f.changeLocale("fr");
    f.changeLocale("en");
    assert.equal(await waiting, false);
    assert.equal(f.pendingLocale(), false);
    complete();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.state.decisions, 0);
    assert.deepEqual(f.links, []);
    assert.equal(f.calls.length, 1);
  }
});
