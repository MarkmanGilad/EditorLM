import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildIssueReport, issueDraftDirectory, issueReportEnvironment, issueReportFormLink, prepareIssueReport,
  redactIssueText, submitIssueReport, type IssueFetch,
} from "../src/shared/issueReport.js";

const environment = { appVersion: "2.6.46", agentHost: "codex", osFamily: "windows" as const, osVersion: "10.0.26100", arch: "x64" };

async function project(initialized = true): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-issue-"));
  if (initialized) await fs.mkdir(join(root, ".editorlm"));
  return root;
}

test("issue report text redacts paths, addresses and credentials", () => {
  const text = redactIssueText("open C:\\Users\\Gilad Markman\\Cohen v. State\\a.pdf\n/Users/dana/My Case/x\n~/Documents/y\nsources/Moshe Cohen record.pdf failed\nmail dana@example.com "
    + "Bearer abcdefghijklmnopq token=secret-value ghp_" + "a".repeat(36) + " " + "f".repeat(64) + "\u0007 keep https://editorlm.com/download");
  for (const secret of ["Gilad", "Markman", "Cohen", "Moshe", "dana", "secret-value", "ghp_", "f".repeat(64), "\u0007"]) assert.ok(!text.includes(secret), secret);
  assert.equal(text.split("[path]").length - 1, 4);
  assert.match(text, /\[path\]/);
  assert.match(text, /\[email\]/);
  assert.match(text, /https:\/\/editorlm\.com\/download/);
});

test("issue reports are closed, bounded and keep technical fields structured", () => {
  const report = buildIssueReport({ title: "  Tool\n failed  ", description: "word ".repeat(1000), errorCode: "managed_tool_failed", errorMessage: "at /home/u/p" }, environment);
  assert.equal(report.title, "Tool failed");
  assert.equal(report.description.length, 4000);
  assert.equal(report.errorMessage, "at [path]");
  assert.equal(report.osFamily, "windows");
  assert.equal(report.steps, undefined);
  assert.throws(() => buildIssueReport({ title: "t", description: "d", errorCode: "bad code" }, environment), /error_code/);
  assert.throws(() => buildIssueReport({ title: " ", description: "d" }, environment), /title/);
  const detected = issueReportEnvironment("2.6.46", "claude-code", "linux");
  assert.equal(detected.osFamily, "linux");
  assert.equal(detected.agentHost, "claude-code");
  assert.equal(issueReportEnvironment("<bad>", "x y", "aix").appVersion, "unknown");
  assert.equal(issueReportEnvironment("1", "x y", "aix").osFamily, "unknown");
});

test("prepare stores a draft only and submit sends exactly the prepared fields once", async () => {
  const root = await project();
  try {
    const prepared = prepareIssueReport(root, { title: "OCR failed", description: "Stopped", failedAction: "editorlm_start_source_ocr", errorCode: "ocr_failed" }, environment);
    assert.match(prepared.reportId, /^[a-f0-9]{32}$/);
    assert.deepEqual(prepared.summary, { title: "OCR failed", failedAction: "editorlm_start_source_ocr", errorCode: "ocr_failed" });
    assert.match(prepared.approval, /Nothing was sent/);
    assert.equal(issueDraftDirectory(root), join(root, ".editorlm", "tmp", "support"));
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const ok: IssueFetch = async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ status: "received", supportNumber: "ELM-ABCD-EFGH", delivery: "pending" }), { status: 201 });
    };
    await assert.rejects(submitIssueReport(root, prepared.reportId, "0".repeat(64), ok), { code: "issue_report_changed" });
    assert.equal(sent.length, 0);
    const result = await submitIssueReport(root, prepared.reportId, prepared.contentSha256, ok);
    assert.deepEqual(result, { status: "received", supportNumber: "ELM-ABCD-EFGH", delivery: "pending" });
    assert.equal(sent[0].url, "https://app.editorlm.com/api/support/reports");
    assert.equal(sent[0].body.channel, "agent");
    assert.match(String(sent[0].body.attemptId), /^[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(sent[0].body.report as object).sort(),
      ["agentHost", "appVersion", "arch", "description", "errorCode", "failedAction", "osFamily", "osVersion", "title"]);
    await assert.rejects(submitIssueReport(root, prepared.reportId, prepared.contentSha256, ok), { code: "issue_report_not_found" });
    await assert.rejects(submitIssueReport(root, "../../x", prepared.contentSha256, ok), { code: "issue_report_not_found" });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("an unreachable or failing service keeps the draft and returns the form fallback", async () => {
  const root = await project(false);
  try {
    const prepared = prepareIssueReport(root, { title: "Sign-in failed", description: "No email arrived", errorCode: "sign_in_unavailable" }, environment);
    assert.ok(issueDraftDirectory(root).startsWith(tmpdir()));
    const offline: IssueFetch = async () => { throw new TypeError("fetch failed"); };
    const first = await submitIssueReport(root, prepared.reportId, prepared.contentSha256, offline);
    assert.equal(first.status, "not_sent");
    if (first.status !== "not_sent") return;
    assert.equal(first.reason, "service_unreachable");
    assert.match(String(first.retry), /never creates a duplicate/);
    assert.match(first.formUrl, /^https:\/\/app\.editorlm\.com\/support\/report\?channel=website&version=2\.6\.46&os=windows/);
    assert.match(first.reportText, /Sign-in failed/);
    const busy: IssueFetch = async () => new Response(JSON.stringify({ error: "support_rate_limited" }), { status: 429 });
    const limited = await submitIssueReport(root, prepared.reportId, prepared.contentSha256, busy) as { reason: string; retry?: string };
    assert.equal(limited.reason, "rate_limited");
    assert.equal(limited.retry, undefined);
    const down: IssueFetch = async () => new Response("<html>", { status: 503 });
    assert.equal((await submitIssueReport(root, prepared.reportId, prepared.contentSha256, down) as { reason: string }).reason, "service_unavailable");
    const bogus: IssueFetch = async () => new Response(JSON.stringify({ supportNumber: "anything" }), { status: 201 });
    assert.equal((await submitIssueReport(root, prepared.reportId, prepared.contentSha256, bogus)).status, "not_sent");
    assert.equal(issueReportFormLink({ appVersion: "unknown", osFamily: "macos" }), "https://app.editorlm.com/support/report?channel=website&os=macos");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(issueDraftDirectory(root), { recursive: true, force: true });
  }
});

test("the MCP server prepares a report in an unconfigured project without the bridge", async () => {
  const root = await project();
  const child = spawn(process.execPath, ["out/src/mcp/server.js", "--bridge", "unused-bridge.json", "--project-root", root, "--agent-host", "claude-code"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
  const responses: { id: number; result?: { isError?: boolean; structuredContent?: Record<string, unknown> } }[] = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data: string) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) { responses.push(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1); }
  });
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "editorlm_prepare_issue_report", arguments: { title: "Bridge unavailable", description: "Every tool fails" } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "editorlm_submit_issue_report", arguments: { report_id: "x", content_sha256: "y" } } })}\n`);
    const started = Date.now();
    while (responses.length < 2) {
      if (Date.now() - started > 5000) throw new Error("timeout");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } finally { child.kill(); }
  const prepared = responses.find(item => item.id === 1)!.result!;
  assert.equal(prepared.isError, undefined);
  assert.match(String(prepared.structuredContent?.reportId), /^[a-f0-9]{32}$/);
  assert.equal(responses.find(item => item.id === 2)!.result!.isError, true);
  const drafts = await fs.readdir(join(root, ".editorlm", "tmp", "support"));
  assert.equal(drafts.length, 1);
  await fs.rm(root, { recursive: true, force: true });
});
