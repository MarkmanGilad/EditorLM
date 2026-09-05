$ErrorActionPreference = "Stop"

$repositoryRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$serviceRoot = Join-Path $repositoryRoot "gateway\skill-service"

Push-Location $serviceRoot
try {
    python -m unittest discover -p "test_*.py"
    if ($LASTEXITCODE -ne 0) { throw "Managed-service tests failed." }
    python -m py_compile app.py skill_store.py schedule_store.py build_schedule_release.py release_skill.py smoke_service.py deployment_guard.py deployment_smoke.py deployment_snapshot.py deployment_render.py deployment_main.py
    if ($LASTEXITCODE -ne 0) { throw "Managed-service Python compilation failed." }
} finally {
    Pop-Location
}

Write-Host "EditorLM managed service is valid."
