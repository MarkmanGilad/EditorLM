[CmdletBinding()]
param(
  [string]$VMName = 'EditorLM-Clean'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Non-destructive: opens the test VM exactly as it is. Starts or resumes it when
# needed and opens its console. Never restores checkpoints, copies installers,
# deletes guest files, touches the server test account or other VMs.

$marker = 'EditorLM clean-install test VM'
try {
  $vm = Get-VM -Name $VMName -ErrorAction Stop
  if ($vm.Notes -ne $marker) { throw "VM $VMName does not carry the EditorLM test marker; nothing was changed." }
  Write-Host "VM state: $($vm.State)"
  switch ("$($vm.State)") {
    'Running' { }
    'Off'     { Start-VM -VM $vm; Write-Host 'VM started.' }
    'Saved'   { Start-VM -VM $vm; Write-Host 'VM resumed from saved state.' }
    'Paused'  { Resume-VM -VM $vm; Write-Host 'VM resumed.' }
    default   { throw "VM is $($vm.State); wait a moment and run this again, or use Hyper-V Manager." }
  }
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\vmconnect.exe') -ArgumentList @('localhost', $VMName)
  Write-Host 'Console opened. Nothing in the VM was reset.'
} catch {
  Write-Host "FAILED: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
