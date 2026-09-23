[CmdletBinding()]
param(
  [switch]$AddCurrentUserToHyperVAdministrators
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# One-time host preparation for the clean-install test VM. Run as administrator.
# Enables the Windows Hyper-V feature and, only when asked, adds the current user
# to the local Hyper-V Administrators group. Never restarts the computer itself.

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from PowerShell opened with "Run as administrator".'
}
$os = Get-CimInstance Win32_OperatingSystem
if ($os.Caption -match 'Home') { throw 'Windows Home does not include Hyper-V.' }

$feature = Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All
$restart = $false
if ($feature.State -eq 'Enabled') {
  Write-Host 'Hyper-V is already enabled.'
} else {
  Write-Host 'Enabling Hyper-V (this can take a few minutes)...'
  $result = Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -All -NoRestart
  $restart = [bool]$result.RestartNeeded
}

if ($AddCurrentUserToHyperVAdministrators) {
  # Well-known SID of the local Hyper-V Administrators group (name is localized).
  $group = Get-LocalGroup -SID 'S-1-5-32-578'
  $user = $identity.Name
  $member = @(Get-LocalGroupMember -Group $group -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $user })
  if ($member.Count) { Write-Host "$user is already in $($group.Name)." }
  else {
    Add-LocalGroupMember -Group $group -Member $user
    Write-Host "$user was added to $($group.Name). Sign out and in (or restart) for it to apply."
    $restart = $true
  }
}

if ($restart) { Write-Host 'RESTART REQUIRED: restart Windows yourself, then continue with New-Clean-Test-VM.ps1.' }
else { Write-Host 'No restart required.' }
