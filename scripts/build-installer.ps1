[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [string]$Version
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$installerSource = Join-Path $repositoryRoot "installer"
$releaseRoot = Join-Path $repositoryRoot "release"
$vsixPath = Join-Path $releaseRoot "editorlm-$Version.vsix"
$bundleRoot = Join-Path $releaseRoot "EditorLM-$Version-windows-x64"
$zipPath = Join-Path $releaseRoot "EditorLM-$Version-windows-x64.zip"

if (-not (Test-Path -LiteralPath $vsixPath -PathType Leaf)) {
  throw "Expected VSIX was not found: $vsixPath"
}

if (Test-Path -LiteralPath $bundleRoot) {
  Remove-Item -LiteralPath $bundleRoot -Recurse -Force
}

New-Item -ItemType Directory -Path $bundleRoot -Force | Out-Null
Copy-Item -LiteralPath $vsixPath -Destination (Join-Path $bundleRoot (Split-Path -Leaf $vsixPath))
Copy-Item -LiteralPath (Join-Path $installerSource "Install-EditorLM.cmd") -Destination $bundleRoot
Copy-Item -LiteralPath (Join-Path $installerSource "Install-EditorLM.ps1") -Destination $bundleRoot

if (Test-Path -LiteralPath $zipPath) {
  Remove-Item -LiteralPath $zipPath -Force
}

Compress-Archive -Path (Join-Path $bundleRoot "*") -DestinationPath $zipPath -Force
Write-Host "Created Windows release bundle: $bundleRoot"
Write-Host "Created distributable archive: $zipPath"
