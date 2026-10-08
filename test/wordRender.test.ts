import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { initializeProject } from "../src/project/projectInitializer.js";
import { ManagedToolService } from "../src/tools/managedToolService.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";

test("Linux Word delivery uses the existing isolated renderer and preserves Windows behavior", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/word_linux_render_test.py"]);
  assert.match(result.stderr, /Ran 5 tests/);
  assert.match(result.stderr, /OK/);
});

test("Word lifecycle regressions cover review, timeout and recovery ownership, output metadata and localized styles", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/word_view_lifecycle_test.py"]);
  assert.match(result.stderr, /Ran 8 tests/);
  assert.match(result.stderr, /OK/);
});

test("DOCX creation resolves template, output and validation problems and reports them", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/word_creation_validation_test.py"]);
  assert.match(result.stderr, /Ran 5 tests/);
  assert.match(result.stderr, /OK/);
});

test("active DOCX validators cover numbering, inherited RTL, tables, hyperlink identities and document-only styles", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/docx_validation_test.py"]);
  assert.match(result.stderr, /Ran 9 tests/);
  assert.match(result.stderr, /OK/);
});

test("Word conversion resolves missing styles, header relationships and sections inside the document only", async () => {
  const result = await promisify(execFile)("python", ["-B", "test/word_resolution_test.py"]);
  assert.match(result.stderr, /Ran 6 tests/);
  assert.match(result.stderr, /OK/);
});

test("existing DOCX validation compares templates without rewriting content or claiming visual checks", async () => {
  const script = String.raw`
import contextlib, io, json, pathlib, runpy, sys, tempfile
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
sys.path.insert(0, str(pathlib.Path('resources/project-shell/tools').resolve()))
tool=runpy.run_path('resources/project-shell/tools/finalize-word.py')
main=tool['main']
main.__globals__['render_for_review']=lambda *_: {'status':'unavailable','reason':'test_no_renderer','visualVerified':False}
template=pathlib.Path('resources/templates/defaults/Hebrew-Template.docx').resolve()
template_bytes=template.read_bytes()
with tempfile.TemporaryDirectory() as folder:
 root=pathlib.Path(folder); (root/'work').mkdir(); (root/'sources/templates').mkdir(parents=True)
 chosen=root/'sources/templates/chosen.docx'; chosen.write_bytes(template_bytes)
 source=root/'work/external.docx'; doc=Document(template)
 def run(p,text,rtl):
  r=p.add_run(text); props=r._r.get_or_add_rPr()
  direction=OxmlElement('w:rtl'); direction.set(qn('w:val'),'1' if rtl else '0'); props.append(direction)
  lang=OxmlElement('w:lang'); lang.set(qn('w:val'),'he-IL' if rtl else 'en-US'); props.append(lang)
 p=doc.add_paragraph(); run(p,'עברית ',True); run(p,'MRI',False)
 bidi=OxmlElement('w:bidi'); bidi.set(qn('w:val'),'1'); p._p.get_or_add_pPr().append(bidi)
 table=doc.add_table(rows=1,cols=2); run(table.cell(0,0).paragraphs[0],'טבלה',True); table.cell(0,1).text='42'
 doc.save(source)
 def validate():
  before=source.read_bytes()
  sys.argv=['finalize-word.py','--project-root',str(root),'--source','work/external.docx','--template','sources/templates/chosen.docx','--render-only','--open-in','none']
  out=io.StringIO()
  with contextlib.redirect_stdout(out): main()
  assert source.read_bytes()==before and chosen.read_bytes()==template_bytes
  return json.loads(out.getvalue())
 result=validate()
 assert result['validation']['structure']['status']=='passed', result
 assert result['validation']['template']['status']=='passed', result
 assert result['validation']['references']['status']=='passed'
 assert 'not evidence verification' in result['validation']['references']['scope']
 assert result['validation']['directionality']['status']=='passed', result
 assert result['review']['visualVerified'] is False
 assert result['review']['reason']=='test_no_renderer'
 changed=Document(source); changed.styles['Normal'].font.bold=True; changed.save(source)
 result=validate()
 assert result['validation']['template']['status']=='failed', result
 assert result['review']['reason']=='test_no_renderer'
 assert result['viewing']['status']=='not_opened'
assert template.read_bytes()==template_bytes
`;
  await promisify(execFile)("python", ["-c", script], { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
});

test("Word review reports export failures without claiming verification", async () => {
  const script = String.raw`
import importlib.util, pathlib, sys, tempfile
from unittest.mock import patch
sys.path.insert(0, str(pathlib.Path('resources/project-shell/tools').resolve()))
spec=importlib.util.spec_from_file_location('word_tool','resources/project-shell/tools/finalize-word.py')
tool=importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp); source=root/'test.docx'; source.write_bytes(b'unchanged')
 tool.export_word_pdf=lambda *_: 'word_pdf_export_failed'
 with patch.object(sys, 'platform', 'win32'):
  result=tool.render_for_review(root,source)
 assert result['reason']=='word_pdf_export_failed' and result['visualVerified'] is False
 assert result['status']=='unavailable' and source.read_bytes()==b'unchanged'
`;
  await promisify(execFile)("python", ["-c", script]);
});

test("installed Word exports and renders a DOCX without opening it or changing it", { skip: process.env.EDITORLM_TEST_WORD_RENDER !== "1" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-word-render-test-"));
  try {
    await writeProjectCapabilities(root, {
      schemaVersion: 1, hosts: ["codex"], pendingReload: false,
      enabled: { "editorlm.core": { version: "1.4.2", enabledAt: new Date().toISOString(), skills: [] } },
    });
    await initializeProject(root, { conversation: "English", artifact: "English" });
    await writeFile(join(root, "work/input.delivery.md"), '# Visual review\n\nEnglish and français.');
    const service = new ManagedToolService(root, async () => {});
    const creation = await service.finalizeWord("work/input.delivery.md", undefined, undefined, "none") as { stdout: string };
    const result = JSON.parse(creation.stdout);
    assert.equal(result.review.status, "ready_for_review", JSON.stringify(result.review));
    assert.equal(result.review.renderer, "Microsoft Word");
    assert.equal(result.review.visualVerified, false);
    assert.equal(result.viewing.status, "not_opened");
    assert.ok(result.review.pages.length > 0);
    for (const page of result.review.pages) assert.equal((await readFile(join(root, page.imagePath))).subarray(1, 4).toString(), "PNG");
    const before = await readFile(join(root, result.outputPath));
    const second = JSON.parse((await service.finalizeWord(result.outputPath, undefined, undefined, "none", true) as { stdout: string }).stdout);
    assert.equal(second.review.status, "ready_for_review", JSON.stringify(second));
    assert.deepEqual(await readFile(join(root, result.outputPath)), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});
