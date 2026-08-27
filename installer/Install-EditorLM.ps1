[CmdletBinding()]
param(
  [switch]$RuntimeOnly,
  [string]$LogPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($LogPath) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $LogPath) -Force | Out-Null
  Start-Transcript -LiteralPath $LogPath -Append | Out-Null
  trap {
    Write-Error $_
    Stop-Transcript | Out-Null
    exit 1
  }
}

$vsCodeUserInstallerUrl = "https://update.code.visualstudio.com/latest/win32-x64-user/stable"
$pythonVersion = "3.12.10"
$editorLmProfile = "EditorLM"
$editorLmWindowsBeforeBootstrap = @()
$editorLmBootstrapHandles = @()
$editorLmBootstrapCreated = $false
$pythonInstallerUrl = "https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-amd64.exe"
$runtimeRoot = Join-Path $env:LOCALAPPDATA "EditorLM\runtime\python-$pythonVersion"
$runtimePython = Join-Path $runtimeRoot "Scripts\python.exe"
$runtimeRequirements = Join-Path $PSScriptRoot "python-requirements-runtime.txt"
$tesseractVersion = "5.5.3"
$tesseractInstallerUrl = "https://github.com/tesseract-ocr/tesseract/releases/download/5.5.3/tesseract-ocr-w64-setup-5.5.3.20260724.exe"
$tesseractInstallerSha256 = "BEE9E3434BD94FD65387D9BE28CD467A41F61B1275383B55B0F59A1331270AE4"
$tesseractRuntimeRoot = Join-Path $env:LOCALAPPDATA "EditorLM\runtime\ocr\tesseract-$tesseractVersion"
$tesseractExecutable = Join-Path $tesseractRuntimeRoot "tesseract.exe"
$tesseractLanguageHashes = @{
  "eng" = "7D4322BD2A7749724879683FC3912CB542F19906C83BCC1A52132556427170B2"
  "heb" = "11F9E43AB227F786352A50F75C94C2E9906F1BABA86D93276DA19DA7CE0904DB"
  "osd" = "9CF5D576FCC47564F11265841E5CA839001E7E6F38FF7F7AACF46D15A96B00FF"
}

function Find-BootstrapPython {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe"),
    (Join-Path $env:ProgramFiles "Python312\python.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Python312\python.exe")
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      $version = & $candidate -c "import sys; print('.'.join(map(str, sys.version_info[:2])))"
      if ($LASTEXITCODE -eq 0 -and $version -eq "3.12") {
        return $candidate
      }
    }
  }
  return $null
}

function Install-EditorLmPythonRuntime {
  if (-not (Test-Path -LiteralPath $runtimeRequirements -PathType Leaf)) {
    throw "The installer folder is missing python-requirements-runtime.txt."
  }

  if (-not (Test-Path -LiteralPath $runtimePython -PathType Leaf)) {
    $bootstrapPython = Find-BootstrapPython
  }

  if (-not (Test-Path -LiteralPath $runtimePython -PathType Leaf) -and -not $bootstrapPython) {
    Write-Host "Downloading the official Python $pythonVersion runtime..."
    $pythonSetupPath = Join-Path $env:TEMP "EditorLM-Python-$pythonVersion-amd64.exe"
    Invoke-WebRequest -UseBasicParsing -Uri $pythonInstallerUrl -OutFile $pythonSetupPath

    $signature = Get-AuthenticodeSignature -FilePath $pythonSetupPath
    if ($signature.Status -ne "Valid") {
      throw "The downloaded Python installer does not have a valid Windows signature."
    }

    New-Item -ItemType Directory -Path (Split-Path -Parent $runtimeRoot) -Force | Out-Null
    $pythonSetup = Start-Process -FilePath $pythonSetupPath -ArgumentList @(
      "/quiet",
      "InstallAllUsers=0",
      "Include_launcher=0",
      "InstallLauncherAllUsers=0",
      "PrependPath=0",
      "AppendPath=0",
      "AssociateFiles=0",
      "Shortcuts=0",
      "Include_test=0",
      "Include_doc=0",
      "Include_tcltk=0",
      "Include_pip=1"
    ) -Wait -PassThru
    if ($pythonSetup.ExitCode -ne 0) {
      throw "EditorLM's private Python setup ended with exit code $($pythonSetup.ExitCode)."
    }
    $bootstrapPython = Find-BootstrapPython
  }

  if (-not (Test-Path -LiteralPath $runtimePython -PathType Leaf)) {
    if (-not $bootstrapPython) {
      throw "Python $pythonVersion setup completed, but its interpreter could not be located."
    }
    Write-Host "Creating EditorLM's isolated Python environment..."
    if (Test-Path -LiteralPath $runtimeRoot) {
      Remove-Item -LiteralPath $runtimeRoot -Recurse -Force
    }
    & $bootstrapPython -m venv --copies $runtimeRoot
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $runtimePython -PathType Leaf)) {
      throw "EditorLM's isolated Python environment could not be created."
    }
  }

  Write-Host "Installing EditorLM's pinned local extraction libraries..."
  & $runtimePython -m pip install --disable-pip-version-check --no-warn-script-location --requirement $runtimeRequirements
  if ($LASTEXITCODE -ne 0) {
    throw "EditorLM's private Python package installation failed with exit code $LASTEXITCODE."
  }

  & $runtimePython -c "import bs4, openpyxl, pypdf, pypdfium2, docx, pptx, xlrd; from PIL import Image; print('EditorLM private Python runtime verified.')"
  if ($LASTEXITCODE -ne 0) {
    throw "EditorLM's private Python runtime verification failed with exit code $LASTEXITCODE."
  }
}

function Test-EditorLmFileHash([string]$Path, [string]$ExpectedSha256) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    return $false
  }
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $ExpectedSha256
}

function Test-EditorLmOcrRuntime {
  if (-not (Test-Path -LiteralPath $tesseractExecutable -PathType Leaf)) {
    return $false
  }

  foreach ($language in $tesseractLanguageHashes.Keys) {
    $languagePath = Join-Path $tesseractRuntimeRoot "tessdata\$language.traineddata"
    if (-not (Test-EditorLmFileHash $languagePath $tesseractLanguageHashes[$language])) {
      return $false
    }
  }

  $versionOutput = @(& $tesseractExecutable --version 2>&1)
  if ($LASTEXITCODE -ne 0 -or $versionOutput.Count -eq 0 -or $versionOutput[0] -notmatch '^tesseract v?5\.5\.3') {
    return $false
  }
  $languages = @(& $tesseractExecutable --list-langs 2>&1)
  return $LASTEXITCODE -eq 0 -and "eng" -in $languages -and "heb" -in $languages -and "osd" -in $languages
}

function Install-EditorLmOcrRuntime {
  if (Test-EditorLmOcrRuntime) {
    Write-Host "EditorLM local OCR runtime verified."
    return
  }

  Write-Host "Downloading EditorLM's pinned local OCR runtime..."
  $ocrInstallerPath = Join-Path $env:TEMP "EditorLM-Tesseract-$tesseractVersion.exe"
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $tesseractInstallerUrl -OutFile $ocrInstallerPath
    if (-not (Test-EditorLmFileHash $ocrInstallerPath $tesseractInstallerSha256)) {
      throw "The downloaded OCR runtime failed its integrity check."
    }

    $signature = Get-AuthenticodeSignature -LiteralPath $ocrInstallerPath
    if (-not $signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch 'Universit.t Mannheim') {
      throw "The downloaded OCR runtime was not signed by Universitaet Mannheim."
    }

    New-Item -ItemType Directory -Path (Split-Path -Parent $tesseractRuntimeRoot) -Force | Out-Null
    if (Test-Path -LiteralPath $tesseractRuntimeRoot) {
      $resolvedRuntime = (Resolve-Path -LiteralPath $tesseractRuntimeRoot).Path
      $resolvedOcrParent = (Resolve-Path -LiteralPath (Split-Path -Parent $tesseractRuntimeRoot)).Path
      if ((Split-Path -Parent $resolvedRuntime) -ne $resolvedOcrParent -or (Split-Path -Leaf $resolvedRuntime) -ne "tesseract-$tesseractVersion") {
        throw "Refusing to replace an unexpected OCR runtime path."
      }
      Remove-Item -LiteralPath $resolvedRuntime -Recurse -Force
    }

    Write-Host "Installing EditorLM's isolated Tesseract $tesseractVersion runtime..."
    # This vendor package uses NSIS. /D must be the final, unquoted argument.
    $ocrSetup = Start-Process -FilePath $ocrInstallerPath -ArgumentList @(
      "/S",
      "/D=$tesseractRuntimeRoot"
    ) -Wait -PassThru
    if ($ocrSetup.ExitCode -ne 0) {
      throw "EditorLM's OCR runtime setup ended with exit code $($ocrSetup.ExitCode)."
    }
    if (-not (Test-EditorLmOcrRuntime)) {
      throw "EditorLM's OCR runtime or its English/Hebrew language data could not be verified."
    }
  } finally {
    if (Test-Path -LiteralPath $ocrInstallerPath -PathType Leaf) {
      Remove-Item -LiteralPath $ocrInstallerPath -Force
    }
  }
  Write-Host "EditorLM local OCR runtime verified."
}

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

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class EditorLmWindows {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  private static readonly object HideSync = new object();
  private static HashSet<IntPtr> hideExcludedHandles = new HashSet<IntPtr>();
  private static HashSet<IntPtr> hiddenHandles = new HashSet<IntPtr>();
  private static Thread hideThread;
  private static volatile bool keepHiding;

  [DllImport("user32.dll")]
  private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  public static extern bool PostMessage(IntPtr hWnd, uint message, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);

  public static IntPtr[] WindowsForProcessName(string processName) {
    var handles = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint processId;
      GetWindowThreadProcessId(hWnd, out processId);
      try {
        var process = System.Diagnostics.Process.GetProcessById((int)processId);
        if (String.Equals(process.ProcessName, processName, StringComparison.OrdinalIgnoreCase)) {
          handles.Add(hWnd);
        }
      } catch { }
      return true;
    }, IntPtr.Zero);
    return handles.ToArray();
  }

  public static void StartContinuousHide(string processName, IntPtr[] excludedHandles) {
    StopContinuousHide();
    lock (HideSync) {
      hideExcludedHandles = new HashSet<IntPtr>(excludedHandles ?? new IntPtr[0]);
      hiddenHandles = new HashSet<IntPtr>();
    }
    keepHiding = true;
    hideThread = new Thread(delegate() {
      while (keepHiding) {
        try {
          foreach (var handle in WindowsForProcessName(processName)) {
            bool shouldHide;
            lock (HideSync) {
              shouldHide = !hideExcludedHandles.Contains(handle);
              if (shouldHide) hiddenHandles.Add(handle);
            }
            if (shouldHide) ShowWindowAsync(handle, 0);
          }
        } catch { }
        Thread.Sleep(50);
      }
    });
    hideThread.IsBackground = true;
    hideThread.Start();
  }

  public static IntPtr[] HiddenWindowHandles() {
    lock (HideSync) {
      var handles = new IntPtr[hiddenHandles.Count];
      hiddenHandles.CopyTo(handles);
      return handles;
    }
  }

  public static IntPtr[] StopContinuousHide() {
    keepHiding = false;
    var thread = hideThread;
    hideThread = null;
    if (thread != null && thread != Thread.CurrentThread) thread.Join(1000);
    return HiddenWindowHandles();
  }
}
"@

function Get-VsCodeWindowHandles {
  return @([EditorLmWindows]::WindowsForProcessName("Code"))
}

function Close-EditorLmBootstrapWindow {
  if (-not $editorLmBootstrapCreated) {
    return
  }

  Write-Host "Closing the temporary EditorLM profile window..."
  try {
    $remainingHandles = @(Get-VsCodeWindowHandles | Where-Object { $_ -notin $editorLmWindowsBeforeBootstrap })
    $trackedHandles = @([EditorLmWindows]::HiddenWindowHandles())
    $bootstrapHandles = @($editorLmBootstrapHandles + $trackedHandles + $remainingHandles | Select-Object -Unique)
    foreach ($handle in $bootstrapHandles) {
      if ([EditorLmWindows]::IsWindow($handle)) {
        [EditorLmWindows]::ShowWindowAsync($handle, 0) | Out-Null
        [EditorLmWindows]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
      }
    }
    $closeDeadline = [DateTime]::UtcNow.AddSeconds(10)
    while ([DateTime]::UtcNow -lt $closeDeadline) {
      $remaining = @($bootstrapHandles | Where-Object { [EditorLmWindows]::IsWindow($_) })
      if ($remaining.Count -eq 0) {
        return
      }
      Start-Sleep -Milliseconds 50
    }
    throw "The temporary EditorLM profile window did not close within 10 seconds."
  } finally {
    [EditorLmWindows]::StopContinuousHide() | Out-Null
  }
}

function Ensure-EditorLmProfile([string]$CodeCommand) {
  if (Test-EditorLmProfile $CodeCommand) {
    return
  }

  Write-Host "Creating the '$editorLmProfile' VS Code profile..."
  $windowsBefore = @(Get-VsCodeWindowHandles)
  $script:editorLmWindowsBeforeBootstrap = $windowsBefore
  $script:editorLmBootstrapHandles = @()
  [EditorLmWindows]::StartContinuousHide("Code", [IntPtr[]]$windowsBefore)
  $script:editorLmBootstrapCreated = $true
  Start-Process -FilePath $CodeCommand -ArgumentList "--profile", $editorLmProfile, "--new-window" -WindowStyle Hidden

  $profileDeadline = [DateTime]::UtcNow.AddSeconds(10)
  while ([DateTime]::UtcNow -lt $profileDeadline) {
    Start-Sleep -Milliseconds 50
    $script:editorLmBootstrapHandles = @([EditorLmWindows]::HiddenWindowHandles())
    if ((Test-EditorLmProfile $CodeCommand) -and $script:editorLmBootstrapHandles.Count -gt 0) {
      return
    }
  }

  throw "VS Code did not create the '$editorLmProfile' profile within 10 seconds."
}

function Test-EditorLmProfile([string]$CodeCommand) {
  $previousErrorActionPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    & $CodeCommand --profile $editorLmProfile --list-extensions *> $null
    return $LASTEXITCODE -eq 0
  } finally {
    $ErrorActionPreference = $previousErrorActionPreference
  }
}

function ConvertTo-CmdQuotedArgument([string]$Argument) {
  if ($Argument.Contains('"')) {
    throw "VS Code CLI arguments cannot contain a double quote."
  }
  return '"' + $Argument + '"'
}

function Start-VsCodeCliProcess([string]$CodeCommand, [string[]]$Arguments) {
  # Start-Process -PassThru does not reliably populate ExitCode after a timed
  # WaitForExit under Windows PowerShell 5.1, even after Refresh. Use the .NET
  # process API directly and invoke the .cmd launcher through cmd.exe so the
  # timeout and final exit code both remain reliable.
  $commandParts = @($CodeCommand) + $Arguments
  $commandLine = '"' + (($commandParts | ForEach-Object { ConvertTo-CmdQuotedArgument $_ }) -join ' ') + '"'

  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $env:ComSpec
  $startInfo.Arguments = '/d /s /c ' + $commandLine
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true

  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $startInfo
  if (-not $process.Start()) {
    $process.Dispose()
    throw "The VS Code command-line process could not be started."
  }
  return $process
}

function Install-ProfileExtension([string]$CodeCommand, [string]$Extension, [string]$DisplayName, [switch]$Force) {
  Write-Host "Installing $DisplayName..."
  $installArguments = @(
    "--profile", $editorLmProfile,
    "--install-extension", $Extension,
    "--do-not-include-pack-dependencies"
  )
  if ($Force) {
    $installArguments += "--force"
  }
  $installProcess = Start-VsCodeCliProcess $CodeCommand $installArguments

  try {
    if (-not $installProcess.WaitForExit(180000)) {
      & taskkill.exe /PID $installProcess.Id /T /F *> $null
      throw "$DisplayName installation timed out after 3 minutes. Check the network connection and try again."
    }

    $installProcess.WaitForExit()
    $installExitCode = $installProcess.ExitCode
  } finally {
    $installProcess.Dispose()
  }
  if ($installExitCode -ne 0) {
    throw "$DisplayName installation ended with exit code $installExitCode."
  }
}

function Remove-LegacyProfileExtension([string]$CodeCommand, [string]$Extension) {
  $installedExtensions = @(& $CodeCommand --profile $editorLmProfile --list-extensions)
  if ($Extension -notin $installedExtensions) {
    return
  }
  Write-Host "Removing replaced EditorLM profile extension $Extension..."
  & $CodeCommand --profile $editorLmProfile --uninstall-extension $Extension
  if ($LASTEXITCODE -ne 0) {
    throw "Could not remove replaced extension '$Extension' from the EditorLM profile."
  }
}

Install-EditorLmPythonRuntime
Install-EditorLmOcrRuntime

if ($RuntimeOnly) {
  Write-Host "EditorLM private runtime installation completed."
  if ($LogPath) {
    Stop-Transcript | Out-Null
  }
  return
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

try {
  Ensure-EditorLmProfile $codeCommand

  foreach ($dependency in @(
    @{ Id = "openai.chatgpt"; Name = "Codex" },
    @{ Id = "silurus.office-open-xml-viewer"; Name = "Office Open XML Viewer" },
    @{ Id = "pdconsec.vscode-print"; Name = "Print" }
  )) {
    Install-ProfileExtension $codeCommand $dependency.Id $dependency.Name -Force
  }

  Remove-LegacyProfileExtension $codeCommand "imfing.office-viewer-vscode"

  Install-ProfileExtension $codeCommand $vsixFiles[0].FullName "EditorLM from $($vsixFiles[0].Name)" -Force

  $installedExtensions = @(& $codeCommand --profile $editorLmProfile --list-extensions)
  foreach ($requiredExtension in @("openai.chatgpt", "silurus.office-open-xml-viewer", "pdconsec.vscode-print", "editorlm.editorlm")) {
    if ($requiredExtension -notin $installedExtensions) {
      throw "Required extension '$requiredExtension' was not verified in the EditorLM profile."
    }
  }
} finally {
  Close-EditorLmBootstrapWindow
}

Write-Host "EditorLM is installed in the '$editorLmProfile' VS Code profile. Opening it now..."
Start-Process -FilePath $codeCommand -ArgumentList "--profile", $editorLmProfile
Write-Host "If Codex asks you to sign in, complete Next and Sign In in Codex's own panel."

if ($LogPath) {
  Stop-Transcript | Out-Null
}
