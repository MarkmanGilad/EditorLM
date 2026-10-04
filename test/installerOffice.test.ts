import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("Windows installer rejects missing or outdated Office viewers even after a successful install command", { skip: process.platform !== "win32" }, () => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", String.raw`
    $ErrorActionPreference = 'Stop'
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_SOURCE, [ref]$null, [ref]$null)
    $fn = $tree.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-ProfileExtensionVersion'}, $true)
    . ([scriptblock]::Create($fn.Extent.Text))
    $editorLmProfile = 'EditorLM'
    function Invoke-VsCodeCliCapture($command, $arguments) {
      if ($command -ne 'fixture' -or ($arguments -join '|') -ne '--profile|EditorLM|--list-extensions|--show-versions') { throw 'Wrong profile or version query' }
      return @{ExitCode=$script:code; Output=$script:lines}
    }
    foreach ($scenario in @('current','old','missing','wrong-publisher','cli-error')) {
      $script:code=0; $script:lines=@('editorlm.editorlm@2.2.2')
      switch ($scenario) {
        'current' {$script:lines += 'editorlm.office-open-xml-viewer@0.86.5'}
        'old' {$script:lines += 'editorlm.office-open-xml-viewer@0.86.3'}
        'wrong-publisher' {$script:lines += 'silurus.office-open-xml-viewer@0.86.5'}
        'cli-error' {$script:code=1; $script:lines += 'editorlm.office-open-xml-viewer@0.86.5'}
      }
      $failed=$false
      try { Assert-ProfileExtensionVersion 'fixture' 'editorlm.office-open-xml-viewer' '0.86.5' } catch { $failed=$true }
      if ($failed -eq ($scenario -eq 'current')) { throw "Unexpected result: $scenario" }
    }
  `], { env: { ...process.env, EDITORLM_INSTALLER_SOURCE: resolve("installer/Install-EditorLM.ps1") }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("macOS installer enforces the bundled Office version in the named profile", () => {
  const source = readFileSync("installer/macos/Install-EditorLM.command", "utf8").replace(/\r\n/g, "\n");
  const fn = source.split("verify_profile_extension_version() {", 2)[1].split("\n}\n", 1)[0];
  const script = `set -euo pipefail
EDITORLM_PROFILE=EditorLM
verify_profile_extension_version() {${fn}
}
fixture() {
  [[ "$*" == '--profile EditorLM --list-extensions --show-versions' ]] || return 9
  case "$scenario" in
    current) echo editorlm.office-open-xml-viewer@0.86.5 ;;
    old) echo editorlm.office-open-xml-viewer@0.86.3 ;;
    missing) echo editorlm.editorlm@2.2.2 ;;
    wrong-publisher) echo silurus.office-open-xml-viewer@0.86.5 ;;
    cli-error) return 1 ;;
  esac
}
for scenario in current old missing wrong-publisher cli-error; do
  if verify_profile_extension_version fixture editorlm.office-open-xml-viewer 0.86.5; then
    [[ "$scenario" == current ]] || exit 1
  else
    [[ "$scenario" != current ]] || exit 1
  fi
done
`;
  const result = spawnSync(process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash", ["--noprofile", "--norc"], { input: script, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("installers install the bundled EditorLM MSG viewer, replace the Marketplace one and verify it", () => {
  const windows = readFileSync("installer/Install-EditorLM.ps1", "utf8");
  const mac = readFileSync("installer/macos/Install-EditorLM.command", "utf8");
  assert.ok(windows.includes('$emailVsix = Join-Path $PSScriptRoot "editorlm-email-0.2.7.vsix"'));
  assert.ok(windows.includes('Install-ProfileExtension $codeCommand $emailVsix "EditorLM Email Reader" -Force'));
  assert.ok(windows.includes('Remove-LegacyProfileExtension $codeCommand "victorchen.email-reader"'));
  assert.ok(windows.includes('"editorlm.email-reader",'));
  assert.ok(!windows.includes('Install-ProfileExtension $codeCommand "VictorChen.email-reader"'));
  assert.ok(mac.includes('install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-email-0.2.7.vsix" "EditorLM Email Reader" force'));
  assert.ok(mac.includes('remove_legacy_profile_extension "$CODE_COMMAND" "victorchen.email-reader"'));
  assert.ok(mac.includes('"editorlm.email-reader" "editorlm.rtf-markdown-editor"'));
  assert.ok(readFileSync("installer/EditorLM.iss", "utf8").includes("release\\email-reader\\editorlm-email-0.2.7.vsix"));
});

test("installers provision and verify the temporary Copilot RTL support extension", () => {
  const windows = readFileSync("installer/Install-EditorLM.ps1", "utf8");
  const mac = readFileSync("installer/macos/Install-EditorLM.command", "utf8");
  assert.ok(windows.includes("(Join-Path $PSScriptRoot 'editorlm-copilot-rtl-2.3.8.vsix')"));
  assert.ok(windows.includes('"editorlm.copilot-rtl",'));
  assert.ok(mac.includes('remove_legacy_profile_extension "$CODE_COMMAND" "editorlm.copilot-rtl"'));
  assert.ok(!mac.includes('"$SCRIPT_DIR/editorlm-copilot-rtl-2.3.8.vsix"'));
  assert.ok(mac.includes('"nabikaz.vscode-copilot-rtl"'));
});
