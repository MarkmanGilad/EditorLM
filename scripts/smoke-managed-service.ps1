param(
    [ValidateSet('https://skills.editorlm.com', 'https://skills.editorlm.com/')]
    [string]$ServiceUrl = 'https://skills.editorlm.com',
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$MedicalCapabilityVersion,
    [string]$PythonPath = 'python'
)

$ErrorActionPreference = "Stop"
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$pythonCommand = Get-Command -Name $PythonPath -CommandType Application -ErrorAction Stop
$smokeScript = Join-Path $repositoryRoot 'gateway/skill-service/smoke_service.py'
& $pythonCommand.Source -c 'import sys; import httpx; assert sys.version_info >= (3, 10)'
if ($LASTEXITCODE -ne 0) { throw 'Use an existing Python 3.10+ runtime with the managed-service dependencies. Nothing was installed.' }

$secureToken = $null
$tokenPointer = [IntPtr]::Zero
$accessToken = $null
try {
    $secureToken = Read-Host 'EditorLM test-account access token (hidden)' -AsSecureString
    $tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
    $accessToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer)
    # Private process pipe only: never an argument, environment variable or file.
    # The checker pins the production origin and refuses all HTTP redirects.
    $accessToken | & $pythonCommand.Source $smokeScript --service-url $ServiceUrl --medical-capability-version $MedicalCapabilityVersion --token-stdin
    if ($LASTEXITCODE -ne 0) { throw 'Managed-service smoke failed. Do not mark the deployment verified.' }
} finally {
    if ($tokenPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer)
    }
    $accessToken = $null
    if ($null -ne $secureToken) { $secureToken.Dispose() }
}
