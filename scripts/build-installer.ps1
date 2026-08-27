[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [string]$Version,
  [switch]$SingleWindow
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$installerSource = Join-Path $repositoryRoot "installer"
$releaseRoot = Join-Path $repositoryRoot "release"
$vsixPath = Join-Path $releaseRoot "editorlm-$Version.vsix"
$installerDefinition = Join-Path $installerSource "EditorLM.iss"
$setupFileName = if ($SingleWindow) { "EditorLM-SingleWindow-Setup-$Version.exe" } else { "EditorLM-Setup-$Version.exe" }
$setupPath = Join-Path $releaseRoot $setupFileName

if (-not (Test-Path -LiteralPath $vsixPath -PathType Leaf)) {
  throw "Expected VSIX was not found: $vsixPath"
}

if (-not (Test-Path -LiteralPath $installerDefinition -PathType Leaf)) {
  throw "Expected Inno Setup definition was not found: $installerDefinition"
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
if ($SingleWindow) {
  $compilerArguments += "/DSingleWindowPrototype=1"
}
& $compiler @compilerArguments $installerDefinition
if ($LASTEXITCODE -ne 0) {
  throw "Inno Setup failed with exit code $LASTEXITCODE."
}

if (-not (Test-Path -LiteralPath $setupPath -PathType Leaf)) {
  throw "Inno Setup completed without creating the expected installer: $setupPath"
}

Write-Host "Created single-file Windows installer: $setupPath"
