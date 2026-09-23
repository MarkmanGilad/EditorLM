[CmdletBinding()]
param(
  [string]$VmRoot = 'C:\HyperV\EditorLM-Clean',
  [int]$MemoryGB = 8,
  [int]$DiskGB = 80
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Read-only host inventory for the Hyper-V clean-install test VM.
# Changes nothing: no feature enabling, no group membership, no VM operations.

$lines = New-Object 'System.Collections.Generic.List[string]'
$blocking = New-Object 'System.Collections.Generic.List[string]'
$warnings = New-Object 'System.Collections.Generic.List[string]'
function Add-Line([string]$Text) { $script:lines.Add($Text); Write-Host $Text }

$os = Get-CimInstance Win32_OperatingSystem
$computer = Get-CimInstance Win32_ComputerSystem
$processors = @(Get-CimInstance Win32_Processor)
$totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
$freeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
$logical = ($processors | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum

Add-Line "Time: $((Get-Date).ToString('s'))"
Add-Line "Windows: $($os.Caption) build $($os.BuildNumber)"
Add-Line "Memory: total $totalGB GB, free now $freeGB GB (VM needs $MemoryGB GB while running)"
Add-Line "Logical processors: $logical"
Add-Line "Hypervisor running: $($computer.HypervisorPresent)"

if ($os.Caption -match 'Home') { $blocking.Add('Windows Home does not include Hyper-V.') }
if ($totalGB -lt ($MemoryGB + 6)) { $blocking.Add("Total memory $totalGB GB is too small for a $MemoryGB GB VM plus the host.") }
elseif ($freeGB -lt ($MemoryGB + 2)) { $warnings.Add("Only $freeGB GB free now; close applications before starting the VM.") }
if ($logical -lt 4) { $warnings.Add('Fewer than 4 logical processors; use -ProcessorCount 2 when creating the VM.') }
if (-not $computer.HypervisorPresent) {
  $virtualization = @($processors | Where-Object { $_.VirtualizationFirmwareEnabled }).Count -gt 0
  Add-Line "Firmware virtualization enabled: $virtualization"
  if (-not $virtualization) { $blocking.Add('Virtualization is disabled in firmware (BIOS/UEFI).') }
}

$service = Get-Service -Name vmms -ErrorAction SilentlyContinue
$hyperVInstalled = [bool]$service
Add-Line "Hyper-V management service: $(if ($service) { $service.Status } else { 'not installed' })"
if (-not $hyperVInstalled) { $warnings.Add('Hyper-V is not enabled yet: run scripts\hyperv\Enable-HyperV.ps1 (administrator, then restart).') }

$groups = (whoami /groups) -join "`n"
$inHyperVAdmins = $groups -match 'S-1-5-32-578'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Add-Line "Current user in Hyper-V Administrators: $inHyperVAdmins; elevated now: $isAdmin"

$fullRoot = [IO.Path]::GetFullPath($VmRoot)
if ($fullRoot -match '(?i)dropbox|onedrive|google drive') { $blocking.Add("VM root $fullRoot is inside a synced folder; choose a local path.") }
$drive = [IO.Path]::GetPathRoot($fullRoot).TrimEnd('\').TrimEnd(':')
$psDrive = Get-PSDrive -Name $drive -PSProvider FileSystem -ErrorAction SilentlyContinue
if ($psDrive) {
  $diskFreeGB = [math]::Round($psDrive.Free / 1GB, 1)
  Add-Line "Free space on ${drive}: $diskFreeGB GB (VM root $fullRoot; ISO ~7 GB; VM grows to about 25-35 GB, max $DiskGB GB plus checkpoints)"
  if ($diskFreeGB -lt 50) { $blocking.Add("Only $diskFreeGB GB free on ${drive}:; at least 50 GB is needed.") }
  elseif ($diskFreeGB -lt ($DiskGB + 20)) { $warnings.Add("$diskFreeGB GB free on ${drive}: is enough to start; the disk can grow to $DiskGB GB plus checkpoints.") }
} else { $blocking.Add("Drive ${drive}: was not found.") }
if (Test-Path -LiteralPath $fullRoot) {
  if (@(Get-ChildItem -LiteralPath $fullRoot -Force).Count -gt 0) { $blocking.Add("VM root $fullRoot already exists and is not empty.") }
}

if ($hyperVInstalled -and (Get-Command Get-VMSwitch -ErrorAction SilentlyContinue)) {
  try {
    $switches = @(Get-VMSwitch -ErrorAction Stop | ForEach-Object { "$($_.Name) [$($_.SwitchType)]" })
    Add-Line "Virtual switches: $(if ($switches.Count) { $switches -join ', ' } else { 'none' })"
    try {
      $existing = Get-VM -Name 'EditorLM-Clean' -ErrorAction SilentlyContinue
      if ($existing) { $warnings.Add('A VM named EditorLM-Clean already exists; creation will refuse to overwrite it.') }
    } catch { }
  } catch { Add-Line 'Virtual switches: not readable without Hyper-V management rights.' }
}

Add-Line ''
if ($blocking.Count) { Add-Line 'RESULT: BLOCKED'; $blocking | ForEach-Object { Add-Line "  - $_" } }
else { Add-Line 'RESULT: READY FOR THE NEXT STEP' }
if ($warnings.Count) { Add-Line 'Notes:'; $warnings | ForEach-Object { Add-Line "  - $_" } }

$recordRoot = Join-Path $env:LOCALAPPDATA 'EditorLM\HyperV'
New-Item -ItemType Directory -Path $recordRoot -Force | Out-Null
$record = Join-Path $recordRoot ('host-inventory-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '.txt')
$lines | Set-Content -LiteralPath $record -Encoding UTF8
Write-Host "Saved: $record"
if ($blocking.Count) { exit 2 }
