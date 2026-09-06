import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateOwnedCodexRegistration, ownedCodexSection } from "../src/integrations/codexMcpOwnership.js";
import { editorLmMcpTools, isLegacyEditorLmMcpSection } from "../src/integrations/codexMcpConfig.js";

function legacySection(registry: string, server = join(registry, "..", "mcp-runtime", "mcp", "server.js")): string {
  const tools: string[] = editorLmMcpTools.filter(tool => !["editorlm_manage_capabilities", "editorlm_add_ocr_language"].includes(tool));
  tools.splice(5, 0, "search_impairment_schedule");
  return `[mcp_servers.editorlm]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([server, "--bridge-registry", registry])}\nstartup_timeout_sec = 30\n`
    + tools.map(tool => `\n[mcp_servers.editorlm.tools.${tool}]\napproval_mode = "approve"\n`).join("");
}

test("known pre-receipt installation migrates with a byte-for-byte backup and retained legacy users", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-legacy-migration-"));
  const config = join(root, "config.toml"), registryPath = join(root, "storage", "mcp-bridges");
  const original = '[mcp_servers.other]\ncommand = "other"\n\n' + legacySection(registryPath);
  try {
    await fs.writeFile(config, original);
    const next = { ...registration, registryPath, serverPath: join(root, "storage", "mcp-runtimes", "2.0.8", "mcp", "server.js") };
    assert.equal(isLegacyEditorLmMcpSection(ownedCodexSection(original), registryPath), true);
    await Promise.all(["new-profile/a", "new-profile/b"].map(owner =>
      updateOwnedCodexRegistration(config, owner, next).catch(error => {
        assert.match(error.message, /registration_busy/);
      })));
    await updateOwnedCodexRegistration(config, "new-profile/a", next);
    await updateOwnedCodexRegistration(config, "new-profile/b", next);
    const backups = (await fs.readdir(root)).filter(name => name.includes("legacy-backup"));
    assert.equal(backups.length, 1);
    assert.equal(await fs.readFile(join(root, backups[0]), "utf8"), original);
    const saved = JSON.parse(await fs.readFile(`${config}.editorlm-receipt.json`, "utf8"));
    assert.equal(Object.keys(saved.owners).length, 3);
    await updateOwnedCodexRegistration(config, "new-profile/a");
    await updateOwnedCodexRegistration(config, "new-profile/b");
    const retained = await fs.readFile(config, "utf8");
    assert.match(retained, /mcp_servers.other/);
    assert.match(retained, /mcp_servers.editorlm/);
    assert.match(retained, /search_impairment_schedule/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("legacy recognition refuses changed policies, unrelated storage, duplicate sections and extra settings", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-legacy-refusal-"));
  const registryPath = join(root, "storage", "mcp-bridges"), config = join(root, "config.toml");
  const original = legacySection(registryPath);
  try {
    for (const changed of [original.replace('= 30', '= 60'), original.replace('"approve"', '"deny"'),
      original + 'custom = true\n', original + original,
      legacySection(join(root, "other", "mcp-bridges")), legacySection(registryPath, join(root, "user-server.js")),
      original + '\n[mcp_servers."editorlm"]\ncommand = "other"\n']) {
      await fs.writeFile(config, changed);
      await assert.rejects(updateOwnedCodexRegistration(config, "new", { ...registration, registryPath }), /ownership_conflict/);
      assert.equal(await fs.readFile(config, "utf8"), changed);
      assert.equal((await fs.readdir(root)).some(name => name.includes("legacy-backup")), false);
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("rollback of a failed Codex registration leaves an unowned connection untouched and is repeatable", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-failed-registration-"));
  const config = join(root, "config.toml");
  try {
    const original = '[mcp_servers.editorlm]\ncommand = "user-owned"\n';
    await fs.writeFile(config, original);
    await assert.rejects(updateOwnedCodexRegistration(config, "failed", registration), /ownership_conflict/);
    assert.equal(await updateOwnedCodexRegistration(config, "failed"), false);
    assert.equal(await updateOwnedCodexRegistration(config, "failed"), false);
    assert.equal(await fs.readFile(config, "utf8"), original);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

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
