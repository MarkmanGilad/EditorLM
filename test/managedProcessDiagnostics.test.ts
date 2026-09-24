import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { ManagedToolService, ManagedToolError, managedProcessDiagnostic } from "../src/tools/managedToolService.js";
import { publicError } from "../src/shared/publicError.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { waitForSourceProcessing } from "./sourceProcessingFixtures.js";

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

test("queued Python failure retains its cause when corpus refresh is unavailable", async t => {
  if (process.platform !== "win32") return t.skip("Windows installed runtime integration");
  const python = path.join(process.env.LOCALAPPDATA ?? "", "EditorLM/runtime/python-3.12.10/Scripts/python.exe");
  if (!await fs.access(python).then(() => true, () => false)) return t.skip("Private runtime unavailable");
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-diagnostic-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await fs.mkdir(path.join(root, ".editorlm/tools"), { recursive: true });
  await fs.mkdir(path.join(root, ".editorlm/knowledge"), { recursive: true });
  await fs.writeFile(path.join(root, ".editorlm/knowledge/corpus"), "block corpus refresh");
  await fs.writeFile(path.join(root, ".editorlm/tools/extract-source.py"), "raise FileNotFoundError('private source path')\n");
  await fs.mkdir(path.join(root, "sources"));
  await fs.writeFile(path.join(root, "sources/failure.pdf"), "Synthetic source; failing worker never reads it");
  await processBasicTextSource(root, "sources/failure.pdf");
  const service = new ManagedToolService(root, async () => {});
  const response = await service.extractSource("sources/failure.pdf") as { status: string };
  assert.ok(["queued", "started"].includes(response.status));
  const record = await waitForSourceProcessing(root, "sources/failure.pdf");
  assert.equal(record.versions[record.currentVersion]!.domains.extraction.status, "failed");
  const result = (await service.sourceProcessingStatus("sources/failure.pdf")).sources[0]!;
  assert.equal(result.errorCode, "managed_file_missing");
  assert.match(result.error!, /not found/);
  assert.doesNotMatch(result.error!, /private source path/);
});


test("Word failures report actionable causes without exposing document text", () => {
  const cases = [
    ["ValueError: EDITORLM_WORD_DIAGNOSTIC word_template_dot_requires_conversion", "word_template_dot_requires_conversion"],
    ["ValueError: Word templates must be existing DOTX files.", "word_template_format_unsupported"],
    ["RuntimeError: Microsoft Word could not import the HTML and create the DOCX: Template must contain EditorLMContent or EDITORLM_CONTENT.", "word_template_insertion_point_missing"],
    ["ValueError: Template lacks existing numbering definitions", "word_template_numbering_incompatible"],
    ["ValueError: Template lacks the generated content style: private style", "word_template_style_missing"],
    ["RuntimeError: DOCX validation failed; no output was published: private findings", "word_validation_failed"],
    ["RuntimeError: Pandoc could not create the intermediate HTML: private details", "word_html_conversion_failed"],
    ["RuntimeError: Microsoft Word could not import the HTML and create the DOCX: private details", "word_import_failed"],
    ["ValueError: Output already exists; choose a new DOCX filename.", "word_output_exists"],
  ];
  for (const [stderr, code] of cases) {
    const diagnostic = managedProcessDiagnostic("finalize-word.py", { code: 1, stderr: stderr + "\nprivate source path and text" });
    assert.equal(diagnostic.code, code);
    assert.doesNotMatch(diagnostic.message, /private|Traceback/);
    assert.deepEqual(publicError(new ManagedToolError(code!, diagnostic.message), "tool_error"), diagnostic);
  }
  assert.equal(managedProcessDiagnostic("extract-source.py", { code: 1, stderr: cases[0]![0] }).code, "managed_tool_failed");
});
