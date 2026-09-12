import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { ManagedToolService, ManagedToolError, managedProcessDiagnostic } from "../src/tools/managedToolService.js";
import { publicError } from "../src/shared/publicError.js";

test("process diagnostics distinguish causes and survive the public error boundary", () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ stderr: "FileNotFoundError: private source path", code: 1 }, "managed_file_missing"],
    [{ stderr: "ValueError: This source format has no local extractor.", code: 1 }, "source_extraction_unsupported"],
    [{ stderr: "PermissionError: [WinError 5] private source path" }, "source_file_access_failed"],
    [{ stderr: "ModuleNotFoundError: private module" }, "managed_dependency_unavailable"],
    [{ stderr: "RuntimeError: wrong_runtime" }, "wrong_runtime"],
    [{ code: "ENOENT" }, "private_runtime_missing"],
    [{ code: "EACCES" }, "source_file_access_failed"],
    [{ killed: true }, "managed_process_terminated"],
    [{ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true }, "managed_output_limit"],
    [{ code: 17, stderr: "private source text" }, "managed_tool_failed"],
  ];
  for (const [error, code] of cases) {
    const diagnostic = managedProcessDiagnostic("extract-source.py", error);
    assert.equal(diagnostic.code, code);
    assert.match(diagnostic.message, /^extract-source\.py:/);
    assert.doesNotMatch(diagnostic.message, /private source|private module/);
    assert.deepEqual(publicError(new ManagedToolError(code, diagnostic.message), "tool_error"), diagnostic);
  }
  assert.match(managedProcessDiagnostic("extract-source.py", { code: 17 }).message, /exit code 17/);
});

test("real Python failure retains its cause when corpus refresh also fails", async t => {
  if (process.platform !== "win32") return t.skip("Windows installed runtime integration");
  const python = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (!await fs.access(python).then(() => true, () => false)) return t.skip("Private runtime unavailable");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-diagnostic-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await fs.mkdir(path.join(root, ".editorlm/tools"), { recursive: true });
  await fs.mkdir(path.join(root, ".editorlm/knowledge"), { recursive: true });
  await fs.writeFile(path.join(root, ".editorlm/knowledge/corpus"), "block corpus refresh");
  await fs.writeFile(path.join(root, ".editorlm/tools/extract-source.py"), "raise FileNotFoundError('private source path')\n");
  const service = new ManagedToolService(root, async () => {});
  await assert.rejects(service.extractSource("sources/missing.pdf"), error => {
    const result = publicError(error, "tool_error");
    assert.equal(result.code, "managed_file_missing");
    assert.match(result.message, /not found/);
    assert.match(result.message, /refresh/i);
    assert.doesNotMatch(result.message, /private source path/);
    return true;
  });
});
