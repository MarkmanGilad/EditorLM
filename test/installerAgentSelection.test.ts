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
    $base = @('editorlm.office-open-xml-viewer', 'pdconsec.vscode-print', 'ms-vscode.live-server', 'editorlm.copilot-rtl', 'editorlm.email-reader', 'editorlm.rtf-markdown-editor', 'editorlm.editorlm')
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

test("Windows installer repairs Codex Audio only when Codex is already in the EditorLM profile", { skip: process.platform !== "win32" }, () => {
  const script = `
    $parseErrors = $null
    $tokens = $null
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_FIXTURE, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw 'Installer syntax errors' }
    $functions = @($tree.FindAll({ param($node)
      $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Repair-ProfileAgentDependencies'
    }, $true))
    if ($functions.Count -ne 1) { throw 'Expected exactly one dependency-repair function' }
    Invoke-Expression $functions[0].Extent.Text
    $editorLmProfile = 'EditorLM'
    $script:inventory = @()
    $script:installedCalls = @()
    function Invoke-VsCodeCliCapture { return @{ ExitCode = 0; Output = @($script:inventory) } }
    function Install-ProfileExtension([string]$CodeCommand, [string]$Extension, [string]$DisplayName, [switch]$Force) {
      $script:installedCalls += $Extension
      $script:inventory += $Extension
    }
    Repair-ProfileAgentDependencies 'code.cmd'
    if ($script:installedCalls.Count -ne 0) { throw 'Installed Codex Audio without Codex' }
    $script:inventory = @('openai.chatgpt')
    Repair-ProfileAgentDependencies 'code.cmd'
    if (@($script:installedCalls) -ne 'openai.codex-audio') { throw 'Did not repair the missing Codex Audio dependency' }
    Repair-ProfileAgentDependencies 'code.cmd'
    if ($script:installedCalls.Count -ne 1) { throw 'Reinstalled an already-present Codex Audio dependency' }
    Write-Output 'installer-agent-dependency-repair-passed'
  `;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: 20_000, windowsHide: true,
    env: { ...process.env, EDITORLM_INSTALLER_FIXTURE: resolve("installer/install-editorlm.ps1") },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /installer-agent-dependency-repair-passed/);
});
