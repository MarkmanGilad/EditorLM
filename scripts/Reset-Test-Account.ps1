# Compatibility entry point: preview only. No local or cloud data is deleted.
$ErrorActionPreference = 'Stop'
$previewTool = Join-Path $PSScriptRoot 'reset-owner-test-account.cjs'
Write-Host 'EditorLM test identity: markman.gilad@gmail.com' -ForegroundColor Cyan
& node $previewTool --preview
if ($LASTEXITCODE -ne 0) { throw 'Read-only preview failed. No changes made.' }
Write-Host 'Cloud/account/license deletion requires the protected operator reset on editorlm-control.'
Write-Host 'See Docs/Billing/12_Cloud_User_Administration_and_Resource_Lifecycle_HE.md, manual reset section.'
Write-Host 'No deletion was performed.'
