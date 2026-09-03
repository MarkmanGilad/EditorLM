import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { initializeProject } from "../src/project/projectInitializer.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";

test("Word review reports export failures without claiming verification", async () => {
  const script = String.raw`
import importlib.util, pathlib, sys, tempfile
sys.path.insert(0, str(pathlib.Path('resources/project-shell/tools').resolve()))
spec=importlib.util.spec_from_file_location('word_tool','resources/project-shell/tools/finalize-word.py')
tool=importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp); source=root/'test.docx'; source.write_bytes(b'unchanged')
 tool.export_word_pdf=lambda *_: 'word_pdf_export_failed'
 result=tool.render_for_review(root,source)
 assert result['reason']=='word_pdf_export_failed' and result['visualVerified'] is False
 assert result['status']=='unavailable' and source.read_bytes()==b'unchanged'
`;
  await promisify(execFile)("python", ["-c", script]);
});

test("installed Word exports and renders a DOCX without opening it or changing it", { skip: process.env.EDITORLM_TEST_WORD_RENDER !== "1" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-word-render-test-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await writeFile(join(root, "work/input.html"), '<html><meta charset="utf-8"><body><h1>Visual review</h1><p>English and français.</p></body></html>');
    const service = new ManagedToolService(root, async () => {});
    const creation = await service.finalizeWord("work/input.html", undefined, undefined, "none") as { stdout: string };
    const result = JSON.parse(creation.stdout);
    assert.equal(result.review.status, "ready_for_review");
    assert.equal(result.review.renderer, "Microsoft Word");
    assert.equal(result.review.visualVerified, false);
    assert.equal(result.viewing.status, "not_opened");
    assert.ok(result.review.pages.length > 0);
    for (const page of result.review.pages) assert.equal((await readFile(join(root, page.imagePath))).subarray(1, 4).toString(), "PNG");
    const before = await readFile(join(root, result.outputPath));
    const second = JSON.parse((await service.finalizeWord(result.outputPath, undefined, undefined, "none", true) as { stdout: string }).stdout);
    assert.equal(second.review.status, "ready_for_review");
    assert.deepEqual(await readFile(join(root, result.outputPath)), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});
