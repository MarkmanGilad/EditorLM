# Local QA only. Supply the already authorized, process-local Tester PSCredential.
# -PrepareAndRun explicitly requests the existing verified
# preparation flows (journey and one-use guest cache). No GUI is started here.
# -Forward selects a same-source private pair. The default uses the previous build.
# -PreviousBase 2.7.65 is exclusively for the direct 2.7.65 to 2.8.0 test.
# ExpectedTarget and ProductRevision identify the intended installer version
# and complete product build commit. Both are required, even for a dry run.
# GuestCheckout must be a separate clean, exact QA worktree of this repository.
[CmdletBinding()]
param(
  [string]$GuestCheckout,
  [ValidatePattern('^[0-9a-f]{40}$')][string]$GuestRevision,
  [string]$ExpectedTarget, [string]$ProductRevision,
  [object]$Credential, [switch]$Forward, [switch]$PrepareAndRun,
  [string]$PreviousBase
)
$ErrorActionPreference='Stop'
if(!$GuestCheckout -or !$GuestRevision -or $GuestCheckout -cnotmatch '^[A-Za-z]:\\'){throw 'Provide a separate guest checkout and its exact QA revision'}
if(!$ExpectedTarget -or $ExpectedTarget -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -or
   !$ProductRevision -or $ProductRevision -cnotmatch '^[a-f0-9]{40}$'){
  throw 'Specify ExpectedTarget and the exact ProductRevision from the release receipt'
}
$direct=$PSBoundParameters.ContainsKey('PreviousBase')
if($direct -and ($Forward -or $PreviousBase -cne '2.7.65' -or $ExpectedTarget -cne '2.8.0')){
  throw 'PreviousBase only selects the direct 2.7.65 to 2.8.0 test and cannot be combined with Forward'
}
$repo=Split-Path -Parent $PSScriptRoot
$node=(Get-Command -Name node.exe -CommandType Application -ErrorAction Stop|Select-Object -First 1).Source
$operator=[IO.Path]::Combine($GuestCheckout,'scripts\Test-DesktopUnattended.ps1')
$holder=$null
$priorTools=$env:EDITORLM_TEST_WSL_TOOLS
$started=$false
$logged=$false
$priorDistro=$env:EDITORLM_TEST_WSL_DISTRO
function Confirm-LinkedQaPath([string]$Directory) {
  if($Directory -cnotmatch '^[a-zA-Z]:\\' -or $Directory -match 'Dropbox|OneDrive|Google Drive' -or
     $Directory.Substring(2).Contains(':') -or [IO.Path]::GetFullPath($Directory) -cne $Directory -or
     [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Directory)).DriveType -ne 'Fixed'){throw 'Expected local worktree'}
  $parent=[IO.Path]::GetPathRoot($Directory)
  foreach($part in $Directory.Substring($parent.Length).Split([char]92)) {
    if(!$part -or $part -match '[. ]$'){throw 'Non-canonical worktree'}
    $parent=Join-Path $parent $part
    $entry=Get-Item -Force -LiteralPath $parent
    if(!$entry.PSIsContainer -or $entry.LinkType -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe worktree'}
  }
}
function Confirm-LinkedSources {
  $common=$null
  foreach($dir in @($repo,$GuestCheckout)) {
    Confirm-LinkedQaPath $dir
    $expected=if($dir -ceq $repo){$state.revision}else{$GuestRevision}
    $top=git -C $dir rev-parse --show-toplevel
    if($LASTEXITCODE -or $top.Replace('/','\') -cne $dir){throw 'Not a checkout root'}
    if((git -C $dir rev-parse HEAD) -cne $expected -or $LASTEXITCODE){throw 'Wrong HEAD'}
    $other=git -C $dir rev-parse --path-format=absolute --git-common-dir
    if(!$other -or $LASTEXITCODE -or ($common -and $common -cne $other)){throw 'Unrelated worktree'}
    $common=$other
    $dirty=git -C $dir --no-optional-locks status --porcelain --untracked-files=all
    if($dirty -or $LASTEXITCODE){throw 'QA requires clean worktrees'}
  }
  if((Get-Item -LiteralPath $operator).LinkType -or (Get-Item -LiteralPath (Split-Path -Parent $operator)).LinkType){
    throw 'Unexpected guest launcher'
  }
}
function Get-LinkedId([string]$Line,[string]$Base,[string]$Label) {
  $pattern='^Test report: '+[regex]::Escape($Base)+'\\test-reports\\(\d{4}-\d\d-\d\d)\\(\d{6}-'+$Label+'-[a-zA-Z0-9_-]{6})$'
  if($Line -cnotmatch $pattern){throw 'Missing new report'}
  return $Matches[1]+'/'+$Matches[2]
}
function Invoke-LinkedReport([string]$Label,[string[]]$Options) {
  $ErrorActionPreference='Continue'
  $lines=@(& $node scripts/test-report.cjs $Label node @Options 2>&1)
  $code=$LASTEXITCODE
  $ErrorActionPreference='Stop'
  $id=Get-LinkedId $lines[0].ToString() $repo $Label
  Write-Host "QA $id"
  return [pscustomobject]@{id=$id;ok=($code -eq 0);code=$code}
}
function Confirm-LinkedInputs {
  $state.phase='preflight'
  try {
    $env:EDITORLM_QA_SEQUENCE=ConvertTo-Json -InputObject $state -Depth 5 -Compress
    $run=Invoke-LinkedReport 'desktop-qa-preflight' @('desktop/test/qa-sequence.cjs')
  } finally { $env:EDITORLM_QA_SEQUENCE=$null }
  if(!$run.ok){throw 'Source, guest checkout or release inputs do not match the requested update'}
  $file=Join-Path $repo ('test-reports\'+$run.id+'\sequence.json')
  $proof=Get-Content -LiteralPath $file -Raw -Encoding UTF8|ConvertFrom-Json
  if($proof.runId -cne $run.id -or $proof.schema -cne 'editorlm.qa.desktop.sequence.v1' -or
      $proof.phase -cne 'preflight' -or $proof.result -cne 'ready' -or
      $proof.guestRevision -cne $GuestRevision -or $proof.revision -cne $state.revision -or
      ($direct -and $proof.base -cne $PreviousBase) -or
      $proof.target -cne $ExpectedTarget -or $proof.productRevision -cne $ProductRevision){
    throw 'Preflight identity mismatch'
  }
  $state.preflight=$run.id
  $state.preflightSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
  return $proof
}
function Confirm-LinkedStage([string]$Phase) {
  Confirm-LinkedSources
  $state.phase=$Phase
  try {
    $env:EDITORLM_QA_SEQUENCE=ConvertTo-Json -InputObject $state -Depth 5 -Compress
    $run=Invoke-LinkedReport 'desktop-qa-sequence' @('desktop/test/qa-sequence.cjs')
  } finally { $env:EDITORLM_QA_SEQUENCE=$null }
  $file=Join-Path $repo ('test-reports\'+$run.id+'\sequence.json')
  $out=Get-Content -LiteralPath $file -Raw -Encoding UTF8|ConvertFrom-Json
  if($out.runId -cne $run.id -or $out.schema -cne 'editorlm.qa.desktop.sequence.v1'){throw 'Sequence identity'}
  $script:logged=$true
  if($out.phase -cne $Phase -or !$out.digest -or $out.digest -cnotmatch '^[0-9a-f]{64}$' -or
    $out.revision -cne $state.revision -or $out.guestRevision -cne $GuestRevision -or
    $out.base -cne $inputs.base -or $out.target -cne $inputs.target -or
    $out.baseRevision -cne $inputs.baseRevision -or $out.productRevision -cne $ProductRevision){throw 'Incomplete QA chain'}
  # Keep both the runner and sequence failed for the welcome-tab case.
  # Only that exact complete failure permits an independent Relaunch.
  $allowIndependent=$Phase -ceq 'offline' -and $run.code -eq 1 -and
    !$out.PSObject.Properties['reason'] -and $out.result -ceq 'failed' -and
    $out.offline -ceq 'failed' -and $out.restore -ceq 'failed-welcome-over-source'
  if(!$allowIndependent -and (!$run.ok -or $out.result -ceq 'failed')){
    throw 'Sequence remains failed'
  }
  $state.confirmed+=@($out.digest)
  return $out
}
function Start-LinkedTools {
  # Launch only AFTER the slow expiry experiment. Never share or reuse a cache.
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$node
  $psi.Arguments='scripts/test-report.cjs desktop-qa-cache node scripts/test-desktop-registration-qa.cjs --prepare-tools'
  $psi.WorkingDirectory=$GuestCheckout
  $psi.UseShellExecute=$false
  $psi.CreateNoWindow=$true
  $psi.RedirectStandardOutput=$true
  $psi.RedirectStandardError=$true
  $psi.RedirectStandardInput=$true
  $psi.StandardErrorEncoding=[Text.Encoding]::UTF8
  $psi.StandardOutputEncoding=[Text.Encoding]::UTF8
  $script:holder=[Diagnostics.Process]::Start($psi)
  $line=$holder.StandardOutput.ReadLineAsync()
  $header=$holder.StandardError.ReadLineAsync()
  if(!$header.Wait(30000)){throw 'Cache report timed out'}
  $state.cache=Get-LinkedId $header.Result $GuestCheckout 'desktop-qa-cache'
  if(!$line.Wait(420000) -or !$line.Result -or $line.Result -cnotmatch '^EDITORLM_TEST_WSL_TOOLS=(/tmp/elm-auth-qa-[a-z0-9_-]{8,40})$'){
    throw 'No private WSL cache'
  }
  $env:EDITORLM_TEST_WSL_TOOLS=$Matches[1]
  $script:clock=[Diagnostics.Stopwatch]::StartNew()
}

function Invoke-LinkedGuest([string]$Mode) {
  $script:logged=$false
  $state.phase=$Mode
  Confirm-LinkedSources
  if($Mode -cne 'relaunch' -and ($holder.HasExited -or $clock.Elapsed.TotalMinutes -gt 24)){
    throw 'Missing one-use cache or too little time left'
  }
  $params=@{Mode=$Mode}
  if(!$Forward){$params.PreviousBase=$pair.base}
  if($Mode -cne 'check'){$params.Credential=$Credential;$params.NewGuest=$true}
  $reports=[Collections.Generic.List[string]]::new()
  $status='ok'
  try {
    & $operator @params 6>&1 | ForEach-Object {
      if($_ -is [Management.Automation.InformationRecord] -and $_.ToString().StartsWith('Test report: ')){
        $reports.Add($_.ToString())
      }
    }
    if($LASTEXITCODE -ne 0){throw 'Guest operator exit'}
  } catch {
    if($Mode -cne 'offline' -or $_.Exception.Message -cne 'Desktop QA failed. See unattended-desktop.json.'){throw 'Guest operator failed'}
    # Only the independent verifier may allow another guest after this error.
    $status='restore-candidate'
  }
  if($reports.Count -ne 2){throw 'Missing guest reports'}
  $local=Get-LinkedId $reports[0] $GuestCheckout 'desktop-qa-local'
  $summary=Get-LinkedId $reports[1] $GuestCheckout 'desktop-qa-summary'
  $state[$Mode]=@{local=$local;summary=$summary;status=$status}
  Write-Host "QA $local $summary"
  if($Mode -ceq 'offline'){
    if(!$holder.WaitForExit(35000) -or $holder.ExitCode -ne 0){throw 'Guest cache cleanup failed'}
    $env:EDITORLM_TEST_WSL_TOOLS=$null
  }
  if($Mode -cne 'check'){
    $record=Join-Path $GuestCheckout ('test-reports\'+$local+'\machine.json')
    Confirm-LinkedQaPath (Split-Path -Parent $record)
    if((Get-Item -LiteralPath $record).LinkType){throw 'Linked machine record'}
    $machine=Get-Content -Raw -LiteralPath $record -Encoding UTF8|ConvertFrom-Json
    $tmp=Join-Path $env:LOCALAPPDATA 'Temp'
    if($machine.Name -cnotmatch '^EditorLM-UpdateQA-[0-9a-f]{12}$' -or $machine.runId -cne $local -or
       $machine.root -cne (Join-Path $tmp $machine.Name) -or $machine.disk -cne (Join-Path $machine.root 'profile.vhdx') -or
       (Test-Path -LiteralPath $machine.root) -or
       @(Get-VM -ErrorAction Stop|Where-Object { $_.Id -eq [guid]$machine.Id -or $_.Name -eq $machine.Name }).Count){
      throw 'Guest ownership or cleanup not confirmed'
    }
  }
  return Confirm-LinkedStage $Mode
}
Push-Location -LiteralPath $repo
try {
  if($repo -eq $GuestCheckout -or $env:EDITORLM_TEST_REPORT -or $env:EDITORLM_QA_SEQUENCE){throw 'Dedicated run required'}
  $state=[ordered]@{started=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();forward=$Forward.IsPresent;
    revision=(git rev-parse HEAD);guestRoot=$GuestCheckout;guestRevision=$GuestRevision;confirmed=@();
    expectedTarget=$ExpectedTarget;productRevision=$ProductRevision}
  if($direct){$state.previousBase=$PreviousBase}
  Confirm-LinkedSources
  $inputs=Confirm-LinkedInputs
  if(!$PrepareAndRun){Write-Output $inputs;return}
  Confirm-LinkedSources
  if($Credential -isnot [pscredential] -or $Credential.UserName -cne 'Tester' -or $priorTools -or
     ($priorDistro -and $priorDistro -cne 'Ubuntu-22.04')){throw 'Expected authorized temporary lab context without a shared cache'}
  $env:EDITORLM_TEST_WSL_DISTRO='Ubuntu-22.04'
  $started=$true
  $state.phase='journey'
  $choice=if($Forward){'--with-forward'}else{'--with-client'}
  $journeyArgs=@('scripts/test-desktop-registration-journey.cjs','--prepare-and-run',$choice)
  if($direct){$journeyArgs+=@('--previous-base',$PreviousBase)}
  $linked=Invoke-LinkedReport 'desktop-qa-linked' $journeyArgs
  $state.journey=$linked.id
  if(!$linked.ok){throw 'Registration or transfer failed'}
  $pair=Confirm-LinkedStage 'journey'
  $logged=$false
  $state.phase='check'
  Start-LinkedTools
  $null=Invoke-LinkedGuest 'check'
  $offline=Invoke-LinkedGuest 'offline'
  if($offline.result -ceq 'failed'){Write-Host 'Automatic restore failed. A separate Relaunch test cannot clear that result.'}
  $final=Invoke-LinkedGuest 'relaunch'
  if($final.result -cne 'passed-local'){throw 'Desktop sequence failed'}
  Write-Output $final
} catch {
  if($started -and !$logged) {
    # Keep identifiers for the failed invocation without copying any child
    # diagnostics or trusting incomplete evidence as a passed step.
    $state.interrupted=$true
    try {
      $env:EDITORLM_QA_SEQUENCE=ConvertTo-Json -InputObject $state -Depth 5 -Compress
      $null=Invoke-LinkedReport 'desktop-qa-sequence' @('desktop/test/qa-sequence.cjs')
    } finally {$env:EDITORLM_QA_SEQUENCE=$null}
  }
  throw
} finally {
  $env:EDITORLM_TEST_WSL_TOOLS=$priorTools
  $env:EDITORLM_TEST_WSL_DISTRO=$priorDistro
  Pop-Location
  if($holder) {
    # No deletion or forced process termination. On cancellation the existing
    # holder owns cleanup of its unique cache through its 30-minute deadline.
    try {
      $holder.StandardInput.Close()
      if(!$holder.WaitForExit(1860000) -or $holder.ExitCode -ne 0){throw 'Cache cleanup or use was not confirmed'}
    } finally {$holder.Dispose()}
  }
}
