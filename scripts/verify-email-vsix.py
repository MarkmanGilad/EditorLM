"""Verify the bundled EditorLM email reader VSIX (identity, editors, license, isolated load, Hebrew RTF decoding)."""
import json
import subprocess
import sys
import tempfile
import zipfile

with tempfile.TemporaryDirectory(prefix="editorlm-email-verify-") as directory:
    with zipfile.ZipFile(sys.argv[1]) as archive:
        names = archive.namelist()
        assert not any(n.startswith(("extension/node_modules/", "extension/out/")) for n in names)
        manifest = json.loads(archive.read("extension/package.json"))
        assert (manifest["publisher"], manifest["name"]) == ("editorlm", "email-reader")
        assert manifest["main"] == "./dist/extension.js"
        editors = {e["viewType"]: e for e in manifest["contributes"]["customEditors"]}
        assert set(editors) == {"editorlm-email-reader.eml", "editorlm-email-reader.msg"}
        assert all(e["priority"] == "default" for e in editors.values())
        assert all(c["command"].startswith("editorlm-email-reader.") for c in manifest["contributes"]["commands"])
        assert "emailReader" not in json.dumps(manifest)
        assert any(n.lower() == "extension/license.txt" for n in names)
        archive.extractall(directory)
    subprocess.run(["node", "-e", r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const load = Module._load;
Module._load = function(id, ...rest) {
  if (id === 'vscode') return { Disposable: class {}, EventEmitter: class { constructor() { this.event = () => {}; } } };
  return load.call(this, id, ...rest);
};
const file = path.join(process.argv[1], 'extension/dist/extension.js');
const extension = require(file);
assert.equal(typeof extension.activate, 'function');
const bundle = fs.readFileSync(file, 'utf8');
assert.ok(bundle.includes("decode: (buf, enc) => iconv.decode("), 'RTF de-encapsulation must decode code pages');
assert.ok(bundle.includes('<pre dir="auto">'), 'plain-text fallback must use automatic direction');
assert.ok(!bundle.includes("'emailReader."), 'upstream view types must be renamed');
console.log('Email reader VSIX identity, editors, license, isolated load and Hebrew fixes passed.');
""", directory], check=True)
