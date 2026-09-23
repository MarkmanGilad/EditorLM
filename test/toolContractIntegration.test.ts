import assert from "node:assert/strict";
import test from "node:test";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { publicError } from "../src/shared/publicError.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";

test("real MCP validation, page forwarding and Python republication preserve the latest correction", { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-contract08-"));
  const run = promisify(execFile);
  t.after(() => rm(root, { recursive: true, force: true }));
  await run("python", ["-B", "-c", "import sys,shutil;sys.path.insert(0,sys.argv[1]);from pdf_targeted_review_test import reviewed_ocr_fixture\nwith reviewed_ocr_fixture(low_words=0) as f: shutil.copytree(f[0],sys.argv[2],dirs_exist_ok=True)", resolve("test"), root]);
  const source = "sources/targeted.pdf", service = new ManagedToolService(root, async () => {});
  // Only replace private-runtime location; execute the product CLI and its real review lock.
  t.mock.method(service as any, "run", async (script: string, args: string[]) => {
    const result = await run("python", ["-B", resolve("resources/project-shell/tools", script), "--project-root", root, ...args], { timeout: 10000 });
    return { stdout: result.stdout };
  });
  const secret = randomUUID(), pipe = process.platform === "win32" ? `\\\\.\\pipe\\editorlm-contract-${randomUUID()}` : join(root, "bridge.sock");
  const observed: string[] = [];
  const server = createServer(socket => {
    let buffer = ""; socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk; if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer.split("\n")[0]!); buffer = "";
      void (async () => {
        try {
          assert.equal(request.secret, secret);
          const p = request.params; observed.push(p.operation);
          const { operation, ...fields } = p;
          const result = p.operation === "get_source_review_queue" ? await service.getSourceReviewQueue(p.source, p.status, p)
            : p.operation === "submit_source_page_review" ? await service.submitSourceReview(p.source, fields)
              : p.operation === "complete_source_review" ? await service.completeSourceReview(p.source) : undefined;
          assert.notEqual(result, undefined, p.operation);
          socket.end(JSON.stringify({ ok: true, result }) + "\n");
        } catch (e) { socket.end(JSON.stringify({ ok: false, error: publicError(e, "bridge_error") }) + "\n"); }
      })();
    });
  });
  await new Promise<void>(done => server.listen(pipe, done));
  const descriptor = join(root, "bridge.json");
  await writeFile(descriptor, JSON.stringify({ schemaVersion: 2, workspaceRoot: root, pipeName: pipe, secret, expiresAt: new Date(Date.now() + 60000).toISOString() }));
  await writeFile(join(root, ".editorlm/state/capabilities.json"), JSON.stringify({ schemaVersion: 1, hosts: ["codex"], enabled: {}, pendingReload: false }));
  const child = spawn(process.execPath, [resolve("out/src/mcp/server.js"), "--bridge", descriptor, "--project-root", root], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise<void>(done => child.once("close", () => done()));
  const replies = new Map<number, (reply: any) => void>(); let id = 0;
  lines.on("line", line => { const reply = JSON.parse(line); replies.get(reply.id)?.(reply); replies.delete(reply.id); });
  const call = (name: string, args: unknown): Promise<any> => new Promise((resolveReply, reject) => {
    const number = ++id, timeout = setTimeout(() => reject(Error("MCP contract timeout")), 12000);
    replies.set(number, reply => { clearTimeout(timeout); resolveReply(JSON.parse(reply.result.content[0].text)); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: number, method: "tools/call", params: { name, arguments: args } }) + "\n");
  });
  try {
    const queue = await call("editorlm_get_source_review_queue", { source, limit: 100 });
    assert.deepEqual(queue.appliedLimits, { limit: 50 });
    const base = { source, version: queue.version, item_id: "page-0001", status: "corrected", reviewed_text: "First full transcription", note: "OCR omitted words" };
    const beforeInvalid = observed.length;
    const typo = await call("editorlm_get_source_review_queue", { source, limitt: 20 });
    assert.equal(typo.error, "invalid_tool_arguments");
    assert.match(typo.message, /allowed properties:.*limit/);
    const invalidApproval = await call("editorlm_update_source_record", { source,
      fields: { approval: { id: "private.pdf", domains: ["extraction"], scope: { kind: "whole_source" }, maintainOnUpdate: false, contexts: [], requestQuote: "Approved" } } });
    assert.equal(invalidApproval.error, "invalid_tool_arguments");
    assert.match(invalidApproval.message, /dots are not allowed/);
    assert.doesNotMatch(invalidApproval.message, /private.pdf/);
    assert.equal(observed.length, beforeInvalid);
    for (const reviewRevision of [null, "bad", 4]) {
      const before = observed.length;
      const response = await call("editorlm_submit_source_page_review", { ...base, version: { ...queue.version, reviewRevision } });
      assert.equal(response.error, "invalid_tool_arguments"); assert.match(response.message, /version.reviewRevision/); assert.equal(observed.length, before);
    }
    const { reviewRevision, ...missing } = queue.version;
    assert.equal((await call("editorlm_submit_source_page_review", { ...base, version: missing })).error, "review_revision_missing");
    const unresolved = await call("editorlm_submit_source_page_review", { ...base, status: "unresolved", reviewed_text: undefined });
    assert.match(unresolved.decisionHash, /^[a-f0-9]{64}$/);
    assert.equal((await call("editorlm_complete_source_review", { source })).error, undefined);
    assert.equal((await readSourceRegistry(root)).sources[source]!.lastProcessed.ocrUnresolvedCount, 1);
    for (const item_type of ["page", "all"]) {
      const visible = await call("editorlm_get_source_review_queue", { source, status: "unresolved", item_type });
      assert.equal(visible.items.length, 1);
      assert.equal(visible.items[0].itemId, base.item_id);
      assert.equal(visible.items[0].agentInitiated, true);
      assert.equal(visible.items[0].decisionHash, unresolved.decisionHash);
      base.version = visible.version;
    }
    const first = await call("editorlm_submit_source_page_review", base); assert.match(first.decisionHash, /^[a-f0-9]{64}$/);
    assert.equal((await call("editorlm_complete_source_review", { source })).error, undefined);
    const fresh = await call("editorlm_get_source_review_queue", { source });
    const second = await call("editorlm_submit_source_page_review", { ...base, version: fresh.version, reviewed_text: "Latest full transcription", supersedes: first.decisionHash });
    assert.match(second.decisionHash, /^[a-f0-9]{64}$/);
    assert.equal((await call("editorlm_complete_source_review", { source })).error, undefined);
    const record = (await readSourceRegistry(root)).sources[source]!;
    assert.match(await readFile(join(root, record.lastProcessed.parsedTextPath), "utf8"), /Latest full transcription/);
    assert.equal(record.lastProcessed.ocrRequiredReviewCount, 0);
    assert.equal(record.lastProcessed.ocrUnresolvedCount, 0);
    assert.equal((await call("editorlm_get_source_review_queue", { source, status: "unresolved" })).items.length, 0);
    const history = await call("editorlm_get_source_review_queue", { source, view: "history" });
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].itemId, base.item_id);
    assert.equal(history.items[0].agentInitiated, true);
    assert.equal(history.items[0].decisionHash, second.decisionHash);
  } finally { child.kill(); await closed; lines.close(); await new Promise<void>(done => server.close(() => done())); }
});
