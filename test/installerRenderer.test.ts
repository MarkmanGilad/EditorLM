import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("optional Windows renderer continues after failure, retains warning and clears it on retry", { skip: process.platform !== "win32" }, () => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference='Stop'
    $ast=[System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_SOURCE,[ref]$null,[ref]$null)
    $definition=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Install-EditorLmOptionalPdfRenderer'},$true)
    Invoke-Expression $definition.Extent.Text
    $env:LOCALAPPDATA=$env:EDITORLM_RENDERER_FIXTURE
    function Install-EditorLmPdfRenderer { if($script:fail){throw 'fixture HTTP 403'} }
    function Publish-InstallerStatus { param($Message) $script:status=$Message }
    $script:fail=$true
    Install-EditorLmOptionalPdfRenderer
    $warning=Join-Path $env:LOCALAPPDATA 'EditorLM\\logs\\libreoffice-warning.txt'
    if(-not (Test-Path -LiteralPath $warning)){throw 'Warning lost'}
    if((Get-Content -LiteralPath $warning -Raw) -notmatch 'PDF export.*unavailable.*again'){throw 'Limitation or retry missing'}
    if($status -notmatch 'setup will continue'){throw 'Continuation not reported'}
    $script:fail=$false
    Install-EditorLmOptionalPdfRenderer
    if(Test-Path -LiteralPath $warning){throw 'Stale warning after successful retry'}
  `], { encoding: "utf8", windowsHide: true, timeout: 30_000,
    env: { ...process.env, EDITORLM_INSTALLER_SOURCE: resolve("installer/Install-EditorLM.ps1"),
      EDITORLM_RENDERER_FIXTURE: resolve(".test-runtime/optional-renderer") } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("Windows PDF renderer uses a pinned official MSI without requiring winget", async () => {
  const source = await fs.readFile("installer/Install-EditorLM.ps1", "utf8");
  assert.match(source, /libreOfficeVersion = "26\.8\.0"/);
  assert.match(source, /https:\/\/download\.documentfoundation\.org\/libreoffice\/stable\//);
  assert.match(source, /4AA6C6E1895F4055104EFFCB556BD3362D20C6AD707C149543304F395EF9DB95/);
  assert.doesNotMatch(source, /Get-Command "winget\.exe"/);
});

test("renderer handles reuse, download verification, administrator cancellation, MSI failures and restart requests", { skip: process.platform !== "win32" }, () => {
  // Execute the production function with controlled platform boundaries, never
  // download or install an application as part of the test suite.
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference='Stop'
    $ast=[System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_SOURCE,[ref]$null,[ref]$null)
    $definition=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Install-EditorLmPdfRenderer'},$true)
    Invoke-Expression ($definition.Extent.Text.Replace('$PSScriptRoot', '$env:TEMP'))
    $libreOfficeVersion='fixture'; $libreOfficeSha256='pinned'; $libreOfficeUrl='https://official.invalid/fixture.msi'
    function Test-Path { param($LiteralPath,$PathType) return $scenario -in @('bundled','bundledhash') }
    function Find-EditorLmPdfRenderer { if($scenario -eq 'existing' -or ($script:started -and $scenario -ne 'missing')) {return 'verified-soffice.exe'} }
    function Publish-InstallerStatus { param($Message,$DownloadPath,$ActivityPath) $script:statuses += $Message; if($ActivityPath){$script:activity=$true} }
    function Test-EditorLmFileHash { param($Path,$Hash) $script:checks++; return $scenario -in @('cached','bundled') -or ($script:checks -gt 1 -and $scenario -notin @('hash','bundledhash')) }
    function Invoke-InstallerDownload { param($Uri,$OutFile,$Message) $script:downloaded=$true; if($scenario -eq 'network'){throw 'fixture network failure'} }
    function Get-AuthenticodeSignature { param($FilePath) return @{Status=$(if($scenario -eq 'signature'){'NotSigned'}else{'Valid'})} }
    function New-Item { param($ItemType,$Path,[switch]$Force) }
    function Start-Process {
      param($FilePath,$Verb,$WindowStyle,[switch]$Wait,[switch]$PassThru,$ArgumentList)
      if($Verb -ne 'RunAs' -or $WindowStyle -ne 'Hidden' -or -not $Wait -or -not $PassThru){throw 'Unsafe launch'}
      if($ArgumentList -notmatch '/norestart' -or $ArgumentList -notmatch 'REGISTER_NO_MSO_TYPES=1' -or $ArgumentList -notmatch '/L\\*v'){throw 'Wrong MSI options'}
      if($scenario -eq 'cancel'){throw 'fixture UAC cancellation'}
      $script:started=$true
      return @{ExitCode=$(if($scenario -eq 'msifailure'){1603}elseif($scenario -eq 'restart'){3010}else{0})}
    }
    foreach($scenario in @('existing','download','cached','hash','signature','network','cancel','msifailure','restart','missing','bundled','bundledhash')) {
      $script:checks=0;$script:started=$false;$script:downloaded=$false;$script:activity=$false;$script:statuses=@();$failure=''
      try { Install-EditorLmPdfRenderer } catch { $failure=$_.Exception.Message }
      switch($scenario) {
        'existing' {if($checks -or $started -or $downloaded -or $failure){throw 'Existing renderer changed'}}
        'download' {if(-not $downloaded -or -not $started -or -not $activity -or $failure){throw 'Fresh MSI setup failed'}}
        'cached' {if($downloaded -or -not $started -or $failure){throw 'Verified MSI was not reused'}}
        'hash' {if($started -or $failure -notmatch 'integrity check'){throw 'Invalid bytes executed'}}
        'signature' {if($started -or $failure -notmatch 'Windows signature'){throw 'Unsigned MSI executed'}}
        'network' {if($started -or $failure -notmatch 'network failure'){throw 'Network failure ignored'}}
        'cancel' {if($started -or $failure -notmatch 'administrator permission'){throw 'UAC cancellation ignored'}}
        'msifailure' {if($failure -notmatch '1603'){throw 'MSI error lost'}}
        'restart' {if($failure){throw 'Restart-required success rejected'}}
        'missing' {if($failure -notmatch 'renderer was not found'){throw 'Missing renderer accepted'}}
        'bundled' {if($downloaded -or -not $started -or $failure){throw 'Bundled MSI downloaded or not installed'}}
        'bundledhash' {if($downloaded -or $started -or $failure -notmatch 'bundled.*integrity check'){throw 'Invalid bundled MSI accepted or downloaded'}}
      }
      Write-Output ('PASS '+$scenario)
    }
  `], { encoding: "utf8", windowsHide: true, timeout: 30_000,
    env: { ...process.env, EDITORLM_INSTALLER_SOURCE: resolve("installer/Install-EditorLM.ps1") } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.match(/PASS /g)?.length, 12, result.stdout);
});
