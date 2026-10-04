$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$tool = Join-Path $PSScriptRoot 'reset-owner-test-account.cjs'
$email = 'markman.gilad@gmail.com'
try {
    Write-Host "EditorLM test account reset: $email" -ForegroundColor Cyan
    $raw = & node $tool --preview
    if ($LASTEXITCODE -ne 0) { throw 'Account lookup failed.' }
    # The lookup prints one JSON value: {"rows":[...]}, {"rows":null} or a bare array ([] when absent).
    $json = ([string]::Join("`n", @($raw))).Trim()
    if ($json -match '^\[\s*\]$') { $rows = @() }
    else {
        $result = ConvertFrom-Json -InputObject $json
        if ($null -eq $result) { throw 'Empty account lookup response. No changes made.' }
        if ($json.StartsWith('[')) { $rows = @($result | Where-Object { $null -ne $_ }) }
        elseif ($null -ne $result.PSObject.Properties['rows']) { $rows = @($result.rows | Where-Object { $null -ne $_ }) }
        else { throw 'Unexpected account lookup response. No changes made.' }
    }
    if ($rows.Count -eq 0) { Write-Host 'No initialized test account found. No changes made.'; return }
    if ($rows.Count -ne 1) { throw 'Unexpected account count. No changes made.' }
    $id = [string]$rows[0].account_id
    if ($id -notmatch '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$') { throw 'Invalid account identity.' }
    Write-Host "Account: $id"
    Write-Host 'This permanently deletes the test login and all of its server records. Local project files are kept.'
    if ((Read-Host 'Type RESET to delete this test account') -cne 'RESET') { Write-Host 'Cancelled.'; return }
    & node $tool --rehearse --account $id --confirm-email $email
    if ($LASTEXITCODE -ne 0) { throw 'Safety checks failed. Account was not reset.' }
    & node $tool --apply --account $id --confirm-email $email
    if ($LASTEXITCODE -ne 0) { throw 'Reset did not finish. Check account status before retrying.' }
    Write-Host 'Reset complete. You can register again.' -ForegroundColor Green
} catch { Write-Host $_.Exception.Message -ForegroundColor Red }
finally { Read-Host 'Press Enter to close' | Out-Null }
