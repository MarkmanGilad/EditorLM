[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$vsCodeUserInstallerUrl = "https://update.code.visualstudio.com/latest/win32-x64-user/stable"

function Find-CodeCommand {
  $onPath = Get-Command "code.cmd" -ErrorAction SilentlyContinue
  if ($onPath) {
    return $onPath.Source
  }

  $candidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\bin\code.cmd"),
    (Join-Path $env:ProgramFiles "Microsoft VS Code\bin\code.cmd"),
    (Join-Path ${env:ProgramFiles(x86)} "Microsoft VS Code\bin\code.cmd")
  )

  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return $candidate
    }
  }

  return $null
}

$vsixFiles = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter "editorlm-*.vsix" -File)
if ($vsixFiles.Count -ne 1) {
  throw "The installer folder must contain exactly one editorlm-<version>.vsix file."
}

$codeCommand = Find-CodeCommand
if (-not $codeCommand) {
  Write-Host "VS Code was not found. Downloading the official Windows x64 User Installer..."
  $setupPath = Join-Path $env:TEMP "EditorLM-VSCodeUserSetup.exe"

  Invoke-WebRequest -UseBasicParsing -Uri $vsCodeUserInstallerUrl -OutFile $setupPath
  $signature = Get-AuthenticodeSignature -FilePath $setupPath
  if ($signature.Status -ne "Valid") {
    throw "The downloaded VS Code installer does not have a valid Windows signature."
  }

  $setup = Start-Process -FilePath $setupPath -ArgumentList "/VERYSILENT", "/MERGETASKS=!runcode" -Wait -PassThru
  if ($setup.ExitCode -ne 0) {
    throw "VS Code setup ended with exit code $($setup.ExitCode)."
  }

  $codeCommand = Find-CodeCommand
  if (-not $codeCommand) {
    throw "VS Code was installed, but its command-line launcher was not found. Restart Windows and run this installer again."
  }
}

Write-Host "Installing EditorLM from $($vsixFiles[0].Name)..."
$extensionInstall = Start-Process -FilePath $codeCommand -ArgumentList "--install-extension", $vsixFiles[0].FullName, "--force" -Wait -PassThru -NoNewWindow
if ($extensionInstall.ExitCode -ne 0) {
  throw "EditorLM extension installation ended with exit code $($extensionInstall.ExitCode)."
}

Write-Host "EditorLM is installed. Opening VS Code..."
Start-Process -FilePath $codeCommand
Write-Host "If Codex asks you to sign in, complete Next and Sign In in Codex's own panel."
