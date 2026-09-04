import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateOwnedCodexRegistration } from "../src/integrations/codexMcpOwnership.js";

const registration = { command: process.execPath, serverPath: "/test/server.js", registryPath: "/test/bridges", medical: false };
test("shared Codex permissions are a union and removing one owner preserves others", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-codex-owner-"));
  const config = join(root, "config.toml");
  const original = '[mcp_servers.other]\ncommand = "other"\n';
  try {
    await fs.writeFile(config, original);
    await updateOwnedCodexRegistration(config, "profile-a/project-a", registration);
    assert.doesNotMatch(await fs.readFile(config, "utf8"), /search_impairment_schedule/);
    await updateOwnedCodexRegistration(config, "profile-b/project-b", { ...registration, medical: true });
    await updateOwnedCodexRegistration(config, "profile-a/project-a", registration);
    assert.match(await fs.readFile(config, "utf8"), /search_impairment_schedule/);
    await updateOwnedCodexRegistration(config, "profile-b/project-b");
    const remaining = await fs.readFile(config, "utf8");
    assert.match(remaining, /mcp_servers.editorlm/);
    assert.doesNotMatch(remaining, /search_impairment_schedule/);
    await updateOwnedCodexRegistration(config, "profile-a/project-a");
    assert.equal((await fs.readFile(config, "utf8")).trim(), original.trim());
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Codex registration refuses unowned and user-edited entries", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-codex-conflict-"));
  const config = join(root, "config.toml");
  try {
    await fs.writeFile(config, '[mcp_servers.editorlm]\ncommand = "user-owned"\n');
    await assert.rejects(updateOwnedCodexRegistration(config, "profile/project", registration), /ownership_conflict/);
    await fs.writeFile(config, "");
    await updateOwnedCodexRegistration(config, "profile/project", registration);
    const edited = (await fs.readFile(config, "utf8")).replace("startup_timeout_sec = 30", "startup_timeout_sec = 60");
    await fs.writeFile(config, edited);
    await assert.rejects(updateOwnedCodexRegistration(config, "profile/project"), /ownership_conflict/);
    assert.equal(await fs.readFile(config, "utf8"), edited);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
