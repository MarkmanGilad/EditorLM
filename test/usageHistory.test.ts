import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { collectUsage } from "../src/usage/usageCollector.js";
import { hash } from "../src/usage/usageRecords.js";
import { prioritizeHistory, probeHistoryProject } from "../src/usage/usageHistory.js";
import { ensureProjectIdentity } from "../src/usage/projectIdentity.js";

const timestamp = "2026-09-06T18:00:00Z";
const line = (value: unknown) => JSON.stringify(value) + "\n";
const header = (cwd: string, id: string) => line({ type: "session_meta", payload: { cwd, id } });
const codexUsage = line({ type: "event_msg", timestamp, payload: { type: "token_count", info: {
  total_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 12, total_tokens: 112 },
  last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 12, total_tokens: 112 },
} } });
const claudeUsage = (cwd: string, id: string) => line({ type: "assistant", cwd, timestamp, message: { id, model: "claude-test", usage: {
  input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40,
} } });
function fixture(t: any) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), "editorlm-history-test-"));
  const root = path.join(temp, "תיק 5"), codex = path.join(temp, "codex"), claude = path.join(temp, "claude");
  fs.mkdirSync(path.join(root, ".editorlm"), { recursive: true });fs.mkdirSync(codex);fs.mkdirSync(claude);
  fs.writeFileSync(path.join(root, ".editorlm", "PROJECT_MAP.md"), "fixture");
  const identity = ensureProjectIdentity(root);
  fs.writeFileSync(path.join(root, ".editorlm", "project-identity.json"), JSON.stringify({ ...identity, createdAt: "2020-01-01T00:00:00Z" }));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  return { root, temp, codex, claude, options: { projectRoot: root, codexRoots: [codex], claudeRoots: [claude], timeZone: "UTC" } };
}

test("a large unrelated backlog cannot hide either project's agent on the first import", t => {
  const f = fixture(t), padding = line({ type: "event_msg", payload: { type: "irrelevant", text: "x".repeat(220_000) } });
  for (let i = 0; i < 40; i++) {
    const file = path.join(f.codex, `a-${i}.jsonl`);
    fs.writeFileSync(file, header(path.join(f.temp, "unrelated"), `other-${i}`) + padding);
    fs.utimesSync(file, new Date("2026-10-01"), new Date("2026-10-01"));
  }
  const own = path.join(f.codex, "z-project.jsonl"), claude = path.join(f.claude, "z-project.jsonl");
  fs.writeFileSync(own, header(f.root, "own") + line({ type: "turn_context", payload: { cwd: f.root, model: "codex-test" } }) + codexUsage);
  fs.writeFileSync(claude, claudeUsage(f.root, "own-claude"));
  // Project sessions are both alphabetically last and older than the irrelevant sessions.
  for (const file of [own, claude]) fs.utimesSync(file, new Date("2026-09-06"), new Date("2026-09-06"));
  const originals = new Map([own, claude].map(file => [file, fs.readFileSync(file)]));
  const result = collectUsage({ ...f.options, maxBytes: 4096 });
  assert.equal(result.agentTotals.find(r => r.agent === "Codex")?.total, 112);
  assert.equal(result.agentTotals.find(r => r.agent === "Claude")?.total, 100);
  const db = new DatabaseSync(path.join(f.root, ".editorlm", "usage.sqlite"), { readOnly: true });
  for (const file of [own, claude]) {
    const cursor = db.prepare("SELECT offset FROM cursors WHERE id=?").get(hash(file)) as { offset: number };
    assert.equal(cursor.offset, fs.statSync(file).size, "The current project's session must be read completely in this small first pass");
    assert.deepEqual(fs.readFileSync(file), originals.get(file), "Host history stays unchanged");
  }
  db.close();
  const again = collectUsage({ ...f.options, maxBytes: 4096 });
  assert.equal(again.agentTotals.find(r => r.agent === "Codex")?.total, 112);
  assert.equal(again.agentTotals.find(r => r.agent === "Claude")?.total, 100);
});

test("header probes handle real-size metadata without reading the large conversation body", t => {
  const f = fixture(t), file = path.join(f.codex, "session.jsonl");
  fs.writeFileSync(file, line({ type: "session_meta", payload: { cwd: f.root, id: "s", instructions: "x".repeat(23_000) } }) + "x".repeat(2 * 1024 * 1024));
  const probe = probeHistoryProject(file, "Codex", f.root);
  assert.equal(probe.matches, true);assert.ok(probe.bytes < 32 * 1024);
  assert.equal(probeHistoryProject(file, "Codex", path.join(f.temp, "תיק")).matches, false);
});

test("a large matching session yields its budget to another agent in the same pass", t => {
  const f = fixture(t), big = path.join(f.codex, "new.jsonl"), small = path.join(f.claude, "old.jsonl");
  const fd = fs.openSync(big, "w");
  fs.writeSync(fd, header(f.root, "own") + codexUsage);
  const padding = line({ type: "user", content: "x".repeat(1024 * 1024) });
  for (let i = 0; i < 20; i++) fs.writeSync(fd, padding);
  fs.closeSync(fd);fs.writeFileSync(small, claudeUsage(f.root, "claude"));
  fs.utimesSync(small, new Date("2026-09-01"), new Date("2026-09-01"));
  const result = collectUsage({ ...f.options, maxBytes: 18 * 1024 * 1024 });
  assert.equal(result.agentTotals.find(r => r.agent === "Claude")?.total, 100);
  assert.equal(result.agentTotals.find(r => r.agent === "Codex")?.total, 112);
  assert.ok(result.warnings.some(w => w.includes("still in progress")));
});

test("mixed-project histories remain eligible and discovered usage gets priority on later passes", t => {
  const f = fixture(t), mixed = path.join(f.claude, "mixed.jsonl");
  fs.writeFileSync(mixed, claudeUsage(path.join(f.temp, "other"), "foreign") + claudeUsage(f.root, "own"));
  assert.equal(collectUsage(f.options).agentTotals[0].total, 100);
  fs.appendFileSync(mixed, claudeUsage(f.root, "own-next"));
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(f.codex, `a-${i}.jsonl`), header(path.join(f.temp, "foreign"), `f-${i}`) + "x".repeat(50_000));
  assert.equal(collectUsage({ ...f.options, maxBytes: 1024 }).agentTotals[0].total, 200);
});

test("unidentified or unfinished headers are not discarded, and actual records decide attribution", t => {
  const f = fixture(t), file = path.join(f.claude, "unknown.jsonl");
  fs.writeFileSync(file, '{"type":"queue-operation"}\n' + claudeUsage(f.root, "one").slice(0, 30));
  assert.equal(probeHistoryProject(file, "Claude", f.root).matches, undefined);
  assert.equal(prioritizeHistory([{ file, agent: "Claude" }], f.root)[0].priority, 2);
  assert.equal(collectUsage(f.options).totals.length, 0);
  fs.appendFileSync(file, claudeUsage(f.root, "one").slice(30));
  assert.equal(collectUsage(f.options).agentTotals[0].total, 100);
});
