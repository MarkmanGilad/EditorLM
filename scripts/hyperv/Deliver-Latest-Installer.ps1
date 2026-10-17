[CmdletBinding()]
param(
  [string]$VMName = 'EditorLM-Clean',
  [string]$InstallerPath,
  [int]$ReadyTimeoutSeconds = 180
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Non-destructive: starts the test VM if it is off, copies the newest verified
# Windows installer into C:\EditorLM-Test-Input\ in the guest and opens the console.
# It never restores checkpoints, stops the VM, deletes guest files or touches other VMs.

$marker = 'EditorLM clean-install test VM'
$repositoryRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logRoot = Join-Path $env:LOCALAPPDATA 'EditorLM\HyperV'
New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
$log = Join-Path $logRoot 'hyperv-deliver.log'
function Write-Log([string]$Text) {
  $line = "$((Get-Date).ToString('s')) $Text"
  Write-Host $line
  # Logs live outside Dropbox; a locked log must never stop the run.
  for ($i = 0; $i -lt 3; $i++) {
    try { [IO.File]::AppendAllText($log, $line + [Environment]::NewLine); break } catch { Start-Sleep -Milliseconds 200 }
  }
}

try {
  Write-Log "---- deliver start (VM $VMName)"
  if (-not $InstallerPath) {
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
    if (-not $latest) { throw 'No versioned Windows installer found in release or release\candidates.' }
    $InstallerPath = $latest.Path
  }
  $InstallerPath = [IO.Path]::GetFullPath($InstallerPath)
  $name = [IO.Path]::GetFileName($InstallerPath)
  if ($name -notmatch '^EditorLM-Setup-(\d+\.\d+\.\d+)\.exe$') { throw "Not a versioned EditorLM installer: $name" }
  $version = $Matches[1]
  $hash = (Get-FileHash -LiteralPath $InstallerPath -Algorithm SHA256).Hash
  Write-Log "Installer: $InstallerPath"
  Write-Log "SHA256: $hash"
  $verified = Join-Path $repositoryRoot "release\verified-$version.json"
  if (Test-Path -LiteralPath $verified) {
    $record = Get-Content -LiteralPath $verified -Raw | ConvertFrom-Json
    $expected = @($record.artifacts | Where-Object { $_.name -eq $name })
    if (-not $expected.Count) { throw "$name is not listed in verified-$version.json." }
    if ($expected[0].sha256 -ne $hash.ToLowerInvariant()) { throw "SHA-256 differs from verified-$version.json; delivery cancelled." }
    Write-Log "Matches verified-$version.json"
  } else { Write-Log "No verified-$version.json; delivering an unverified candidate." }

  $vm = Get-VM -Name $VMName -ErrorAction Stop
  if ($vm.Notes -ne $marker) { throw "VM $VMName does not carry the EditorLM test marker; nothing was changed." }
  Write-Log "VM state before: $($vm.State)"
  if ($vm.State -eq 'Off') { Start-VM -VM $vm; Write-Log 'Started VM.' }
  elseif ($vm.State -ne 'Running') { throw "VM is $($vm.State); start or resume it in Hyper-V Manager first." }

  $deadline = (Get-Date).AddSeconds($ReadyTimeoutSeconds)
  do {
    Start-Sleep -Seconds 5
    $vm = Get-VM -Name $VMName
    $ready = "$($vm.Heartbeat)" -like 'Ok*'
  } until ($ready -or (Get-Date) -gt $deadline)
  if (-not $ready) { throw "Guest did not report a healthy heartbeat within $ReadyTimeoutSeconds s (heartbeat: $($vm.Heartbeat))." }
  Write-Log "Heartbeat: $($vm.Heartbeat)"

  $destination = "C:\EditorLM-Test-Input\$name"
  $copied = $false
  for ($attempt = 1; $attempt -le 6 -and -not $copied; $attempt++) {
    try {
      Copy-VMFile -VM $vm -SourcePath $InstallerPath -DestinationPath $destination -FileSource Host -CreateFullPath -Force
      $copied = $true
    } catch {
      Write-Log "Copy attempt $attempt failed: $($_.Exception.Message)"
      Start-Sleep -Seconds 10
    }
  }
  if (-not $copied) { throw 'Copy-VMFile did not succeed; the guest may still be starting. Run this again in a minute.' }
  Write-Log "Delivered to guest: $destination"
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\vmconnect.exe') -ArgumentList @('localhost', $VMName)
  Write-Log 'RESULT: OK'
} catch {
  Write-Log "RESULT: FAILED - $($_.Exception.Message)"
  exit 1
}
