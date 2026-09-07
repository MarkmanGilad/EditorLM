import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configureEditorLmCopilotDefault } from "../src/ui/copilotDefault.js";

test("Copilot default is restricted to the named independent EditorLM profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-copilot-default-"));
  const registryPath = join(root, "User", "globalStorage", "storage.json");
  const editorStorage = join(root, "User", "profiles", "editorlm-id", "globalStorage", "editorlm.editorlm");
  let writes = 0;
  const settings = { globalValue: undefined as boolean | undefined, applyToAllProfiles: [] as unknown,
    update: async () => { writes++; } };
  try {
    await mkdir(join(root, "User", "globalStorage"), { recursive: true });
    const defaultSettings = join(root, "User", "settings.json");
    const original = '{"chat.disableAIFeatures":false,"editor.fontSize":18}';
    await writeFile(defaultSettings, original);
    await writeFile(registryPath, JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }, { location: "other-id", name: "Work" }] }));
    assert.equal(await configureEditorLmCopilotDefault(editorStorage, settings), true);
    assert.equal(writes, 1);
    for (const storage of [join(root, "User", "globalStorage", "editorlm.editorlm"),
      join(root, "User", "profiles", "other-id", "globalStorage", "editorlm.editorlm"),
      join(root, "User", "profiles", "missing-id", "globalStorage", "editorlm.editorlm")]) {
      assert.equal(await configureEditorLmCopilotDefault(storage, settings), false);
    }
    for (const globalValue of [false, true]) {
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, { ...settings, globalValue }), false);
    }
    for (const applyToAllProfiles of [["chat.disableAIFeatures"], "invalid"]) {
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, { ...settings, applyToAllProfiles }), false);
    }
    for (const profiles of [[], [{ location: "editorlm-id", name: "EditorLM", useDefaultFlags: { settings: true } }],
      [{ location: "editorlm-id", name: "Work" }], [{ location: "editorlm-id", name: "EditorLM" }, { location: "editorlm-id", name: "EditorLM" }]]) {
      await writeFile(registryPath, JSON.stringify({ userDataProfiles: profiles }));
      assert.equal(await configureEditorLmCopilotDefault(editorStorage, settings), false);
    }
    await writeFile(registryPath, "invalid JSON");
    assert.equal(await configureEditorLmCopilotDefault(editorStorage, settings), false);
    assert.equal(writes, 1);
    assert.equal(await readFile(defaultSettings, "utf8"), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Copilot startup changes only its setting, not external agents or the sidebar", async () => {
  const source = await readFile("src/extension.ts", "utf8");
  const start = source.indexOf('if (context.globalStorageUri.scheme === "file")');
  const end = source.indexOf("const closeWelcomeTimer", start);
  const block = source.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.match(block, /chat\.update\("disableAIFeatures", false, vscode\.ConfigurationTarget\.Global\)/);
  assert.doesNotMatch(block, /executeCommand|uninstall|disableExtension|close.*[Ss]idebar|openai\.chatgpt|anthropic\.claude-code/);
});

test("existing named profiles receive the migration once and later user choices remain", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-copilot-migration-"));
  try {
    await mkdir(join(root, "User/globalStorage"), { recursive: true });
    await writeFile(join(root, "User/globalStorage/storage.json"), JSON.stringify({ userDataProfiles: [{ location: "editorlm-id", name: "EditorLM" }] }));
    const storage = join(root, "User/profiles/editorlm-id/globalStorage/editorlm.editorlm");
    let writes = 0, migrated = false;
    const settings = { globalValue: true, applyToAllProfiles: [], migrateExisting: true,
      update: async () => { writes++; }, onConfigured: async () => { migrated = true; } };
    assert.equal(await configureEditorLmCopilotDefault(storage, settings), true);
    assert.equal(migrated, true);
    assert.equal(writes, 1);
    assert.equal(await configureEditorLmCopilotDefault(storage, { ...settings, migrateExisting: !migrated }), false);
    assert.equal(writes, 1);
    migrated = false;
    assert.equal(await configureEditorLmCopilotDefault(storage, { ...settings, globalValue: false }), false);
    assert.equal(migrated, true);
    assert.equal(writes, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
