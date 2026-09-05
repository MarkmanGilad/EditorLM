"""Load the actual VSIX in isolation, without development node_modules."""
import pathlib
import fnmatch
import subprocess
import sys
import tempfile
import zipfile


with tempfile.TemporaryDirectory(prefix="editorlm-vsix-check-") as directory:
    with zipfile.ZipFile(sys.argv[1]) as package:
        forbidden_prefixes = (
            "extension/.agents/", "extension/.claude/", "extension/resources/Law/",
            "extension/out/src/impairmentSchedule/",
            "extension/resources/project-shell/skills/stubs/medical-",
            "extension/supabase/", "extension/gateway/", "extension/scripts/",
            "extension/.test-runtime/", "extension/.test-supabase/",
            "extension/.test-postgres/", "extension/.github/",
        )
        forbidden = [name for name in package.namelist()
                     if name.startswith(forbidden_prefixes)
                     or "editorlm-medical-" in name
                     or fnmatch.fnmatchcase(name, "extension/render*.yaml")]
        if forbidden:
            raise SystemExit("Core VSIX contains optional medical or development-only assets: " + forbidden[0])
        package.extractall(directory)
    root = pathlib.Path(directory) / "extension"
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
const { countEmbeddingInputTokens } = require(path.join(root, 'out/src/gateway/embeddingContract.js'));
assert.ok(countEmbeddingInputTokens(['שלום עולם disability regulations']) > 0);
console.log('VSIX isolated extension-module load and tokenizer/WASM execution passed.');
''', str(root)], check=True, cwd=directory)
