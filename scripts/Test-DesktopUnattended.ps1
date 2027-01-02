# Run in the PowerShell process which already owns the temporary Tester credential.
# Only the isolated guest helpers receive the in-memory credential.
# Check validates the receipts, agent inputs and registration prerequisites.
# Offline -NewGuest exercises registration and the copied application's update
# through its own shutdown, plus restore in a new copy of the upgraded app.
# Relaunch -NewGuest uses a different clean guest. It calls the installed
# Windows launcher with the approved local lab media, observes setup and the
# account window, and makes no claim about login, marked downloads or consent.
# All modes default to current -> forward QA. For the preceding production
# patch -> current, specify -PreviousBase x.y.z in that same target checkout.
# Add -MeasureStartup to Offline only for a separate diagnostic run. Its
# seven extra starts per version interrupt the normal straight-through pair.
# Keep each pair and each mode in its own reports. None authorizes release.
[CmdletBinding()]
param(
    # Relaunch is a separate installer-only trial. It cannot replace Offline.
    [ValidateSet('Check','Offline','Relaunch')][string]$Mode = 'Check',
    [object]$Credential, [switch]$NewGuest, [switch]$MeasureStartup, [switch]$SyntheticAccount, [switch]$InspectInventory,
    [ValidateSet('active','retry','expiry')][string]$LabCore, [string]$LabVsix,
    [ValidatePattern('^\d+\.\d+\.\d{1,4}$')][string]$PreviousBase
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $repo 'scripts\test-report.cjs'
$guest = Join-Path $repo 'desktop\test\windows-isolated-update.ps1'
$manager = Join-Path $repo 'desktop\test\Windows-UpdateLabGuest.ps1'
$node = (Get-Command -Name node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$dropbox = '[\\/][^\\/]*\bdropbox\b[^\\/]*(?:[\\/]|$)'
$reportRoot = if ($repo -match $dropbox) {
    Join-Path $env:LOCALAPPDATA 'EditorLM\Development\test-reports'
} else { Join-Path $repo 'test-reports' }

# Refuse network paths and links before reading operator-supplied files. Check
# each parent in order, so a link never leads the next lookup outside the lab.
function Confirm-LocalInput([string]$Path, [bool]$Directory = $false) {
    if ($Path -notmatch '^[A-Za-z]:\\' -or $Path.Substring(2).Contains(':') -or $Path -match $dropbox) {
        throw 'Expected an absolute local path outside Dropbox'
    }
    $full = [IO.Path]::GetFullPath($Path)
    $current = [IO.Path]::GetPathRoot($full)
    if ($full -ne $Path -or [IO.DriveInfo]::new($current).DriveType -ne [IO.DriveType]::Fixed) {
        throw 'Expected a canonical path on a fixed drive'
    }
    foreach ($part in $full.Substring($current.Length).Split('\')) {
        if (!$part -or $part -match '[. ]$') { throw 'Invalid path component' }
        $current = Join-Path $current $part
        $flags = [IO.File]::GetAttributes($current)
        if ($flags -band [IO.FileAttributes]::ReparsePoint) { throw 'Links are not QA inputs' }
    }
    if ([bool]($flags -band [IO.FileAttributes]::Directory) -ne $Directory) { throw 'Unexpected input type' }
}

function Invoke-ReportedNode([string]$Label, [string[]]$Arguments) {
    # test-report.cjs prints its own directory first, before spawning the child.
    # Other output stays in that report. Do not forward guest or service logs.
    $ErrorActionPreference = 'Continue'
    $lines = @(& $node $runner $Label node @Arguments 2>&1)
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if (!$lines.Count -or $lines[0].ToString() -notmatch '^Test report: ([^\r\n]+)$') { throw 'Missing runner directory' }
    $folder = $Matches[1]
    $pattern = '^' + [regex]::Escape($reportRoot) + '\\\d{4}-\d\d-\d\d\\\d{6}-' + $Label + '-[a-zA-Z0-9_-]{6}$'
    if ($folder -notmatch $pattern) { throw 'Unexpected runner directory' }
    Confirm-LocalInput $folder $true
    $file = Join-Path $folder 'result.json'
    Confirm-LocalInput $file
    $run = Get-Content -Raw -LiteralPath $file -Encoding UTF8 | ConvertFrom-Json
    if ($run.test -cne $Label -or $run.revision -cne $revision -or $run.exitCode -ne $code) {
        throw 'Run interrupted or source revision changed'
    }
    $pin = $null
    if ($Label -ceq 'desktop-qa-local') {
        # Captured from the writer's process output, not a companion file.
        $pins = @($lines | Where-Object { $_.ToString() -cmatch '^Host record SHA256: [a-f0-9]{64}$' })
        if ($pins.Count -ne 1) { throw 'Missing or ambiguous host record digest' }
        $pin = $pins[0].ToString().Substring('Host record SHA256: '.Length)
    }
    Write-Host "Test report: $folder"
    return [pscustomobject]@{Folder=$folder; Code=$code; Pin=$pin}
}

function Get-GuestIdentity([string]$VmRecord, [string]$VMId) {
    Confirm-LocalInput $VmRecord
    if ([IO.FileInfo]::new($VmRecord).Length -gt 16384 -or [IO.Path]::GetFileName($VmRecord) -ne 'ready.json') { throw 'Invalid VM record' }
    $vm = Get-Content -Raw -LiteralPath $VmRecord -Encoding UTF8 | ConvertFrom-Json
    if (!$VMId -or [guid]$VMId -eq [guid]::Empty -or [guid]$VMId -ne [guid]$vm.Id -or !$vm.Name -or
        $vm.runId -cne $record.runId -or $vm.setupSha256 -notmatch '^[0-9a-f]{64}$' -or $vm.setupSha256 -ne $record.inputs.before.sha256) { throw 'VM identity mismatch' }
    return $vm.Name
}

function Get-GuestInputs {
    $required = @('Get-VM','Get-VMNetworkAdapter','Get-VMHardDiskDrive','Get-VHD','Get-VMSnapshot',
        'New-PSSession','Remove-PSSession','Invoke-Command','Copy-Item','New-VHD','New-VM','Remove-VM',
        'Set-VMMemory','Set-VMProcessor','Set-VMFirmware','Set-VMKeyProtector','Enable-VMTPM',
        'Get-CimInstance','Set-VM','Start-VM')
    $missing = @($required | Where-Object { !(Get-Command -Name $_ -ErrorAction SilentlyContinue) })
    if ('New-PSSession' -notin $missing -and !(Get-Command New-PSSession).Parameters.ContainsKey('VMId')) {
        $missing += 'New-PSSession -VMId'
    }
    if (!(Test-Path -LiteralPath $guest -PathType Leaf)) { $missing += 'windows-isolated-update.ps1' }
    else {
        $tokens = $null; $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($guest, [ref]$tokens, [ref]$errors)
        if ($errors.Count) { throw 'Invalid guest script' }
    }
    if (!(Test-Path -LiteralPath $manager -PathType Leaf)) { $missing += 'Windows-UpdateLabGuest.ps1' }
    else {
        $tokens = $null; $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($manager,[ref]$tokens,[ref]$errors)
        if ($errors.Count) { throw 'Invalid lab script' }
    }
    if ($Mode -ne 'check' -and !$NewGuest) { $missing += 'NewGuest' }
    if ($null -eq $Credential) { if ($Mode -ne 'check') { $missing += 'Guest credential' } }
    elseif ($Credential -isnot [pscredential] -or $Credential.UserName -cne 'Tester') { throw 'Expected temporary Tester credential' }
    return [pscustomobject]@{Missing=$missing}
}

Push-Location -LiteralPath $repo
try {
    $revision = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -or $revision -cnotmatch '^[0-9a-f]{40}$') { throw 'Missing source revision' }
    $Mode = $Mode.ToLowerInvariant()
    if ($MeasureStartup -and ($Mode -cne 'offline' -or !$NewGuest)) { throw 'Startup observations require Offline -NewGuest' }
    if ($InspectInventory -and ($Mode -cne 'offline' -or !$NewGuest -or $MeasureStartup -or $PreviousBase -cne '2.7.65')) {
        throw 'Inventory diagnostics require a separate 2.7.65 offline guest'
    }
    # Separate test of an active status with no spending or service rights. Never an online result.
    if ($SyntheticAccount -and ($Mode -cne 'offline' -or !$NewGuest -or $MeasureStartup)) {
        throw 'Synthetic account observations require a separate Offline -NewGuest run'
    }
    if ($LabCore -or $LabVsix) {
        if (!$SyntheticAccount -or $PreviousBase -cne '2.7.65' -or $LabCore -cnotin @('active','retry','expiry') -or !$LabVsix -or
            ($LabCore -ceq 'expiry' -and !$InspectInventory)) {
            throw 'Only the separate isolated development-core experiment is supported'
        }
        Confirm-LocalInput $LabVsix
        $review = (node -p "JSON.stringify(require('./desktop/test/windows-update-lab-isolation.cjs').identity('$LabCore'))") | ConvertFrom-Json
        if ($LASTEXITCODE -or !$review -or $review.mode -cne $LabCore -or $review.version -cne '2.8.1' -or
            (Split-Path -Leaf $LabVsix) -cne 'editorlm-2.8.1.vsix' -or $LabVsix -match 'Dropbox' -or
            (Get-Item -LiteralPath $LabVsix).Length -ne $review.bytes -or
            (Get-FileHash -LiteralPath $LabVsix).Hash -ne $review.vsixSha256 -or
            @(Get-Item -LiteralPath $LabVsix -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count) {
            throw 'Unverified local QA VSIX'
        }
    }
    $operator = 'desktop/test/unattended-desktop.cjs'
    $development = Join-Path $env:LOCALAPPDATA 'EditorLM\Development'
    Confirm-LocalInput $env:LOCALAPPDATA $true
    $local = @($operator,'prepare',$Mode,$revision,$development)
    if ($PreviousBase) { $local += $PreviousBase }
    if ($LabCore) { $local += ('--lab-core-' + $LabCore) }
    if ($SyntheticAccount) { $local += '--synthetic-account' }
    $hostRun = Invoke-ReportedNode 'desktop-qa-local' $local
    $hostFile = Join-Path $hostRun.Folder 'unattended-host.json'
    Confirm-LocalInput $hostFile
    if ([IO.FileInfo]::new($hostFile).Length -gt 262144) { throw 'Oversized host record' }
    $recordBytes = [IO.File]::ReadAllBytes($hostFile)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($hash.ComputeHash($recordBytes)).Replace('-','').ToLowerInvariant() }
    finally { $hash.Dispose() }
    $status = 'blocked'
    $missing = @()
    $lifecycle = 'not-run'
    try {
        if ($actual -cne $hostRun.Pin) { throw 'Host record changed before guest preparation' }
        $record = [Text.Encoding]::UTF8.GetString($recordBytes) | ConvertFrom-Json
        if ($SyntheticAccount) {
            if ($record.accountScenario -cne 'loopback-fixture') { throw 'Wrong host account scenario' }
        } elseif ($null -ne $record.accountScenario) { throw 'Unexpected host account scenario' }
        if ($LabCore) {
            if ($record.labCore.mode -cne $LabCore -or $record.labCore.vsixSha256 -cne $review.vsixSha256 -or
                $record.inputs.after.version -cne '2.8.0' -or $record.inputs.after.source -cne 'c2b5ea4349ee500e2dbf6854bb1717072eb7b328') {
                throw 'Wrong development test identity'
            }
        } elseif ($null -ne $record.labCore) { throw 'Unexpected development override' }
        $inputs = Get-GuestInputs
        $missing = @($inputs.Missing)
        if (!$missing.Count) {
            $status = 'not-run'
            $gate = ($Mode -ceq 'offline' -and $record.registration.state -ceq 'passed') -or
                ($Mode -ceq 'relaunch' -and $record.registration.state -ceq 'not-run')
            if ($gate -and $record.mode -ceq $Mode -and $NewGuest -and $hostRun.Code -eq 0 -and
                $record.cleanSource -eq $true -and $record.artifacts -ceq 'passed') {
                $before = $record.inputs.before
                $after = $record.inputs.after
                $target = $after.version
                $candidate = $target + '-' + $after.source.Substring(0,8)
                $file = Join-Path $development "Candidates\$candidate\windows\EditorLM-Setup-$target.exe"
                $agents = Join-Path $development "AgentTestInputs\$($record.inputs.agents)"
                Confirm-LocalInput $file
                Confirm-LocalInput $agents $true
                $guestParams = @{
                    Credential=$Credential
                    Base=$before.version; Target=$target; Installer=$file; InstallerSha256=$after.sha256; Agents=$agents
                }
                if ($PreviousBase) {
                    if ($record.inputs.previous -cne $PreviousBase -or $record.inputs.before.version -cne $PreviousBase -or
                        !$record.inputs.baseAccess) { throw 'Unmatched receipt for previous release' }
                    $guestParams.PreviousAccess = $record.inputs.baseAccess
                }
                if ($Mode -ceq 'offline') {
                    if ($MeasureStartup) { $guestParams.MeasureStartup = $true }
                    if ($InspectInventory) { $guestParams.InspectInventory = $true }
                    if ($SyntheticAccount) { $guestParams.SyntheticAccount = $true }
                    if ($LabCore) {
                        $guestParams.LabCore = $record.labCore
                        $guestParams.LabVsix = $LabVsix
                    }
                    $guestParams.RegistrationContract = Join-Path $hostRun.Folder 'registration-contract.json'
                    $guestParams.RegistrationSha256 = $record.registration.sha256
                    if ((Get-FileHash -LiteralPath $guestParams.RegistrationContract -Algorithm SHA256).Hash -ne $guestParams.RegistrationSha256 -or
                        (Get-FileHash -LiteralPath (Join-Path $hostRun.Folder 'registration-evidence.json') -Algorithm SHA256).Hash -ne $record.registration.evidenceSha256) {
                        throw 'Registration proof changed before the lab run'
                    }
                } else {
                    $guestParams.NativeRelaunch = $true
                    $guestParams.HostDigest = $hostRun.Pin
                }
                $savedReport = $env:EDITORLM_TEST_REPORT
                try {
                    # The guest helper checks ownership, the differencing disk,
                    # and isolation again before running any command in the VM.
                    $env:EDITORLM_TEST_REPORT = $hostRun.Folder
                    # Full runs require committed QA and product files throughout.
                    $dirty = & git --no-optional-locks status --porcelain=v1 --untracked-files=all
                    if ($LASTEXITCODE -or $dirty -or (& git rev-parse HEAD).Trim() -cne $revision) {
                        throw 'Checkout changed since preflight'
                    }
                    $lifecycle = 'preparing'
                    $name = $before.version + '-' + $before.source.Substring(0,8)
                    $setup = Join-Path $development "Candidates\$name\windows\EditorLM-Setup-$($before.version).exe"
                    Confirm-LocalInput $setup
                    $owned = & $manager -Action Prepare -Credential $Credential -ReportDirectory $hostRun.Folder -Installer $setup -InstallerSha256 $before.sha256
                    if (@($owned).Count -ne 1 -or !$owned.Id -or [guid]$owned.Id -eq [guid]::Empty) {
                        throw 'Unverified guest identity'
                    }
                    try {
                        if ($owned.RecordPath -ne (Join-Path $hostRun.Folder 'ready.json')) { throw 'Wrong guest record' }
                        $guestParams.VmRecord = $owned.RecordPath
                        $guestParams.VMId = $owned.Id
                        $guestParams.VMName = Get-GuestIdentity $owned.RecordPath $owned.Id
                        if ($guestParams.VMName -cne $owned.Name) { throw 'Wrong guest name' }
                        & $guest @guestParams | Out-Null
                    } finally {
                        $lifecycle = 'cleanup-failed'
                        & $manager -Action Cleanup -Credential $Credential -ReportDirectory $hostRun.Folder -VMId $owned.Id | Out-Null
                        $lifecycle = 'cleaned'
                    }
                    $status = 'returned'
                } finally { $env:EDITORLM_TEST_REPORT = $savedReport }
            }
        }
    } catch {
        $status = if ($status -eq 'not-run') { 'failed' } else { 'invalid-input' }
    }
    $final = Invoke-ReportedNode 'desktop-qa-summary' @($operator,'finish',$hostRun.Folder,$revision,$status,$lifecycle,$hostRun.Pin,($missing -join ','))
    $summary = Get-Content -Raw -LiteralPath (Join-Path $final.Folder 'unattended-desktop.json') -Encoding UTF8 | ConvertFrom-Json
    Write-Output $summary
    # A nested 'exit' only sets LASTEXITCODE. A successful finally in the
    # caller otherwise makes powershell -Command report success on failure.
    if ($final.Code -eq 2 -and $summary.result -ceq 'blocked') {
        if ($MyInvocation.Line) { throw 'Desktop QA blocked. See unattended-desktop.json.' }
        exit 2
    }
    if ($final.Code -ne 0 -or $summary.result -cnotin @('ready','passed-local')) {
        throw 'Desktop QA failed. See unattended-desktop.json.'
    }
    exit 0
} finally {
    Pop-Location
}
