# Provision branch-scoped native builds on the isolated billing-test subscription.
$ErrorActionPreference = 'Stop'
$subscription = 'c05ec920-9a4d-4735-a244-dea788a58964'
$group = 'rg-editorlm-billing-test-ilc'
$account = 'editorlmpilotfilesilc'
$identityName = 'editorlm-desktop-pilot-build'
$repository = 'MarkmanGilad/EditorLM'
function Azure([string[]]$Arguments) {
    $value = & az @Arguments --only-show-errors
    if ($LASTEXITCODE) { throw "Azure operation failed: $($Arguments[0..1] -join ' ')" }
    return $value
}
if ((gh repo view $repository --json visibility --jq .visibility) -ne 'PRIVATE') { throw 'Private repository required' }
$current = Azure @('account','show','-o','json') | ConvertFrom-Json
if ($current.id -ne $subscription) { throw 'Wrong subscription' }
$storage = Azure @('storage','account','show','-g',$group,'-n',$account,'-o','json') | ConvertFrom-Json
if ($storage.allowBlobPublicAccess -ne $false -or $storage.allowSharedKeyAccess -ne $false -or !$storage.enableHttpsTrafficOnly) { throw 'Storage privacy mismatch' }
$identity = Azure @('identity','create','-g',$group,'-n',$identityName,'-l',$storage.primaryLocation,'-o','json') | ConvertFrom-Json
$repo = gh api "repos/$repository" | ConvertFrom-Json
if ($repo.full_name -ne $repository -or !$repo.private -or !$repo.id -or !$repo.owner.id) { throw 'Cannot verify repository identity' }
$branch = 'ref:refs/heads/codex/offline-desktop-plan'
$oldSubject = "repo:${repository}:$branch"
$subject = "repo:$($repo.owner.login)@$($repo.owner.id)/$($repo.name)@$($repo.id):$branch"
$issuer = 'https://token.actions.githubusercontent.com'
$federations = @(Azure @('identity','federated-credential','list','-g',$group,'--identity-name',$identityName,'-o','json') | ConvertFrom-Json | ForEach-Object {$_})
if ($federations.Count -eq 0) {
    Azure @('identity','federated-credential','create','-g',$group,'--identity-name',$identityName,'-n','private-pilot-branch','--issuer',$issuer,'--subject',$subject,'--audiences','api://AzureADTokenExchange','-o','none')
} elseif ($federations.Count -eq 1 -and $federations[0].subject -eq $oldSubject -and $federations[0].issuer -eq $issuer -and $federations[0].name -eq 'private-pilot-branch') {
    Azure @('identity','federated-credential','update','-g',$group,'--identity-name',$identityName,'-n','private-pilot-branch','--issuer',$issuer,'--subject',$subject,'--audiences','api://AzureADTokenExchange','-o','none')
} elseif ($federations.Count -ne 1 -or $federations[0].subject -ne $subject -or $federations[0].issuer -ne $issuer) { throw 'Unexpected identity federation' }
$operator = Azure @('ad','signed-in-user','show','--query','id','-o','tsv')
foreach ($container in @('desktop-build-inputs','desktop-internal-builds')) {
    Azure @('storage','container-rm','create','-g',$group,'--storage-account',$account,'--name',$container,'--public-access','off','-o','none')
    $scope = "$($storage.id)/blobServices/default/containers/$container"
    $runnerRole = if ($container -eq 'desktop-build-inputs') {'Storage Blob Data Reader'} else {'Storage Blob Data Contributor'}
    foreach ($grant in @(@($identity.principalId,'ServicePrincipal',$runnerRole),@($operator,'User','Storage Blob Data Contributor'))) {
        $existing = Azure @('role','assignment','list','--scope',$scope,'--query',"[?principalId=='$($grant[0])' && roleDefinitionName=='$($grant[2])'].id",'-o','tsv')
        if (!$existing) { Azure @('role','assignment','create','--scope',$scope,'--assignee-object-id',$grant[0],'--assignee-principal-type',$grant[1],'--role',$grant[2],'-o','none') }
    }
}
foreach ($pair in @(@('PILOT_BUILD_CLIENT_ID',$identity.clientId),@('PILOT_BUILD_TENANT_ID',$current.tenantId),@('PILOT_BUILD_SUBSCRIPTION_ID',$subscription))) {
    gh variable set $pair[0] --repo $repository --body $pair[1]
    if ($LASTEXITCODE) { throw "Could not configure $($pair[0])" }
}
