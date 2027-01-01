import test from "node:test";
import assert from "node:assert/strict";
import { IssueApproval } from "../src/mcp/issueApproval.js";
import { approvedSupportOrigin, buildIssueReport, IssueReports, issueReportEnvironment, redactIssueText, type IssueConsent, type IssueFetch } from "../src/shared/issueReport.js";
import { editorLmMcpTools } from "../src/integrations/codexMcpConfig.js";

const env = { appVersion: "2.7.49", agentHost: "codex", osFamily: "windows" as const, osVersion: "10.0.26000", arch: "x64" };
const context = { title: "שמירת קובץ", description: "העורך נסגר באמצע שמירה", failedAction: "Save", errorCode: "EPERM" };
const origin = "https://test-account.editorlm.com";
const ok = () => Response.json({ status: "received", supportNumber: "ELM-ABCD-2345", delivery: "pending" }, { status: 201 });

test("support URLs allow only installed, explicit account origins and reports have no automatic approval registration", () => {
  assert.equal(approvedSupportOrigin(origin), origin);
  for (const url of ["https://app.editorlm.com", "https://customer.editorlm.com", origin + "/demo", origin + "@example.org", origin + ".example.org", "http://account.editorlm.com"]) {
    assert.equal(approvedSupportOrigin(url), undefined);
  }
  assert.ok(!editorLmMcpTools.some(tool => tool.endsWith("_issue_report")));
});

test("redact Hebrew and Latin paths, contact details and credentials without attaching project data", () => {
  const raw = ["בC:\\Users\\Private User\\My case.pdf", "ב/Users/private/Documents/a.txt", "work/Private document.pptx",
    "\\\\files\\private\\case.docx", "secret@example.org", "token=supersecret", "Bearer ghp_" + "z".repeat(30),
    "https://private.invalid/?token=xyz", "קוד אימות 0000-0000", "סיסמה: פלא", "192.168.10.1", "050-0000000",
    "Authorization: Basic data", "Cookie: private=1; extra=another", "סודי.docx", "טקסט\u202e עברי"].join("\n");
  const safe = redactIssueText(raw);
  assert.doesNotMatch(safe, /private|secret@|supersecret|ghp_|xyz|0000|פלא|192|Basic|another|סודי|\u202e/i);
  assert.match(safe, /טקסט עברי/);
  assert.deepEqual(buildIssueReport(context, env), { ...context, ...env });
  for (const extra of [{ url: origin }, { credentials: "none" }, { errorCode: "x=y" }, { errorCode: "f".repeat(48) }, { rawLog: "x" }]) {
    assert.throws(() => buildIssueReport({ ...context, ...extra }, env), { code: "invalid_tool_request" });
  }
});

test("restricted-mode bridge explains the block in the report language without sending or disclosing the error", async () => {
  for (const report of [context, { title: "Editor stopped", description: "Unable to save" }]) {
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
    assert.equal(result.formUrl, origin + "/support/report");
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
    if (mode === "decline" || mode === "cancel") assert.equal(reply.status, "cancelled");
    else { assert.equal(reply.status, "not_sent"); assert.equal(reply.formUrl, origin + "/support/report"); }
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
  const reports = new IssueReports(env, async summary => { assert.match(summary, /EPERM/);
    assert.match(summary, /EditorLM 2\.7\.49 · codex · windows 10\.0\.26000 · x64/); approvals++; return "accept"; }, send, Date.now, origin);
  const d = reports.prepare(context);
  const submit = () => reports.submit(d.report_id, d.content_sha256);
  assert.equal((await submit()).status, "unconfirmed");
  assert.deepEqual(await submit(), { status: "received", supportNumber: "ELM-ABCD-2345", delivery: "pending" });
  assert.equal(approvals, 1);
  assert.equal(requests[0], requests[1]);
  const payload = JSON.parse(requests[0]);
  assert.deepEqual(Object.keys(payload).sort(), ["attemptId", "channel", "report"]);
  assert.deepEqual(payload.report, { ...context, ...env });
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
    const waiting = approval.request("תקלת ניסיון");
    assert.equal(last.params.requestedSchema.properties.send.default, false);
    approval.respond({ id: "different", result: { action: "accept", content: { send: true } } });
    approval.respond({ id: last.id, result: { action: "accept", content: { send: value } } });
    assert.equal(await waiting, value === true ? "accept" : "decline");
  }
  const waiting = approval.request("retry");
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
