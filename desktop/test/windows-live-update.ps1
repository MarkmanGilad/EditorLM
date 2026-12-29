# Run in a disposable Windows guest with the released app already signed in.
# Pipe the objects to the host's dated test report. No UI actions or file writes:
# the operator clicks Download and Save, quit and install in the running editor.
# In the synthetic work\sample.md type the marker below WITHOUT saving it.
# For the forward test keep the built-in Markdown preview open alongside its
# source. Both tabs should show the same pending edit before confirmation.
# From is the installed base. If a newer component is already active, pass
# its exact version in FromComponent. Verify both before starting Setup.
# Run cancellations separately. Any return to idle invalidates this trial.
# Do not use the entry-point fixture or a manually launched copy of Setup here.
param(
  [Parameter(Mandatory)][string]$Project,
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$From,
  [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$To,
  [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$InstallerSha256,
  [Parameter(Mandatory)][ValidateSet('installed','development')][string]$Updater,
  [ValidateRange(30,3600)][int]$Seconds=1200,
  [ValidatePattern('^\d+\.\d+\.\d+$')][string]$FromComponent
)
$ErrorActionPreference='Stop'
$homeDir=Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop'
$data=Join-Path $env:APPDATA 'EditorLM'
$access=Join-Path $homeDir 'resources\app\out\editorlm-access'
$extension=Join-Path $homeDir 'resources\app\extensions\editorlm\package.json'
$registration='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{B0FB4598-7FB1-4884-9D7B-BA05A9DDACC7}_is1'
$setup="EditorLM-Setup-$To.exe"
$file=Join-Path $env:USERPROFILE "Downloads\EditorLM Updates\$setup"
$work=Join-Path $Project 'work\sample.md'
$marker='unsaved from the editor before update'
$preserve=@('sources\example.txt','.editorlm\skills\user\qa-test\SKILL.md')
function Get-FixtureHashes {
  foreach($rel in $preserve){ (Get-FileHash -LiteralPath (Join-Path $Project $rel) -Algorithm SHA256).Hash }
}
function Get-InstalledVersion([string]$path){
  try{(Get-Content -LiteralPath $path -Raw |ConvertFrom-Json).version}catch{return $null}
}
function Get-UpdateStatus {
  # Use only the running editor's own authenticated, read-only status route.
  $ids=@(Get-Process -Name EditorLM -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -eq (Join-Path $homeDir 'EditorLM.exe')
  } | Select-Object -ExpandProperty Id)
  $sessions=@(Get-ChildItem -LiteralPath $data -File -Filter 'session-*.json' | Where-Object {
    $_.Length -le 512 -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
      $_.BaseName -match '^session-([0-9]+)$' -and [int]$Matches[1] -in $ids
  })
  if($sessions.Count -ne 1){return}
  try {
    $session=Get-Content -Raw -LiteralPath $sessions[0].FullName | ConvertFrom-Json
    if($session.secret -cnotmatch '^[0-9a-f]{64}$' -or $session.port -notmatch '^[0-9]{1,5}$' -or
       [int]$session.port -lt 1 -or [int]$session.port -gt 65535){return}
    $q=[Net.HttpWebRequest]::CreateHttp('http://127.0.0.1:'+[int]$session.port+'/update-status')
    $q.Proxy=$null
    $q.AllowAutoRedirect=$false
    $q.Timeout=1200
    $q.ReadWriteTimeout=1200
    $q.Method='POST'
    $q.ContentLength=0
    $q.Headers['Authorization']='Bearer '+$session.secret
    $response=$q.GetResponse()
    try{
      $reader=[IO.StreamReader]::new($response.GetResponseStream())
      try{$status=$reader.ReadToEnd() | ConvertFrom-Json}finally{$reader.Dispose()}
    }finally{$response.Dispose()}
    if($status.currentVersion){
      [pscustomobject]@{id=[int]$sessions[0].BaseName.Substring(8);status=$status}
    }
  }catch{return} # expected while the app exits and reopens
}
$effective=if($FromComponent){$FromComponent}else{$From}
if($FromComponent -and [version]$FromComponent -le [version]$From){throw 'Expected a component newer than the installed base'}
$watch=[diagnostics.stopwatch]::StartNew()
function Write-Stage([string]$stage,[bool]$passed=$false){
  [pscustomobject]@{stage=$stage;from=$From;effective=$effective;to=$To;updater=$Updater;ms=$watch.ElapsedMilliseconds;
    utc=[DateTime]::UtcNow.ToString('o');passed=$passed}
}
if([version]$To -le [version]$effective -or (Test-Path -LiteralPath $file) -or
   !(Test-Path -LiteralPath (Join-Path $Project '.editorlm\PROJECT_MAP.md')) -or
   !(Test-Path -LiteralPath (Join-Path $data 'desktop-account.bin'))){throw 'Start in the test project before downloading the upgrade'}
$original=[IO.File]::ReadAllText($work)
if(!$original.StartsWith('# Update acceptance') -or $original.Contains($marker)){throw 'Need the clean, synthetic update fixture'}
$before=@(Get-FixtureHashes)
$versionFile=Join-Path $access 'product-version.json'
$first=Get-UpdateStatus
if(!$first -or $first.status.currentVersion -ne $effective -or $first.status.availableVersion -ne $To -or
   (($FromComponent -or $first.status.baseVersion) -and $first.status.baseVersion -ne $From) -or
   $first.status.componentUpdate -or
   $first.status.busy -or $first.status.installerReady -or (Get-InstalledVersion $versionFile) -ne $From -or
   (Get-InstalledVersion $extension) -ne $From -or (Get-ItemPropertyValue -LiteralPath $registration -Name DisplayVersion) -ne $From){
  throw 'Open the old editor, sign in and wait for the selected upgrade offer'
}
$stage='offered'
Write-Stage $stage
$emptySince=$null
while($watch.Elapsed.TotalSeconds -lt $Seconds){
  $current=Get-UpdateStatus
  $status=$current.status
  if($stage -in 'offered','downloading','verified','opening'){
    if($current -and $current.id -ne $first.id){throw 'The old workbench restarted before launching Setup'}
    if($status.busy -and !$status.phase){
      if($null -eq $emptySince){$emptySince=$watch.ElapsedMilliseconds}
      if($watch.ElapsedMilliseconds-$emptySince -gt 3000){throw 'The editor is busy with no live update window'}
    }else{$emptySince=$null}
    if($stage -eq 'offered' -and $status.phase -eq 'downloading' -and $status.percent -gt 0 -and $status.percent -lt 100){
      $stage='downloading'
      Write-Stage $stage
    }
    if($stage -eq 'downloading' -and $status.phase -eq 'verified' -and $status.installerReady){
      if([IO.File]::ReadAllText($work) -ne $original){throw 'Work was saved before confirmation'}
      if(!(Get-Content -LiteralPath $file -Stream Zone.Identifier | Where-Object {$_ -match '^ZoneId=[34]$'}) -or
         (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $InstallerSha256){throw 'Unverified download or missing Internet zone'}
      $stage='verified'
      Write-Stage $stage
    }
    if($stage -eq 'verified' -and $current -and (!$status.busy -or $status.phase -eq 'failed')){
      throw 'Update stopped after verification. Check saving and confirmation before retrying.'
    }
    if($stage -eq 'verified' -and $status.phase -in 'opening','waitingWindows'){
      if(![IO.File]::ReadAllText($work).Contains($marker)){throw 'The editor did not save the pending edit before launch'}
      $stage='opening'
      Write-Stage $stage
    }
    $process=Get-CimInstance Win32_Process -Filter "Name='$setup'" | Where-Object {
      $_.ExecutablePath -eq $file -and $_.CommandLine -match '(?:^|\s)/EDITORLMUPDATE=1(?:\s|$)' -and $_.CommandLine -match '(?:^|\s)/SILENT(?:\s|$)'
    }
    if($process){
      if($stage -ne 'opening'){throw 'An installer ran without the complete in-editor confirmation sequence'}
      $stage='installing'
      Write-Stage $stage
    }elseif($stage -eq 'opening' -and $current -and (!$status.busy -or $status.phase -eq 'failed')){
      throw 'Windows did not start the installer after confirmation'
    }
  }elseif($stage -eq 'installing'){
    if(!(Get-Process -Id $first.id -ErrorAction SilentlyContinue)){
      $stage='exited'
      Write-Stage $stage
    }
  }elseif($stage -eq 'exited' -and $current -and $current.id -ne $first.id -and $status.currentVersion -eq $To -and
          !(Get-Process -Name "EditorLM-Setup-$To" -ErrorAction SilentlyContinue)){
    if((Get-InstalledVersion $versionFile) -ne $To -or (Get-InstalledVersion $extension) -ne $To -or
        (Get-ItemPropertyValue -LiteralPath $registration -Name DisplayVersion) -ne $To){throw 'Inconsistent installed version'}
    if(![IO.File]::ReadAllText($work).Contains($marker) -or (Compare-Object $before @(Get-FixtureHashes) -SyncWindow 0) -or
       !(Test-Path -LiteralPath (Join-Path $data 'desktop-account.bin')) -or
       !(Test-Path -LiteralPath (Join-Path $Project '.editorlm\PROJECT_MAP.md'))){throw 'The installation lost fixture data or account state'}
    Write-Stage 'reopened' $true
    return
  }
  Start-Sleep -Milliseconds 400
}
throw "Live update timed out at $stage"
