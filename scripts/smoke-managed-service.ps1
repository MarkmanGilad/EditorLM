param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^https://')]
    [string]$ServiceUrl,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$MedicalCapabilityVersion
)

$ErrorActionPreference = "Stop"
$ServiceUrl = $ServiceUrl.TrimEnd('/')
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$package = Get-Content -Raw (Join-Path $repositoryRoot 'package.json') | ConvertFrom-Json
$clientVersion = [string]$package.version
$secureToken = Read-Host "EditorLM test-account access token" -AsSecureString
$tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
try {
    $accessToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
    $health = Invoke-RestMethod -Method Get -Uri "$ServiceUrl/healthz"
    if ($health.status -ne "ok") { throw "Managed-service health check failed." }

    $workflowRequestId = [guid]::NewGuid().ToString()
    $headers = @{
        Authorization = "Bearer $accessToken"
        "X-EditorLM-Client-Version" = $clientVersion
        "X-Client-Request-Id" = $workflowRequestId
        "Cache-Control" = "no-store"
    }
    $workflow = Invoke-RestMethod -Method Post -Uri "$ServiceUrl/v1/project-workflow/get" -Headers $headers -ContentType "application/json" -Body '{}'
    if ($workflow.requestId -ne $workflowRequestId -or -not $workflow.body) { throw "Managed workflow smoke response is invalid." }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($workflow.body))).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
    if ($digest -ne $workflow.sha256) { throw "Managed workflow smoke digest does not match." }

    $skillRequestId = [guid]::NewGuid().ToString()
    $headers["X-Client-Request-Id"] = $skillRequestId
    $skill = Invoke-RestMethod -Method Post -Uri "$ServiceUrl/v1/skills/get" -Headers $headers -ContentType "application/json" -Body '{"name":"editorlm-project-subject"}'
    if ($skill.requestId -ne $skillRequestId -or -not $skill.body) { throw "Managed skill smoke response is invalid." }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($skill.body))).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
    if ($digest -ne $skill.sha256) { throw "Managed skill smoke digest does not match." }

    $scheduleRequestId = [guid]::NewGuid().ToString()
    $headers["X-Client-Request-Id"] = $scheduleRequestId
    $headers["X-EditorLM-Capability-Version"] = $MedicalCapabilityVersion
    $schedule = Invoke-RestMethod -Method Post -Uri "$ServiceUrl/v1/impairment-schedule/lookup" -Headers $headers -ContentType "application/json" -Body '{"query":"סוכרת","limit":1,"view":"structured"}'
    if ($schedule.requestId -ne $scheduleRequestId -or -not $schedule.structuredInterpretation.results) {
        throw "Impairment-schedule smoke response is invalid."
    }
} finally {
    if ($tokenPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer)
    }
    $accessToken = $null
}

Write-Host "Managed-service health, authenticated workflow and skill loading, payload digests, and schedule lookup all passed."
