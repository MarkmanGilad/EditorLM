import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { isUserSkillPath, syncUserSkillEnvelopes } from "../src/project/userSkills.js";

const userSkill = (description: string) => `---\nname: preferred-method\ndescription: ${description}\n---\n\n# Preferred method\n\nFollow my procedure.\n`;

test("visible user skills receive separate owned Codex and Claude discovery stubs", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-user-skills-"));
  const source = join(root, ".editorlm", "skills", "user", "preferred-method", "SKILL.md");
  try {
    await mkdir(dirname(source), { recursive: true });
    await writeFile(source, userSkill("Use the user's preferred method."), "utf8");

    const result = await syncUserSkillEnvelopes(root, ["codex", "claude-code"]);
    assert.deepEqual(result, { synchronized: 2, ignored: [] });
    const codex = await readFile(join(root, ".agents", "skills", "preferred-method", "SKILL.md"), "utf8");
    const claude = await readFile(join(root, ".claude", "skills", "preferred-method", "SKILL.md"), "utf8");
    assert.equal(codex, claude);
    assert.match(codex, /\.editorlm\/skills\/user\/preferred-method\/SKILL\.md/);
    assert.match(codex, /^name: preferred-method$/m);
    const manifest = JSON.parse(await readFile(join(root, ".editorlm", "state", "user-skill-stubs.json"), "utf8"));
    assert.deepEqual(manifest.stubs.map((record: any) => record.host).sort(), ["claude-code", "codex"]);

    await writeFile(source, userSkill("Use the revised preferred method."), "utf8");
    await syncUserSkillEnvelopes(root, ["codex", "claude-code"]);
    assert.match(await readFile(join(root, ".agents", "skills", "preferred-method", "SKILL.md"), "utf8"), /revised preferred method/);

    await writeFile(source, "# Temporarily incomplete\n", "utf8");
    await syncUserSkillEnvelopes(root, ["codex"]);
    await assert.rejects(access(join(root, ".claude", "skills", "preferred-method", "SKILL.md")));
    await assert.rejects(access(join(root, ".agents", "skills", "preferred-method", "SKILL.md")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("user-skill synchronization preserves invalid sources and foreign native skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-user-skills-safe-"));
  const userRoot = join(root, ".editorlm", "skills", "user");
  try {
    await mkdir(join(userRoot, "draft-method"), { recursive: true });
    await writeFile(join(userRoot, "draft-method", "SKILL.md"), "# Incomplete user skill\n", "utf8");
    const incomplete = await syncUserSkillEnvelopes(root, ["codex"]);
    assert.equal(incomplete.synchronized, 0);
    assert.equal(incomplete.ignored.length, 1);
    assert.equal(await readFile(join(userRoot, "draft-method", "SKILL.md"), "utf8"), "# Incomplete user skill\n");

    await mkdir(join(userRoot, "preferred-method"), { recursive: true });
    await writeFile(join(userRoot, "preferred-method", "SKILL.md"), userSkill("A valid user skill."), "utf8");
    await mkdir(join(root, ".agents", "skills", "preferred-method"), { recursive: true });
    const foreign = "# Existing native skill\n";
    await writeFile(join(root, ".agents", "skills", "preferred-method", "SKILL.md"), foreign, "utf8");
    const collision = await syncUserSkillEnvelopes(root, ["codex", "claude-code"]);
    assert.equal(collision.synchronized, 1);
    assert.ok(collision.ignored.some(item => item.includes("codex")));
    assert.equal(await readFile(join(root, ".agents", "skills", "preferred-method", "SKILL.md"), "utf8"), foreign);
    await access(join(root, ".claude", "skills", "preferred-method", "SKILL.md"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("removing a user skill retires only unchanged generated stubs", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-user-skills-retire-"));
  const skillRoot = join(root, ".editorlm", "skills", "user", "preferred-method");
  try {
    await mkdir(skillRoot, { recursive: true });
    await writeFile(join(skillRoot, "SKILL.md"), userSkill("A removable user skill."), "utf8");
    await syncUserSkillEnvelopes(root, ["codex", "claude-code"]);
    await rm(join(skillRoot, "SKILL.md"), { force: true });
    await syncUserSkillEnvelopes(root, ["codex", "claude-code"]);
    await assert.rejects(access(join(root, ".agents", "skills", "preferred-method", "SKILL.md")));
    await assert.rejects(access(join(root, ".claude", "skills", "preferred-method", "SKILL.md")));
    assert.equal(isUserSkillPath(root, join(root, ".editorlm", "skills", "user", "new-skill", "SKILL.md")), true);
    assert.equal(isUserSkillPath(root, join(root, "sources", "SKILL.md")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a damaged user-skill receipt preserves existing native files without blocking other discovery", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-user-skills-receipt-"));
  const source = join(root, ".editorlm", "skills", "user", "preferred-method", "SKILL.md");
  const codex = join(root, ".agents", "skills", "preferred-method", "SKILL.md");
  try {
    await mkdir(dirname(source), { recursive: true });
    await mkdir(dirname(codex), { recursive: true });
    await mkdir(join(root, ".editorlm", "state"), { recursive: true });
    await writeFile(source, userSkill("A recoverable user skill."), "utf8");
    await writeFile(codex, "# Preserve this native file\n", "utf8");
    await writeFile(join(root, ".editorlm", "state", "user-skill-stubs.json"), "{broken", "utf8");

    const result = await syncUserSkillEnvelopes(root, ["codex", "claude-code"]);
    assert.equal(result.synchronized, 1);
    assert.ok(result.ignored.some(item => item.includes("receipt was invalid")));
    assert.equal(await readFile(codex, "utf8"), "# Preserve this native file\n");
    await access(join(root, ".claude", "skills", "preferred-method", "SKILL.md"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
