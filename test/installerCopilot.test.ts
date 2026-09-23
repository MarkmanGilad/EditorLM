import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

test("installer adds only assistant-enabled settings to a new independent EditorLM profile", { skip: process.platform !== "win32" }, () => {
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    Set-StrictMode -Version Latest
    $errors = $null; $tokens = $null
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_FIXTURE, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw 'Installer syntax errors' }
    $function = $tree.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Set-NewEditorLmProfileDefaults' }, $true)
    . ([scriptblock]::Create($function.Extent.Text))
    $fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('editorlm-copilot-installer-' + [guid]::NewGuid())
    $originalAppData = $env:APPDATA
    try {
      $env:APPDATA = $fixture
      $editorLmProfile = 'EditorLM'
      function Resolve-VsCodeInstallation { return @{ Executable = (Join-Path $fixture 'Code.exe') } }
      $userRoot = Join-Path $fixture 'Code\User'
      $profileRoot = Join-Path $userRoot 'profiles\fresh-id'
      New-Item -ItemType Directory -Path $profileRoot -Force | Out-Null
      New-Item -ItemType Directory -Path (Join-Path $userRoot 'globalStorage') -Force | Out-Null
      $registry = Join-Path $userRoot 'globalStorage\storage.json'
      $settings = Join-Path $profileRoot 'settings.json'
      $mainSettings = Join-Path $userRoot 'settings.json'
      [IO.File]::WriteAllText($mainSettings, '{"chat.disableAIFeatures":false,"editor.fontSize":18}')
      $valid = '{"userDataProfiles":[{"name":"EditorLM","location":"fresh-id"}]}'
      [IO.File]::WriteAllText($registry, $valid)
      Set-NewEditorLmProfileDefaults 'fixture'
      $result = Get-Content -Raw -LiteralPath $settings | ConvertFrom-Json
      if ($result.PSObject.Properties['chat.disableAIFeatures'] -or @($result.PSObject.Properties).Count -ne 2 -or $result.'workbench.secondarySideBar.defaultVisibility' -ne 'hidden' -or $result.'workbench.startupEditor' -ne 'none') { throw 'Unexpected settings' }
      $existing = '// User-owned JSONC' + [Environment]::NewLine + '{"chat.disableAIFeatures":false,"editor.fontSize":20}'
      [IO.File]::WriteAllText($settings, $existing)
      Set-NewEditorLmProfileDefaults 'fixture'
      if ([IO.File]::ReadAllText($settings) -ne $existing) { throw 'Existing settings overwritten' }
      Remove-Item -LiteralPath $settings
      foreach ($bad in @(
        '{"userDataProfiles":[{"name":"Work","location":"fresh-id"}]}',
        '{"userDataProfiles":[{"name":"EditorLM","location":"fresh-id","useDefaultFlags":{"settings":true}}]}',
        '{"userDataProfiles":[{"name":"EditorLM","location":"../outside"}]}',
        '{"userDataProfiles":[{"name":"EditorLM","location":"fresh-id"},{"name":"EditorLM","location":"other"}]}',
        'invalid json')) {
        [IO.File]::WriteAllText($registry, $bad)
        Set-NewEditorLmProfileDefaults 'fixture'
        if (Test-Path -LiteralPath $settings) { throw 'Unsafe profile accepted' }
      }
      [IO.File]::WriteAllText($registry, $valid)
      New-Item -ItemType Directory -Path (Join-Path $fixture 'data') | Out-Null
      Set-NewEditorLmProfileDefaults 'fixture'
      if (Test-Path -LiteralPath $settings) { throw 'Portable Code modified' }
      if ([IO.File]::ReadAllText($mainSettings) -ne '{"chat.disableAIFeatures":false,"editor.fontSize":18}') { throw 'Default profile changed' }
      'copilot-installer-fixture-passed'
    } finally {
      $env:APPDATA = $originalAppData
      if ($fixture -and (Split-Path -Leaf $fixture).StartsWith('editorlm-copilot-installer-')) { Remove-Item -LiteralPath $fixture -Recurse -Force }
    }
  `;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", windowsHide: true, timeout: 20000,
    env: { ...process.env, EDITORLM_INSTALLER_FIXTURE: resolve("installer/Install-EditorLM.ps1") },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /copilot-installer-fixture-passed/);
});

test("installer applies the default only immediately after creating a missing profile", async () => {
  const source = await readFile("installer/Install-EditorLM.ps1", "utf8");
  assert.match(source, /if \(-not \$profileExistedBeforeInstall\) \{[^}]*Ensure-EditorLmProfile \$codeCommand\s+Set-NewEditorLmProfileDefaults \$codeCommand\s+\}/);
  const block = source.slice(source.indexOf("function Set-NewEditorLmProfileDefaults"), source.indexOf("function ConvertTo-ProcessQuotedArgument"));
  assert.doesNotMatch(block, /uninstall-extension|disable-extension|openai\.chatgpt|anthropic\.claude-code|closeSidebar/);
  assert.match(block, /FileMode\]::CreateNew/);
});


test("installer prepares runtimes before opening the profile and skips Microsoft onboarding", async () => {
  const source = await readFile("installer/Install-EditorLM.ps1", "utf8");
  const startup = source.slice(source.indexOf('$codeCommand = $null'));
  assert.ok(startup.indexOf('Install-EditorLmPdfRenderer') < startup.indexOf('Ensure-EditorLmProfile $codeCommand'));
  assert.match(source, /"--skip-welcome", "--skip-release-notes"/);
  const waiting = source.slice(source.indexOf('function Wait-EditorLmActivation'), source.indexOf('function Remove-LegacyProfileExtension'));
  assert.ok(waiting.indexOf('Get-Process -Name Code') > waiting.indexOf('while ([DateTime]::UtcNow'));
});
