[CmdletBinding()]
param(
  [switch]$RuntimeOnly,
  [string]$LogPath = "",
  [string]$ProgressPath = "",
  [switch]$Monitor
)

# Canonical Windows installer. See Docs/Operations/Windows_Installer.md.

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
# Avoid PowerShell 5.1's expensive console download-progress rendering. The
# wizard reports actual downloaded bytes independently, without slowing I/O.
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'Install-Progress.ps1')
if ($Monitor) {
  $monitorExitCode = Invoke-InstallerMonitor -InstallerScript $PSCommandPath -InstallLog $LogPath -RuntimeOnly:$RuntimeOnly
  exit $monitorExitCode
}

if ($LogPath) {
  New-Item -ItemType Directory -Path (Split-Path -Parent $LogPath) -Force | Out-Null
  Start-Transcript -LiteralPath $LogPath -Append | Out-Null
  trap {
    # Write-Error with ErrorAction=Stop used to abort the trap before the
    # transcript was flushed, hiding failures after many minutes of work.
    Write-Output ($_ | Out-String)
    try { Stop-Transcript -ErrorAction SilentlyContinue | Out-Null } catch { }
    exit 1
  }
}

$vsCodeUserInstallerUrl = "https://update.code.visualstudio.com/latest/win32-x64-user/stable"
$pythonVersion = "3.12.10"
$editorLmProfile = "EditorLM"
$pythonInstallerUrl = "https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-amd64.exe"
$runtimeRoot = Join-Path $env:LOCALAPPDATA "EditorLM\runtime\python-$pythonVersion"
$runtimePython = Join-Path $runtimeRoot "Scripts\python.exe"
$runtimeRequirements = Join-Path $PSScriptRoot "python-requirements-runtime.txt"
$pandocVersion = "3.10.2"
$pandocUrl = "https://github.com/jgm/pandoc/releases/download/3.10.2/pandoc-3.10.2-windows-x86_64.zip"
$pandocSha256 = "52487FAAA63F8CEF5363D5A771097DA001228D61C6F44F32ED41B27A98C0278C"
$pandocRuntimeRoot = Join-Path $env:LOCALAPPDATA "EditorLM\runtime\pandoc-$pandocVersion"
$pandocExecutable = Join-Path $pandocRuntimeRoot "pandoc.exe"
$libreOfficeVersion = "26.8.0"
$libreOfficeUrl = "https://download.documentfoundation.org/libreoffice/stable/$libreOfficeVersion/win/x86_64/LibreOffice_${libreOfficeVersion}_Win_x86-64.msi"
$libreOfficeSha256 = "4AA6C6E1895F4055104EFFCB556BD3362D20C6AD707C149543304F395EF9DB95"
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
$tesseractLanguageDataCommit = "87416418657359cb625c412a48b6e1d6d41c29bd"
$tesseractLanguageDataUrl = "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/$tesseractLanguageDataCommit"
$editorLmWindowOpenedThisRun = $false
$activationRequestPath = Join-Path $env:TEMP "EditorLM-extension-activation-request.json"
$activationNonce = $null
$activationReceiptPath = $null
$activationStatePath = $null
$activationVersion = $null
$activationProfileStoragePath = $null
$activationProfileId = $null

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

function Install-EditorLmNodeRuntime {
  Publish-InstallerStatus -Message 'Preparing and verifying the private Node runtime' -InstallDirectory (Join-Path $env:LOCALAPPDATA "EditorLM\runtime\node")
  & $runtimePython (Join-Path $PSScriptRoot "install-node-runtime.py") --manifest (Join-Path $PSScriptRoot "node-runtime-manifest.json") --runtime-root (Join-Path $env:LOCALAPPDATA "EditorLM\runtime\node")
  if ($LASTEXITCODE -ne 0) { throw "The verified private Node runtime could not be installed. Release metadata may be unavailable." }
}

function Install-EditorLmPythonRuntime {
  if (-not (Test-Path -LiteralPath $runtimeRequirements -PathType Leaf)) {
    throw "The installer folder is missing python-requirements-runtime.txt."
  }

  if (-not (Test-Path -LiteralPath $runtimePython -PathType Leaf)) {
    $bootstrapPython = Find-BootstrapPython
  }

  if (-not (Test-Path -LiteralPath $runtimePython -PathType Leaf) -and -not $bootstrapPython) {
    $pythonSetupPath = Join-Path $env:TEMP "EditorLM-Python-$pythonVersion-amd64.exe"
    Invoke-InstallerDownload -Uri $pythonInstallerUrl -OutFile $pythonSetupPath -Message "Downloading Python $pythonVersion"

    $signature = Get-AuthenticodeSignature -FilePath $pythonSetupPath
    if ($signature.Status -ne "Valid") {
      throw "The downloaded Python installer does not have a valid Windows signature."
    }

    New-Item -ItemType Directory -Path (Split-Path -Parent $runtimeRoot) -Force | Out-Null
    $pythonLogDirectory = Join-Path $env:LOCALAPPDATA "EditorLM\logs"
    New-Item -ItemType Directory -Path $pythonLogDirectory -Force | Out-Null
    $pythonLog = Join-Path $pythonLogDirectory ("python-$pythonVersion-" + [Guid]::NewGuid().ToString("N") + ".log")
    Publish-InstallerStatus -Message "Installing Python $pythonVersion" -ActivityPath $pythonLog -InstallDirectory (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312")
    $pythonSetup = Start-Process -FilePath $pythonSetupPath -ArgumentList @(
      "/quiet",
      "/log",
      ('"' + $pythonLog + '"'),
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
      throw "EditorLM's private Python setup ended with exit code $($pythonSetup.ExitCode). See $pythonLog."
    }
    $bootstrapPython = Find-BootstrapPython
  }

  if (-not (Test-Path -LiteralPath $runtimePython -PathType Leaf)) {
    if (-not $bootstrapPython) {
      throw "Python $pythonVersion setup completed, but its interpreter could not be located."
    }
    Publish-InstallerStatus -Message "Creating EditorLM's isolated Python environment" -InstallDirectory $runtimeRoot
    if (Test-Path -LiteralPath $runtimeRoot) {
      Remove-Item -LiteralPath $runtimeRoot -Recurse -Force
    }
    & $bootstrapPython -m venv --copies $runtimeRoot
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $runtimePython -PathType Leaf)) {
      throw "EditorLM's isolated Python environment could not be created."
    }
  }

  Publish-InstallerStatus -Message 'Installing local document-processing libraries (Python packages)' -InstallDirectory $runtimeRoot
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

function Install-EditorLmOcrLanguageData {
  $tessdataDirectory = Join-Path $tesseractRuntimeRoot "tessdata"
  New-Item -ItemType Directory -Path $tessdataDirectory -Force | Out-Null
  foreach ($language in $tesseractLanguageHashes.Keys) {
    $languagePath = Join-Path $tessdataDirectory "$language.traineddata"
    if (Test-EditorLmFileHash $languagePath $tesseractLanguageHashes[$language]) {
      continue
    }

    $downloadPath = Join-Path $env:TEMP "EditorLM-tessdata-$language-$tesseractLanguageDataCommit.traineddata"
    try {
      Invoke-InstallerDownload -Uri "$tesseractLanguageDataUrl/$language.traineddata" -OutFile $downloadPath -Message "Downloading OCR language data: $language"
      if (-not (Test-EditorLmFileHash $downloadPath $tesseractLanguageHashes[$language])) {
        throw "The downloaded OCR language data for $language failed its integrity check."
      }
      Move-Item -LiteralPath $downloadPath -Destination $languagePath -Force
    } finally {
      if (Test-Path -LiteralPath $downloadPath -PathType Leaf) {
        Remove-Item -LiteralPath $downloadPath -Force
      }
    }
  }
}

function Install-EditorLmOcrRuntime {
  if (Test-EditorLmOcrRuntime) {
    Write-Host "EditorLM local OCR runtime verified."
    return
  }

  $ocrInstallerPath = Join-Path $env:TEMP "EditorLM-Tesseract-$tesseractVersion.exe"
  try {
    Invoke-InstallerDownload -Uri $tesseractInstallerUrl -OutFile $ocrInstallerPath -Message "Downloading OCR runtime (Tesseract $tesseractVersion)"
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

    Publish-InstallerStatus -Message "Installing OCR runtime (Tesseract $tesseractVersion)" -InstallDirectory $tesseractRuntimeRoot
    # This vendor package uses NSIS. /D must be the final, unquoted argument.
    $ocrSetup = Start-Process -FilePath $ocrInstallerPath -ArgumentList @(
      "/S",
      "/D=$tesseractRuntimeRoot"
    ) -Wait -PassThru
    if ($ocrSetup.ExitCode -ne 0) {
      throw "EditorLM's OCR runtime setup ended with exit code $($ocrSetup.ExitCode)."
    }
    Publish-InstallerStatus -Message 'Installing English and Hebrew OCR language data' -InstallDirectory $tesseractRuntimeRoot
    Install-EditorLmOcrLanguageData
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

function Find-EditorLmPdfRenderer {
  $onPath = Get-Command "soffice.exe" -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  foreach ($candidate in @(
    (Join-Path $env:ProgramFiles "LibreOffice\program\soffice.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "LibreOffice\program\soffice.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\LibreOffice\program\soffice.exe")
  )) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
  }
  return $null
}

function Install-EditorLmOptionalPdfRenderer {
  $warningDirectory = Join-Path $env:LOCALAPPDATA 'EditorLM\logs'
  $warningPath = Join-Path $warningDirectory 'libreoffice-warning.txt'
  try {
    Install-EditorLmPdfRenderer
    if (Test-Path -LiteralPath $warningPath) { Remove-Item -LiteralPath $warningPath -ErrorAction Stop }
  } catch {
    $message = 'LibreOffice is unavailable. EditorLM setup will continue, but PDF export through LibreOffice is unavailable. Run EditorLM setup again to retry. See the installation log.'
    Write-Warning ($message + ' Reason: ' + $_.Exception.Message)
    try {
      New-Item -ItemType Directory -Path $warningDirectory -Force | Out-Null
      [IO.File]::WriteAllText($warningPath, $message, [Text.UTF8Encoding]::new($false))
    } catch { Write-Warning 'The LibreOffice warning could not be saved. See the installation log.' }
    Publish-InstallerStatus -Message $message
  }
}

function Install-EditorLmPdfRenderer {
  if (Find-EditorLmPdfRenderer) {
    Write-Host "EditorLM PDF renderer verified."
    return
  }
  # Use TheDocumentFoundation.LibreOffice's official MSI directly. A clean
  # Windows account/Sandbox need not have App Installer or winget registered.
  $msiPath = Join-Path $env:TEMP "EditorLM-LibreOffice-$libreOfficeVersion.msi"
  $bundledMsi = Join-Path $PSScriptRoot 'third-party\win-x64.msi'
  if (Test-Path -LiteralPath $bundledMsi -PathType Leaf) { $msiPath = $bundledMsi }
  if (-not (Test-EditorLmFileHash $msiPath $libreOfficeSha256)) {
    if ($msiPath -eq $bundledMsi) { throw 'The bundled LibreOffice installer failed its integrity check.' }
    Invoke-InstallerDownload -Uri $libreOfficeUrl -OutFile $msiPath -Message "Downloading LibreOffice $libreOfficeVersion for PDF export"
  }
  if (-not (Test-EditorLmFileHash $msiPath $libreOfficeSha256)) {
    throw "The downloaded LibreOffice installer failed its integrity check."
  }
  if ((Get-AuthenticodeSignature -FilePath $msiPath).Status -ne 'Valid') {
    throw "The downloaded LibreOffice installer does not have a valid Windows signature."
  }
  $rendererLogDirectory = Join-Path $env:LOCALAPPDATA 'EditorLM\logs'
  New-Item -ItemType Directory -Path $rendererLogDirectory -Force | Out-Null
  $rendererLog = Join-Path $rendererLogDirectory "libreoffice-$libreOfficeVersion.log"
  Publish-InstallerStatus -Message 'Installing LibreOffice for PDF export. Approve the Windows permission prompt if shown.' -ActivityPath $rendererLog -InstallDirectory (Join-Path $env:ProgramFiles "LibreOffice")
  try {
    $rendererSetup = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\msiexec.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList (
      '/i "' + $msiPath + '" /qn /norestart /L*v "' + $rendererLog + '" REGISTER_NO_MSO_TYPES=1 QUICKSTART=0 REBOOT=ReallySuppress'
    )
  } catch {
    throw "LibreOffice installation could not start. Approve the Windows administrator permission prompt, then run EditorLM setup again."
  }
  if ($rendererSetup.ExitCode -notin @(0, 3010)) {
    throw "LibreOffice installation failed (exit code $($rendererSetup.ExitCode)). See $rendererLog."
  }
  if (-not (Find-EditorLmPdfRenderer)) {
    throw "LibreOffice installation finished, but its PDF renderer was not found. See $rendererLog."
  }
  if ($rendererSetup.ExitCode -eq 3010) { Write-Host 'LibreOffice reported that Windows may need a restart; setup will not restart Windows automatically.' }
  Write-Host "EditorLM PDF renderer verified."
}

function Test-EditorLmPandocRuntime {
  if (-not (Test-Path -LiteralPath $pandocExecutable -PathType Leaf)) { return $false }
  $versionOutput = @(& $pandocExecutable --version 2>&1)
  return $LASTEXITCODE -eq 0 -and $versionOutput.Count -gt 0 -and $versionOutput[0] -match "^pandoc $([regex]::Escape($pandocVersion))(\s|$)"
}

function Install-EditorLmPandocRuntime {
  if (Test-EditorLmPandocRuntime) {
    Write-Host "EditorLM Pandoc runtime verified."
    return
  }
  $archivePath = Join-Path $env:TEMP "EditorLM-Pandoc-$pandocVersion.zip"
  $bundledPandoc = Join-Path $PSScriptRoot "third-party\pandoc-$pandocVersion-windows-x86_64.zip"
  if (Test-Path -LiteralPath $bundledPandoc -PathType Leaf) { $archivePath = $bundledPandoc }
  $extractRoot = Join-Path $env:TEMP "EditorLM-Pandoc-$pandocVersion"
  try {
    if ($archivePath -ne $bundledPandoc) { Invoke-InstallerDownload -Uri $pandocUrl -OutFile $archivePath -Message "Downloading Pandoc $pandocVersion" }
    if (-not (Test-EditorLmFileHash $archivePath $pandocSha256)) {
      throw "The downloaded Pandoc runtime failed its integrity check."
    }
    if (Test-Path -LiteralPath $extractRoot) { Remove-Item -LiteralPath $extractRoot -Recurse -Force }
    Publish-InstallerStatus -Message "Extracting and verifying Pandoc $pandocVersion" -InstallDirectory $extractRoot
    Expand-Archive -LiteralPath $archivePath -DestinationPath $extractRoot -Force
    $extractedRuntime = Join-Path $extractRoot "pandoc-$pandocVersion"
    $extractedExecutable = Join-Path $extractedRuntime "pandoc.exe"
    if (-not (Test-Path -LiteralPath $extractedExecutable -PathType Leaf)) {
      throw "The downloaded Pandoc archive did not contain pandoc.exe."
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $pandocRuntimeRoot) -Force | Out-Null
    if (Test-Path -LiteralPath $pandocRuntimeRoot) {
      $resolvedRuntime = (Resolve-Path -LiteralPath $pandocRuntimeRoot).Path
      $resolvedParent = (Resolve-Path -LiteralPath (Split-Path -Parent $pandocRuntimeRoot)).Path
      if ((Split-Path -Parent $resolvedRuntime) -ne $resolvedParent -or (Split-Path -Leaf $resolvedRuntime) -ne "pandoc-$pandocVersion") {
        throw "Refusing to replace an unexpected Pandoc runtime path."
      }
      Remove-Item -LiteralPath $resolvedRuntime -Recurse -Force
    }
    Move-Item -LiteralPath $extractedRuntime -Destination $pandocRuntimeRoot
    if (-not (Test-EditorLmPandocRuntime)) { throw "Pandoc installation did not provide the required version." }
  } finally {
    if ($archivePath -ne $bundledPandoc -and (Test-Path -LiteralPath $archivePath -PathType Leaf)) { Remove-Item -LiteralPath $archivePath -Force }
    if (Test-Path -LiteralPath $extractRoot) { Remove-Item -LiteralPath $extractRoot -Recurse -Force }
  }
  Write-Host "EditorLM Pandoc runtime verified."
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

function Resolve-VsCodeInstallation([string]$CodeCommand) {
  $binPath = Split-Path -Parent $CodeCommand
  $installationPath = Split-Path -Parent $binPath
  $executablePath = Join-Path $installationPath "Code.exe"
  if (-not (Test-Path -LiteralPath $executablePath -PathType Leaf)) {
    throw "The VS Code executable could not be found next to its command-line launcher."
  }

  $cliCandidates = @()
  $launcherText = Get-Content -Raw -LiteralPath $CodeCommand
  $cliMatch = [regex]::Match(
    $launcherText,
    '"%~dp0(?<relative>[^"\r\n]*resources\\app\\out\\cli\.js)"',
    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
  )
  if ($cliMatch.Success) {
    $cliCandidates += [System.IO.Path]::GetFullPath((Join-Path $binPath $cliMatch.Groups["relative"].Value))
  }
  $cliCandidates += (Join-Path $installationPath "resources\app\out\cli.js")
  $cliCandidates += @(Get-ChildItem -LiteralPath $installationPath -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    Join-Path $_.FullName "resources\app\out\cli.js"
  })
  $cliScriptPath = $cliCandidates | Where-Object {
    Test-Path -LiteralPath $_ -PathType Leaf
  } | Select-Object -First 1
  if (-not $cliScriptPath) {
    throw "The VS Code command-line script could not be found next to Code.exe."
  }

  return @{
    Executable = $executablePath
    CliScript = $cliScriptPath
  }
}

function Wait-ForVsCodeExit([string]$Executable) {
  $deadline = [DateTime]::UtcNow.AddMinutes(10)
  $lastState = ''
  while ($true) {
    $processes = @(Get-Process -Name Code -ErrorAction SilentlyContinue | Where-Object {
      -not $_.Path -or $_.Path -eq $Executable
    })
    if ($processes.Count -eq 0) { return }
    $hasWindow = @($processes | Where-Object { $_.MainWindowHandle -ne 0 }).Count -gt 0
    $state = if ($hasWindow) { 'window' } else { 'background' }
    if ($state -ne $lastState) {
      if ($hasWindow) {
        Publish-InstallerStatus -Message 'Waiting for all VS Code windows to close before preparing Hebrew support.' -WaitingReason 'close-vscode'
      } else {
        Publish-InstallerStatus -Message 'Waiting for VS Code background processes to finish closing.'
      }
      $lastState = $state
    }
    if ([DateTime]::UtcNow -ge $deadline) {
      throw 'VS Code is still running. If its windows are closed, end the remaining VS Code processes in Task Manager, then run setup again.'
    }
    Start-Sleep -Milliseconds 500
  }
}

function Prepare-CopilotRtl([string]$CodeCommand) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $appRoot = Split-Path -Parent (Split-Path -Parent $installation.CliScript)
  $node = Join-Path $env:LOCALAPPDATA 'EditorLM\runtime\node\node.exe'
  $helper = Join-Path $PSScriptRoot 'copilot-rtl\patch.cjs'
  & $node $helper --check $appRoot
  $checkExit = $LASTEXITCODE
  if ($checkExit -ne 0 -and $checkExit -ne 3) { throw 'Copilot RTL integrity verification failed. Repair VS Code and retry.' }
  if ($checkExit -eq 3) { Wait-ForVsCodeExit $installation.Executable }
  Publish-InstallerStatus -Message 'Preparing Hebrew chat support'
  & $node $helper --prepare $appRoot
  if ($LASTEXITCODE -ne 0) { throw 'Copilot RTL preparation failed. See the installation log.' }
}

function Start-EditorLmWindow([string]$CodeCommand, [switch]$Background) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $windowStyle = if ($Background) { "Minimized" } else { "Normal" }
  Start-Process -FilePath $installation.Executable -WindowStyle $windowStyle -ArgumentList "--profile", $editorLmProfile, "--skip-welcome", "--skip-release-notes", "--new-window"
}

function Test-EditorLmProfile([string]$CodeCommand) {
  $result = Invoke-VsCodeCliCapture $CodeCommand @("--profile", $editorLmProfile, "--list-extensions")
  return $result.ExitCode -eq 0
}

function Ensure-EditorLmProfile([string]$CodeCommand) {
  if (Test-EditorLmProfile $CodeCommand) {
    return
  }

  Write-Host "Opening the EditorLM window..."
  Start-EditorLmWindow $CodeCommand -Background
  $script:editorLmWindowOpenedThisRun = $true

  $profileDeadline = [DateTime]::UtcNow.AddSeconds(15)
  while ([DateTime]::UtcNow -lt $profileDeadline) {
    Start-Sleep -Milliseconds 200
    if (Test-EditorLmProfile $CodeCommand) {
      return
    }
  }

  throw "VS Code did not create the '$editorLmProfile' profile within 15 seconds."
}

function Set-NewEditorLmProfileDefaults([string]$CodeCommand) {
  # Called only for a profile created by this installation. Never overwrite a
  # settings file, change the default profile, or disable third-party agents.
  try {
    $installation = Resolve-VsCodeInstallation $CodeCommand
    if (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $installation.Executable) 'data')) { return }
    $userRoot = Join-Path $env:APPDATA 'Code\User'
    $registryPath = Join-Path $userRoot 'globalStorage\storage.json'
    $registry = Get-Content -Raw -LiteralPath $registryPath | ConvertFrom-Json
    $profiles = @($registry.userDataProfiles | Where-Object { $_.name -eq $editorLmProfile })
    if ($profiles.Count -ne 1) { return }
    $profile = $profiles[0]
    # A single relative profile directory only; reject unknown registry shapes.
    if ($profile.location -notmatch '^[a-zA-Z0-9_-]+$') { return }
    if ($profile.PSObject.Properties['useDefaultFlags'] -and $profile.useDefaultFlags -and
        $profile.useDefaultFlags.PSObject.Properties['settings'] -and $profile.useDefaultFlags.settings) { return }
    $settingsPath = Join-Path (Join-Path (Join-Path $userRoot 'profiles') $profile.location) 'settings.json'
    # chat.disableAIFeatures is deliberately absent: EditorLM writes it at first
    # activation, so it can tell its own value from a later user choice.
    $content = [System.Text.Encoding]::UTF8.GetBytes("{`n  `"workbench.startupEditor`": `"none`",`n  `"editorlm.installationProfileId`": `"$($profile.location)`"`n}`n")
    # CreateNew is atomic: an existing or concurrently created file is preserved.
    $stream = [System.IO.File]::Open($settingsPath, [System.IO.FileMode]::CreateNew,
      [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
    try { $stream.Write($content, 0, $content.Length) } finally { $stream.Dispose() }
    Write-Host 'New EditorLM profile defaults were written.'
  } catch {
    # Unknown/locked settings do not justify overwriting user data or failing
    # the rest of the installation.
    Write-Host 'Existing or unavailable profile settings were preserved.'
  }
}

function ConvertTo-ProcessQuotedArgument([string]$Argument) {
  if ($Argument.Contains('"')) {
    throw "VS Code CLI arguments cannot contain a double quote."
  }
  return '"' + $Argument + '"'
}

function New-VsCodeCliStartInfo([string]$CodeCommand, [string[]]$Arguments, [switch]$RedirectOutput) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $processArguments = @($installation.CliScript) + $Arguments
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $installation.Executable
  $startInfo.Arguments = ($processArguments | ForEach-Object { ConvertTo-ProcessQuotedArgument $_ }) -join ' '
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  $startInfo.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1"
  if ($RedirectOutput) {
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
  }
  return $startInfo
}

function Start-VsCodeCliProcess([string]$CodeCommand, [string[]]$Arguments, [switch]$RedirectOutput) {
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = New-VsCodeCliStartInfo $CodeCommand $Arguments -RedirectOutput:$RedirectOutput
  if (-not $process.Start()) {
    $process.Dispose()
    throw "The VS Code command-line process could not be started."
  }
  return $process
}

function Invoke-VsCodeCliCapture([string]$CodeCommand, [string[]]$Arguments) {
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = New-VsCodeCliStartInfo $CodeCommand $Arguments -RedirectOutput
  if (-not $process.Start()) {
    $process.Dispose()
    throw "The VS Code command-line process could not be started."
  }

  try {
    $standardOutput = $process.StandardOutput.ReadToEndAsync()
    $standardError = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(60000)) {
      & taskkill.exe /PID $process.Id /T /F *> $null
      throw "The VS Code command-line process timed out after 1 minute."
    }
    $process.WaitForExit()
    return @{
      ExitCode = $process.ExitCode
      Output = @($standardOutput.Result -split "`r?`n" | Where-Object { $_ })
      Error = $standardError.Result
    }
  } finally {
    $process.Dispose()
  }
}

function Test-InstalledProfileVsix([string]$CodeCommand, [string]$Archive) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $portableRoot = if ($env:VSCODE_PORTABLE) { $env:VSCODE_PORTABLE } else { Join-Path (Split-Path -Parent $installation.Executable) 'data' }
  $isPortable = Test-Path -LiteralPath $portableRoot -PathType Container
  $userRoot = if ($isPortable) { Join-Path $portableRoot 'user-data\User' } else { Join-Path $env:APPDATA 'Code\User' }
  $extensionsRoot = if ($env:VSCODE_EXTENSIONS) { $env:VSCODE_EXTENSIONS } elseif ($isPortable) { Join-Path $portableRoot 'extensions' } else { Join-Path $env:USERPROFILE '.vscode\extensions' }
  $result = & $runtimePython (Join-Path $PSScriptRoot 'verify-installed-vsix.py') --vsix $Archive --user-root $userRoot --profile $editorLmProfile --extensions-root $extensionsRoot
  if ($LASTEXITCODE -notin @(0, 3)) { throw 'Could not verify the existing extension payload. See the installation log.' }
  return $LASTEXITCODE -eq 0
}

function Install-ProfileExtension([string]$CodeCommand, [string]$Extension, [string]$DisplayName, [switch]$Force, [switch]$ReuseExisting) {
  if ((Test-Path -LiteralPath $Extension -PathType Leaf) -and (Test-InstalledProfileVsix $CodeCommand $Extension)) {
    Publish-InstallerStatus -Message "Using the verified existing $DisplayName installation."
    return
  }
  $message = if ($ReuseExisting) { "Making the existing $DisplayName available in EditorLM" } else { "Installing VS Code extension: $DisplayName" }
  Publish-InstallerStatus -Message $message -InstallDirectory (Join-Path $env:USERPROFILE ".vscode\extensions")
  $installArguments = @(
    "--profile", $editorLmProfile,
    "--install-extension", $Extension,
    "--do-not-include-pack-dependencies"
  )
  if ($Force) {
    $installArguments += "--force"
  }
  $installProcess = Start-VsCodeCliProcess $CodeCommand $installArguments -RedirectOutput
  $standardOutput = $installProcess.StandardOutput.ReadToEndAsync()
  $standardError = $installProcess.StandardError.ReadToEndAsync()

  try {
    if (-not $installProcess.WaitForExit(180000)) {
      & taskkill.exe /PID $installProcess.Id /T /F *> $null
      throw "$DisplayName installation timed out after 3 minutes. Check the network connection and try again."
    }

    $installProcess.WaitForExit()
    $installExitCode = $installProcess.ExitCode
    # CLI children do not reliably inherit the supervisor's redirected streams.
    # Keep VS Code's real failure reason, including restart-required errors.
    if ($standardOutput.Result) { Write-Host $standardOutput.Result.TrimEnd() }
    if ($standardError.Result) { Write-Host $standardError.Result.TrimEnd() }
  } finally {
    $installProcess.Dispose()
  }
  if ($installExitCode -ne 0) {
    throw "$DisplayName installation ended with exit code $installExitCode."
  }
}

function Repair-ProfileAgentDependencies([string]$CodeCommand) {
  $listResult = Invoke-VsCodeCliCapture $CodeCommand @("--profile", $editorLmProfile, "--list-extensions")
  if ($listResult.ExitCode -ne 0) {
    throw "Could not inspect assistant extension dependencies in the EditorLM profile."
  }
  $installedExtensions = @($listResult.Output)
  foreach ($dependency in @(
    @{ Parent = "openai.chatgpt"; Id = "openai.codex-audio"; Name = "Codex Audio" }
  )) {
    if ($dependency.Parent -in $installedExtensions -and $dependency.Id -notin $installedExtensions) {
      Install-ProfileExtension $CodeCommand $dependency.Id $dependency.Name -Force
      $refreshed = Invoke-VsCodeCliCapture $CodeCommand @("--profile", $editorLmProfile, "--list-extensions")
      if ($refreshed.ExitCode -ne 0 -or $dependency.Id -notin $refreshed.Output) {
        throw "Required dependency '$($dependency.Id)' for '$($dependency.Parent)' was not installed in the EditorLM profile."
      }
      $installedExtensions = @($refreshed.Output)
    }
  }
}

function Assert-ProfileExtensionVersion([string]$CodeCommand, [string]$Extension, [string]$Version) {
  $result = Invoke-VsCodeCliCapture $CodeCommand @("--profile", $editorLmProfile, "--list-extensions", "--show-versions")
  if ($result.ExitCode -ne 0 -or "$Extension@$Version" -notin $result.Output) {
    throw "Required extension '$Extension' version '$Version' was not installed in the EditorLM profile. Run this installer again; updating only the EditorLM VSIX does not update its bundled viewers."
  }
}

function Install-PreparedProfilePrint([string]$CodeCommand, [string]$Archive, [string]$Version) {
  $inventory = Invoke-VsCodeCliCapture $CodeCommand @('--profile', $editorLmProfile, '--list-extensions', '--show-versions')
  if ($inventory.ExitCode -ne 0) { throw 'Could not inspect the installed Print version.' }
  if ("pdconsec.vscode-print@$Version" -in $inventory.Output) {
    # Reinstalling a loaded identical version can require a restart. Validate
    # and prepare the registered copy instead; never hide a failed validation.
    Prepare-ProfilePrint $CodeCommand
    Write-Host "Using the existing Print $Version installation."
    return
  }
  Install-ProfileExtension $CodeCommand $Archive 'Print' -Force
}

function Install-PreparedPrint([string]$CodeCommand) {
  if (Use-ExistingProfilePrint $CodeCommand) { return }
  # An open fresh profile immediately activates Marketplace installs. Prepare
  # Print in a CLI-only directory first so its first activation sees fixed code.
  $stage = Join-Path $env:TEMP ('EditorLM-print-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $stage | Out-Null
  try {
    $printSource = 'pdconsec.vscode-print'
    $bundledPrint = Join-Path $PSScriptRoot 'third-party\print-1.6.0.vsix'
    if (Test-Path -LiteralPath $bundledPrint -PathType Leaf) {
      if (-not (Test-EditorLmFileHash $bundledPrint '677E4AF6BC29F255E92169C28A7785D41B28C72D86C17320560FDABC24B6FE1F')) { throw 'The bundled Print archive failed its integrity check.' }
      $printSource = $bundledPrint
    }
    Publish-InstallerStatus -Message 'Preparing Print before activation'
    $process = Start-VsCodeCliProcess $CodeCommand @('--user-data-dir', (Join-Path $stage 'data'), '--extensions-dir', (Join-Path $stage 'extensions'), '--install-extension', $printSource, '--do-not-include-pack-dependencies')
    try {
      if (-not $process.WaitForExit(180000)) {
        & taskkill.exe /PID $process.Id /T /F *> $null
        throw 'Print download timed out after 3 minutes.'
      }
      $process.WaitForExit()
      if ($process.ExitCode -ne 0) { throw 'Print download failed.' }
    } finally { $process.Dispose() }
    $prepared = Join-Path $stage 'prepared-print.vsix'
    $prepareArguments = @('--stage', $stage, '--output', $prepared, '--node', (Join-Path $env:LOCALAPPDATA 'EditorLM\runtime\node\node.exe'))
    if ($printSource -eq $bundledPrint) { $prepareArguments += @('--source', $bundledPrint) }
    $preparedResult = & $runtimePython (Join-Path $PSScriptRoot 'prepare-print-vsix.py') @prepareArguments
    if ($LASTEXITCODE -ne 0) { throw 'Print archive preparation failed. See the installation log.' }
    Write-Host ($preparedResult -join [Environment]::NewLine)
    $preparedVersion = ($preparedResult | ConvertFrom-Json).version
    Install-PreparedProfilePrint $CodeCommand $prepared $preparedVersion
  } finally {
    if (Test-Path -LiteralPath $stage) {
      $resolved = (Resolve-Path -LiteralPath $stage).Path
      if ((Split-Path -Parent $resolved) -ne (Resolve-Path -LiteralPath $env:TEMP).Path -or (Split-Path -Leaf $resolved) -notmatch '^EditorLM-print-[a-f0-9]{32}$') { throw 'Unexpected Print staging directory.' }
      Remove-Item -LiteralPath $resolved -Recurse -Force
    }
  }
}

function Use-ExistingProfilePrint([string]$CodeCommand) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $portableRoot = if ($env:VSCODE_PORTABLE) { $env:VSCODE_PORTABLE } else { Join-Path (Split-Path -Parent $installation.Executable) 'data' }
  $isPortable = Test-Path -LiteralPath $portableRoot -PathType Container
  $userRoot = if ($isPortable) { Join-Path $portableRoot 'user-data\User' } else { Join-Path $env:APPDATA 'Code\User' }
  $extensionsRoot = if ($env:VSCODE_EXTENSIONS) { $env:VSCODE_EXTENSIONS } elseif ($isPortable) { Join-Path $portableRoot 'extensions' } else { Join-Path $env:USERPROFILE '.vscode\extensions' }
  Publish-InstallerStatus -Message 'Checking the existing Print installation'
  $result = & (Join-Path $env:LOCALAPPDATA 'EditorLM\runtime\node\node.exe') (Join-Path $PSScriptRoot 'prepare-print.cjs') --reuse-profile $userRoot $editorLmProfile $extensionsRoot
  if ($LASTEXITCODE -eq 3) { return $false }
  if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the existing Print installation. See the installation log.' }
  $existing = $result | ConvertFrom-Json
  if (-not $existing.registered) {
    # The gallery route reuses shared installed files; a same-version VSIX
    # replaces them and fails when another VS Code profile has loaded Print.
    Install-ProfileExtension $CodeCommand "pdconsec.vscode-print@$($existing.version)" 'Print' -ReuseExisting
  }
  Assert-ProfileExtensionVersion $CodeCommand 'pdconsec.vscode-print' $existing.version
  Prepare-ProfilePrint $CodeCommand | Out-Host
  Publish-InstallerStatus -Message "Using the existing Print $($existing.version) installation."
  return $true
}

function Prepare-ProfilePrint([string]$CodeCommand) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $portableRoot = if ($env:VSCODE_PORTABLE) { $env:VSCODE_PORTABLE } else { Join-Path (Split-Path -Parent $installation.Executable) 'data' }
  $isPortable = Test-Path -LiteralPath $portableRoot -PathType Container
  $userRoot = if ($isPortable) { Join-Path $portableRoot 'user-data\User' } else { Join-Path $env:APPDATA 'Code\User' }
  $extensionsRoot = if ($env:VSCODE_EXTENSIONS) { $env:VSCODE_EXTENSIONS } elseif ($isPortable) { Join-Path $portableRoot 'extensions' } else { Join-Path $env:USERPROFILE '.vscode\extensions' }
  # --locate-extension ignores --profile in VS Code. Resolve the actual profile
  # registration so a clean installation does not depend on the default profile.
  & (Join-Path $env:LOCALAPPDATA 'EditorLM\runtime\node\node.exe') (Join-Path $PSScriptRoot 'prepare-print.cjs') --profile $userRoot $editorLmProfile $extensionsRoot
  if ($LASTEXITCODE -ne 0) { throw 'Print startup preparation failed. See the profile registration error in the installation log.' }
}

function Get-EditorLmProfileStoragePath([string]$CodeCommand) {
  $installation = Resolve-VsCodeInstallation $CodeCommand
  $portableRoot = Join-Path (Split-Path -Parent $installation.Executable) 'data'
  $userRoot = if (Test-Path -LiteralPath $portableRoot) { Join-Path $portableRoot 'user-data\User' } else { Join-Path $env:APPDATA 'Code\User' }
  $registry = Get-Content -Raw -LiteralPath (Join-Path $userRoot 'globalStorage\storage.json') | ConvertFrom-Json
  $profiles = @($registry.userDataProfiles | Where-Object { $_.name -eq $editorLmProfile })
  if ($profiles.Count -ne 1 -or $profiles[0].location -notmatch '^[a-zA-Z0-9_-]+$') {
    throw 'Could not identify the EditorLM profile for activation. Reopen VS Code and retry.'
  }
  # VS Code shares extension file storage across profiles; profile identity is
  # the independent profile's installationProfileId, checked by the extension.
  $script:activationProfileId = $profiles[0].location
  return Join-Path $userRoot 'globalStorage\editorlm.editorlm'
}

function Initialize-EditorLmActivationRequest {
  $script:activationNonce = [Guid]::NewGuid().ToString()
  $script:activationReceiptPath = Join-Path $env:TEMP "EditorLM-extension-activation-$activationNonce.json"
  $script:activationStatePath = Join-Path $env:TEMP "EditorLM-extension-activation-$activationNonce.state.json"
  $script:activationVersion = $vsixFiles[0].BaseName -replace '^editorlm-', ''
  $script:activationProfileStoragePath = Get-EditorLmProfileStoragePath $codeCommand
  Remove-Item -LiteralPath $activationRequestPath -Force -ErrorAction SilentlyContinue
  $request = @{
    schemaVersion = 2
    nonce = $activationNonce
    createdAt = [DateTime]::UtcNow.ToString("o")
    expectedVersion = $activationVersion
    profileStoragePath = $activationProfileStoragePath
    profileId = $activationProfileId
  } | ConvertTo-Json
  $encoding = New-Object System.Text.UTF8Encoding($false)
  $stream = New-Object System.IO.FileStream($activationRequestPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  $writer = $null
  try {
    $writer = New-Object System.IO.StreamWriter($stream, $encoding)
    $writer.WriteLine($request)
    $writer.Flush()
  } finally {
    if ($writer) { $writer.Dispose() } else { $stream.Dispose() }
  }
}

function Clear-EditorLmActivationRequest {
  Remove-Item -LiteralPath $activationRequestPath -Force -ErrorAction SilentlyContinue
  if ($activationReceiptPath) { Remove-Item -LiteralPath $activationReceiptPath -Force -ErrorAction SilentlyContinue }
  if ($activationStatePath) { Remove-Item -LiteralPath $activationStatePath -Force -ErrorAction SilentlyContinue }
}

function Test-EditorLmActivationTarget($Value) {
  return $Value.schemaVersion -eq 2 -and $Value.nonce -eq $activationNonce -and
    $Value.version -eq $activationVersion -and $Value.profileStoragePath -eq $activationProfileStoragePath -and $Value.profileId -eq $activationProfileId
}

function Wait-EditorLmActivation {
  if (-not $activationNonce -or -not $activationReceiptPath) { throw 'The EditorLM activation request was not initialized.' }
  try {
    $lastState = ''
    Publish-InstallerStatus -Message 'Continue in the EditorLM setup window in VS Code. This installer waits up to 60 minutes for activation.' -WaitingReason 'setup'
    $activationDeadline = [DateTime]::UtcNow.AddMinutes(60)
    while ([DateTime]::UtcNow -lt $activationDeadline) {
      if (Test-Path -LiteralPath $activationReceiptPath -PathType Leaf) {
        try {
          $receipt = Get-Content -Raw -LiteralPath $activationReceiptPath | ConvertFrom-Json
          if ((Test-EditorLmActivationTarget $receipt) -and $receipt.activated -eq $true) {
            Publish-InstallerStatus -Message 'Finishing EditorLM installation'
            return
          }
        } catch { # Retry a partial receipt write.
        }
      }
      if (Test-Path -LiteralPath $activationStatePath -PathType Leaf) {
        try {
          $state = Get-Content -Raw -LiteralPath $activationStatePath | ConvertFrom-Json
          $updated = [DateTime]::Parse($state.updatedAt).ToUniversalTime()
          if ((Test-EditorLmActivationTarget $state) -and $updated -le [DateTime]::UtcNow.AddMinutes(1) -and
              $updated -ge [DateTime]::UtcNow.AddMinutes(-65) -and $state.state -ne $lastState) {
            if ($state.state -eq 'waiting_for_trust') {
              Publish-InstallerStatus -Message 'ACTION REQUIRED: Switch to the EditorLM setup window in VS Code. Open Restricted Mode, choose Trust, and confirm.' -WaitingReason 'trust'
            } elseif ($state.state -eq 'activating') {
              Publish-InstallerStatus -Message 'Continue in the EditorLM setup window in VS Code. Keep this installer open until activation finishes.' -WaitingReason 'setup'
            }
            $lastState = $state.state
          }
        } catch { # Retry a partial state write.
        }
      }
      # A title containing EditorLM also matches the development window. Without
      # a uniquely bound native handle, keep the wizard accessible for manual switching.
      Start-Sleep -Milliseconds 200
    }
    throw 'EditorLM was installed, but activation did not finish within 60 minutes. Switch to the EditorLM setup window in VS Code and check its instructions and the installation log.'
  } finally { Clear-EditorLmActivationRequest }
}

function Remove-LegacyProfileExtension([string]$CodeCommand, [string]$Extension) {
  $listResult = Invoke-VsCodeCliCapture $CodeCommand @("--profile", $editorLmProfile, "--list-extensions")
  if ($listResult.ExitCode -ne 0) {
    throw "Could not inspect the EditorLM profile before removing replaced extensions."
  }
  if ($Extension -notin $listResult.Output) {
    return
  }
  Write-Host "Removing replaced EditorLM profile extension $Extension..."
  $uninstallResult = Invoke-VsCodeCliCapture $CodeCommand @("--profile", $editorLmProfile, "--uninstall-extension", $Extension)
  if ($uninstallResult.ExitCode -ne 0) {
    throw "Could not remove replaced extension '$Extension' from the EditorLM profile."
  }
}

if ($RuntimeOnly) {
  # Runtime-only repair runs never touch a VS Code window or the welcome
  # file: nothing would ever display it, so writing it would just be stale
  # state left on disk.
  Set-InstallerStep 1 5 'Preparing PythonRuntime'
  Install-EditorLmPythonRuntime
  Set-InstallerStep 2 5 'Preparing NodeRuntime'
  Install-EditorLmNodeRuntime
  Set-InstallerStep 3 5 'Preparing OcrRuntime'
  Install-EditorLmOcrRuntime
  Set-InstallerStep 4 5 'Preparing PandocRuntime'
  Install-EditorLmPandocRuntime
  Set-InstallerStep 5 5 'Preparing PdfRenderer'
  Install-EditorLmOptionalPdfRenderer
  Write-Host "EditorLM private runtime installation completed."
  if ($LogPath) {
    Stop-Transcript | Out-Null
  }
  return
}

$vsixFiles = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter "editorlm-*.vsix" -File | Where-Object { $_.Name -match '^editorlm-\d+\.\d+\.\d+\.vsix$' })
if ($vsixFiles.Count -ne 1) {
  throw "The installer folder must contain exactly one editorlm-<version>.vsix file."
}

$rtfVsix = Join-Path $PSScriptRoot "editorlm-rtf-3.3.8.vsix"
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'editorlm-copilot-rtl-2.3.9.vsix') -PathType Leaf)) { throw "Bundled Copilot RTL extension is missing." }
if (-not (Test-Path -LiteralPath $rtfVsix -PathType Leaf)) { throw "Bundled RTF editor is missing." }
$officeVsix = Join-Path $PSScriptRoot "editorlm-office-0.86.5.vsix"
if (-not (Test-Path -LiteralPath $officeVsix -PathType Leaf)) { throw "Bundled Office viewer is missing." }
$emailVsix = Join-Path $PSScriptRoot "editorlm-email-0.2.7.vsix"
if (-not (Test-Path -LiteralPath $emailVsix -PathType Leaf)) { throw "Bundled email viewer is missing." }

$codeCommand = $null
$currentStepName = "Preparing your EditorLM workspace"
try {
  Set-InstallerStep 1 13 'Preparing VS Code'
  Publish-InstallerStatus -Message $currentStepName

  $codeCommand = Find-CodeCommand
  if (-not $codeCommand) {
    $setupPath = Join-Path $env:TEMP "EditorLM-VSCodeUserSetup.exe"

    Invoke-InstallerDownload -Uri $vsCodeUserInstallerUrl -OutFile $setupPath -Message 'Downloading VS Code'
    $signature = Get-AuthenticodeSignature -FilePath $setupPath
    if ($signature.Status -ne "Valid") {
      throw "The downloaded VS Code installer does not have a valid Windows signature."
    }

    Publish-InstallerStatus -Message 'Installing VS Code' -InstallDirectory (Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code")
    $setup = Start-Process -FilePath $setupPath -ArgumentList "/VERYSILENT", "/MERGETASKS=!runcode" -Wait -PassThru
    if ($setup.ExitCode -ne 0) {
      throw "VS Code setup ended with exit code $($setup.ExitCode)."
    }

    $codeCommand = Find-CodeCommand
    if (-not $codeCommand) {
      throw "VS Code was installed, but its command-line launcher was not found. Restart Windows and run this installer again."
    }
  }

  $currentStepName = "Preparing local processing tools (Python, OCR)"
  Publish-InstallerStatus -Message $currentStepName

  Set-InstallerStep 2 13 'Preparing Python and document libraries'
  Install-EditorLmPythonRuntime
  Set-InstallerStep 3 13 'Preparing OCR and languages'
  Install-EditorLmOcrRuntime
  Set-InstallerStep 4 13 'Preparing Node runtime'
  Install-EditorLmNodeRuntime
  Set-InstallerStep 5 13 'Preparing Pandoc'
  Install-EditorLmPandocRuntime
  Set-InstallerStep 6 13 'Preparing LibreOffice'
  Install-EditorLmOptionalPdfRenderer

  Prepare-CopilotRtl $codeCommand
  Set-InstallerStep 7 13 'Configuring VS Code profile'
  $profileExistedBeforeInstall = Test-EditorLmProfile $codeCommand
  if (-not $profileExistedBeforeInstall) {
    # Create the named profile only after runtime preparation has completed.
    Ensure-EditorLmProfile $codeCommand
    Set-NewEditorLmProfileDefaults $codeCommand
  }
  # Repair profile-scoped assistant dependencies before VS Code is opened. This
  # prevents an already-installed Codex extension from activating incompletely.
  Repair-ProfileAgentDependencies $codeCommand


  $currentStepName = "Installing supporting extensions"
  Publish-InstallerStatus -Message $currentStepName

  Set-InstallerStep 8 13 'Installing Print, chat RTL and email viewer'
  Install-PreparedPrint $codeCommand
  Install-ProfileExtension $codeCommand 'ms-vscode.live-server' 'Microsoft Live Preview'
  Install-ProfileExtension $codeCommand (Join-Path $PSScriptRoot 'editorlm-copilot-rtl-2.3.9.vsix') 'EditorLM Copilot RTL' -Force
  Prepare-ProfilePrint $codeCommand
  Assert-ProfileExtensionVersion $codeCommand 'editorlm.copilot-rtl' '2.3.9'
  # The exact existing RTL block is retained; upstream Disable would remove it.
  Remove-LegacyProfileExtension $codeCommand 'nabikaz.vscode-copilot-rtl'
  Install-ProfileExtension $codeCommand $emailVsix "EditorLM Email Reader" -Force
  Remove-LegacyProfileExtension $codeCommand "victorchen.email-reader"

  Set-InstallerStep 9 13 'Installing document editor'
  Install-ProfileExtension $codeCommand $rtfVsix "EditorLM RTF Markdown Editor" -Force
  Set-InstallerStep 10 13 'Installing Office viewer'
  Install-ProfileExtension $codeCommand $officeVsix "EditorLM Office Viewer" -Force
  Assert-ProfileExtensionVersion $codeCommand "editorlm.office-open-xml-viewer" "0.86.5"

  Remove-LegacyProfileExtension $codeCommand "imfing.office-viewer-vscode"

  $currentStepName = "Installing EditorLM extensions"
  Publish-InstallerStatus -Message $currentStepName

  Set-InstallerStep 11 13 'Installing EditorLM'
  Initialize-EditorLmActivationRequest
  Install-ProfileExtension $codeCommand $vsixFiles[0].FullName "EditorLM from $($vsixFiles[0].Name)" -Force
  Remove-LegacyProfileExtension $codeCommand "silurus.office-open-xml-viewer"

  Set-InstallerStep 12 13 'Verifying extensions'
  $currentStepName = "Verifying the installed extensions"
  Publish-InstallerStatus -Message $currentStepName
  $listResult = Invoke-VsCodeCliCapture $codeCommand @("--profile", $editorLmProfile, "--list-extensions")
  if ($listResult.ExitCode -ne 0) {
    throw "Could not verify the extensions installed in the EditorLM profile."
  }
  $installedExtensions = $listResult.Output
  # Agent extensions are chosen and verified later by capability setup.
  foreach ($requiredExtension in @("editorlm.office-open-xml-viewer", "pdconsec.vscode-print", "ms-vscode.live-server", "editorlm.copilot-rtl", "editorlm.email-reader", "editorlm.rtf-markdown-editor", "editorlm.editorlm")) {
    if ($requiredExtension -notin $installedExtensions) {
      throw "Required extension '$requiredExtension' was not verified in the EditorLM profile."
    }
  }

  Set-InstallerStep 13 13 'Activating EditorLM'
  $currentStepName = "Opening EditorLM"
  Publish-InstallerStatus -Message $currentStepName
  if (-not $editorLmWindowOpenedThisRun) {
    Write-Host "Opening the EditorLM window..."
    Start-EditorLmWindow $codeCommand
    $editorLmWindowOpenedThisRun = $true
  }
  Wait-EditorLmActivation

  Publish-InstallerStatus -Message "Installation complete. Switch to the EditorLM setup window in VS Code to continue."

  Write-Host "EditorLM is installed and active in the '$editorLmProfile' VS Code profile."
} catch {
  Clear-EditorLmActivationRequest
  Publish-InstallerStatus -Message "Setup stopped during ${currentStepName}: $($_.Exception.Message)"
  if (-not $editorLmWindowOpenedThisRun -and $codeCommand) {
    Start-EditorLmWindow $codeCommand
  }
  # Do not stop the transcript here: the top-level `trap` (see top of file)
  # already does that once, after this re-thrown error propagates. Stopping
  # it in both places would make the trap's own Stop-Transcript call fail.
  throw
}

if ($LogPath) {
  Stop-Transcript | Out-Null
}
