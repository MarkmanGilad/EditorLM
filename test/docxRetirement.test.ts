import assert from "node:assert/strict";
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { refreshManagedTools } from "../src/project/projectAssets.js";

test("package verification rejects a VSIX containing the retired DOCX builder", async () => {
  await promisify(execFile)("python", ["-c", String.raw`
import pathlib, subprocess, sys, tempfile, zipfile
with tempfile.TemporaryDirectory() as folder:
 path=pathlib.Path(folder)/'invalid.vsix'
 with zipfile.ZipFile(path,'w') as package:
  package.writestr('extension/resources/project-shell/tools/build_hebrew_docx.py','retired')
 result=subprocess.run([sys.executable,'scripts/verify-vsix.py',str(path)],capture_output=True,text=True)
 assert result.returncode != 0 and 'build_hebrew_docx.py' in result.stderr, result
`]);
});

test("retired DOCX builder is absent from fresh installs and only known copies are removed", async t => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-docx-retirement-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const retired = join(root, ".editorlm/tools/build_hebrew_docx.py");
  await refreshManagedTools(root);
  await assert.rejects(lstat(retired), {code: "ENOENT"});
  await assert.rejects(lstat("resources/project-shell/tools/build_hebrew_docx.py"), {code: "ENOENT"});
  const original = gunzipSync(await readFile("test/fixtures/retired-hebrew-docx-builder.py.gz")).toString("utf8");
  for (const content of [original, original.replace(/\n/g, "\r\n")]) {
    await writeFile(retired, content);
    await refreshManagedTools(root);
    await assert.rejects(lstat(retired), {code: "ENOENT"});
  }
  const edited = original + "\n# local user change\n";
  await writeFile(retired, edited);
  await refreshManagedTools(root);
  await refreshManagedTools(root);
  assert.equal(await readFile(retired, "utf8"), edited);
  for (const name of ["finalize-word.py", "docx_validation.py", "docx_creation.py"])
    assert.deepEqual(await readFile(join(root, ".editorlm/tools", name)), await readFile(join("resources/project-shell/tools", name)));
});

test("retirement preserves a symbolic link even when its target is a known managed copy", async t => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-docx-retirement-link-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  await refreshManagedTools(root);
  const original = gunzipSync(await readFile("test/fixtures/retired-hebrew-docx-builder.py.gz"));
  const target = join(root, "user-owned.py"), retired = join(root, ".editorlm/tools/build_hebrew_docx.py");
  await writeFile(target, original);
  try { await symlink(target, retired, "file"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") { t.skip("File symlink creation unavailable on this Windows host"); return; }
    throw error;
  }
  await refreshManagedTools(root);
  assert.equal((await lstat(retired)).isSymbolicLink(), true);
  assert.deepEqual(await readFile(target), original);
});
