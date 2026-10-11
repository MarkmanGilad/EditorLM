# Interactive desktop launcher for the reviewed cloud test-user reset.
# Only the fresh-signup test account (markman.gilad@gmail.com) can be deleted here.
# The persistent office environment (markman@mt-law.co.il) is never offered.
# Step 1 runs the read-only preview; step 2 applies only after the operator
# retypes the email and a deletion keyword in this console. Credentials stay local.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$Email = 'markman.gilad@gmail.com'
$tool = Join-Path $PSScriptRoot 'Reset-Cloud-Test-User.ps1'
if (-not (Test-Path -LiteralPath $tool)) { throw 'Reset-Cloud-Test-User.ps1 is missing next to this launcher.' }

function Pause-Exit([int]$code) {
    Write-Host ''
    Write-Host 'Press Enter to close this window.'
    [void](Read-Host)
    exit $code
}

Write-Host '=== EditorLM cloud test-user reset ===' -ForegroundColor Cyan
Write-Host "Account: $Email (fresh-signup test account; deleted and re-registered each cycle)"
Write-Host 'The persistent office environment is not handled by this launcher.'
Write-Host 'Step 1: read-only preview (nothing is deleted).'
Write-Host ''

$previewText = $null
try {
    $previewText = & $tool -Email $Email | Out-String
} catch {
    Write-Host ''
    Write-Host 'Preview did not complete. Common causes:' -ForegroundColor Yellow
    Write-Host ' - The account is not registered right now (nothing to delete; sign up again first).'
    Write-Host ' - The environment is starting or stopping; wait and retry.'
    Write-Host ' - A previous reset left a receipt that needs operator review.'
    Write-Host 'No user, license or cloud disk was changed.'
    Pause-Exit 1
}

$receipt = $null
try {
    $json = ($previewText -split "`r?`n" | Where-Object { $_ -match '^\s*[\{\}\[\]"]' }) -join "`n"
    $receipt = $json | ConvertFrom-Json
} catch {
    Write-Host 'Preview output could not be read. No changes were made.' -ForegroundColor Yellow
    Pause-Exit 1
}
if ($null -eq $receipt -or $null -eq $receipt.plan -or $null -eq $receipt.review) {
    Write-Host 'Preview returned no receipt. No changes were made.' -ForegroundColor Yellow
    Pause-Exit 1
}

$plan = $receipt.plan
$accountId = [string]$plan.account
$review = [string]$receipt.review
if ($plan.email -ne $Email -or $accountId -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' -or $review -cnotmatch '^[a-f0-9]{64}$') {
    Write-Host 'Preview identity does not match the requested account. No changes were made.' -ForegroundColor Yellow
    Pause-Exit 1
}

Write-Host ''
Write-Host '--- Review ---' -ForegroundColor Cyan
Write-Host "Account ID : $accountId"
Write-Host "Review     : $review"
Write-Host "Balance    : $($plan.balance) tokens; licenses: $($plan.licenses)"
Write-Host "Prior closed registrations to purge: $($plan.previousAccounts -join ', ')"
if ($null -eq $plan.workspace) {
    Write-Host 'Environment: none bound. Only the account, license and trial eligibility will be reset.'
} else {
    Write-Host "Environment: $($plan.workspace)"
    $resources = @($plan.resources)
    Write-Host "Azure resources to delete ($($resources.Count)):"
    foreach ($item in $resources) {
        if ($item -is [string]) { Write-Host "  $item" }
        else { Write-Host "  $($item | ConvertTo-Json -Compress)" }
    }
}
Write-Host ''
Write-Host 'Step 2 permanently deletes application account history, trial eligibility and the cloud machine with both disks.' -ForegroundColor Yellow
Write-Host 'The control service pauses briefly; OCR configuration may reload. Other running environments are not stopped.'
Write-Host ''

$typedEmail = Read-Host 'Type the account email exactly to continue, or press Enter to cancel'
if ($typedEmail -cne $Email) {
    Write-Host 'Cancelled. No changes were made.'
    Pause-Exit 0
}
$keyword = Read-Host 'Type DELETE to confirm permanent data deletion and the control-service maintenance window'
if ($keyword -cne 'DELETE') {
    Write-Host 'Cancelled. No changes were made.'
    Pause-Exit 0
}

Write-Host ''
Write-Host 'Applying reset...' -ForegroundColor Cyan
try {
    & $tool -Email $Email -Apply -AccountId $accountId -Review $review -ConfirmDataDeletion -ConfirmControllerMaintenance
} catch {
    Write-Host ''
    Write-Host 'Reset did not complete. Keep the receipt and resume with the main launcher and these exact arguments:' -ForegroundColor Yellow
    Write-Host ".\Reset-Cloud-Test-User.ps1 -Email $Email -Apply -AccountId $accountId -Review $review -ConfirmDataDeletion -ConfirmControllerMaintenance"
    Pause-Exit 1
}
Write-Host ''
Write-Host 'Reset complete. Sign up again with this email to start a new test cycle.' -ForegroundColor Green
Pause-Exit 0
