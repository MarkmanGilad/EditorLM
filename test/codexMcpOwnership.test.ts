import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { updateOwnedCodexRegistration, ownedCodexSection } from "../src/integrations/codexMcpOwnership.js";
import { editorLmMcpTools, isLegacyEditorLmMcpSection, legacyEditorLmBridgeRegistryPaths } from "../src/integrations/codexMcpConfig.js";

function legacySection(registry: string, server = join(registry, "..", "mcp-runtime", "mcp", "server.js")): string {
  // Frozen pre-receipt catalog: historical migration must not track today's tool list.
  const tools = [
    "editorlm_project_status", "editorlm_quote_embedding", "editorlm_embed_sources",
    "editorlm_embedding_status", "semantic_search_sources", "search_impairment_schedule",
    "editorlm_open_project_file", "editorlm_get_source_processing_status", "editorlm_extract_source",
    "editorlm_start_source_ocr", "editorlm_get_source_review_queue", "editorlm_get_source_unresolved_pages",
    "editorlm_open_source_page", "editorlm_get_rendered_source_page", "editorlm_submit_source_page_review",
    "editorlm_complete_source_review", "editorlm_update_corpus_map", "editorlm_estimate_embedding_tokens",
    "editorlm_build_evidence_pdf", "editorlm_finalize_document", "editorlm_finalize_word",
    "get_project_workflow", "get_skill_reference", "get_skill",
  ];
  return `[mcp_servers.editorlm]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify([server, "--bridge-registry", registry])}\nstartup_timeout_sec = 30\n`
    + tools.map(tool => `\n[mcp_servers.editorlm.tools.${tool}]\napproval_mode = "approve"\n`).join("");
}

test("pre-receipt VS Code storage migrates to the different application-wide bridge directory", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-cross-storage-migration-"));
  const config = join(root, "config.toml");
  const legacyRegistry = join(root, "Roaming", "Code", "User", "globalStorage", "editorlm.editorlm", "mcp-bridges");
  const registryPath = join(root, "Local", "EditorLM", "mcp-bridges");
  const original = '[mcp_servers.other]\ncommand = "other"\n\n' + legacySection(legacyRegistry);
  const next = { ...registration, registryPath, legacyRegistryPaths: [legacyRegistry],
    serverPath: join(root, "Local", "EditorLM", "mcp-runtimes", "new", "mcp", "server.js") };
  try {
    await fs.writeFile(config, original);
    assert.equal(isLegacyEditorLmMcpSection(ownedCodexSection(original), registryPath), false,
      "The actual legacy and destination paths differ; do not collapse them in this regression");
    assert.equal(await updateOwnedCodexRegistration(config, "new-profile/project", next), true);
    const migrated = await fs.readFile(config, "utf8");
    assert.ok(migrated.includes(JSON.stringify(registryPath)));
    assert.ok(!migrated.includes(JSON.stringify(legacyRegistry)));
    assert.match(migrated, /mcp_servers.other/);
    assert.equal(await updateOwnedCodexRegistration(config, "new-profile/project", next), false, "Retry is idempotent");
    const backups = (await fs.readdir(root)).filter(name => name.includes("legacy-backup"));
    assert.equal(backups.length, 1);
    assert.equal(await fs.readFile(join(root, backups[0]), "utf8"), original);
    assert.equal(Object.keys(JSON.parse(await fs.readFile(`${config}.editorlm-receipt.json`, "utf8")).owners).length, 2);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("legacy locations come only from the VS Code extension storage layout", () => {
  assert.deepEqual(legacyEditorLmBridgeRegistryPaths("C:\\Users\\test\\AppData\\Roaming\\Code\\User\\profiles\\abc\\globalStorage\\editorlm.editorlm"), [
    "C:\\Users\\test\\AppData\\Roaming\\Code\\User\\profiles\\abc\\globalStorage\\editorlm.editorlm\\mcp-bridges",
    "C:\\Users\\test\\AppData\\Roaming\\Code\\User\\globalStorage\\editorlm.editorlm\\mcp-bridges",
  ]);
  assert.deepEqual(legacyEditorLmBridgeRegistryPaths("/user-data/User/globalStorage/editorlm.editorlm"), ["/user-data/User/globalStorage/editorlm.editorlm/mcp-bridges"]);
  assert.deepEqual(legacyEditorLmBridgeRegistryPaths("/user-data/User/profiles/abc/globalStorage/editorlm.editorlm"), [
    "/user-data/User/profiles/abc/globalStorage/editorlm.editorlm/mcp-bridges", "/user-data/User/globalStorage/editorlm.editorlm/mcp-bridges",
  ]);
  for (const invalid of ["relative/globalStorage/editorlm.editorlm", "/data/sources/editorlm.editorlm", "/data/globalStorage/other.extension"]) {
    assert.deepEqual(legacyEditorLmBridgeRegistryPaths(invalid), []);
  }
});

test("cross-storage migration still rejects foreign paths, changed policy and mismatched receipts", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-cross-storage-refusal-"));
  const config = join(root, "config.toml"), legacyRegistry = join(root, "old", "mcp-bridges");
  const next = { ...registration, registryPath: join(root, "new", "mcp-bridges"), legacyRegistryPaths: [legacyRegistry] };
  try {
    for (const content of [legacySection(join(root, "foreign", "mcp-bridges")), legacySection(legacyRegistry).replace('"approve"', '"deny"')]) {
      await fs.writeFile(config, content);
      await assert.rejects(updateOwnedCodexRegistration(config, "new", next), /ownership_conflict/);
      assert.equal(await fs.readFile(config, "utf8"), content);
    }
    const original = legacySection(legacyRegistry);
    await fs.writeFile(config, original);
    const receipt = JSON.stringify({ schemaVersion: 1, owners: {}, ownedHash: "0".repeat(64) });
    await fs.writeFile(`${config}.editorlm-receipt.json`, receipt);
    await assert.rejects(updateOwnedCodexRegistration(config, "new", next), /ownership_conflict/);
    assert.equal(await fs.readFile(config, "utf8"), original);
    assert.equal(await fs.readFile(`${config}.editorlm-receipt.json`, "utf8"), receipt);
    assert.equal((await fs.readdir(root)).some(name => name.includes("legacy-backup")), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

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


test("unchanged Codex connection preserves later user settings and does not request reload", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-codex-no-reload-"));
  const config = join(root, "config.toml");
  try {
    assert.equal(await updateOwnedCodexRegistration(config, "profile/project", registration), true);
    const registered = await fs.readFile(config, "utf8");
    for (const newline of ["\n", "\r\n"]) {
      const current = (registered + '\n[projects.fixture]\ntrust_level = "trusted"\n').replace(/\r?\n/g, newline);
      await fs.writeFile(config, current);
      assert.equal(await updateOwnedCodexRegistration(config, "profile/project", registration), false);
      assert.equal(await fs.readFile(config, "utf8"), current, "Preserve unrelated settings and original bytes");
      assert.equal(await updateOwnedCodexRegistration(config, "another/project", registration), false);
      assert.equal(await fs.readFile(config, "utf8"), current);
    }
    for (const changed of [
      { ...registration, command: "/new/node" },
      { ...registration, serverPath: "/new/server.js" },
      { ...registration, registryPath: "/new/bridges" },
      { ...registration, medical: true },
    ]) {
      assert.equal(await updateOwnedCodexRegistration(config, "profile/project", changed), true);
      assert.equal(await updateOwnedCodexRegistration(config, "profile/project", changed), false);
      assert.match(await fs.readFile(config, "utf8"), /trust_level = "trusted"/);
    }
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
