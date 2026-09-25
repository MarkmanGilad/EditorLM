import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { evidenceSelectionError, evidencePdfDiagnostic } from "../src/tools/evidenceSelection.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { renderPython } from "./renderFixtures.js";

const page = { sourcePath: "sources/report.pdf", pageNumber: 2, reason: "Finding" };
test("shared schema cases and Python assembly failure coverage", async () => {
  const cases = JSON.parse(await readFile("test/evidenceSelectionCases.json", "utf8")) as Array<{name: string; valid: boolean; selection: unknown}>;
  for (const entry of cases) assert.equal(evidenceSelectionError(entry.selection) === undefined, entry.valid, entry.name);
  const result = await promisify(execFile)(renderPython, ["-B", "test/evidence_pdf_test.py"], { timeout: 120_000 });
  assert.match(result.stderr, /OK/);
});
test("evidence selection validates schema 5 and flat schema 3 and rejects ambiguous/legacy contracts", () => {
  const section = { id: "s1", title: "Title", summary: "Summary", pages: [page], documents: [{id: "doc", title: "Report", date: "Unknown", dateType: "unknown", summary: "Finding", sourceLabel: "Report", summaryBasis: "Fixture", occurrences: [1]}] };
  const selection = { schemaVersion: 5, outputPath: "work/b.pdf", sections: [section], index: { title: "Index" } };
  assert.equal(evidenceSelectionError(selection), undefined);
  assert.equal(evidenceSelectionError({ schemaVersion: 3, outputPath: "work/a.pdf", pages: [page] }), undefined);
  for (const version of [1, 2, 4, true, "3"]) assert.match(evidenceSelectionError({ ...selection, schemaVersion: version })!, /schemaVersion/);
  assert.match(evidenceSelectionError({ ...selection, pages: [page] })!, /exactly one/);
  assert.match(evidenceSelectionError({ ...selection, index: null })!, /index/);
  assert.match(evidenceSelectionError({ ...selection, sections: [{ ...section, coverPdfPath: "work/cover.pdf" }] })!, /coverPdfPath/);
  assert.match(evidenceSelectionError({ ...selection, sections: [{ ...section, pages: [page, page] }] })!, /repeats/);
  assert.equal(evidenceSelectionError({ ...selection, sections: [section, { ...section, id: "s2" }] }), undefined);
  for (const sourcePath of ["sources/../bad.pdf", "sources//bad.pdf", "sources/templates/a.pdf", "sources/a.pdf:stream.pdf"])
    assert.match(evidenceSelectionError({ schemaVersion: 3, outputPath: "work/a.pdf", pages: [{ ...page, sourcePath }] })!, /sourcePath/);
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
test("safe evidence diagnostics expose actual numeric renderer versions, never raw output", () => {
  assert.equal(evidencePdfDiagnostic("traceback SECRET=abc"), undefined);
  assert.equal(evidencePdfDiagnostic('{"code":"__proto__"}'), undefined);
  const diagnostic = (rendererVersion: unknown, versionStatus = "identified") => evidencePdfDiagnostic(JSON.stringify({ code: "evidence_link_invalid", rendererVersion, versionStatus, message: "SECRET" }));
  assert.match(diagnostic("26.8.0.3")!.message, /LibreOffice: 26.8.0.3/);
  assert.match(diagnostic("7.6.7.2")!.message, /LibreOffice: 7.6.7.2/);
  assert.match(diagnostic("unknown", "probe_failed")!.message, /version probe failed/);
  assert.match(diagnostic("SECRET")!.message, /LibreOffice: unknown/);
  assert.ok(!diagnostic("SECRET", "SECRET")!.message.includes("SECRET"));
  assert.equal(diagnostic("26.8.0.3")!.code, "evidence_link_invalid");
});


test("recovery, settings and runtime diagnostics remain actionable and safe", () => {
  for (const code of ["evidence_recovery_conflict", "project_settings_invalid", "wrong_runtime"]) {
    const result = evidencePdfDiagnostic(JSON.stringify({ code, traceback: "PRIVATE_DETAIL" }));
    assert.equal(result?.code, code);
    assert.ok(!result!.message.includes("PRIVATE_DETAIL"));
  }
  assert.match(evidencePdfDiagnostic('{"code":"evidence_recovery_conflict"}')!.message, /before retrying/);
});
