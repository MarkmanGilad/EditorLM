[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [string]$Version
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$installerSource = Join-Path $repositoryRoot "installer"
$releaseRoot = Join-Path $repositoryRoot "release\candidates"
New-Item -ItemType Directory -Force -Path $releaseRoot | Out-Null
$vsixPath = Join-Path $releaseRoot "editorlm-$Version.vsix"
$rtfVsixPath = Join-Path $repositoryRoot "release\rtf-editor\editorlm-rtf-3.3.8.vsix"
if (-not (Test-Path -LiteralPath $rtfVsixPath -PathType Leaf)) { throw "Build the bundled RTF editor first." }
$officeVsixPath = Join-Path $repositoryRoot "release\office-viewer\editorlm-office-0.86.5.vsix"
if (-not (Test-Path -LiteralPath $officeVsixPath -PathType Leaf)) { throw "Build the bundled Office viewer first." }
$emailVsixPath = Join-Path $repositoryRoot "release\email-reader\editorlm-email-0.2.7.vsix"
if (-not (Test-Path -LiteralPath $emailVsixPath -PathType Leaf)) { throw "Build the bundled email viewer first." }
$installerDefinition = Join-Path $installerSource "EditorLM.iss"
& node (Join-Path $PSScriptRoot 'verify-windows-installer-inputs.cjs') $repositoryRoot $Version
if ($LASTEXITCODE -ne 0) { throw "Windows installer payload does not match setup requirements." }
$thirdPartyManifest = Get-Content -LiteralPath (Join-Path $installerSource 'third-party-manifest.json') -Raw | ConvertFrom-Json
foreach ($package in $thirdPartyManifest.packages) {
  if ('windows' -notin $package.platforms) { continue }
  $packagePath = Join-Path $repositoryRoot ('release\third-party\' + $package.path)
  if (-not (Test-Path -LiteralPath $packagePath -PathType Leaf)) {
    throw "Missing or invalid bundled installer: $($package.name)"
  }
  $packageStream = [IO.File]::OpenRead($packagePath)
  $packageHasher = [Security.Cryptography.SHA256]::Create()
  try { $packageHash = ([BitConverter]::ToString($packageHasher.ComputeHash($packageStream))).Replace('-', '').ToLowerInvariant() }
  finally { $packageStream.Dispose(); $packageHasher.Dispose() }
  if ($packageHash -ne $package.sha256) { throw "Missing or invalid bundled installer: $($package.name)" }
}
$powerShellInstaller = Join-Path $installerSource "Install-EditorLM.ps1"
$setupFileName = "EditorLM-Setup-$Version.exe"
$setupPath = Join-Path $releaseRoot $setupFileName

if (-not (Test-Path -LiteralPath $vsixPath -PathType Leaf)) {
  throw "Expected VSIX was not found: $vsixPath"
}

if (-not (Test-Path -LiteralPath $installerDefinition -PathType Leaf)) {
  throw "Expected Inno Setup definition was not found: $installerDefinition"
}

foreach ($checkedScript in @($powerShellInstaller, (Join-Path $installerSource 'Install-Progress.ps1'))) {
$installerText = [System.IO.File]::ReadAllText($checkedScript)
if ($installerText -match "[^\x00-\x7F]") {
  throw "Install-EditorLM.ps1 must contain ASCII-only installer text for Windows PowerShell 5.1 compatibility."
}

$parseErrors = $null
[System.Management.Automation.Language.Parser]::ParseFile(
  $checkedScript,
  [ref]$null,
  [ref]$parseErrors
) | Out-Null
if ($parseErrors.Count -gt 0) {
  $parseSummary = ($parseErrors | ForEach-Object { $_.Message }) -join "; "
  throw "Install-EditorLM.ps1 failed Windows PowerShell parsing: $parseSummary"
}
}

$compilerCandidates = @(
  (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
  (Join-Path $env:ProgramFiles "Inno Setup 6\ISCC.exe"),
  (Join-Path ${env:ProgramFiles(x86)} "Inno Setup 6\ISCC.exe")
)
$compiler = $compilerCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $compiler) {
  throw "Inno Setup 6 was not found. Install JRSoftware.InnoSetup before packaging EditorLM."
}

if (Test-Path -LiteralPath $setupPath) {
  Remove-Item -LiteralPath $setupPath -Force
}

$compilerArguments = @("/DVersion=$Version", "/DRepositoryRoot=$repositoryRoot")
& $compiler @compilerArguments $installerDefinition
if ($LASTEXITCODE -ne 0) {
  throw "Inno Setup failed with exit code $LASTEXITCODE."
}

if (-not (Test-Path -LiteralPath $setupPath -PathType Leaf)) {
  throw "Inno Setup completed without creating the expected installer: $setupPath"
}

Write-Host "Created test candidate: $setupPath. Run publish:installers after server publication; this is not a released installer."
