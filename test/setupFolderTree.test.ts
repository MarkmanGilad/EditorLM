import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { inspectSetupLocation, setupLocationBranches, createSetupLocation, deleteSetupLocation } from "../src/project/setupFolderTree.js";

test("folder selection starts at Documents, supports nested locations and never lists files", async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), "editorlm-folder-tree-"));
  const root = path.join(home, "Documents");
  try {
    await fs.mkdir(root);
    await fs.mkdir(path.join(root, "עבודות במדעי המחשב"));
    await fs.writeFile(path.join(root, "private.txt"), "not a folder");
    await fs.mkdir(path.join(root, ".private"));
    const parent = path.join(root, "עבודות במדעי המחשב");
    const child = await createSetupLocation(root, parent, "תרגיל 1", false);
    assert.deepEqual((await setupLocationBranches(root, child, false)).map(row => row.path), [root, parent, child]);
    assert.deepEqual((await inspectSetupLocation(root, root, false)).children.map(row => row.name).sort(), ["עבודות במדעי המחשב"]);
    assert.equal((await inspectSetupLocation(root, child, false)).canDelete, true);
    await assert.rejects(createSetupLocation(root, parent, "תרגיל 1", false), { code: "EEXIST" });
    assert.equal(await deleteSetupLocation(root, child), parent);
    await assert.rejects(fs.stat(child), { code: "ENOENT" });
    for (const outside of [home, path.join(home, "Other"), path.join(home, "Documents-other")]) {
      await assert.rejects(inspectSetupLocation(root, outside, false));
      await assert.rejects(createSetupLocation(root, outside, "no", false));
      await assert.rejects(deleteSetupLocation(root, outside));
    }
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test("folder actions protect roots, initialized projects, hidden entries, links and nonempty folders", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-folder-guard-"));
  const outside = await fs.mkdtemp(path.join(tmpdir(), "editorlm-folder-outside-"));
  try {
    const documents = path.join(root, "Documents"), project = path.join(documents, "existing");
    await fs.mkdir(path.join(project, ".editorlm", "state"), { recursive: true });
    await fs.writeFile(path.join(project, ".editorlm", "state", "capabilities.json"), "{}");
    await fs.mkdir(path.join(project, "sources"));
    assert.equal((await inspectSetupLocation(documents, project, true)).canSelect, true);
    assert.equal((await inspectSetupLocation(documents, project, false)).canSelect, false);
    for (const target of [root, documents, project]) await assert.rejects(deleteSetupLocation(documents, target));
    for (const target of [outside, path.join(project, "sources"), path.join(root, ".secret")]) await assert.rejects(inspectSetupLocation(documents, target, true));
    for (const name of ["..", "../outside", "a/b", " a ", ".secret", ""]) await assert.rejects(createSetupLocation(documents, documents, name, false));
    await fs.symlink(outside, path.join(documents, "linked"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(inspectSetupLocation(documents, path.join(documents, "linked"), true));
    const empty = await createSetupLocation(documents, documents, "accidental", false);
    assert.equal((await inspectSetupLocation(documents, empty, false)).canDelete, true);
    await fs.writeFile(path.join(empty, ".keep"), "preserve");
    await assert.rejects(deleteSetupLocation(documents, empty));
    assert.equal(await fs.readFile(path.join(empty, ".keep"), "utf8"), "preserve");
  } finally { await fs.rm(root, { recursive: true, force: true });await fs.rm(outside, { recursive: true, force: true }); }
});

test("folder display omits server and home paths while retaining the Documents hierarchy", async () => {
  const { displaySetupLocation } = await import("../src/ui/setupFolderTree.js");
  const root = "/srv/editorlm/user/Documents";
  assert.equal(displaySetupLocation(root, root), "Documents");
  assert.equal(displaySetupLocation(root + "/עבודות/תרגיל 1", root), "Documents / עבודות / תרגיל 1");
  assert.equal(displaySetupLocation(root + "-other", root), "");
  assert.equal(displaySetupLocation("/srv/editorlm/user/Other", root), "");
  assert.equal(displaySetupLocation("", root), "");
});
