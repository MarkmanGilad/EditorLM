"""Load the actual VSIX in isolation, without development node_modules."""
import pathlib
import fnmatch
import json
import os
import subprocess
import sys
import tempfile
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "desktop"))
try:
    from vsix_input import is_test_only_member
finally:
    sys.path.pop(0)


with tempfile.TemporaryDirectory(prefix="editorlm-vsix-check-") as directory:
    with zipfile.ZipFile(sys.argv[1]) as package:
        forbidden_prefixes = (
            "extension/.agents/", "extension/.claude/", "extension/resources/Law/",
            "extension/out/src/impairmentSchedule/",
            "extension/resources/project-shell/skills/stubs/medical-",
            "extension/supabase/", "extension/gateway/", "extension/infrastructure/", "extension/scripts/",
            "extension/.test-runtime/", "extension/.test-supabase/",
            "extension/.test-postgres/", "extension/.github/",
            "extension/output/", "extension/Recovery/", "extension/Claude outputs/",
        )
        forbidden = [name for name in package.namelist()
                     if name.startswith(forbidden_prefixes)
                     or is_test_only_member(name)
                     or "editorlm-medical-" in name
                     or "conflicted copy" in name.lower()
                     or " (selective sync conflict" in name.lower()
                     or "__pycache__" in pathlib.PurePosixPath(name).parts
                     or name.lower().endswith((".pyc", ".pyo"))
                     or name == "extension/resources/project-shell/tools/build_hebrew_docx.py"
                     or fnmatch.fnmatchcase(name, "extension/render*.yaml")]
        if forbidden:
            raise SystemExit("Core VSIX contains optional medical or development-only assets: " + forbidden[0])
        package.extractall(directory)
    root = pathlib.Path(directory) / "extension"
    manifest = json.loads((root / "package.json").read_text(encoding="utf-8"))
    if "/.github/workflows/cloud-release-candidate.yml@" not in os.environ.get("GITHUB_WORKFLOW_REF", ""):
        entry = (root / "out/src/extension.js").read_bytes()
        if not entry.startswith(b"// EditorLM desktop activation bundle\n"):
            raise SystemExit("Missing the packaged Desktop activation bundle")
    expected = json.loads((pathlib.Path(__file__).resolve().parent.parent / "package.json").read_text(encoding="utf-8"))
    if manifest["version"] != expected["version"]:
        raise SystemExit("VSIX version does not match the current source manifest.")
    overview = expected["vsce"]["readmePath"]
    if manifest.get("vsce", {}).get("readmePath") != overview:
        raise SystemExit("The extension overview path differs from the build manifest.")
    expected_overview = pathlib.Path(__file__).resolve().parents[1] / overview
    if (root / "readme.md").read_text(encoding="utf-8") != expected_overview.read_text(encoding="utf-8"):
        raise SystemExit("VSIX does not contain the exact getting-started guide.")
    for name in ("AGENTS.md", "tools/office-live.py", "tools/office_images.py", "tools/office_slide_layout.py",
                 "tools/office-live-com.ps1", "tools/office_pptx_xlsx_ooxml.py", "tools/email_source.py",
                 "tools/html_source.py", "tools/extract-source.py", "tools/source_coverage.py", "tools/registry_state.py",
                 "tools/ocr-source.py", "tools/pdf_reader.py", "tools/pdf_text.py", "tools/pdf_tables.py",
                 "tools/project_layout.py", "tools/render-source-page.py", "tools/docx_page_view.py"):
        relative = pathlib.Path("resources/project-shell") / name
        def lines(file):
            return file.read_bytes().replace(b"\r\n", b"\n")
        if lines(root / relative) != lines(pathlib.Path(__file__).resolve().parent.parent / relative):
            raise SystemExit("VSIX contains an outdated project file: " + name)
    guide = pathlib.Path("resources/guide")
    for image in (pathlib.Path(__file__).resolve().parent.parent / guide).glob("*.png"):
        if (root / guide / image.name).read_bytes() != image.read_bytes():
            raise SystemExit("VSIX contains an outdated guide image: " + image.name)
    if "editorlm.office-open-xml-viewer" not in manifest["extensionDependencies"] or "silurus.office-open-xml-viewer" in manifest["extensionDependencies"]:
        raise SystemExit("VSIX must depend on the maintained EditorLM Office viewer.")
    subprocess.run([
        "node", "-e", r'''
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const root = process.argv[1];
// Only VS Code's host API is mocked. All product imports must resolve from VSIX.
const originalLoad = Module._load;
Module._load = function (id, ...rest) {
  if (id === 'vscode') return {};
  if (id === '@dqbd/tiktoken') throw new Error('Unexpected development dependency fallback');
  return originalLoad.call(this, id, ...rest);
};
const extension = require(path.join(root, 'out/src/extension.js'));
assert.equal(typeof extension.activate, 'function');
const { agentHostIds } = require(path.join(root, 'out/src/core/agentHosts.js'));
const { desktopHelpHtml } = require(path.join(root, 'out/src/ui/desktopHelp.js'));
const displayOrder = ['en', 'fr', 'es', 'ar', 'he'];
for (const locale of displayOrder) {
  const help = desktopHelpHtml(locale, agentHostIds, {base:'guide',csp:'file:'});
  const dir = ['ar', 'he'].includes(locale) ? 'rtl' : 'ltr';
  assert.ok(help.includes(`<html lang="${locale}" dir="${dir}">`));
  assert.ok(help.includes('data-command="help-language"'));
  assert.deepEqual([...help.matchAll(/<option value="([a-z]+)"/g)].map(item => item[1]), displayOrder);
  assert.ok(help.includes(`<option value="${locale}" lang="${locale}" dir="${dir}" selected>`));
  assert.ok(help.includes('data-directory hidden'));
  for (const host of agentHostIds) assert.ok(help.includes('data-instructions="' + host + '"'));
  const images = [...help.matchAll(/<img src="guide\/([\w-]+\.png)"/g)];
  // The current screenshots show Hebrew. The other guides supply localized text.
  if (locale === 'he') assert.ok(images.length > 0);
  else {
    assert.doesNotMatch(help, /<img\b|img-src/);
    assert.doesNotMatch(help.replace(/<select\b[^>]*>[\s\S]*?<\/select>/g, ''), /[\u0590-\u05ff]/);
  }
  for (const [, image] of images) assert.ok(require('fs').existsSync(path.join(root, 'resources/guide', image)));
}
assert.equal(Object.keys(require.cache).some(name => name.endsWith('tiktoken.cjs')), false);
const { countEmbeddingInputTokens } = require(path.join(root, 'out/src/gateway/embeddingContract.js'));
assert.ok(countEmbeddingInputTokens(['שלום עולם disability regulations']) > 0);
const { estimateResponseTokens } = require(path.join(root, 'out/src/shared/responseBudget.js'));
assert.ok(estimateResponseTokens('12345678901234567890') > 5);
console.log('VSIX isolated extension-module load and tokenizer/WASM execution passed.');
''', str(root)], check=True, cwd=directory)
