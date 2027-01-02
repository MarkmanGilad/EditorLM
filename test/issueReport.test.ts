import test from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { secureSecretMatch } from "../src/integrations/bridgeSecurity.js";
import { isAgentHost } from "../src/core/agentHosts.js";
import * as desktopMessages from "../src/ui/desktopMessages.js";
import { locales } from "../src/ui/interfaceLocale.js";
import assert from "node:assert/strict";
import { IssueApproval } from "../src/mcp/issueApproval.js";
import { issueQuestion, issueCategories, issueErrorCodes, approvedSupportOrigin, buildIssueReport, IssueReports, issueReportEnvironment, redactIssueText, type IssueConsent, type IssueFetch } from "../src/shared/issueReport.js";
import { editorLmMcpTools } from "../src/integrations/codexMcpConfig.js";

const env = { appVersion: "2.7.49", agentHost: "codex", osFamily: "windows" as const, osVersion: "10.0.26000", arch: "x64" };
const context = { category: "save", language: "he", errorCode: "EPERM" };
const savedReport = { title: "Saving a file failed", description: "EditorLM could not complete the operation.",
  failedAction: "Saving a file", errorCode: "EPERM", ...env };
const origin = "https://test-account.editorlm.com";
const ok = () => Response.json({ status: "received", supportNumber: "ELM-ABCD-2345", delivery: "pending" }, { status: 201 });

test("support URLs allow only installed, explicit account origins and reports have no automatic approval registration", () => {
  assert.equal(approvedSupportOrigin(origin), origin);
  for (const url of ["https://app.editorlm.com", "https://customer.editorlm.com", origin + "/demo", origin + "@example.org", origin + ".example.org", "http://account.editorlm.com"]) {
    assert.equal(approvedSupportOrigin(url), undefined);
  }
  assert.ok(!editorLmMcpTools.some(tool => tool.endsWith("_issue_report")));
});

test("closed reporting rejects free text, including names, paths, contact details and credentials", () => {
  const raw = ["בC:\\Users\\Private User\\My case.pdf", "ב/Users/private/Documents/a.txt", "work/Private document.pptx",
    "\\\\files\\private\\case.docx", "secret@example.org", "token=supersecret", "Bearer ghp_" + "z".repeat(30),
    "https://private.invalid/?token=xyz", "קוד אימות 0000-0000", "סיסמה: פלא", "192.168.10.1", "050-0000000",
    "Authorization: Basic data", "Cookie: private=1; extra=another", "סודי.docx", "טקסט\u202e עברי"].join("\n");
  const safe = redactIssueText(raw);
  assert.doesNotMatch(safe, /private|secret@|supersecret|ghp_|xyz|0000|פלא|192|Basic|another|סודי|\u202e/i);
  assert.equal(safe, "");
  for (const key of ["title", "description", "category", "language", "errorCode", "failedAction", "OS", "arch", "agentHost", "appVersion", "osFamily", "osVersion"]) {
    for (const value of [raw, "PrivatePerson", "הערת משתמש", "123456789", "__proto__", "constructor", null, {}, false, ["save"]]) {
      assert.throws(() => buildIssueReport({ ...context, [key]: value }, env), { code: "invalid_tool_request" });
    }
  }
  const hostile = { appVersion: "2.8.0-privateOwner", agentHost: "codex-privateOwner",
    osFamily: "privateOwner", osVersion: "6.8.4-privateOwner", arch: "x64-privateOwner", title: "privateOwner", cookie: raw };
  const report = buildIssueReport(context, hostile as typeof env);
  assert.deepEqual(report, { ...savedReport, appVersion: "unknown", agentHost: "unknown", arch: "unknown", osFamily: "unknown", osVersion: "unknown" });
  for (const code of ["source_index_failed", "source_ocr_failed", "account_unavailable", "update_failed"]) {
    assert.equal(buildIssueReport({ category: "other", errorCode: code }, env).errorCode, code);
  }
  for (const category of issueCategories) for (const errorCode of issueErrorCodes) {
    const { title, description, failedAction } = buildIssueReport({ category, errorCode }, env);
    assert.ok(title && title.length <= 140 && description && description.length <= 600 && failedAction && failedAction.length <= 100);
  }
  assert.deepEqual(buildIssueReport(context, env), savedReport);
  for (const extra of [{ url: origin }, { credentials: "none" }, { errorCode: "x=y" }, { errorCode: "f".repeat(48) }, { rawLog: "x" }]) {
    assert.throws(() => buildIssueReport({ ...context, ...extra }, env), { code: "invalid_tool_request" });
  }
});

test("restricted-mode bridge explains the block in the report language without sending or disclosing the error", async () => {
  for (const report of [context, { category: "save", language: "en" }]) {
    let posts = 0;
    const fallback = new IssueApproval(() => assert.fail("unexpected host request"), async () => {
      throw Object.assign(Error("private workspace path"), { code: "workspace_trust_required" });
    });
    fallback.initialize({ capabilities: {} });
    const reports = new IssueReports(env, summary => fallback.request(summary), async () => { posts++; return ok(); }, Date.now, origin);
    const draft = reports.prepare(report);
    const result = await reports.submit(draft.report_id, draft.content_sha256);
    assert.equal(result.status, "not_sent");
    assert.equal(result.reason, "workspace_trust_required");
    assert.doesNotMatch(JSON.stringify(result), /formUrl|טופס|support form|https?:/);
    assert.match(result.message ?? "", report === context ? /מצב מוגבל/ : /Restricted Mode/);
    assert.doesNotMatch(JSON.stringify(result), /private workspace path/);
    assert.equal(posts, 0);
    reports.clear();
  }
});

test("preparing, rejecting a changed draft, cancelling and reusing an expired or cross-session ID never send", async () => {
  let now = 1000, calls = 0;
  const session = () => new IssueReports(env, async () => { calls++; return "accept"; }, async () => { calls++; return ok(); }, () => now, origin);
  const reports = session();
  const d = reports.prepare(context);
  assert.equal(calls, 0);
  await assert.rejects(reports.submit(d.report_id, "a".repeat(64)), { code: "issue_report_changed" });
  await assert.rejects(session().submit(d.report_id, d.content_sha256), { code: "issue_report_not_found" });
  assert.equal((await reports.submit(d.report_id, d.content_sha256, true)).status, "cancelled");
  await assert.rejects(reports.submit(d.report_id, d.content_sha256), { code: "issue_report_not_found" });
  const next = reports.prepare(context);
  now += 7 * 24 * 3600000;
  await assert.rejects(reports.submit(next.report_id, next.content_sha256), { code: "issue_report_not_found" });
  assert.equal(calls, 0);
});

test("decline, cancelled requests, broken or missing confirmation cannot send", async () => {
  for (const mode of ["decline", "cancel", "throw", "unavailable"]) {
    const stop = new AbortController();
    let calls = 0;
    const reports = new IssueReports(env, async () => {
      if (mode === "throw") throw Error("offline");
      if (mode === "cancel") { stop.abort(); return "accept"; }
      return mode as IssueConsent;
    }, async () => { calls++; return ok(); }, Date.now, origin);
    const d = reports.prepare(context);
    const reply = await reports.submit(d.report_id, d.content_sha256, false, stop.signal);
    assert.equal(calls, 0);
    await assert.rejects(reports.submit(d.report_id, d.content_sha256), { code: "issue_report_not_found" });
    if (mode === "decline" || mode === "cancel") assert.equal(reply.status, "cancelled");
    else { assert.equal(reply.status, "not_sent"); assert.equal(reply.reason, "approval_unavailable"); }
  }
});

test("the first successful receipt clears the draft and a lost response retries exactly one approved attempt", async () => {
  const requests: string[] = [];
  let approvals = 0;
  const send: IssueFetch = async (url, options) => {
    assert.equal(url, origin + "/api/support/reports");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(Object.keys(options.headers!).sort(), ["accept", "cache-control", "content-type"]);
    requests.push(String(options.body));
    if (requests.length === 1) throw Error("lost reply");
    return ok();
  };
  const reports = new IssueReports(env, async summary => {
    assert.equal(summary, issueQuestion.he);
    approvals++;
    return "accept";
  }, send, Date.now, origin);
  const d = reports.prepare(context);
  assert.equal(d.summary, issueQuestion.he);
  const inspect = () => reports.submit(d.report_id, d.content_sha256, false, undefined, true);
  await assert.rejects(reports.submit(d.report_id, d.content_sha256, true, undefined, true), { code: "invalid_tool_request" });
  const details = await inspect();
  assert.equal(details.status, "details");
  assert.match(details.notice, /אקראי.*אינו מזהה משתמש/);
  assert.equal(createHash("sha256").update(JSON.stringify(details.payload)).digest("hex"), d.content_sha256);
  assert.deepEqual(details.payload.report, savedReport);
  assert.match(details.payload.attemptId, /^[0-9a-f]{64}$/);
  const snapshot = JSON.stringify(details.payload);
  details.payload.report.title = "private local mutation";
  assert.equal(approvals, 0);
  assert.deepEqual(requests, []);
  const submit = () => reports.submit(d.report_id, d.content_sha256);
  assert.equal((await submit()).status, "unconfirmed");
  assert.deepEqual(await submit(), { status: "received", supportNumber: "ELM-ABCD-2345", delivery: "pending" });
  assert.equal(approvals, 1);
  assert.equal(requests[0], requests[1]);
  assert.equal(requests[0], snapshot);
  const payload = JSON.parse(requests[0]);
  assert.deepEqual(Object.keys(payload).sort(), ["attemptId", "channel", "report"]);
  assert.deepEqual(payload.report, savedReport);
  await assert.rejects(submit(), { code: "issue_report_not_found" });
});

test("responses must confirm a valid support number within the byte budget", async () => {
  for (const [response, expected] of [
    [new Response("x".repeat(4097)), "unconfirmed"], [new Response(null), "unconfirmed"],
    [Response.json({ status: "received", supportNumber: "fake" }), "unconfirmed"], [Response.json({ supportNumber: "ELM-ABCD-2345" }), "unconfirmed"],
    [new Response(null, { status: 503 }), "unconfirmed"], [new Response(null, { status: 429 }), "not_sent"],
  ] as const) {
    const session = new IssueReports(env, async () => "accept", async () => response, Date.now, origin);
    const draft = session.prepare(context);
    assert.equal((await session.submit(draft.report_id, draft.content_sha256)).status, expected);
  }
});

test("host confirmation accepts only a matching form response with a deliberate choice", async () => {
  let last: any;
  const approval = new IssueApproval(request => { last = request; }, async () => "unavailable");
  assert.equal(await approval.request("test"), "unavailable");
  approval.initialize({ capabilities: { elicitation: { url: {} } } });
  assert.equal(await approval.request("test"), "unavailable");
  approval.initialize({ capabilities: { elicitation: { form: {} } } });
  for (const value of [undefined, false, "true", true]) {
    const waiting = approval.request(issueQuestion.he);
    assert.equal(last.params.message, issueQuestion.he);
    assert.equal(last.params.requestedSchema.properties.send.default, false);
    approval.respond({ id: "different", result: { action: "accept", content: { send: true } } });
    approval.respond({ id: last.id, result: { action: "accept", content: { send: value } } });
    assert.equal(await waiting, value === true ? "accept" : "decline");
  }
  const waiting = approval.request(issueQuestion.en);
  approval.cancel();
  assert.equal(await waiting, "decline");
});

test("a report exposes only the issue to the agent and restricts automatic metadata", () => {
  const bad = issueReportEnvironment("private_user", "user_cookie", "unknown");
  assert.deepEqual([bad.appVersion, bad.agentHost, bad.osVersion], ["unknown", "unknown", "unknown"]);
  const current = issueReportEnvironment("2.7.49", "codex", "linux");
  assert.match(current.osVersion, /^(unknown|\d{1,6}(\.\d{1,6}){0,2})$/);
  assert.equal(current.appVersion, "2.7.49");
  const session = new IssueReports(env, async () => "decline", async () => ok(), Date.now, origin);
  const draft = session.prepare(context);
  assert.doesNotMatch(draft.summary, /2\.7\.49|10\.0\.26000|windows|codex|x64/);
  session.clear();
});

test("both approval paths show one line only and never turn silence or stale responses into consent", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const language of ["he", "en"] as const) {
    const question = issueQuestion[language];
    assert.match(question, language === "en" ? /technical information only.*personal details.*documents or chats/ : /מידע טכני בלבד.*פרטים אישיים.*מהמסמכים ומהשיחה/);
    assert.doesNotMatch(question, /\n|EPERM|codex|Windows|attempt|מזהה/);
    let last: any, requests = 0, sent = 0;
    const approval = new IssueApproval(request => { last = request; }, async text => {
      requests++;
      assert.equal(text, question);
      return "decline";
    });
    assert.equal(await approval.request("private stale summary"), "unavailable");
    assert.equal(await approval.request(question), "decline");
    assert.equal(requests, 1);
    approval.initialize({ capabilities: { elicitation: {} } });
    const reports = new IssueReports(env, text => approval.request(text), async () => { sent++; return ok(); }, Date.now, origin);
    const d = reports.prepare({ category: "other", language });
    const result = reports.submit(d.report_id, d.content_sha256);
    assert.equal(last.params.message, question);
    t.mock.timers.tick(90_000);
    approval.respond({ id: last.id, result: { action: "accept", content: { send: true } } });
    assert.equal((await result).status, "cancelled");
    await assert.rejects(reports.submit(d.report_id, d.content_sha256), { code: "issue_report_not_found" });
    assert.equal(sent, 0);
    reports.clear();
  }
});

test("native bridge accepts only the two fixed requests and shows the privacy question in the current interface language", async () => {
  const compiled = await readFile("out/src/integrations/editorLmBridge.js", "utf8");
  const start = compiled.indexOf("async function handleBridgeLine(");
  const end = compiled.indexOf("async function handleWorkspaceBridgeRequest(", start);
  assert.ok(start >= 0 && end > start);
  const workspace = { isTrusted: true, workspaceFolders: [{ uri: { fsPath: "fixture" } }] };
  const questions = {
    ...issueQuestion,
    fr: "Envoyer un rapport sur ce problème ? Il ne contient que des informations techniques, sans données personnelles ni contenu des documents ou des conversations.",
    es: "¿Enviar un informe sobre este problema? Solo incluye información técnica, sin datos personales ni contenido de documentos o conversaciones.",
    ar: "هل تريد إرسال تقرير عن هذه المشكلة؟ يتضمن التقرير معلومات تقنية فقط، من دون بيانات شخصية أو محتوى المستندات أو المحادثات.",
  };
  const shown = new Map<string, string>();
  let locale = "en", allow = false, prompts = 0;
  let changed: (() => void) | undefined;
  let switchDuringPrompt = false;
  const handle = runInNewContext(`${compiled.slice(start, end)}; handleBridgeLine`, {
    desktopMessages_js_1: desktopMessages,
    interfaceLocale_js_1: {getInterfaceLocale: () => locale, onInterfaceLocaleChanged: (fn: () => void) => {
      changed = fn;
      return {dispose() { changed = undefined; }};
    }},
    vscode: { workspace, window: { showInformationMessage: async (message: string, options: {modal: boolean}, action: string) => {
      if (shown.has(locale)) assert.equal(message, shown.get(locale));
      shown.set(locale, message);
      assert.equal(options.modal, true);
      assert.deepEqual(Object.keys(options), ["modal"]);
      assert.equal(action, desktopMessages.desktopText(locale, "sendReport"));
      if (switchDuringPrompt) changed?.();
      prompts++;
      return allow ? action : undefined;
    } } },
    cloudIdleSession_js_1: { cloudIdleSession: () => undefined },
    bridgeSecurity_js_1: { secureSecretMatch }, codedError: (code: string) => Error(code),
    workspaceIdentity_js_1: { sameWorkspace: (a: string, b: string) => a === b },
    projectState_js_1: { readProjectCapabilitiesOptional: async () => ({ hosts: ["codex", "claude-code", "github-copilot"] }) },
    issueReport_js_1: { issueQuestion }, agentHosts_js_1: { isAgentHost },
  });
  const request = (host: string, summary: string) => handle(JSON.stringify({
    method: "confirm_issue_report", secret: "fixture-key", projectRoot: "fixture", host, params: { summary },
  }), "fixture-key", {}, { globalState: { get: () => assert.fail("a previous project's language cannot control this prompt") } });
  for (const summary of ["legacy free text", questions.fr, questions.es, questions.ar]) {
    await assert.rejects(request("codex", summary), /invalid_tool_request/);
  }
  await assert.rejects(request("unknown", issueQuestion.en), /invalid_tool_request/);
  workspace.isTrusted = false;
  await assert.rejects(request("codex", issueQuestion.en), /workspace_trust_required/);
  assert.equal(prompts, 0);
  workspace.isTrusted = true;
  for (const host of ["codex", "claude-code", "github-copilot"]) {
    for (locale of locales) {
      for (const summary of [issueQuestion.en, issueQuestion.he]) {
        allow = false;
        assert.equal(await request(host, summary), "decline");
        allow = true;
        assert.equal(await request(host, summary), "accept");
        switchDuringPrompt = true;
        assert.equal(await request(host, summary), "decline");
        switchDuringPrompt = false;
      }
      assert.equal(changed, undefined);
    }
  }
  assert.equal(prompts, 90);
  assert.deepEqual(Object.fromEntries(shown), questions);
});

test("one local language per report, the same two bridge questions and the same technical payload", async () => {
  const expected = {
    en: [/technical information only.*personal details.*documents or chats/, /Ask only once/, /Viewing details/, /Send report/],
    fr: [/informations techniques.*données personnelles.*documents.*conversations/, /une seule fois/, /affichage des détails/i, /Envoyer le rapport/],
    es: [/información técnica.*datos personales.*documentos.*conversaciones/, /una sola vez/, /Ver los detalles/, /Enviar el informe/],
    ar: [/معلومات تقنية فقط.*بيانات شخصية.*المستندات.*المحادثات/, /مرة واحدة/, /عرض التفاصيل/, /إرسال التقرير/],
    he: [/מידע טכני בלבד.*פרטים אישיים.*מהמסמכים ומהשיחה/, /פעם אחת/, /הצגת הפרטים/, /שליחת הדיווח/],
  };
  for (const native of [true, false]) {
    let prompt: any;
    const latestPrompt = () => prompt;
    const bridge: string[] = [];
    const approval = new IssueApproval(request => { prompt = request; }, async summary => { bridge.push(summary); return "decline"; });
    approval.initialize({ capabilities: { elicitation: native ? { form: {} } : { url: {} } } });
    const sent: string[] = [];
    const reports = new IssueReports(env, (...args) => approval.request(...args),
      async (_, options) => { sent.push(String(options.body)); return ok(); }, Date.now, origin);
    for (const language of ["fr-CA", "EN", "en ", "xx", "", "__proto__", "constructor", "document.txt", ["es"], 42, null]) {
      assert.throws(() => reports.prepare({ ...context, language } as typeof context), { code: "invalid_tool_request" });
    }
    const drafts = locales.map(language => ({ language, draft: reports.prepare({ ...context, language }) }));
    for (const { language, draft } of drafts) {
      const [question, advice, notice, title] = expected[language];
      assert.match(draft.summary, question);
      assert.equal(draft.summary, desktopMessages.desktopText(language, "reportQuestion"));
      assert.match(draft.approval, advice);
      assert.match(draft.approval, /show_details=true/);
      const count = sent.length;
      const before = bridge.length;
      const details = await reports.submit(draft.report_id, draft.content_sha256, false, undefined, true);
      assert.equal(details.status, "details");
      assert.match(details.notice, notice);
      assert.deepEqual(Object.keys(details.payload).sort(), ["attemptId", "channel", "report"]);
      assert.deepEqual(details.payload.report, savedReport);
      assert.equal(sent.length, count);
      assert.equal(bridge.length, before);
      assert.equal(latestPrompt(), undefined);
      const waiting = reports.submit(draft.report_id, draft.content_sha256);
      if (native) {
        assert.equal(prompt.params.message, draft.summary);
        const schema = prompt.params.requestedSchema;
        assert.match(schema.properties.send.title, title);
        assert.equal(schema.properties.send.default, false);
        assert.deepEqual(schema.required, ["send"]);
        assert.deepEqual(Object.keys(schema.properties), ["send"]);
        approval.respond({ id: prompt.id, result: { action: "accept", content: { send: true } } });
        assert.equal((await waiting).status, "received");
        assert.equal(bridge.length, before);
        assert.equal(sent.length, count + 1);
        assert.equal(sent.at(-1), JSON.stringify(details.payload));
        prompt = undefined;
        for (const choice of ["cancel", "decline", "unchecked"]) {
          const next = reports.prepare({ ...context, language });
          const stopped = reports.submit(next.report_id, next.content_sha256);
          if (choice === "cancel") approval.cancel();
          else approval.respond({ id: prompt.id, result: { action: choice === "decline" ? "decline" : "accept", content: { send: false } } });
          approval.respond({ id: prompt.id, result: { action: "accept", content: { send: true } } });
          assert.equal((await stopped).status, "cancelled");
          assert.equal(sent.length, count + 1);
          prompt = undefined;
        }
      } else {
        assert.equal((await waiting).status, "cancelled");
        assert.equal(bridge.length, before + 1);
        assert.equal(bridge.at(-1), language === "he" ? issueQuestion.he : issueQuestion.en);
        assert.equal(sent.length, count);
      }
    }
    reports.clear();
  }
});

test("a definitive refusal retires the attempt even after a lost receipt", async () => {
  for (let status = 400; status < 500; status++) {
    if (status === 408) continue;
    for (const lost of [false, true]) {
      const sent: string[] = [];
      let approvals = 0;
      const client = new IssueReports(env, async () => { approvals++; return "accept"; }, async (_url, init) => {
        sent.push(String(init.body));
        if (lost && sent.length === 1) throw Error("missing response");
        return new Response(null, { status });
      }, Date.now, origin);
      const first = client.prepare(context);
      const submit = () => client.submit(first.report_id, first.content_sha256);
      if (lost) assert.equal((await submit()).status, "unconfirmed");
      assert.equal((await submit()).status, "not_sent");
      await assert.rejects(submit(), { code: "issue_report_not_found" });
      assert.equal(approvals, 1);
      assert.equal(sent.length, lost ? 2 : 1);
      assert.equal(new Set(sent).size, 1);
      const next = client.prepare(context);
      assert.equal((await client.submit(next.report_id, next.content_sha256)).status, "not_sent");
      assert.equal(approvals, 2);
      assert.notEqual(JSON.parse(sent[0]).attemptId, JSON.parse(sent.at(-1)!).attemptId);
    }
  }
});

test("ambiguity after one identical retry requires new consent for the same ID, including HTTP 408", async () => {
  for (const status of [408, 503, 0]) {
    let approvals = 0;
    const sent: string[] = [];
    const client = new IssueReports(env, async () => { approvals++; return "accept"; }, async (_url, init) => {
      sent.push(String(init.body));
      if (!status) throw Error("connection lost");
      return new Response(null, { status });
    }, Date.now, origin);
    const draft = client.prepare(context);
    const submit = () => client.submit(draft.report_id, draft.content_sha256);
    const first = await submit();
    assert.equal(first.status, "unconfirmed");
    assert.equal(first.requiresApproval, false);
    const details = await client.submit(draft.report_id, draft.content_sha256, false, undefined, true);
    assert.equal(details.status, "details");
    assert.equal(sent.length, 1);
    const second = await submit();
    assert.equal(second.status, "unconfirmed");
    assert.equal(second.requiresApproval, true);
    assert.equal(approvals, 1);
    assert.deepEqual(sent, [JSON.stringify(details.payload), JSON.stringify(details.payload)]);
    const third = await submit();
    assert.equal(third.status, "unconfirmed");
    assert.equal(third.requiresApproval, true);
    assert.equal(approvals, 2);
    assert.equal(sent.length, 3);
    assert.equal(new Set(sent).size, 1);
    const cancelled = await client.submit(draft.report_id, draft.content_sha256, true);
    assert.deepEqual(cancelled, { status: "cancelled", previouslyAttempted: true });
    await assert.rejects(submit(), { code: "issue_report_not_found" });
  }
});
