import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeLocalError, localErrorLogPath, localErrorLogNotice } from "../src/shared/localErrorLog.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { publicError } from "../src/shared/publicError.js";

async function project(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-error-log-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return root;
}

test("local log retains complete multiline diagnostics and concurrent errors as separate records", async t => {
  const root = await project(t);
  const text = "private traceback\nעברית\n" + "x".repeat(90_000);
  const original = Object.assign(new Error("original failure", { cause: new Error("underlying cause") }), {
    code: 1, stderr: text, stdout: "private output", signal: null, killed: false, env: { SECRET: "not-copied" }, args: ["not-copied"],
  });
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => writeLocalError(root, { operation: `test-${i}`, phase: "test" }, original)));
  assert.ok(results.every(result => result.saved));
  const contents = await fs.readFile(join(root, localErrorLogPath), "utf8");
  const records = contents.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(records.length, 12);
  assert.equal(new Set(records.map(row => row.id)).size, 12);
  assert.doesNotMatch(contents, /not-copied/);
  for (const row of records) {
    assert.equal(row.error.stderr, text);
    assert.equal(row.error.stdout, "private output");
    assert.equal(row.error.stack, original.stack);
    assert.equal(row.error.cause.message, "underlying cause");
    assert.equal(row.error.code, 1);
    assert.ok(Number.isFinite(Date.parse(row.timestamp)));
  }
});

test("logging failures are explicit and linked log directories cannot redirect writes", async t => {
  const root = await project(t);
  await fs.mkdir(join(root, ".editorlm"));
  await fs.writeFile(join(root, ".editorlm/.logs"), "preserve existing file");
  const result = await writeLocalError(root, { operation: "test", phase: "test" }, new Error("original"));
  assert.deepEqual(result, { saved: false });
  assert.match(localErrorLogNotice(result), /could not be written/);
  assert.equal(await fs.readFile(join(root, ".editorlm/.logs"), "utf8"), "preserve existing file");
  await fs.unlink(join(root, ".editorlm/.logs"));
  const external = await project(t);
  try { await fs.symlink(external, join(root, ".editorlm/.logs"), process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EPERM") return t.skip("Directory links unavailable"); throw error; }
  assert.deepEqual(await writeLocalError(root, { operation: "test", phase: "test" }, new Error("original")), { saved: false });
  assert.deepEqual(await fs.readdir(external), []);
});

test("managed tool launch failures retain their code and point to the saved exception", async t => {
  const root = await project(t);
  const service = new ManagedToolService(root, async () => {});
  await assert.rejects(service.finalizeWord("work/existing.docx", undefined, undefined, "none", true), error => {
    const response = publicError(error, "tool_error");
    assert.equal(response.code, "managed_tool_missing");
    assert.match(response.message, /\.editorlm\/\.logs\/errors\.log.*error ID/);
    return true;
  });
  const row = JSON.parse((await fs.readFile(join(root, localErrorLogPath), "utf8")).trim());
  assert.equal(row.operation, "finalize-word.py");
  assert.equal(row.error.code, "managed_tool_missing");
});

test("managed Python failures save raw output locally and keep it out of the public response", async t => {
  if (process.platform !== "win32") return t.skip("Installed Windows runtime integration");
  const python = join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (!await fs.access(python).then(() => true, () => false)) return t.skip("Private runtime unavailable");
  const root = await project(t);
  await fs.mkdir(join(root, ".editorlm/tools"), { recursive: true });
  await fs.writeFile(join(root, ".editorlm/tools/finalize-word.py"), "print('private stdout', flush=True)\nraise RuntimeError('private failure detail')\n");
  const service = new ManagedToolService(root, async () => {});
  let response: { code: string; message: string } | undefined;
  await assert.rejects(service.finalizeWord("work/existing.docx", undefined, undefined, "none", true), error => {
    response = publicError(error, "tool_error");
    assert.equal(response.code, "managed_tool_failed");
    assert.match(response.message, /error ID/);
    assert.doesNotMatch(response.message, /private failure|private stdout|Traceback/);
    return true;
  });
  const row = JSON.parse((await fs.readFile(join(root, localErrorLogPath), "utf8")).trim());
  assert.ok(response!.message.includes(row.id));
  assert.match(row.error.stderr, /Traceback[\s\S]*private failure detail/);
  assert.match(row.error.stdout, /private stdout/);
  assert.equal(row.error.code, 1);
  assert.equal(row.capture.outputMayBeTruncated, false);
  // An unavailable log must preserve the process failure and never claim it was saved.
  await fs.unlink(join(root, localErrorLogPath));
  await fs.mkdir(join(root, localErrorLogPath));
  await assert.rejects(service.finalizeWord("work/existing.docx", undefined, undefined, "none", true), error => {
    const failure = publicError(error, "tool_error");
    assert.equal(failure.code, "managed_tool_failed");
    assert.match(failure.message, /could not be written/);
    assert.doesNotMatch(failure.message, /error ID/);
    return true;
  });
});
