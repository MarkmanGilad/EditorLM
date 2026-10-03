import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { readPendingInstallerActivationRequest, writeInstallerActivationReceipt, writeInstallerActivationState } from "../src/integrations/installerActivation.js";

test("Windows activation can only be claimed by the expected empty profile and installed version", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-activation-"));
  const file = join(root, "request.json"), nonce = randomUUID();
  const target = { version: "2.6.18", profileId: "editorlm-profile", profileStoragePath: "C:\\Users\\Tester\\AppData\\Roaming\\Code\\User\\profiles\\123\\globalStorage\\editorlm.editorlm", hasWorkspace: false };
  let request: Awaited<ReturnType<typeof readPendingInstallerActivationRequest>>;
  try {
    await writeFile(file, JSON.stringify({ schemaVersion: 2, nonce, createdAt: new Date().toISOString(), expectedVersion: target.version, profileStoragePath: target.profileStoragePath, profileId: target.profileId }));
    for (const wrong of [undefined, { ...target, profileId: "development" }, { ...target, version: "2.6.17" }, { ...target, profileStoragePath: "C:\\development" }, { ...target, hasWorkspace: true }]) {
      assert.equal(await readPendingInstallerActivationRequest(file, Date.now(), wrong), undefined);
      assert.ok(await readFile(file), "A non-target window must leave the request available");
    }
    request = await readPendingInstallerActivationRequest(file, Date.now(), { ...target, profileStoragePath: target.profileStoragePath.toUpperCase() });
    assert.ok(request);
    await writeInstallerActivationState(request, "waiting_for_trust");
    assert.equal(JSON.parse(await readFile(request.statePath!, "utf8")).state, "waiting_for_trust");
    await writeInstallerActivationState(request, "activating");
    assert.equal(JSON.parse(await readFile(request.statePath!, "utf8")).state, "activating");
    await writeInstallerActivationReceipt(request);
    const receipt = JSON.parse(await readFile(request.receiptPath, "utf8"));
    assert.deepEqual(receipt, { schemaVersion: 2, nonce, activated: true, version: target.version, profileStoragePath: target.profileStoragePath, profileId: target.profileId });
    await assert.rejects(writeInstallerActivationReceipt(request));
  } finally {
    if (request) await Promise.all([rm(request.receiptPath, { force: true }), rm(request.statePath!, { force: true })]);
    await rm(root, { recursive: true, force: true });
  }
});

test("activation requests remain valid during a long setup and still expire afterwards", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-activation-age-"));
  const file = join(root, "request.json"), nonce = randomUUID();
  const created = Date.parse("2026-10-03T10:00:00Z");
  const target = { version: "2.6.36", profileId: "editorlm", profileStoragePath: String.raw`C:\fixture\globalStorage\editorlm.editorlm`, hasWorkspace: false };
  try {
    for (const schemaVersion of [1, 2]) {
      await writeFile(file, JSON.stringify({ schemaVersion, nonce, createdAt: new Date(created).toISOString(),
        expectedVersion: target.version, profileStoragePath: target.profileStoragePath, profileId: target.profileId }));
      for (const minutes of [11, 16, 59, 60, 65]) {
        assert.ok(await readPendingInstallerActivationRequest(file, created + minutes * 60_000, target), `Setup must survive ${minutes} minutes`);
      }
      await assert.rejects(readPendingInstallerActivationRequest(file, created + 65 * 60_000 + 1, target), /invalid or expired/);
      await assert.rejects(readPendingInstallerActivationRequest(file, created - 60_001, target), /invalid or expired/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows launch has no document argument and activation waits for the bound receipt", { skip: process.platform !== "win32" }, () => {
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    Set-StrictMode -Version Latest
    $errors = $null; $tokens = $null
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_ACTIVATION_FIXTURE, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw 'Syntax errors' }
    foreach ($name in @('Start-EditorLmWindow','Test-EditorLmActivationTarget','Wait-EditorLmActivation')) {
      $fn = $tree.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name}, $true)
      $body = $fn.Extent.Text.Replace('[DateTime]::UtcNow', '(Get-FixtureNow)')
      . ([scriptblock]::Create($body))
    }
    function Resolve-VsCodeInstallation { @{ Executable = 'C:\fixture\Code.exe' } }
    function Start-Process { param($FilePath,$WindowStyle,$ArgumentList)
      if (($ArgumentList -join '|') -ne '--profile|EditorLM|--skip-welcome|--skip-release-notes|--new-window') { throw 'Nonempty launch' }
    }
    $script:clock = [DateTime]::UtcNow
    function Get-FixtureNow { return $script:clock }
    $editorLmProfile = 'EditorLM'
    Start-EditorLmWindow 'fixture' -Background
    Start-EditorLmWindow 'fixture'
    $activationNonce = 'test-nonce'; $activationReceiptPath = 'fixture-receipt'; $activationStatePath = 'fixture-state'
    $activationProfileId = 'editorlm-profile'; $activationVersion = '2.6.18'; $activationProfileStoragePath = 'C:\fixture\profile'
    $script:poll = 0; $script:waiting = 0; $script:setup = 0; $script:finished = 0; $script:cleared = 0
    function Test-Path { param($LiteralPath,$PathType) return $true }
    function Get-Content { param([switch]$Raw,$LiteralPath)
      if ($LiteralPath -eq 'fixture-receipt') {
        $v = if ($script:poll -ge 2) { '2.6.18' } else { '2.6.17' }
        return @{schemaVersion=2;nonce=$activationNonce;version=$v;profileStoragePath=$activationProfileStoragePath;profileId=$activationProfileId;activated=$true} | ConvertTo-Json
      }
      $state = if ($script:poll -eq 0) { 'waiting_for_trust' } else { 'activating' }
      return @{schemaVersion=2;nonce=$activationNonce;version=$activationVersion;profileStoragePath=$activationProfileStoragePath;profileId=$activationProfileId;state=$state;updatedAt=$script:clock.ToString('o')} | ConvertTo-Json
    }
    function Publish-InstallerStatus { param($Message,$WaitingReason)
      if ($WaitingReason -eq 'trust') { $script:waiting++ }
      if ($WaitingReason -eq 'setup') { $script:setup++ }
      if ($Message -eq 'Finishing EditorLM installation') { $script:finished++ }
    }
    function Start-Sleep { param($Milliseconds) $script:clock = $script:clock.AddMinutes(20); $script:poll++; if ($script:poll -gt 3) { throw 'Wrong receipt accepted or target never matched' } }
    function Clear-EditorLmActivationRequest { $script:cleared++ }
    Wait-EditorLmActivation
    if ($script:poll -ne 2 -or $script:waiting -ne 1 -or $script:setup -ne 2 -or $script:finished -ne 1 -or $script:cleared -ne 1) { throw 'Incorrect activation protocol' }
    # A missing receipt must still fail and clear the request after one hour.
    function Test-Path { param($LiteralPath,$PathType) return $false }
    $script:poll = 0; $script:cleared = 0; $script:finished = 0
    $timedOut = $false
    try { Wait-EditorLmActivation } catch {
      if ($_.Exception.Message -notmatch 'activation did not finish within 60 minutes') { throw }
      $timedOut = $true
    }
    if (-not $timedOut -or $script:poll -ne 3 -or $script:cleared -ne 1 -or $script:finished -ne 0) { throw 'Incorrect timeout or false success' }
    'activation-fixture-passed'
  `;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8", windowsHide: true, timeout: 20000,
    env: { ...process.env, EDITORLM_ACTIVATION_FIXTURE: resolve("installer/Install-EditorLM.ps1") },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /activation-fixture-passed/);
});
