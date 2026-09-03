param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Message
)

$ErrorActionPreference = "Stop"
$repositoryRoot = Resolve-Path (Join-Path $PSScriptRoot "..")

Push-Location $repositoryRoot
try {
    $staged = @(git diff --cached --name-only)
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect staged Git changes." }
    if ($staged.Count -gt 0) {
        throw "Commit or unstage existing staged changes before publishing server skills."
    }

    python gateway\skill-service\release_skill.py --bump-changed
    if ($LASTEXITCODE -ne 0) { throw "Could not prepare the server-skill release." }

    & (Join-Path $PSScriptRoot "validate-skill-service.ps1")

    git diff --check -- gateway/skill-service/skills gateway/skill-service/workflow gateway/skill-service/manifest.json
    if ($LASTEXITCODE -ne 0) { throw "Server-skill files contain invalid whitespace." }

    git add -- gateway/skill-service/skills gateway/skill-service/workflow gateway/skill-service/manifest.json
    if ($LASTEXITCODE -ne 0) { throw "Could not stage server-skill files." }
    $published = @(git diff --cached --name-only)
    $unexpected = @($published | Where-Object {
        $_ -ne "gateway/skill-service/manifest.json" -and
        $_ -ne "gateway/skill-service/workflow/WORKFLOW.md" -and
        -not $_.StartsWith("gateway/skill-service/skills/")
    })
    if ($unexpected.Count -gt 0) { throw "Unexpected files were staged: $($unexpected -join ', ')" }
    if ($published.Count -eq 0) { throw "No managed-guidance changes are ready to publish." }

    git commit -m $Message
    if ($LASTEXITCODE -ne 0) { throw "Could not commit server-skill changes." }
    git push
    if ($LASTEXITCODE -ne 0) { throw "Could not push server-skill changes." }
} finally {
    Pop-Location
}

Write-Host "Managed-guidance changes were pushed. GitHub tests now gate the automatic Render deployment."
