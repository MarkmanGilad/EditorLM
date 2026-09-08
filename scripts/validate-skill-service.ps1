$ErrorActionPreference = "Stop"

$repositoryRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$serviceRoot = Join-Path $repositoryRoot "gateway\skill-service"
$localPython = Join-Path $repositoryRoot ".test-runtime\Scripts\python.exe"
$servicePython = if ($env:EDITORLM_TEST_SERVICE_PYTHON) {
    $env:EDITORLM_TEST_SERVICE_PYTHON
} elseif (Test-Path -LiteralPath $localPython -PathType Leaf) {
    $localPython
} else {
    "python"
}

Push-Location $serviceRoot
try {
    & $servicePython -m unittest discover -p "test_*.py"
    if ($LASTEXITCODE -ne 0) { throw "Managed-service tests failed." }
    & $servicePython -m py_compile app.py skill_store.py schedule_store.py build_schedule_release.py release_skill.py smoke_service.py deployment_guard.py deployment_smoke.py deployment_snapshot.py deployment_render.py deployment_main.py
    if ($LASTEXITCODE -ne 0) { throw "Managed-service Python compilation failed." }
} finally {
    Pop-Location
}

Write-Host "EditorLM managed service is valid."
