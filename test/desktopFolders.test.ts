import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseDesktopFolder, ownsDesktopStarter } from "../src/project/desktopFolders.js";

test("desktop startup preserves occupied folders, restores initialized projects and ignores replaced starters", async t => {
  const documents = await mkdtemp(join(tmpdir(), "editorlm-starter-"));
  t.after(() => rm(documents, {recursive:true, force:true}));
  const occupied = join(documents, "EditorLM", "My Project");
  await mkdir(occupied, {recursive:true});
  await writeFile(join(occupied, "mine.txt"), "original");
  const starter = await chooseDesktopFolder(documents, {last: occupied});
  assert.equal(starter.open, occupied + " 2");
  assert.ok(await ownsDesktopStarter(starter.open, starter));
  if (process.platform === "win32") assert.ok(await ownsDesktopStarter(starter.open.toLowerCase(), starter));
  assert.equal((await chooseDesktopFolder(documents, starter)).open, starter.open);
  await mkdir(join(occupied, ".editorlm"));
  await writeFile(join(occupied, ".editorlm", "PROJECT_MAP.md"), "existing project");
  assert.equal((await chooseDesktopFolder(documents, {...starter, last: occupied})).open, occupied);
  await rename(starter.open, starter.open + "-archived");
  await mkdir(starter.open);
  assert.equal(await ownsDesktopStarter(starter.open, starter), false);
  assert.equal((await chooseDesktopFolder(documents, starter)).open, occupied + " 3");
  assert.equal(await readFile(join(occupied, "mine.txt"), "utf8"), "original");
});
