param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^https://')]
    [string]$ServiceUrl
)

$ErrorActionPreference = "Stop"
$ServiceUrl = $ServiceUrl.TrimEnd('/')
$secureToken = Read-Host "EditorLM test-account access token" -AsSecureString
$tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
try {
    $accessToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
    $health = Invoke-RestMethod -Method Get -Uri "$ServiceUrl/healthz"
    if ($health.status -ne "ok") { throw "Managed-service health check failed." }

    $skillRequestId = [guid]::NewGuid().ToString()
    $headers = @{
        Authorization = "Bearer $accessToken"
        "X-EditorLM-Client-Version" = "1.3.2"
        "X-Client-Request-Id" = $skillRequestId
        "Cache-Control" = "no-store"
    }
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

Write-Host "Managed-service health, authenticated skill loading, payload digest, and schedule lookup all passed."
