[CmdletBinding()]
param(
  [string]$InstallerPath,
  [string]$OutputRoot,
  [switch]$PrepareOnly,
  [ValidateSet("Disable", "Enable")]
  [string]$VGpu = "Disable"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-SnapshotHash([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '') }
  finally { $algorithm.Dispose(); $stream.Dispose() }
}

# No host installation, account reset, cleanup, feature enabling or process killing.
# A new immutable input snapshot is made for each launch. Only that snapshot is
# mapped into the guest, read-only. Closing the guest is the reset operation.
function Assert-NoReparsePath([string]$Path) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      $item = Get-Item -LiteralPath $cursor -Force
      # Dropbox/OneDrive placeholders also carry ReparsePoint, but are not path
      # redirections. Reject actual links/junctions; allow cloud-backed files to
      # be read normally and verify the resulting local snapshot by checksum.
      if ($item.LinkType -or $item.Target) {
        throw "Linked/junction paths are not allowed for test inputs: $cursor"
      }
    }
    $cursor = Split-Path -Parent $cursor
  }
}

try {
  $repositoryRoot = Split-Path -Parent $PSScriptRoot
  if (-not $InstallerPath) {
    # Select at launch time, by numeric version (not file date or package.json).
    # Include local test candidates; prefer the published copy on an equal version.
    $installers = @(foreach ($folder in @('release', 'release\candidates')) {
      $directory = Join-Path $repositoryRoot $folder
      if (Test-Path -LiteralPath $directory -PathType Container) {
        Get-ChildItem -LiteralPath $directory -File | ForEach-Object {
          if ($_.Name -match '^EditorLM-Setup-(\d+\.\d+\.\d+)\.exe$') {
            [pscustomobject]@{ Path = $_.FullName; Version = [version]$Matches[1]; Published = ($folder -eq 'release') }
          }
        }
      }
    })
    $latest = $installers | Sort-Object -Property Version, Published -Descending | Select-Object -First 1
    if (-not $latest) { throw 'No versioned Windows installer was found in release or release\candidates.' }
    $InstallerPath = $latest.Path
  }
  $InstallerPath = [IO.Path]::GetFullPath($InstallerPath)
  Assert-NoReparsePath $InstallerPath
  if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) { throw "Installer not found: $InstallerPath" }
  $installerName = [IO.Path]::GetFileName($InstallerPath)
  if ($installerName -notmatch '^EditorLM-Setup-\d+\.\d+\.\d+\.exe$') { throw 'Select a versioned EditorLM Windows installer EXE.' }

  $sandboxExecutable = Join-Path $env:WINDIR 'System32\WindowsSandbox.exe'
  if (-not $PrepareOnly -and -not (Test-Path -LiteralPath $sandboxExecutable -PathType Leaf)) {
    throw 'Windows Sandbox is not enabled. Enable Windows Sandbox in Windows Features as administrator, restart if requested, then run this launcher again. No host installation was changed.'
  }
  # Keep VM configuration and mapped inputs off cloud-backed repository paths.
  if (-not $OutputRoot) { $OutputRoot = Join-Path $env:LOCALAPPDATA 'EditorLM\SandboxRuns' }
  $OutputRoot = [IO.Path]::GetFullPath($OutputRoot)
  Assert-NoReparsePath $OutputRoot
  $runRoot = Join-Path $OutputRoot ([Guid]::NewGuid().ToString('N'))
  $inputRoot = Join-Path $runRoot 'input'
  New-Item -ItemType Directory -Path $inputRoot | Out-Null
  Assert-NoReparsePath $inputRoot
  $copiedInstaller = Join-Path $inputRoot $installerName
  Copy-Item -LiteralPath $InstallerPath -Destination $copiedInstaller
  $sourceHash = Get-SnapshotHash $InstallerPath
  if ((Get-SnapshotHash $copiedInstaller) -ne $sourceHash) { throw 'Installer changed during snapshot; launch cancelled.' }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'sandbox\Start-Guest-Test.ps1') -Destination (Join-Path $inputRoot 'Start-Guest-Test.ps1')
  @{ installer = $installerName; sha256 = $sourceHash } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $inputRoot 'installer.json') -Encoding UTF8

  $escapedInput = [Security.SecurityElement]::Escape($inputRoot)
  $configuration = @"
<Configuration>
  <VGpu>$VGpu</VGpu>
  <Networking>Enable</Networking>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <PrinterRedirection>Disable</PrinterRedirection>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <MemoryInMB>8192</MemoryInMB>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>$escapedInput</HostFolder>
      <SandboxFolder>C:\EditorLM-Test-Input</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\EditorLM-Test-Input\Start-Guest-Test.ps1</Command>
  </LogonCommand>
</Configuration>
"@
  $configurationPath = Join-Path $runRoot 'EditorLM-Clean-Test.wsb'
  $configuration | Set-Content -LiteralPath $configurationPath -Encoding UTF8
  Write-Host "Installer: $installerName"
  Write-Host "Virtual GPU: $VGpu (software rendering when disabled)"
  Write-Host "SHA256: $sourceHash"
  Write-Host "Configuration: $configurationPath"
  Write-Host 'Only the input snapshot is shared (read-only). Networking is enabled; clipboard sharing is disabled.'
  Write-Host 'Reset: close Windows Sandbox and confirm discarding its contents, then run this launcher again.'
  Write-Host 'Save test observations/screenshots before closing. Guest files are not backed up or exported automatically.'
  Write-Host 'Cloud accounts, balances and server data are NOT reset. Do not enable VS Code or browser account sync.'
  if (-not $PrepareOnly) {
    # This is the user-requested interactive test window, not a background helper.
    Start-Process -FilePath $sandboxExecutable -ArgumentList ('"' + $configurationPath + '"')
  }
} catch {
  Write-Error $_
  exit 1
}
