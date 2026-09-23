$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$tool = Join-Path $PSScriptRoot 'reset-owner-test-account.cjs'
$email = 'markman.gilad@gmail.com'
try {
    Write-Host "EditorLM test account reset: $email" -ForegroundColor Cyan
    $raw = & node $tool --preview
    if ($LASTEXITCODE -ne 0) { throw 'Account lookup failed.' }
    $result = $raw | ConvertFrom-Json
    if ($null -eq $result -or $null -eq $result.PSObject.Properties['rows']) { throw 'Unexpected account lookup response. No changes made.' }
    $rows = @($result.rows | Where-Object { $null -ne $_ })
    if ($rows.Count -eq 0) { Write-Host 'No initialized test account found. No changes made.'; return }
    if ($rows.Count -ne 1) { throw 'Unexpected account count. No changes made.' }
    $id = [string]$rows[0].account_id
    if ($id -notmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$') { throw 'Invalid account identity.' }
    Write-Host "Account: $id"
    Write-Host 'This deletes the test login and cancels unused credits. Local project files are kept.'
    if ((Read-Host 'Type RESET to delete this test account') -cne 'RESET') { Write-Host 'Cancelled.'; return }
    & node $tool --rehearse --account $id --confirm-email $email
    if ($LASTEXITCODE -ne 0) { throw 'Safety checks failed. Account was not reset.' }
    & node $tool --apply --account $id --confirm-email $email
    if ($LASTEXITCODE -ne 0) { throw 'Reset did not finish. Check account status before retrying.' }
    Write-Host 'Reset complete. You can register again.' -ForegroundColor Green
} catch { Write-Host $_.Exception.Message -ForegroundColor Red }
finally { Read-Host 'Press Enter to close' | Out-Null }
