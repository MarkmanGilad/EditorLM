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

  & $runtimePython -c "import bs4, openpyxl, pypdf, docx, pptx, xlrd; print('EditorLM private Python runtime verified.')"
  if ($LASTEXITCODE -ne 0) {
    throw "EditorLM's private Python runtime verification failed with exit code $LASTEXITCODE."
  }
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

Install-EditorLmPythonRuntime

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
    @{ Id = "mathematic.vscode-pdf"; Name = "PDF Viewer" },
    @{ Id = "imfing.office-viewer-vscode"; Name = "Office Viewer" }
  )) {
    Install-ProfileExtension $codeCommand $dependency.Id $dependency.Name
  }

  Install-ProfileExtension $codeCommand $vsixFiles[0].FullName "EditorLM from $($vsixFiles[0].Name)" -Force

  $installedExtensions = @(& $codeCommand --profile $editorLmProfile --list-extensions)
  foreach ($requiredExtension in @("openai.chatgpt", "mathematic.vscode-pdf", "imfing.office-viewer-vscode", "editorlm.editorlm")) {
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
