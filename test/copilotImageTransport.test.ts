import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as transport from "../src/integrations/copilotImageTransport.js";
import * as hosts from "../src/core/agentHosts.js";
import { copilotImageTransportEdit as edit, copilotImageUploadSetting as key } from "../src/integrations/copilotImageTransport.js";
const enabled = { selected: true, copilotVersion: "0.67.0", explicitValue: false, inheritedExplicitValue: false };

test("temporary image transport preserves JSONC and removes only its own insertion", () => {
  for (const text of ['{}', '\ufeff// prefix {\n{\n  // keep me\n  "files.exclude": {"x":true},\n}\n', '/* { */\r\n{\r\n  "x": 1\r\n}\r\n']) {
    const applied = edit(text, enabled);
    assert.equal(applied.changed, true);
    assert.ok(applied.text.includes(`"${key}": false`));
    assert.equal(edit(applied.text, { ...enabled, explicitValue: true }).changed, false);
    assert.equal(edit(applied.text, { ...enabled, selected: false }).text, text);
    assert.equal(edit(applied.text, { ...enabled, copilotVersion: "0.68.0" }).text, text);
    assert.equal(edit(applied.text, { ...enabled, inheritedExplicitValue: true }).text, text);
  }
});

test("explicit choices, changed ownership, other versions and ambiguous input remain untouched", () => {
  for (const options of [{ ...enabled, selected: false }, { ...enabled, copilotVersion: undefined },
    { ...enabled, copilotVersion: "0.68.0" }, { ...enabled, explicitValue: true }, { ...enabled, inheritedExplicitValue: true }]) {
    assert.deepEqual(edit('{}', options), { text: '{}', changed: false });
  }
  for (const text of [`{"${key}":true}`, `{"${key}":false}`, '[]', '/* unclosed', '// no object']) {
    assert.deepEqual(edit(text, enabled), { text, changed: false });
  }
  const userChanged = edit('{}', enabled).text.replace(': false,', ': true,');
  assert.equal(edit(userChanged, { ...enabled, selected: false }).text, userChanged);
  const duplicated = edit('{}', enabled).text.replace('}', `"${key}": true}`);
  assert.equal(edit(duplicated, { ...enabled, selected: false }).text, duplicated);
});

for (const platform of ["win32", "darwin", "linux"]) test(`VS Code ${platform} adapter limits writes to the selected clean project and preserves inherited choices`, async () => {
  const project = resolve("image-transport-test");
  let text = '{\n  "unrelated": true\n}', dirty = false, errors = false, saves = 0, writes = 0;
  let setting: { globalValue?: boolean; workspaceValue?: boolean } = {};
  const document = { getText: () => text, get isDirty() { return dirty; }, positionAt: (value: number) => value,
    save: async () => { saves++; return true; } };
  class Edit { text = ""; replace(_uri: unknown, _range: unknown, value: string) { this.text = value; } }
  const workspace = { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: project } }], workspaceFile: undefined,
    openTextDocument: async () => document, getConfiguration: () => ({ inspect: () => setting }),
    applyEdit: async (value: Edit) => { writes++; text = value.text; return true; } };
  const processStub = { platform };
  const vscode = { workspace, Uri: { joinPath: () => ({ fsPath: `${project}/.vscode/settings.json` }) },
    extensions: { getExtension: () => ({ packageJSON: { version: "0.67.0" } }) },
    languages: { getDiagnostics: () => errors ? [{ severity: 0 }] : [] }, DiagnosticSeverity: { Error: 0 },
    WorkspaceEdit: Edit, Range: class { constructor(..._args: unknown[]) {} } };
  const dependencies: Record<string, unknown> = { vscode, "node:path": { resolve }, "../core/agentHosts.js": hosts,
    "./copilotImageTransport.js": transport };
  const exports: { configureCopilotImageTransport?: (project: string, selected: boolean) => Promise<void> } = {};
  runInNewContext(await readFile("out/src/integrations/copilotImageSettings.js", "utf8"),
    { exports, process: processStub, require: (name: string) => { assert.ok(dependencies[name], name); return dependencies[name]; } });
  const configure = exports.configureCopilotImageTransport!;
  for (const change of [() => dirty = true, () => errors = true, () => workspace.isTrusted = false,
    () => processStub.platform = "freebsd", () => setting = { globalValue: true }, () => setting = { globalValue: false }]) {
    change(); await configure(project, true); assert.equal(writes, 0);
    dirty = errors = false; workspace.isTrusted = true; processStub.platform = platform; setting = {};
  }
  await configure(resolve("different-project"), true); assert.equal(writes, 0);
  const original = text;
  await configure(project, true); assert.equal(writes, 1); assert.equal(saves, 1);
  setting = { workspaceValue: false };
  await configure(project, true); assert.equal(writes, 1);
  await configure(project, false); assert.equal(text, original); assert.equal(saves, 2);
});
