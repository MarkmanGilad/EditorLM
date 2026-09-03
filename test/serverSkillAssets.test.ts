import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { initializeProject, restoreEditorLmWorkflowDefaults } from "../src/project/projectInitializer.js";

test("Python managed service validates skill and impairment-schedule stores", async () => {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("python", ["-m", "unittest", "discover", "-p", "test_*.py"], { cwd: join(process.cwd(), "gateway", "skill-service"), stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Python managed-service tests exited with ${code}.`)));
  });
});

test("project installation contains native envelopes but no complete managed bodies", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-server-skills-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const envelope = await readFile(join(root, ".agents", "skills", "editorlm-source-processing", "SKILL.md"), "utf8");
    assert.match(envelope, /^name: editorlm-source-processing$/m);
    assert.match(envelope, /call get_skill/);
    assert.doesNotMatch(envelope, /Choose exactly one complete route|Review every queued page/);
    await assert.rejects(access(join(root, ".editorlm", "skills", "defaults")));
    const manifest = JSON.parse(await readFile(join(root, ".editorlm", "state", "managed-skill-stubs.json"), "utf8")) as { skills: unknown[] };
    assert.equal(manifest.skills.length, 13);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("managed refresh preserves unrelated native skills and rejects an edited managed envelope", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-server-skills-"));
  try {
    await initializeProject(root, { conversation: "English", artifact: "English" });
    const userSkill = join(root, ".agents", "skills", "team-review", "SKILL.md");
    await mkdir(join(root, ".agents", "skills", "team-review"), { recursive: true });
    await writeFile(userSkill, "# Team-owned skill\n", "utf8");
    const managed = join(root, ".agents", "skills", "editorlm-draft", "SKILL.md");
    await writeFile(managed, "# User changed this managed path\n", "utf8");
    await assert.rejects(() => restoreEditorLmWorkflowDefaults(root), /skill-envelope collision/);
    assert.equal(await readFile(userSkill, "utf8"), "# Team-owned skill\n");
    assert.equal(await readFile(managed, "utf8"), "# User changed this managed path\n");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("the extension package excludes server-only skill bodies", async () => {
  const ignore = await readFile(".vscodeignore", "utf8");
  assert.match(ignore, /^gateway\/\*\*$/m);
  await access(join("gateway", "skill-service", "skills", "source-processing", "SKILL.md"));
  await access(join("gateway", "skill-service", "law", "statute_dict.json"));
  for (const name of await readdir(join("resources", "Law"))) {
    assert.equal(name.endsWith(".json"), false, `${name} must not remain in packaged local law resources`);
  }
  await assert.rejects(access(join("resources", "project-shell", "skills", "defaults")));
});
