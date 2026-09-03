import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evidenceSelectionError, evidencePdfDiagnostic } from "../src/tools/evidenceSelection.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

const page = { sourcePath: "sources/report.pdf", pageNumber: 2, reason: "Finding" };
test("evidence selection validates both documented schemas and locates malformed fields", () => {
  assert.equal(evidenceSelectionError({ schemaVersion: 1, outputPath: "work/a.pdf", pages: [page] }), undefined);
  const section = { id: "s1", title: "Title", summary: "Summary", coverPdfPath: ".editorlm/tmp/cover.pdf", pages: [page] };
  const selection = { schemaVersion: 2, outputPath: "work/b.pdf", sections: [section] };
  assert.equal(evidenceSelectionError(selection), undefined);
  assert.match(evidenceSelectionError({ title: "Legacy", output_path: "work/a.pdf", sections: [] })!, /schemaVersion/);
  assert.match(evidenceSelectionError({ ...selection, sections: [{ ...section, pages: [9, 33] }] })!, /sections\[0\].pages\[0\]/);
  assert.match(evidenceSelectionError({ ...selection, sections: [{ ...section, coverPdfPath: "work/cover.pdf" }] })!, /coverPdfPath/);
});
test("managed boundary reports selection errors before invoking Python", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-invalid-selection-"));
  try {
    await mkdir(join(root, ".editorlm/tmp"), { recursive: true });
    await writeFile(join(root, ".editorlm/tmp/selection.json"), JSON.stringify({ output_path: "work/a.pdf" }));
    const service = new ManagedToolService(root, async () => {});
    await assert.rejects(service.buildEvidencePdf(".editorlm/tmp/selection.json"), (e: unknown) =>
      (e as { code: string }).code === "invalid_evidence_selection" && /schemaVersion/.test(String(e)));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("safe evidence diagnostics never return raw stderr or interpolated secrets", () => {
  assert.equal(evidencePdfDiagnostic("traceback SECRET=abc"), undefined);
  const result = evidencePdfDiagnostic("EditorLM evidence PDF failed: Section cover does not exist: SECRET=abc");
  assert.equal(result?.code, "evidence_cover_missing");
  assert.ok(!result?.message.includes("SECRET"));
  assert.equal(evidencePdfDiagnostic("Every section cover must contain exactly one page: x")?.code, "invalid_evidence_cover");
});
