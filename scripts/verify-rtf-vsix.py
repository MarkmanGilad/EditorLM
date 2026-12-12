"""Verify the editor-only VSIX without development dependencies or project data."""
import json
import pathlib
import subprocess
import sys
import tempfile
import zipfile

with tempfile.TemporaryDirectory(prefix="editorlm-rtf-verify-") as directory:
    with zipfile.ZipFile(sys.argv[1]) as archive:
        names = archive.namelist()
        assert not any(n.startswith(("extension/resources/", "extension/src/", "extension/node_modules/")) for n in names)
        manifest = json.loads(archive.read("extension/package.json"))
        assert manifest["publisher"] == "editorlm"
        assert manifest["name"] == "rtf-markdown-editor"
        assert "chatParticipants" not in manifest["contributes"]
        editor = manifest["contributes"]["customEditors"][0]
        assert editor["viewType"] == "editorlm-rtf-markdown-editor.editor"
        assert editor["priority"] == "default"
        assert "onStartupFinished" not in manifest["activationEvents"]
        assert "onCustomEditor:" + editor["viewType"] in manifest["activationEvents"]
        assert "onView:editorlmRtfMarkdownEditor.files" in manifest["activationEvents"]
        for member in ("extension/dist/extension.js", "extension/media/editor.bundle.js"):
            data = archive.read(member)
            assert not any(marker in data for marker in (b"First 500 chars", b"markdown preview:", b"[SaveContent]"))
        assert all(c["command"].startswith("editorlm-rtf-markdown-editor.") for c in manifest["contributes"]["commands"])
        assert any(n.lower() == "extension/license.txt" for n in names)
        archive.extractall(directory)
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'desktop'))
    from evidence_viewers import adapt_desktop_links
    extension = pathlib.Path(directory) / "extension"
    adapt_desktop_links(extension, manifest["name"])
    assert b'editorlm-preview-refresh.cjs' in (extension / "dist/extension.js").read_bytes()
    assert (extension / "dist/editorlm-preview-refresh.cjs").is_file()
    subprocess.run(["node", "-e", r"""
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
Module._load = function(id, ...rest) {
  if (id === 'vscode') return { Disposable: class {}, EventEmitter: class {} };
  return load.call(this, id, ...rest);
};
const editor = require(require('node:path').join(process.argv[1], 'extension/dist/extension.js'));
assert.equal(typeof editor.activate, 'function');
assert.equal(typeof editor.deactivate, 'function');
console.log('RTF VSIX identity, default editor, license, exclusions and isolated module load passed.');
""", directory], check=True)
