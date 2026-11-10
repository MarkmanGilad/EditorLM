# Private operator launcher. Preview by default. Never installs credentials/packages.
[CmdletBinding()]
param(
    [ValidateSet('markman.gilad@gmail.com','markman@mt-law.co.il','gilad.markman@weizmann.ac.il',
                 'gal@markman.co.il','mazor@mt-law.co.il','hadad@mt-law.co.il',
                 'morancohen1590@gmail.com','tomer1972@gmail.com','nivh@taniv.com',
                 'orly@markman.co.il')][string]$Email = 'markman.gilad@gmail.com',
    [switch]$Apply,
    [string]$AccountId,
    [string]$Review,
    [switch]$ConfirmDataDeletion,
    [switch]$ConfirmControllerMaintenance
)
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$azurePython = Join-Path $repoRoot '.test-runtime\azure-cli\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $azurePython)) { throw 'Existing private Azure CLI runtime is required. No installation performed.' }
$operatorArgs = @('--email',$Email)
if ($Apply) {
    if ($AccountId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or
        $Review -cnotmatch '^[a-f0-9]{64}$' -or -not $ConfirmDataDeletion -or -not $ConfirmControllerMaintenance) {
        throw 'Apply requires the reviewed account ID, SHA256, data-deletion and controller-maintenance confirmations.'
    }
    $operatorArgs += @('--apply','--account',$AccountId,'--review',$Review,'--confirm-email',$Email,
                       '--confirm-data-deletion','--confirm-controller-maintenance')
} elseif ($AccountId -or $Review -or $ConfirmDataDeletion -or $ConfirmControllerMaintenance) {
    throw 'Preview takes no apply arguments.'
}
Write-Host "Target: $Email. Operator credentials remain on this computer."
if ($Apply) { Write-Host 'Permanent full test-account deletion, including prior reviewed registrations and trial eligibility. Cloud entry pauses briefly; OCR configuration may reload.' }
else { Write-Host 'Preview only. No user, license or cloud disk will be deleted.' }
& $azurePython -B (Join-Path $PSScriptRoot 'reset-cloud-test-user-local.py') @operatorArgs
if ($LASTEXITCODE -ne 0) { throw 'Reset did not complete. Check the protected receipt before retrying.' }
