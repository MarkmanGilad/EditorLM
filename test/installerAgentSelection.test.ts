import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

test("Windows installer verifies base extensions before agent selection, without requiring Codex", { skip: process.platform !== "win32" }, () => {
  // Parse, but never run, the installer. Execute only its actual verification
  // loop with simulated VS Code extension inventories; no downloads or writes.
  const script = `
    $parseErrors = $null
    $tokens = $null
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_FIXTURE, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw 'Installer syntax errors' }
    $loops = @($tree.FindAll({ param($node)
      $node -is [System.Management.Automation.Language.ForEachStatementAst] -and $node.Variable.VariablePath.UserPath -eq 'requiredExtension'
    }, $true))
    if ($loops.Count -ne 1) { throw 'Expected exactly one base-extension verification loop' }
    $verify = [scriptblock]::Create($loops[0].Extent.Text)
    $base = @('editorlm.office-open-xml-viewer', 'pdconsec.vscode-print', 'victorchen.email-reader', 'editorlm.rtf-markdown-editor', 'editorlm.editorlm')
    foreach ($agent in @('', 'openai.chatgpt', 'anthropic.claude-code', 'both')) {
      $installedExtensions = $base + @($agent)
      if ($agent -eq 'both') { $installedExtensions = $base + @('openai.chatgpt', 'anthropic.claude-code') }
      & $verify
    }
    foreach ($missing in $base) {
      $installedExtensions = @($base | Where-Object { $_ -ne $missing })
      $rejected = $false
      try { & $verify } catch {
        if (-not $_.Exception.Message.Contains($missing)) { throw }
        $rejected = $true
      }
      if (-not $rejected) { throw "Missing base extension was accepted: $missing" }
    }
    Write-Output 'installer-inventory-simulation-passed'
  `;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: 20_000, windowsHide: true,
    env: { ...process.env, EDITORLM_INSTALLER_FIXTURE: resolve("installer/install-editorlm.ps1") },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /installer-inventory-simulation-passed/);
});
