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
        'current' {$script:lines += 'editorlm.office-open-xml-viewer@0.86.4'}
        'old' {$script:lines += 'editorlm.office-open-xml-viewer@0.86.3'}
        'wrong-publisher' {$script:lines += 'silurus.office-open-xml-viewer@0.86.4'}
        'cli-error' {$script:code=1; $script:lines += 'editorlm.office-open-xml-viewer@0.86.4'}
      }
      $failed=$false
      try { Assert-ProfileExtensionVersion 'fixture' 'editorlm.office-open-xml-viewer' '0.86.4' } catch { $failed=$true }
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
    current) echo editorlm.office-open-xml-viewer@0.86.4 ;;
    old) echo editorlm.office-open-xml-viewer@0.86.3 ;;
    missing) echo editorlm.editorlm@2.2.2 ;;
    wrong-publisher) echo silurus.office-open-xml-viewer@0.86.4 ;;
    cli-error) return 1 ;;
  esac
}
for scenario in current old missing wrong-publisher cli-error; do
  if verify_profile_extension_version fixture editorlm.office-open-xml-viewer 0.86.4; then
    [[ "$scenario" == current ]] || exit 1
  else
    [[ "$scenario" != current ]] || exit 1
  fi
done
`;
  const result = spawnSync(process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash", ["--noprofile", "--norc"], { input: script, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
