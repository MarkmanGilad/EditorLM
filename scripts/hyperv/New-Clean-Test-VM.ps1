[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$IsoPath,
  [string]$Name = 'EditorLM-Clean',
  [string]$Root = 'C:\HyperV\EditorLM-Clean',
  [ValidateRange(4, 64)][int]$MemoryGB = 8,
  [ValidateRange(2, 16)][int]$ProcessorCount = 4,
  [ValidateRange(64, 512)][int]$DiskGB = 80,
  [string]$SwitchName = 'Default Switch',
  [switch]$Start
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Creates the dedicated EditorLM clean-install test VM once. It refuses to touch an
# existing VM, an existing non-empty folder or a synced folder, and never changes
# host networking, host session settings or other VMs.

$marker = 'EditorLM clean-install test VM'
# Guest Service Interface, identified by its fixed id (display names are localized).
$guestServiceId = '6C09BB55-D683-4DA0-8931-C9BF705F6480'

if (-not (Get-Command New-VM -ErrorAction SilentlyContinue)) {
  throw 'Hyper-V PowerShell is not available. Run Enable-HyperV.ps1 as administrator and restart first.'
}
$IsoPath = [IO.Path]::GetFullPath($IsoPath)
$Root = [IO.Path]::GetFullPath($Root)
if (-not (Test-Path -LiteralPath $IsoPath -PathType Leaf) -or $IsoPath -notmatch '(?i)\.iso$') { throw "Windows ISO not found: $IsoPath" }
if ($Root -match '(?i)dropbox|onedrive|google drive') { throw "Choose a local VM folder outside synced folders: $Root" }
if (Get-VM -Name $Name -ErrorAction SilentlyContinue) { throw "A VM named $Name already exists; nothing was changed." }
if ((Test-Path -LiteralPath $Root) -and @(Get-ChildItem -LiteralPath $Root -Force).Count -gt 0) {
  throw "Folder $Root already exists and is not empty; nothing was changed."
}
if (-not (Get-VMSwitch -Name $SwitchName -ErrorAction SilentlyContinue)) {
  throw "Virtual switch '$SwitchName' was not found. Pass -SwitchName with an existing switch; host networking is not changed."
}
$drive = Get-PSDrive -Name ([IO.Path]::GetPathRoot($Root).TrimEnd('\').TrimEnd(':')) -PSProvider FileSystem
if ($drive.Free -lt 50GB) { throw "At least 50 GB free is required on $($drive.Name):." }

Write-Host 'Computing ISO SHA-256 (record only)...'
$isoHash = (Get-FileHash -LiteralPath $IsoPath -Algorithm SHA256).Hash

New-Item -ItemType Directory -Path $Root -Force | Out-Null
$vhd = Join-Path $Root "$Name.vhdx"
$vm = New-VM -Name $Name -Generation 2 -MemoryStartupBytes ([int64]$MemoryGB * 1GB) -Path $Root `
  -NewVHDPath $vhd -NewVHDSizeBytes ([int64]$DiskGB * 1GB) -SwitchName $SwitchName
try {
  Set-VMMemory -VM $vm -DynamicMemoryEnabled $false
  Set-VMProcessor -VM $vm -Count $ProcessorCount
  Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate 'MicrosoftWindows'
  Set-VMKeyProtector -VM $vm -NewLocalKeyProtector
  Enable-VMTPM -VM $vm
  $dvd = Add-VMDvdDrive -VM $vm -Path $IsoPath -Passthru
  Set-VMFirmware -VM $vm -FirstBootDevice $dvd
  $guestService = Get-VMIntegrationService -VM $vm | Where-Object { $_.Id -like "*$guestServiceId" }
  if (-not $guestService) { throw 'Guest Service Interface was not found for the new VM.' }
  Enable-VMIntegrationService -VMIntegrationService $guestService
  Set-VM -VM $vm -CheckpointType Standard -AutomaticCheckpointsEnabled $false -AutomaticStopAction ShutDown -Notes $marker
} catch {
  Write-Warning "VM configuration failed after creation. The VM '$Name' and folder '$Root' were left for inspection; remove them in Hyper-V Manager before retrying."
  throw
}

$record = [ordered]@{
  schema = 1
  created = (Get-Date).ToString('o')
  vmName = $Name
  vmId = $vm.Id.Guid
  root = $Root
  vhd = $vhd
  iso = [ordered]@{ path = $IsoPath; sha256 = $isoHash }
  memoryGB = $MemoryGB
  processors = $ProcessorCount
  diskGB = $DiskGB
  switch = $SwitchName
  checkpointType = 'Standard'
  notes = $marker
}
$recordPath = Join-Path $Root 'editorlm-vm-record.json'
$record | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $recordPath -Encoding UTF8
Write-Host "Created VM $Name ($($vm.Id)). Record: $recordPath"
Write-Host 'In the VM console choose the basic session (no clipboard/drive sharing) if asked.'

if ($Start) {
  Start-VM -VM $vm
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\vmconnect.exe') -ArgumentList @('localhost', $Name)
  Write-Host 'VM started. Press a key in the console when it asks to boot from the DVD.'
}
