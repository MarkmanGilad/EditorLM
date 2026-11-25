[CmdletBinding()]
param([string]$Account = 'editorlmpilotfilesilc')
$ErrorActionPreference = 'Stop'
$group = 'rg-editorlm-billing-test-ilc'
$vm = 'editorlm-billing-test'
$expectedSubscription = 'c05ec920-9a4d-4735-a244-dea788a58964'
function Invoke-Azure([string[]]$Arguments) {
  $result = & az @Arguments --only-show-errors
  if ($LASTEXITCODE -ne 0) { throw "Azure operation failed: $($Arguments[0..1] -join ' ')" }
  return $result
}
$current = Invoke-Azure @('account','show','--query','id','-o','tsv')
if ($current -ne $expectedSubscription -or $Account -notmatch '^editorlmpilot[a-z0-9]{1,11}$') { throw 'Unexpected pilot target' }
$accounts = @(Invoke-Azure @('storage','account','list','-g',$group,'--query','[].name','-o','tsv'))
if ($Account -notin $accounts) {
  Invoke-Azure @('storage','account','create','-g',$group,'-n',$Account,'-l','israelcentral','--kind','StorageV2','--sku','Standard_LRS',
    '--allow-blob-public-access','false','--allow-shared-key-access','false','--https-only','true','--min-tls-version','TLS1_2','-o','none')
}
$properties = (Invoke-Azure @('storage','account','show','-g',$group,'-n',$Account,'-o','json')) | ConvertFrom-Json
if ($properties.allowBlobPublicAccess -ne $false -or $properties.allowSharedKeyAccess -ne $false -or !$properties.enableHttpsTrafficOnly) { throw 'Storage privacy configuration mismatch' }
$scope = $properties.id
$container = "$scope/blobServices/default/containers/desktop-installers"
$body = [IO.Path]::GetTempFileName()
try {
  [IO.File]::WriteAllText($body, '{"properties":{"publicAccess":"None"}}')
  Invoke-Azure @('rest','--method','put','--url',"https://management.azure.com${container}?api-version=2023-05-01",'--body',"@$body",'-o','none')
} finally { Remove-Item -LiteralPath $body -Force }
$principal = Invoke-Azure @('vm','show','-g',$group,'-n',$vm,'--query','identity.principalId','-o','tsv')
if (!$principal) { $principal = Invoke-Azure @('vm','identity','assign','-g',$group,'-n',$vm,'--query','systemAssignedIdentity','-o','tsv')
  $principal = Invoke-Azure @('vm','show','-g',$group,'-n',$vm,'--query','identity.principalId','-o','tsv') }
if (!$principal) { throw 'Missing test host managed identity' }
foreach ($grant in @(@('Storage Blob Delegator',$scope),@('Storage Blob Data Reader',$container))) {
  $existing = Invoke-Azure @('role','assignment','list','--scope',$grant[1],'--query',"[?principalId=='$principal' && roleDefinitionName=='$($grant[0])'].id",'-o','tsv')
  if (!$existing) {
    Invoke-Azure @('role','assignment','create','--scope',$grant[1],'--assignee-object-id',$principal,'--assignee-principal-type','ServicePrincipal','--role',$grant[0],'-o','none')
  }
}
Write-Output "Private test installer storage ready: $Account/desktop-installers"
