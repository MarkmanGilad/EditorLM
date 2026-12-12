import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import test from "node:test";
import { prepareSetupFolder, hasDesktopProjectShell, hasExistingEditorLmProject, cloudProjectRoot } from "../src/project/setupFolder.js";

test("desktop startup requires both working folders and nonempty settings and guidance", async t => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-shell-test-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root, ".editorlm"));
  for (const name of [".editorlm/PROJECT_MAP.md",".editorlm/PROJECT_SETTINGS.md","AGENTS.md"]) await writeFile(join(root,name),"test");
  assert.equal(await hasDesktopProjectShell(root),false);
  await mkdir(join(root,"sources"));
  await writeFile(join(root,"work"), "user file");
  assert.equal(await hasDesktopProjectShell(root),false);
  await rm(join(root,"work"));
  await mkdir(join(root,"work"));
  assert.equal(await hasDesktopProjectShell(root),true);
  await writeFile(join(root,".editorlm/PROJECT_SETTINGS.md"), "");
  assert.equal(await hasDesktopProjectShell(root),false);
});

test("explicit project folder creation accepts only empty local, non-protected locations", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-folder-test-"));
  try {
    const home = join(root, "home"), protectedRoot = join(home, "application");
    await mkdir(protectedRoot, { recursive: true });
    const target = join(home, "Documents", "My Project");
    assert.equal(await prepareSetupFolder(target, [protectedRoot], home), target);
    assert.deepEqual(await readdir(target), []);
    assert.equal(await prepareSetupFolder(target, [protectedRoot], home), target);
    await writeFile(join(target, "keep.txt"), "user content");
    await assert.rejects(prepareSetupFolder(target, [protectedRoot], home), /not_empty/);
    assert.equal(await prepareSetupFolder(target, [protectedRoot], home, true), target);
    assert.deepEqual(await readdir(target), ["keep.txt"], "Native selection preserves existing files");
    await assert.rejects(prepareSetupFolder(join(target, "not-created"), [protectedRoot], home, true), /ENOENT/);
    for (const value of [undefined, "", "relative/path", "\\\\server\\share", "//server/share", `${target}\n`]) {
      await assert.rejects(prepareSetupFolder(value, [protectedRoot], home), /invalid/);
    }
    for (const value of [parse(root).root, root, home, protectedRoot, join(protectedRoot, "project")]) {
      await assert.rejects(prepareSetupFolder(value, [protectedRoot], home), /protected/);
    }
    const linked = join(home, "alias");
    await symlink(protectedRoot, linked, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(prepareSetupFolder(join(linked, "new"), [protectedRoot], home), /invalid|protected/);
    assert.deepEqual(await readdir(protectedRoot), []);
    assert.deepEqual(await readdir(target), ["keep.txt"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("folder handoff recognizes EditorLM data without parsing or modifying it", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-existing-folder-"));
  try {
    assert.equal(await hasExistingEditorLmProject(root), false);
    await writeFile(join(root, "AGENTS.md"), "An unrelated code project");
    assert.equal(await hasExistingEditorLmProject(root), false);
    for (const marker of ["PROJECT_MAP.md", "PROJECT_SETTINGS.md", "state/capabilities.json", "state/source-registry.json"]) {
      const file = join(root, ".editorlm", marker);
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, "Existing data, even if damaged, must be preserved");
      assert.equal(await hasExistingEditorLmProject(root), true);
      await rm(file);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("cloud project selection stays inside Documents, including resolved ancestors", async () => {
  // The configured Documents boundary is canonical. Runner TEMP itself may
  // be an alias (e.g. /var on macOS). Exercise links below the boundary.
  const root = await mkdtemp(join(await realpath(tmpdir()), "editorlm-cloud-folders-"));
  try {
    const home = join(root, "home"), documents = join(home, "Documents"), project = join(documents, "Project"), outside = join(home, "Other");
    await mkdir(project, { recursive: true });
    await mkdir(outside);
    await writeFile(join(project, "keep.txt"), "preserve");
    assert.equal(await prepareSetupFolder(project, [], home, true, documents), project);
    for (const value of [documents, outside, join(documents, "..", "Other"), join(home, "Documents-other")]) {
      await assert.rejects(prepareSetupFolder(value, [], home, true, documents), /protected/);
    }
    const link = join(documents, "outside-link");
    await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
    await mkdir(join(outside, "Existing"));
    await assert.rejects(prepareSetupFolder(join(link, "Existing"), [], home, true, documents), /protected/);
    const nested = join(home, "עבודות במתמטיקה", "שנה א", "מחקר");
    await mkdir(nested, { recursive: true });
    assert.equal(await prepareSetupFolder(nested, [], home, true, home), nested);
    await mkdir(join(nested, ".editorlm"));
    await writeFile(join(nested, ".editorlm", "PROJECT_MAP.md"), "project");
    await assert.rejects(prepareSetupFolder(join(nested, "child"), [], home, false, home), /protected/);
    await assert.rejects(prepareSetupFolder(join(home, ".codex", "project"), [], home, false, home), /protected/);
    const localAlias = join(home, "inside-alias");
    await symlink(nested, localAlias, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(prepareSetupFolder(join(localAlias, "child"), [], home, false, home), /protected/);
    assert.deepEqual(await readdir(project), ["keep.txt"]);
    assert.equal(await prepareSetupFolder(outside, [], home, true), outside, "Desktop folder selection remains unrestricted by the cloud Documents boundary");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cloud selection root is Documents rather than the account home", () => {
  assert.equal(cloudProjectRoot("linux", true, "/srv/editorlm/user"), join("/srv/editorlm/user", "Documents"));
  assert.equal(cloudProjectRoot("linux", false, "/srv/editorlm/user"), undefined);
});
