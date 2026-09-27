import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { readInstalledState } from "../src/capabilities/state.js";
import { readProjectCapabilities } from "../src/capabilities/projectState.js";
import { hasUsageConsent, missingHostConsent } from "../src/core/usageConsent.js";
import { listTrackedRegistrations } from "../src/integrations/registrationInventory.js";
import { syncUserSkillEnvelopes } from "../src/project/userSkills.js";

test("saved current-contract baseline states, registrations, consents and user manifests remain readable", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-host-saved-"));
  try {
    const saved = JSON.parse(await readFile("test/fixtures/agentHostSavedBaseline.json", "utf8"));
    const inventory = JSON.parse(saved["inventory.json"]);
    // Only machine-specific absolute paths are relocated; stored identities and all contract fields stay exact.
    for (const entry of Object.values(inventory.entries) as any[]) {
      for (const field of ["extensionPath", "project", "configPath"]) {
        if (entry[field]) entry[field] = resolve(entry[field].replace(/^[A-Z]:/i, "").replaceAll("\\", "/"));
      }
    }
    await writeFile(join(root, "inventory.json"), JSON.stringify(inventory));
    for (const name of ["consent.json", "installed.json"]) await writeFile(join(root, name), saved[name]);
    assert.equal(await hasUsageConsent(join(root, "consent.json")), true);
    assert.deepEqual(await missingHostConsent(["codex", "claude-code"], join(root, "consent.json")), []);
    assert.deepEqual(await readInstalledState(root), JSON.parse(saved["installed.json"]));
    assert.deepEqual(await listTrackedRegistrations(root), Object.values(inventory.entries));
    const baseline = JSON.parse(await readFile("test/fixtures/agentHostBaseline.json", "utf8"));
    for (let i = 0; i < baseline.assets.length; i++) {
      const project = join(root, String(i));
      const files = baseline.assets[i] as Record<string, string>;
      for (const [name, bytes] of Object.entries(files)) {
        await mkdir(dirname(join(project, name)), { recursive: true });
        await writeFile(join(project, name), Buffer.from(bytes, "base64"));
      }
      const state = await readProjectCapabilities(project);
      assert.ok(state);
      assert.deepEqual(state, JSON.parse(Buffer.from(files[".editorlm/state/capabilities.json"], "base64").toString()));
      await mkdir(join(project, "user Skills/fixture"), { recursive: true });
      await writeFile(join(project, "user Skills/fixture/SKILL.md"), "---\nname: fixture\ndescription: Baseline user skill\n---\n\nUser-owned instructions.\n");
      const result = await syncUserSkillEnvelopes(project, state.hosts);
      assert.deepEqual(result.ignored, []);
      assert.equal((await readFile(join(project, ".editorlm/state/user-skill-stubs.json"))).toString("base64"), files[".editorlm/state/user-skill-stubs.json"]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
