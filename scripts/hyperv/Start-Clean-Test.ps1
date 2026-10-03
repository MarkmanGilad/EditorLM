[CmdletBinding()]
param(
  [string]$VMName = 'EditorLM-Clean',
  [string]$Checkpoint = 'Pre-EditorLM',
  # VM reset + newest installer only; the server test account is not looked up or changed.
  [switch]$SkipAccountReset
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# One-step clean test run (with -SkipAccountReset, steps 1-2 skip the account):
#   1. finds the owner test account on the server (read-only preview);
#   2. after ONE typed confirmation: deletes that test account (existing guarded
#      reset tool), restores the VM to the clean checkpoint (discarding VM state);
#   3. starts the VM, delivers the newest verified installer and opens the console.

$marker = 'EditorLM clean-install test VM'
$email = 'markman.gilad@gmail.com'
$scripts = Split-Path -Parent $PSScriptRoot
$repositoryRoot = Split-Path -Parent $scripts
$tool = Join-Path $scripts 'reset-owner-test-account.cjs'
$logRoot = Join-Path $env:LOCALAPPDATA 'EditorLM\HyperV'
New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
$log = Join-Path $logRoot 'hyperv-start-clean.log'
function Write-Log([string]$Text) {
  $line = "$((Get-Date).ToString('s')) $Text"
  Write-Host $line
  # Logs live outside Dropbox; a locked log must never stop the run.
  for ($i = 0; $i -lt 3; $i++) {
    try { [IO.File]::AppendAllText($log, $line + [Environment]::NewLine); break } catch { Start-Sleep -Milliseconds 200 }
  }
}

try {
  Write-Log "==== clean test start (VM $VMName, checkpoint $Checkpoint)"

  # VM checks first: nothing is changed if the VM or checkpoint is wrong.
  $vm = Get-VM -Name $VMName -ErrorAction Stop
  if ($vm.Notes -ne $marker) { throw "VM $VMName does not carry the EditorLM test marker. Nothing was changed." }
  $snapshot = @(Get-VMSnapshot -VM $vm | Where-Object { $_.Name -eq $Checkpoint })
  if ($snapshot.Count -ne 1) { throw "Expected exactly one checkpoint named '$Checkpoint'; found $($snapshot.Count). Nothing was changed." }
  Write-Log "VM state: $($vm.State); checkpoint created $($snapshot[0].CreationTime)"

  $accountId = $null
  if (-not $SkipAccountReset) {
  # Server account preview (read-only).
  Push-Location -LiteralPath $scripts
  try { $raw = & node $tool --preview } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw 'Test-account lookup failed. Nothing was changed.' }
  # The lookup prints one JSON value: {"rows":[...]}, {"rows":null} or a bare array ([] when absent).
  $json = ([string]::Join("`n", @($raw))).Trim()
  if ($json -match '^\[\s*\]$') { $rows = @() }
  else {
    $result = ConvertFrom-Json -InputObject $json
    if ($null -eq $result) { throw 'Empty account lookup response. Nothing was changed.' }
    if ($json.StartsWith('[')) { $rows = @($result | Where-Object { $null -ne $_ }) }
    elseif ($null -ne $result.PSObject.Properties['rows']) { $rows = @($result.rows | Where-Object { $null -ne $_ }) }
    else { throw "Unexpected account lookup response (fields: $(@($result.PSObject.Properties.Name) -join ', ')). Nothing was changed." }
  }
  if ($rows.Count -gt 1) { throw 'More than one matching test account. Nothing was changed.' }
  if ($rows.Count -eq 1) {
    $accountId = [string]$rows[0].account_id
    if ($accountId -notmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$') { throw 'Invalid account identity. Nothing was changed.' }
    Write-Log "Test account $email exists: $accountId"
  } else { Write-Log "Test account ${email}: not found (already deleted)." }
  } else { Write-Log 'Account reset skipped (VM reset only).' }

  Write-Host ''
  Write-Host 'This will:' -ForegroundColor Cyan
  if ($accountId) { Write-Host "  - DELETE the server test account $email (login and unused credits)" }
  Write-Host "  - RESTORE VM $VMName to checkpoint '$Checkpoint' (everything done in the VM since then is discarded)"
  Write-Host '  - start the VM, copy the newest verified installer into it and open its window'
  if ((Read-Host 'Type START to continue') -cne 'START') { Write-Log 'Cancelled by user. Nothing was changed.'; return }

  if ($accountId) {
    Push-Location -LiteralPath $scripts
    try {
      & node $tool --rehearse --account $accountId --confirm-email $email
      if ($LASTEXITCODE -ne 0) { throw 'Account safety checks failed. Account and VM were not changed.' }
      & node $tool --apply --account $accountId --confirm-email $email
      if ($LASTEXITCODE -ne 0) { throw 'Account reset did not finish. VM was not changed; check the account before retrying.' }
    } finally { Pop-Location }
    Write-Log 'Test account deleted.'
  }

  $vm = Get-VM -Name $VMName
  $stateBefore = "$($vm.State)"
  if ($stateBefore -ne 'Off') {
    Stop-VM -VM $vm -TurnOff -Force
    Write-Log "VM turned off (was $stateBefore); its state is being discarded by the restore."
  }
  Restore-VMSnapshot -VMSnapshot $snapshot[0] -Confirm:$false
  Write-Log "VM restored to '$Checkpoint'."

  # Deliver exits 1 only on failure; without the account step nothing set this yet (StrictMode).
  $global:LASTEXITCODE = 0
  & (Join-Path $PSScriptRoot 'Deliver-Latest-Installer.ps1') -VMName $VMName
  if ($LASTEXITCODE -ne 0) { throw 'Installer delivery failed; see %LOCALAPPDATA%\EditorLM\HyperV\hyperv-deliver.log.' }
  Write-Log 'RESULT: READY - install from C:\EditorLM-Test-Input in the VM.'
} catch {
  Write-Log "RESULT: FAILED - $($_.Exception.Message)"
}
