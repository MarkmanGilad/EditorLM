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
        assert all(c["command"].startswith("editorlm-rtf-markdown-editor.") for c in manifest["contributes"]["commands"])
        assert any(n.lower() == "extension/license.txt" for n in names)
        archive.extractall(directory)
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
