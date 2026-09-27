import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentHostIds, agentHosts, type AgentHost } from "../src/core/agentHosts.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";
import { refreshManagedProjectAssets } from "../src/project/projectAssets.js";
import { connectionNoticeFromRouter } from "../src/project/agentConnectionNotice.js";

const core = ["corpus", "project-subject", "source-processing", "source-summary", "evidence-assessment", "embedding", "plan", "draft", "document-review", "finalize", "evidence-packet"];
const enabled = {
  "editorlm.core": { version: "1.4.0", enabledAt: "2026-09-26T00:00:00Z", skills: core.map(name => ({ name: `editorlm-${name}`, description: name })) },
  "medical.il-disability": { version: "1.4.0", enabledAt: "2026-09-26T00:00:00Z", skills: [{ name: "editorlm-medical-evidence-classification", description: "Medical test" }] },
};
async function state(root: string, hosts: AgentHost[]) {
  await writeProjectCapabilities(root, { schemaVersion: 1, hosts, enabled, pendingReload: false });
  await refreshManagedProjectAssets(root, 2);
}
test("all seven host combinations and removals preserve shared skills, receipts and local notices", async () => {
  for (let mask = 1; mask < 8; mask++) {
    const hosts = agentHostIds.filter((_, index) => mask & (1 << index));
    const root = await mkdtemp(join(tmpdir(), "editorlm-shared-hosts-"));
    try {
      await mkdir(join(root, "user Skills", "example"), { recursive: true });
      await writeFile(join(root, "user Skills", "example", "SKILL.md"), "---\nname: example\ndescription: User example\n---\nPrivate user instructions.\n");
      for (const selected of [hosts, ...hosts.flatMap(host => hosts.length > 1 ? [hosts.filter(candidate => candidate !== host)] : [])]) {
        await state(root, [...selected]);
        for (const receipt of ["managed-skill-stubs.json", "user-skill-stubs.json"]) {
          const manifest = JSON.parse(await readFile(join(root, ".editorlm/state", receipt), "utf8"));
          const entries = manifest.skills ?? manifest.stubs;
          assert.equal(new Set(entries.map((item: any) => item.path)).size, entries.length);
          const dirs = new Set<string>(selected.map(host => agentHosts[host].skillsDir));
          for (const directory of [".agents/skills", ".claude/skills"]) {
            const name = receipt.startsWith("managed") ? "editorlm-medical-evidence-classification" : "example";
            const content = await readFile(join(root, directory, name, "SKILL.md"), "utf8").catch(() => undefined);
            assert.equal(Boolean(content), dirs.has(directory), `${selected}: ${directory}`);
          }
        }
        for (const router of ["AGENTS.md", "CLAUDE.md"]) {
          const content = await readFile(join(root, router), "utf8");
          assert.ok(content.startsWith(connectionNoticeFromRouter(await readFile("resources/project-shell/AGENTS.md", "utf8"))));
          assert.equal(content.includes("get_project_workflow"), selected.some(host => agentHosts[host].routerFile === router));
        }
      }
      assert.match(await readFile(join(root, "user Skills/example/SKILL.md"), "utf8"), /Private user instructions/);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});
test("notice-only router preserves pre-existing user instructions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-foreign-router-"));
  try {
    await writeFile(join(root, "CLAUDE.md"), "User owned, leave intact.\n");
    await state(root, ["codex"]);
    assert.equal(await readFile(join(root, "CLAUDE.md"), "utf8"), "User owned, leave intact.\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});
