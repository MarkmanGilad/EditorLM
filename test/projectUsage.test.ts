import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { runInNewContext } from "node:vm";
import { collectUsage } from "../src/usage/usageCollector.js";
import { parseUsage, summarize, type ParserState, type UsageRecord } from "../src/usage/usageRecords.js";
import { accountUsageScript } from "../src/ui/accountUsage.js";
import { accountText } from "../src/ui/accountMessages.js";
import { locales } from "../src/ui/interfaceLocale.js";
import { attachAccountUsage, isUsageStoragePath } from "../src/usage/usageService.js";
import { recordQueryUsage } from "../src/embedding/queryUsage.js";
import { ensureProjectIdentity } from "../src/usage/projectIdentity.js";

const instant = "2026-09-06T21:30:00.000Z";
const claude = (cwd: string, id = "message-1", usage: any = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 }) =>
  ({ type: "assistant", cwd, timestamp: instant, message: { id, model: "claude-test", usage, content: "PRIVATE DOCUMENT AND PROMPT" } });
const codex = (input: number, cached: number, output: number, timestamp = instant, last?: number[]) => {
  const [i, c, o] = last ?? [input, cached, output];
  return { type: "event_msg", timestamp, payload: { type: "token_count", info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output },
    last_token_usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o, total_tokens: i + o },
  } } };
};
function fixture(t: any) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), "editorlm-usage-test-")), projectRoot = path.join(temp, "project"), logs = path.join(temp, "logs");
  fs.mkdirSync(path.join(projectRoot, ".editorlm"), { recursive: true }); fs.mkdirSync(logs);
  fs.writeFileSync(path.join(projectRoot, ".editorlm", "PROJECT_MAP.md"), "fixture");
  const identity = ensureProjectIdentity(projectRoot);
  fs.writeFileSync(path.join(projectRoot, ".editorlm", "project-identity.json"), JSON.stringify({ ...identity, createdAt: "2020-01-01T00:00:00Z" }));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const options = { projectRoot, codexRoots: [logs], claudeRoots: [] as string[], timeZone: "Asia/Jerusalem" };
  return { temp, projectRoot, logs, options, file: path.join(logs, "session.jsonl") };
}
const jsonl = (events: any[]) => events.map(e => JSON.stringify(e)).join("\n") + "\n";

test("Codex cumulative counters deduplicate and split model/day without double-counting cached/reasoning tokens", () => {
  const state: ParserState = {}, warnings: string[] = [], root = path.resolve("project");
  const parse = (v: any) => parseUsage(v, "Codex", root, state, s => warnings.push(s));
  parse({ type: "session_meta", payload: { id: "session", cwd: root } });
  parse({ type: "turn_context", payload: { cwd: root, model: "model-a" } });
  const first = parse(codex(100, 60, 20))!;
  assert.equal(first.input, 40); assert.equal(first.total, 120); assert.equal(first.cacheRead, 60);
  assert.equal(first.cacheWrite, null);
  assert.equal(parse(codex(100, 60, 20)), undefined);
  parse({ type: "turn_context", payload: { cwd: root, model: "model-b" } });
  const second = parse(codex(150, 80, 30, "2026-09-07T22:00:00Z", [50, 20, 10]))!;
  assert.equal(second.model, "model-b"); assert.equal(second.total, 60); assert.equal(second.input, 30);
  const summary = summarize([first, second], "project", "Asia/Jerusalem", warnings, instant);
  assert.equal(summary.totals.length, 2);
  assert.equal(summary.agentTotals[0].total, 180);
  assert.deepEqual(summary.daily.map(r => r.day), ["2026-09-08", "2026-09-07"]);
  assert.equal(warnings.length, 0);
});

test("only the new measurement files bypass the existing source/panel watcher", () => {
  for (const file of [".editorlm/usage.sqlite", ".editorlm/usage.sqlite-wal", ".editorlm/usage.sqlite-shm", ".editorlm/usage.sqlite-journal", ".editorlm\\query-usage.jsonl", ".editorlm/project-identity.json"]) assert.equal(isUsageStoragePath(file), true);
  for (const file of ["sources/usage.sqlite", ".editorlm/index.sqlite", ".editorlm/state/source-registry.json", "sources/query-usage.jsonl", ".editorlm/usage.sqlite.bak", "user Skills/example.md"]) assert.equal(isUsageStoragePath(file), false);
});

test("Codex excludes other projects and handles counter resets, inherited baselines, gaps and malformed counters", () => {
  const root = path.resolve("project"), warnings: string[] = [], state: ParserState = { scope: true, session: "test" };
  const parse = (v: any) => parseUsage(v, "Codex", root, state, s => warnings.push(s));
  assert.equal(parse(codex(1000, 900, 100, instant, [10, 5, 1]))!.total, 11);
  assert.equal(parse(codex(10, 5, 2))!.total, 12);
  assert.equal(parse(codex(40, 10, 5, instant, [5, 2, 1])), undefined, "Counter gaps must not be assigned to the latest model/day");
  assert.equal(parse(codex(50, 99, 7, instant, [10, 89, 2])), undefined);
  parse({ type: "turn_context", payload: { cwd: path.resolve("project-other"), model: "other" } });
  assert.equal(parse(codex(60, 20, 8)), undefined);
  assert.ok(warnings.length >= 3);
});

test("Claude uses four disjoint buckets, requires project metadata and keeps missing values unknown", () => {
  const root = path.resolve("project"), warnings: string[] = [];
  const parse = (v: any) => parseUsage(v, "Claude", root, {}, s => warnings.push(s));
  const event = parse(claude(root))!;
  assert.equal(event.total, 100);
  assert.equal(parse(claude(path.join(root, "subfolder")))!.total, 100);
  assert.equal(parse(claude(path.resolve("project-other"))), undefined);
  assert.equal(parse(claude("")), undefined);
  const missing = parse(claude(root, "missing", { input_tokens: 10, output_tokens: 20 }))!;
  assert.equal(missing.cacheRead, null); assert.equal(missing.total, null);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(event), /PRIVATE|content|cwd/);
});

test("ledger is durable, incremental, duplicate-safe and preserves privacy; incomplete lines resume", t => {
  const f = fixture(t); f.options.codexRoots = []; f.options.claudeRoots = [f.logs];
  fs.writeFileSync(f.file, jsonl([claude(f.projectRoot), claude(f.projectRoot), claude(path.join(f.temp, "unrelated"), "other")]));
  const before = fs.readFileSync(f.file);
  let summary = collectUsage(f.options);
  assert.equal(summary.totals[0].total, 100); assert.equal(summary.totals[0].records, 1);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(collectUsage(f.options).totals[0].total, 100);
  const second = JSON.stringify(claude(f.projectRoot, "second"));
  fs.appendFileSync(f.file, second.slice(0, 70));
  assert.equal(collectUsage(f.options).totals[0].total, 100);
  fs.appendFileSync(f.file, second.slice(70) + "\n");
  summary = collectUsage(f.options); assert.equal(summary.totals[0].total, 200);
  const db = new DatabaseSync(path.join(f.projectRoot, ".editorlm", "usage.sqlite"), { readOnly: true });
  const stored = JSON.stringify([db.prepare("SELECT * FROM events").all(), db.prepare("SELECT * FROM cursors").all()]);db.close();
  assert.doesNotMatch(stored, /PRIVATE|PROMPT|content|unrelated/);
  fs.unlinkSync(f.file);
  assert.equal(collectUsage(f.options).totals[0].total, 200, "Deleting a host log does not erase collected usage");
});

test("Codex copied histories and replay after truncation are counted once", t => {
  const f = fixture(t);
  const data = jsonl([{ type: "session_meta", payload: { cwd: f.projectRoot, id: "s1" } },
    { type: "turn_context", payload: { model: "test", cwd: f.projectRoot } }, codex(100, 50, 10), codex(150, 70, 20, "2026-09-07T00:00:00Z", [50, 20, 10])]);
  fs.writeFileSync(f.file, data); fs.writeFileSync(path.join(f.logs, "copy.jsonl"), data);
  assert.equal(collectUsage(f.options).totals[0].total, 170);
  fs.writeFileSync(f.file, data.split("\n").slice(0, 3).join("\n") + "\n");
  assert.equal(collectUsage(f.options).totals[0].total, 170);
});

test("independent Codex turns with equal timestamps and counters are not mistaken for duplicate usage", () => {
  const warnings: string[] = [], root = path.resolve("project");
  const parse = (turn: string) => parseUsage(codex(100, 40, 20), "Codex", root,
    { scope: true, turn, session: "one-session", model: "test" }, s => warnings.push(s))!;
  assert.notEqual(parse("turn-a").id, parse("turn-b").id);
  assert.equal(parse("turn-a").id, parse("turn-a").id);
});

test("oversized lines are discarded incrementally without starving later usage records", t => {
  const f = fixture(t);f.options.codexRoots = [];f.options.claudeRoots = [f.logs];
  fs.writeFileSync(f.file, JSON.stringify({ type: "user", content: "x".repeat(9 * 1024 * 1024) }) + "\n" + jsonl([claude(f.projectRoot)]));
  const first = collectUsage({ ...f.options, maxBytes: 8 * 1024 * 1024 + 64 * 1024 });
  assert.equal(first.totals.length, 0);assert.ok(first.warnings.some(s => /still in progress|Additional history/.test(s)));
  const second = collectUsage(f.options);
  assert.equal(second.totals[0].total, 100);assert.ok(second.warnings.some(s => s.includes("oversized")));
});

test("conflicting repeated Claude usage never inflates totals by combining incompatible snapshots", t => {
  const f = fixture(t);f.options.codexRoots = [];f.options.claudeRoots = [f.logs];
  fs.writeFileSync(f.file, jsonl([claude(f.projectRoot), claude(f.projectRoot, "message-1", { input_tokens: 5, output_tokens: 90, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 })]));
  const result = collectUsage(f.options);
  assert.equal(result.totals[0].total, 100);
  assert.ok(result.warnings.some(w => w.includes("conflicting repeated")));
});

test("bounded imports resume on subsequent refresh and keep a fixed project timezone", t => {
  const f = fixture(t); f.options.codexRoots = []; f.options.claudeRoots = [f.logs];
  const line = jsonl([claude(f.projectRoot)]);
  fs.writeFileSync(f.file, line + jsonl([claude(f.projectRoot, "second")]));
  assert.equal(collectUsage({ ...f.options, maxBytes: Buffer.byteLength(line) }).totals[0].total, 100);
  const summary = collectUsage({ ...f.options, timeZone: "America/New_York" });
  assert.equal(summary.totals[0].total, 200); assert.equal(summary.timeZone, "Asia/Jerusalem");
});

test("embedding is read-only, deduplicated and uses actual measured tokens, never charged/quoted estimates", t => {
  const f = fixture(t), file = path.join(f.projectRoot, ".editorlm", "index.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE quotes(quote_id TEXT, model TEXT); CREATE TABLE job_batches(request_id TEXT, quote_id TEXT, batch_ordinal INTEGER,actual_tokens INTEGER,usage_basis TEXT,status TEXT,updated_at TEXT);
    INSERT INTO quotes VALUES('quote','embedding-test');
    INSERT INTO job_batches VALUES('r','quote',0,123,'measured','completed','${instant}');
    INSERT INTO job_batches VALUES('pending','quote',1,500,'measured','pending','${instant}');`);
  db.close(); const before = fs.readFileSync(file);
  assert.equal(collectUsage(f.options).totals[0].total, 123);
  assert.equal(collectUsage(f.options).totals[0].total, 123);
  assert.deepEqual(fs.readFileSync(file), before);
  const writer = new DatabaseSync(file);
  writer.exec("BEGIN EXCLUSIVE");
  const busy = collectUsage(f.options);
  assert.equal(busy.totals[0].total, 123, "Existing ledger remains readable while the index is busy");
  assert.ok(busy.warnings.some(s => s.includes("busy")));
  writer.exec("ROLLBACK");writer.close();
});

test("missing or unknown usage is explicitly partial, not fabricated as zero", t => {
  const f = fixture(t), summary = collectUsage(f.options);
  assert.equal(summary.totals.length, 0);
  for (const agent of ["Codex", "Claude", "Embedding"]) assert.ok(summary.warnings.some(w => w.startsWith(agent) && w.includes("not zero")));
  fs.unlinkSync(path.join(f.projectRoot, ".editorlm", "PROJECT_MAP.md"));
  assert.throws(() => collectUsage(f.options), /Initialize/);
});

test("query journal handles concurrent writers, repeated original requests and unknown measurements without storing text", async t => {
  const f = fixture(t);
  await Promise.all(Array.from({ length: 12 }, (_, i) => recordQueryUsage(f.projectRoot, `request-${i % 6}`,
    { totalTokens: 10, basis: "measured", chargedTokens: 999 })));
  assert.equal(collectUsage(f.options).totals[0].total, 60);
  assert.equal(collectUsage(f.options).totals[0].records, 6);
  await recordQueryUsage(f.projectRoot, "unknown", { totalTokens: null, basis: "unknown", chargedTokens: 999 });
  const summary = collectUsage(f.options);
  assert.equal(summary.totals[0].total, null);
  assert.ok(summary.warnings.some(w => w.includes("no measured token count")));
  const journal = fs.readFileSync(path.join(f.projectRoot, ".editorlm", "query-usage.jsonl"), "utf8");
  assert.doesNotMatch(journal, /request-1|chargedTokens|queryText/);
  // A timestamp or digest may legitimately contain the digits 999.
  const entries = journal.trim().split("\n").map(line => JSON.parse(line));
  assert.ok(entries.every(entry => entry.tokens === 10 || entry.tokens === null));
});

test("worker scans only fixture history and returns a summary without blocking the host", async t => {
  const f = fixture(t); f.options.codexRoots = []; f.options.claudeRoots = [f.logs];
  fs.writeFileSync(f.file, jsonl([claude(f.projectRoot)]));
  const result: any = await new Promise((resolve, reject) => {
    const worker = new Worker(path.resolve("out/src/usage/usageWorker.js"), { workerData: f.options });
    worker.once("message", resolve); worker.once("error", reject);
  });
  assert.equal(result.summary.totals[0].total, 100);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|PROMPT/);
});

test("account usage is independent of account actions, safely rendered and localized", () => {
  for (const locale of locales) {
    const elements = new Map<string, any>(), listeners: any[] = [], messages: any[] = [];
    const node = () => ({ textContent: "", children: [] as any[], disabled: false, appendChild(n: any) { this.children.push(n); }, replaceChildren() { this.children = []; }, onclick() {} });
    for (const id of ["refresh-usage", "usage-status", "usage-meta", "usage-totals", "usage-daily", "usage-warnings"]) elements.set(id, node());
    runInNewContext(accountUsageScript(locale), { api: { postMessage: (m: any) => messages.push(m) }, Intl, Date,
      document: { getElementById: (id: string) => elements.get(id), createElement: node }, window: { addEventListener: (_: string, cb: any) => listeners.push(cb) } });
    assert.equal(messages[0].command, "usage-ready");
    elements.get("refresh-usage").onclick(); assert.equal(messages[1].command, "refresh-usage");
    assert.equal(elements.get("refresh-usage").disabled, true);
    const event: UsageRecord = { id: "1", agent: "Claude", model: "<img onerror=evil>", timestamp: instant, input: 1234567, output: 2, cacheRead: null, cacheWrite: null, total: null };
    listeners[0]({ data: { type: "project-usage", summary: summarize([event], "<project>", "UTC", ["<warning>"], instant) } });
    assert.equal(elements.get("refresh-usage").disabled, false);
    assert.match(elements.get("usage-meta").textContent, /<project>/);
    const cells = elements.get("usage-totals").children[0].children[1].children[0].children;
    assert.equal(cells[1].textContent, "<img onerror=evil>");
    assert.equal(cells[1].dir, "auto");
    assert.equal(cells[2].textContent, (1234567).toLocaleString(locale));
    assert.equal(cells[2].dir, "ltr");
    assert.equal(elements.get("usage-status").textContent, accountText(locale, "partial"));
    assert.equal(elements.get("usage-warnings").children[0].textContent, "<warning>");
    for (const key of ["usageProjectRequired", "usageUnavailable"] as const) {
      listeners[0]({ data: { type: "project-usage", error: accountText("en", key) } });
      assert.equal(elements.get("usage-status").textContent, accountText(locale, key));
    }
    listeners[0]({ data: { type: "project-usage", error: "Unavailable" } });
    assert.equal(elements.get("usage-status").textContent, "Unavailable");
  }
});

test("usage lifecycle ignores account commands and detaches its listener/timer", async () => {
  let listener: any, detached = false;
  const messages: any[] = [];
  const page: any = { visible: true, webview: { onDidReceiveMessage(cb: any) { listener = cb; return { dispose() { detached = true; } }; }, postMessage(m: any) { messages.push(m); } } };
  const attachment = attachAccountUsage(page, () => undefined);
  listener({ command: "my-account" }); assert.equal(messages.length, 0);
  listener({ command: "usage-ready" }); await Promise.resolve();
  assert.equal(messages[0].type, "project-usage");assert.match(messages[0].error, /trusted/);
  attachment.dispose(); assert.equal(detached, true);
  listener({ command: "refresh-usage" });await Promise.resolve();assert.equal(messages.length, 1);
});
