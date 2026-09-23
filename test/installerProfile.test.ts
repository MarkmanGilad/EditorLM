import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

test("installer leaves chat.disableAIFeatures to EditorLM's first activation", async () => {
  const { readFile } = await import("node:fs/promises");
  const [script, setup] = await Promise.all([readFile("installer/Install-EditorLM.ps1", "utf8"), readFile("installer/EditorLM.iss", "utf8")]);
  assert.doesNotMatch(script, /disableAIFeatures`?"?\s*:|configure-editorlm-profile/);
  assert.doesNotMatch(setup, /configure-editorlm-profile/);
});

test("upgrade removes the legacy Office dependency only after replacing EditorLM", async () => {
  for (const [file, core, removal] of [
    ["installer/Install-EditorLM.ps1", 'Install-ProfileExtension $codeCommand $vsixFiles[0].FullName', 'Remove-LegacyProfileExtension $codeCommand "silurus.office-open-xml-viewer"'],
    ["installer/macos/Install-EditorLM.command", 'install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix"', 'remove_legacy_profile_extension "$CODE_COMMAND" "silurus.office-open-xml-viewer"'],
  ]) {
    const text = await (await import("node:fs/promises")).readFile(file!, "utf8");
    assert.ok(text.indexOf(core!) >= 0);
    assert.ok(text.indexOf(removal!) > text.indexOf(core!), file);
  }
});

test("platform packaging consumes the same prebuilt extension set", async () => {
  const manifest = JSON.parse(await (await import("node:fs/promises")).readFile("package.json", "utf8"));
  for (const name of ["package:installer", "package:macos"]) {
    assert.doesNotMatch(manifest.scripts[name], /package:(rtf|office|vsix)/);
  }
  for (const name of ["rtf", "office", "vsix"]) {
    assert.equal(manifest.scripts["package:release"].split(`npm run package:${name}`).length, 2);
  }
});
