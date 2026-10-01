import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("installed VSIX reuse requires the selected profile, full payload and matching version", () => {
  const result = spawnSync(process.platform === "win32" ? "python" : "python3", ["-X", "utf8", "-c", String.raw`
import importlib.util,json,pathlib,tempfile
from zipfile import ZipFile
spec=importlib.util.spec_from_file_location('verify','installer/verify-installed-vsix.py')
helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)
with tempfile.TemporaryDirectory(prefix='editorlm-vsix-reuse-') as tmp:
 root=pathlib.Path(tmp);user=root/'User';extensions=root/'extensions';directory=extensions/'editorlm.sample-1.0.0'
 (user/'globalStorage').mkdir(parents=True);(user/'profiles/selected').mkdir(parents=True);(directory/'dist').mkdir(parents=True)
 manifest={'publisher':'editorlm','name':'sample','version':'1.0.0','main':'dist/main.js'}
 vsix=root/'sample.vsix'
 with ZipFile(vsix,'w') as archive:
  archive.writestr('extension/package.json',json.dumps(manifest))
  archive.writestr('extension/dist/main.js',b'original payload')
  archive.writestr('extension/LICENSE',b'license')
 registry=user/'globalStorage/storage.json';inventory=user/'profiles/selected/extensions.json'
 profile={'name':'EditorLM','location':'selected'}
 registry.write_text(json.dumps({'userDataProfiles':[profile]}))
 entry={'identifier':{'id':'editorlm.sample'},'version':'1.0.0','relativeLocation':directory.name}
 inventory.write_text(json.dumps([entry]))
 (directory/'package.json').write_text(json.dumps({**manifest,'__metadata':{'installedTimestamp':123}}))
 (directory/'dist/main.js').write_bytes(b'original payload');(directory/'LICENSE').write_bytes(b'license')
 def check(): return helper.matches(vsix,user,'EditorLM',extensions)
 assert check()
 # Installation metadata differs normally; payload changes never count as reusable.
 (directory/'dist/main.js').write_bytes(b'changed');assert not check()
 (directory/'dist/main.js').write_bytes(b'original payload');(directory/'LICENSE').unlink();assert not check()
 (directory/'LICENSE').write_bytes(b'license');assert check()
 (directory/'package.json').write_text(json.dumps({**manifest,'main':'different.js'}));assert not check()
 (directory/'package.json').write_text(json.dumps(manifest))
 inventory.write_text(json.dumps([{**entry,'version':'0.9.0'}]));assert not check()
 (extensions/'extensions.json').write_text(json.dumps([entry]));inventory.write_text('[]');assert not check()
 registry.write_text(json.dumps({'userDataProfiles':[{**profile,'useDefaultFlags':{'extensions':True}}]}));assert check()
 registry.write_text(json.dumps({'userDataProfiles':[profile]}))
 for invalid in [[entry,entry],[{**entry,'relativeLocation':'../outside'}]]:
  inventory.write_text(json.dumps(invalid))
  try: check()
  except ValueError: pass
  else: raise AssertionError('Unsafe or ambiguous registration accepted')
 inventory.write_text(json.dumps([entry]));assert check()
print('selected profile, metadata, missing/changed files, version and unsafe registration checks passed')
`], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
