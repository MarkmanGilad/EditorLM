import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const launcher = resolve("scripts/Start-Clean-Install-Test.ps1");
const guest = resolve("scripts/sandbox/Start-Guest-Test.ps1");
const windows = { skip: process.platform !== "win32" };
function prepare(installer: string, output: string) {
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", launcher,
    "-InstallerPath", installer, "-OutputRoot", output, "-PrepareOnly"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
}

test("desktop launcher selects the newest numeric version at each run, including candidates", windows, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-sandbox-latest-"));
  try {
    await fs.mkdir(join(root, "scripts/sandbox"), { recursive: true });
    await fs.copyFile(launcher, join(root, "scripts/Start-Clean-Install-Test.ps1"));
    await fs.copyFile(guest, join(root, "scripts/sandbox/Start-Guest-Test.ps1"));
    await fs.mkdir(join(root, "release/candidates"), { recursive: true });
    await fs.writeFile(join(root, "release/EditorLM-Setup-2.9.0.exe"), "older published");
    await fs.writeFile(join(root, "release/candidates/EditorLM-Setup-2.10.0.exe"), "newer candidate");
    await fs.writeFile(join(root, "release/Other-99.0.0.exe"), "ignore");
    const run = () => spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      join(root, "scripts/Start-Clean-Install-Test.ps1"), "-OutputRoot", join(root, "runs"), "-PrepareOnly"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
    const first = run();
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /Installer: EditorLM-Setup-2\.10\.0\.exe/);
    await fs.writeFile(join(root, "release/EditorLM-Setup-3.0.0.exe"), "newest published");
    const second = run();
    assert.equal(second.status, 0, second.stdout + second.stderr);
    assert.match(second.stdout, /Installer: EditorLM-Setup-3\.0\.0\.exe/);
    assert.equal((await fs.readdir(join(root, "runs"))).length, 2);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("clean test uses separate read-only snapshots with no host state or project mounts", windows, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-sandbox-test-"));
  try {
    const installer = join(root, "EditorLM-Setup-9.8.7.exe");
    const output = join(root, "runs & Hebrew \u05d1\u05d3\u05d9\u05e7\u05d4");
    await fs.writeFile(installer, "synthetic installer, never executed");
    for (let i = 0; i < 2; i++) {
      const result = prepare(installer, output);
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    const runs = await fs.readdir(output);
    assert.equal(runs.length, 2);
    for (const run of runs) {
      const runRoot = join(output, run);
      assert.match(run, /^[a-f0-9]{32}$/);
      const xml = await fs.readFile(join(runRoot, "EditorLM-Clean-Test.wsb"), "utf8");
      assert.equal((xml.match(/<MappedFolder>/g) ?? []).length, 1);
      assert.match(xml, /<ReadOnly>true<\/ReadOnly>/);
      assert.match(xml, /<ClipboardRedirection>Disable<\/ClipboardRedirection>/);
      assert.match(xml, /<Networking>Enable<\/Networking>/);
      assert.match(xml, /<VGpu>Disable<\/VGpu>/);
      assert.ok(xml.includes(join(runRoot, "input").replace(/&/g, "&amp;")));
      assert.match(xml, /<SandboxFolder>C:\\EditorLM-Test-Input<\/SandboxFolder>/);
      const input = join(runRoot, "input");
      assert.deepEqual((await fs.readdir(input)).sort(), ["EditorLM-Setup-9.8.7.exe", "Start-Guest-Test.ps1", "installer.json"]);
      assert.equal(await fs.readFile(join(input, "EditorLM-Setup-9.8.7.exe"), "utf8"), await fs.readFile(installer, "utf8"));
      const manifest = JSON.parse((await fs.readFile(join(input, "installer.json"), "utf8")).replace(/^\uFEFF/, ""));
      assert.equal(manifest.installer, "EditorLM-Setup-9.8.7.exe");
      assert.match(manifest.sha256, /^[A-F0-9]{64}$/);
      assert.deepEqual(Object.keys(manifest).sort(), ["installer", "sha256"]);
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("clean test rejects missing, unrelated and junction-linked inputs without preparing a run", windows, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-sandbox-reject-"));
  try {
    const output = join(root, "runs");
    assert.notEqual(prepare(join(root, "missing.exe"), output).status, 0);
    const unrelated = join(root, "other.exe");
    await fs.writeFile(unrelated, "fixture");
    assert.notEqual(prepare(unrelated, output).status, 0);
    const real = join(root, "real");
    const link = join(root, "linked");
    await fs.mkdir(real);
    await fs.writeFile(join(real, "EditorLM-Setup-9.8.7.exe"), "fixture");
    await fs.symlink(real, link, "junction");
    assert.notEqual(prepare(join(link, "EditorLM-Setup-9.8.7.exe"), output).status, 0);
    assert.notEqual(prepare(join(real, "EditorLM-Setup-9.8.7.exe"), join(link, "runs")).status, 0);
    await assert.rejects(fs.access(output));
    await assert.rejects(fs.access(join(real, "runs")));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("guest helper refuses direct host execution and launcher contains no host-reset mechanism", windows, async () => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", guest],
    { encoding: "utf8", timeout: 15_000, windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /guest-only helper/);
  for (const script of [launcher, guest]) {
    const content = await fs.readFile(script, "utf8");
    assert.doesNotMatch(content, /[^\x00-\x7F]/);
    assert.doesNotMatch(content, /Remove-Item|Stop-Process|Enable-WindowsOptionalFeature|uninstall-extension|reset-owner-test-account/);
  }
});

test("guest keyboard configures and verifies English/Hebrew using mocked Windows settings only", windows, () => {
  const script = `
    $ErrorActionPreference = 'Stop'
    $errors = $null
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_GUEST_SCRIPT, [ref]$null, [ref]$errors)
    if ($errors.Count) { throw 'Guest script syntax errors' }
    $function = $tree.Find({ param($node)
      $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Initialize-GuestKeyboard'
    }, $true)
    if (-not $function) { throw 'Missing keyboard setup' }
    # Define only the function, never evaluate guest startup or real host settings.
    . ([scriptblock]::Create($function.Extent.Text))
    function Import-Module { param($Name, $ErrorAction) }
    function New-WinUserLanguageList {
      param($Language)
      $list = New-Object 'System.Collections.Generic.List[object]'
      $tips = New-Object 'System.Collections.Generic.List[string]'
      $tips.Add('inherited-unwanted-layout')
      $list.Add([pscustomobject]@{ LanguageTag = $Language; InputMethodTips = $tips })
      return ,$list
    }
    function Set-WinUserLanguageList {
      param($LanguageList, [switch]$Force)
      if (-not $Force) { throw 'Unexpected confirmation prompt' }
      $script:savedLanguages = $LanguageList
    }
    function Set-WinDefaultInputMethodOverride { param($InputTip) $script:defaultTip = $InputTip }
    function Get-WinDefaultInputMethodOverride { [pscustomobject]@{ InputMethodTip = $script:defaultTip } }
    function Set-WinLanguageBarOption { param([switch]$UseLegacyLanguageBar) $script:languageBar = [bool]$UseLegacyLanguageBar }
    function Get-WinUserLanguageList {
      if ($script:simulateMissingLayout) { return @() }
      return $script:savedLanguages
    }
    $script:simulateMissingLayout = $false
    Initialize-GuestKeyboard
    if (($script:savedLanguages.LanguageTag -join ',') -ne 'en-US,he-IL') { throw 'Unexpected language order' }
    if (($script:savedLanguages[0].InputMethodTips -join ',') -ne '0409:00000409') { throw 'Wrong English layout' }
    if (($script:savedLanguages[1].InputMethodTips -join ',') -ne '040D:0000040D') { throw 'Wrong Hebrew layout' }
    if ($script:defaultTip -ne '0409:00000409' -or -not $script:languageBar) { throw 'Default/selector not set' }
    $script:simulateMissingLayout = $true
    $rejected = $false
    try { Initialize-GuestKeyboard } catch {
      if ($_.Exception.Message -notmatch 'registration did not complete') { throw }
      $rejected = $true
    }
    if (-not $rejected) { throw 'Failed layout registration accepted' }
    Write-Output 'guest-keyboard-mock-passed'
  `;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: 20_000, windowsHide: true, env: { ...process.env, EDITORLM_GUEST_SCRIPT: guest },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /guest-keyboard-mock-passed/);
});

test("guest launches installer before optional keyboard failure and retains desktop diagnostics", windows, () => {
  const script = `
    $ErrorActionPreference = 'Stop'
    $errors = $null
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_GUEST_SCRIPT, [ref]$null, [ref]$errors)
    if ($errors.Count) { throw 'Guest script syntax errors' }
    $startup = $tree.EndBlock.Statements | Where-Object { $_ -is [System.Management.Automation.Language.TryStatementAst] } | Select-Object -Last 1
    $env:USERNAME = 'WDAGUtilityAccount'
    $script:events = New-Object 'System.Collections.Generic.List[string]'
    function Start-Transcript { param($Path, [switch]$Append) $script:events.Add('log') }
    function Stop-Transcript { }
    function Get-Content { param($LiteralPath, [switch]$Raw) return ('{"installer":"EditorLM-Setup-2.5.6.exe","sha256":"' + ('a' * 64) + '"}') }
    function New-Item { param($ItemType, $Path, [switch]$Force) }
    function Copy-Item { param($LiteralPath, $Destination) }
    function Get-SnapshotHash { param($Path) return ('a' * 64) }
    function Start-Process { param($FilePath, $WindowStyle, $ErrorAction) $script:events.Add('installer') }
    function Initialize-GuestKeyboard { $script:events.Add('keyboard'); throw 'Simulated keyboard failure' }
    function Set-Content { param($LiteralPath, $Encoding, [Parameter(ValueFromPipeline)]$Value) $script:notes = $Value }
    . ([scriptblock]::Create('$PSScriptRoot = ''C:\\EditorLM-Test-Input'';' + $startup.Extent.Text))
    if (($script:events -join ',') -ne 'log,installer,keyboard') { throw 'Installer was blocked or another app took focus' }
    if ($script:notes -notmatch 'Keyboard setup did not complete') { throw 'Missing truthful keyboard status' }
    Write-Output 'guest-startup-mock-passed'
  `;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", timeout: 20_000, windowsHide: true, env: { ...process.env, EDITORLM_GUEST_SCRIPT: guest },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /guest-startup-mock-passed/);
});
