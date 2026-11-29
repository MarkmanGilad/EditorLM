param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Message
)

$ErrorActionPreference = "Stop"
$repositoryRoot = Resolve-Path (Join-Path $PSScriptRoot "..")

function Get-PublisherGitValue {
    param([string[]]$GitArguments)
    $value = @(& git @GitArguments)
    if ($LASTEXITCODE -ne 0 -or $value.Count -ne 1 -or [string]::IsNullOrWhiteSpace($value[0])) {
        throw "Could not verify the Git publication state. Nothing was pushed."
    }
    return [string]$value[0]
}

function Assert-PublisherTarget {
    $branch = Get-PublisherGitValue @("symbolic-ref", "--quiet", "--short", "HEAD")
    if ($branch -cne "cloud-legacy") { throw "Publish server skills only from cloud-legacy. Nothing was pushed." }
    $upstream = Get-PublisherGitValue @("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
    if ($upstream -cne "origin/cloud-legacy") { throw "cloud-legacy must track origin/cloud-legacy. Nothing was pushed." }
    # Do not fetch from one destination and publish to another (or several).
    $fetchUrl = Get-PublisherGitValue @("remote", "get-url", "--all", "origin")
    $pushUrl = Get-PublisherGitValue @("remote", "get-url", "--push", "--all", "origin")
    if ($fetchUrl -cne $pushUrl) { throw "origin must have one matching fetch and push destination. Nothing was pushed." }
    return $fetchUrl
}

function Assert-PublisherIndexEmpty {
    $staged = @(git diff --cached --name-only)
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect staged Git changes." }
    if ($staged.Count -gt 0) {
        throw "Commit or unstage existing staged changes before publishing server skills."
    }
}

function Update-PublisherRemote {
    # Refresh the actual target, not a possibly stale remote-tracking ref. Do not
    # prune, fetch tags, force a ref update, or change any working-tree content.
    git fetch --no-tags origin refs/heads/cloud-legacy:refs/remotes/origin/cloud-legacy
    if ($LASTEXITCODE -ne 0) { throw "Could not refresh origin/cloud-legacy. Nothing was pushed." }
    return Get-PublisherGitValue @("rev-parse", "--verify", "refs/remotes/origin/cloud-legacy")
}

Push-Location $repositoryRoot
try {
    if ([string]::IsNullOrWhiteSpace($Message)) { throw "Enter a short commit message." }
    $publishDestination = Assert-PublisherTarget
    Assert-PublisherIndexEmpty
    $baseCommit = Get-PublisherGitValue @("rev-parse", "--verify", "HEAD")
    $remoteCommit = Update-PublisherRemote
    if ($baseCommit -cne $remoteCommit) {
        throw "cloud-legacy must exactly match the current origin/cloud-legacy before publishing. Handle earlier local or remote commits through the normal development flow. Nothing was versioned or pushed."
    }

    python gateway\skill-service\release_skill.py --bump-changed
    if ($LASTEXITCODE -ne 0) { throw "Could not prepare the server-skill release." }

    & (Join-Path $PSScriptRoot "validate-skill-service.ps1")

    if ((Assert-PublisherTarget) -cne $publishDestination -or
        (Get-PublisherGitValue @("rev-parse", "--verify", "HEAD")) -cne $baseCommit) {
        throw "The repository changed during validation. Nothing was pushed; inspect the local changes."
    }
    Assert-PublisherIndexEmpty

    git diff --check -- gateway/skill-service/skills gateway/skill-service/shared-references gateway/skill-service/workflow gateway/skill-service/manifest.json
    if ($LASTEXITCODE -ne 0) { throw "Server-skill files contain invalid whitespace." }

    git add -- gateway/skill-service/skills gateway/skill-service/shared-references gateway/skill-service/workflow gateway/skill-service/manifest.json
    if ($LASTEXITCODE -ne 0) { throw "Could not stage server-skill files." }
    $published = @(git diff --cached --name-only)
    $unexpected = @($published | Where-Object {
        $_ -ne "gateway/skill-service/manifest.json" -and
        $_ -ne "gateway/skill-service/workflow/WORKFLOW.md" -and
        -not ($_ -cmatch '^gateway/skill-service/skills/[^/]+/.+\.[mM][dD]$') -and
        -not ($_ -cmatch '^gateway/skill-service/shared-references/[^/]+\.[mM][dD]$')
    })
    if ($unexpected.Count -gt 0) { throw "Unexpected files were staged: $($unexpected -join ', ')" }
    if ($published.Count -eq 0) { throw "No managed-guidance changes are ready to publish." }

    $reviewedTree = Get-PublisherGitValue @("write-tree")
    git commit -m $Message
    if ($LASTEXITCODE -ne 0) { throw "Could not commit server-skill changes." }
    $publishCommit = Get-PublisherGitValue @("rev-parse", "--verify", "HEAD")
    $parents = Get-PublisherGitValue @("rev-list", "--parents", "-n", "1", $publishCommit)
    $committedTree = Get-PublisherGitValue @("rev-parse", "$publishCommit`^{tree}")
    if ($parents -cne "$publishCommit $baseCommit" -or $committedTree -cne $reviewedTree -or
        (Assert-PublisherTarget) -cne $publishDestination) {
        throw "The new commit differs from the reviewed wording-only change. Nothing was pushed; keep and inspect the local commit."
    }
    if ((Update-PublisherRemote) -cne $baseCommit) {
        throw "origin/cloud-legacy changed during validation. Nothing was pushed; keep the local commit and reconcile through the normal development flow."
    }
    # Explicit immutable commit and ref: never push another branch, pending
    # commits, configured default refspecs or a later concurrent local HEAD.
    git -c push.followTags=false push --porcelain origin "${publishCommit}:refs/heads/cloud-legacy"
    if ($LASTEXITCODE -ne 0) { throw "Push failed or its result is uncertain. Keep the local commit and inspect origin/cloud-legacy before retrying; do not rerun versioning." }
    $remoteResult = Get-PublisherGitValue @("ls-remote", "--exit-code", "origin", "refs/heads/cloud-legacy")
    if (($remoteResult -split '\s+')[0] -cne $publishCommit) {
        throw "The push completed but origin/cloud-legacy no longer identifies this exact commit. Check its status; deployment is not verified."
    }
} finally {
    Pop-Location
}

Write-Host "Managed-guidance commit $publishCommit was pushed to origin/cloud-legacy. Deployment has not been verified; check GitHub and Render, then run the authenticated smoke test."
