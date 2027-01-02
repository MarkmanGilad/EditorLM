# Host only. Use scripts/test-report.cjs, a new disconnected differencing-disk
# guest with a dedicated Tester profile, and a separately pinned local QA setup.
# Never run against a user's VM, a connected desktop or an on-disk download.
# The caller owns the disposable VM and its media directory until teardown.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$VmRecord,
 [Parameter(Mandatory)][string]$VMName,
 [Parameter(Mandatory)][guid]$VMId,
 [Parameter(Mandatory)][PSCredential]$Credential,
 [Parameter(Mandatory)][string]$Base,
 [Parameter(Mandatory)][string]$Target,
 [Parameter(Mandatory)][string]$Installer,
 [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$InstallerSha256,
 [Parameter(Mandatory)][string]$Agents,
 [string]$RegistrationContract, [string]$RegistrationSha256, [switch]$StageOnly,
 [object]$PreviousAccess, [switch]$NativeRelaunch, [string]$HostDigest, [switch]$MeasureStartup, [switch]$SyntheticAccount,
 [object]$LabCore, [string]$LabVsix, [switch]$InspectInventory
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$repo=(Get-Item -LiteralPath $PSScriptRoot).Parent.Parent.FullName
$revision=(git -C $repo rev-parse HEAD)
$report=(Get-Item -LiteralPath $env:EDITORLM_TEST_REPORT)
if(!$report.PSIsContainer -or $report.LinkType -or $report.FullName -match 'Dropbox' -or
   $report.FullName -notmatch '\\test-reports\\\d{4}-\d\d-\d\d\\\d{6}-[\w-]+$' -or $revision -notmatch '^[0-9a-f]{40}$'){throw 'Expected an isolated dated report'}
$outFile=Join-Path $report.FullName 'windows-isolated-update.json'
if(Test-Path -LiteralPath $outFile){throw 'Report already exists'}
$runId=$report.Parent.Name+'/'+$report.Name
$summary=[ordered]@{runId=$runId;schema='editorlm.qa.windows.update.v1';revision=$revision;base=$Base;target=$Target;installerSha256=$InstallerSha256.ToLowerInvariant()
 result='failed';localOnly=$true;registrationEvidence='missing';liveRegistration=$false;liveUpdate=$false;windowsPromptTested=$false;details=@{checks=@{}}}
function Assert-LabUpdateVM {
  $vm=Get-VM -Id $VMId
  $disk=@(Get-VMHardDiskDrive -VM $vm)
  $links=@(Get-VMNetworkAdapter -VM $vm)
  if($vm.Name -cne $VMName -or $vm.Id -ne $VMId -or $vm.State -ne 'Running' -or
     $vm.ConfigurationLocation -ne (Join-Path $expectedRoot $VMName) -or
     $disk.Count -ne 1 -or $disk[0].Path -ne $record.disk -or
     @($links|Where-Object {$_.SwitchName}).Count){throw 'Unexpected VM identity, disk or network'}
  $d=Get-VHD -Path $record.disk
  if($d.VhdType -ne 'Differencing' -or $d.ParentPath -ne $record.parent -or $d.Path -ne $record.disk -or [string]$d.DiskIdentifier -cne $record.diskId -or $vm.Notes -cne ('EditorLM offline QA '+$runId) -or @(Get-VMSnapshot -VM $vm).Count){throw 'Requires the nominated disposable disk'}
}
function Test-LabExitSuccess($code) {
  return ($code -is [int] -or $code -is [long]) -and $code -eq 0
}
function Get-LabSha([string]$file) {
  $h=[Security.Cryptography.SHA256]::Create()
  $s=[IO.File]::OpenRead($file)
  try{[BitConverter]::ToString($h.ComputeHash($s)).Replace('-','').ToLowerInvariant()}finally{$s.Dispose();$h.Dispose()}
}
# Local, read-only diagnostic references. Only member paths and their hashes
# reach the disconnected guest. No VSIX is installed or staged by this step.
function Get-LabInventoryReference([string]$Version) {
 $entry=switch -CaseSensitive ($Version){
  '2.7.65' {@('e96385aa',22262499,818,'ccb04635356d652794b1a1133ad5c99814d5b281e68a54357804bf59373b996b')}
  '2.8.0'  {@('c2b5ea43',23097779,856,'96e21e429a58e79532a16fc5926ab8c5be2728ca8821e08e597f39958adb0acb')}
  default {throw 'Unknown inventory reference'}
 }
 $file=$env:LOCALAPPDATA
 foreach($part in @('EditorLM','Development','Candidates',($Version+'-'+$entry[0]),'shared',('editorlm-'+$Version+'.vsix'))){
  $file=Join-Path $file $part
  if((Get-Item -LiteralPath $file).LinkType){throw 'Linked inventory reference'}
 }
 if((Get-Item -LiteralPath $file).Length -ne $entry[1] -or (Get-LabSha $file) -cne $entry[3]){throw 'Invalid inventory reference'}
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $zip=[IO.Compression.ZipFile]::OpenRead($file)
 $hash=[Security.Cryptography.SHA256]::Create()
 $rows=[Collections.Generic.List[string]]::new()
 try{
  if($zip.Entries.Count -ne $entry[2]+2){throw 'Unexpected VSIX length'}
  foreach($item in $zip.Entries){
   if($item.FullName -cin @('[Content_Types].xml','extension.vsixmanifest')){continue}
   if(!$item.FullName.StartsWith('extension/',[StringComparison]::Ordinal) -or $item.Length -gt 64MB){throw 'Unexpected VSIX entry'}
   $stream=$item.Open()
   try{$sum=[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}finally{$stream.Dispose()}
   $rows.Add($sum+' '+$item.FullName.Substring(10))
  }
 }finally{$hash.Dispose();$zip.Dispose()}
 if($rows.Count -ne $entry[2] -or (Get-LabSha $file) -cne $entry[3]){throw 'Inventory reference changed'}
 $bytes=[Text.Encoding]::UTF8.GetBytes(($rows -join [char]10))
 $buffer=[IO.MemoryStream]::new()
 try{
  $gzip=[IO.Compression.GZipStream]::new($buffer,[IO.Compression.CompressionMode]::Compress,$true)
  try{$gzip.Write($bytes,0,$bytes.Length)}finally{$gzip.Dispose()}
  [Convert]::ToBase64String($buffer.ToArray())
 }finally{$buffer.Dispose()}
}
$labSession=$null
try {
 if($NativeRelaunch -and ($StageOnly -or $RegistrationContract -or $RegistrationSha256)){
   throw 'Installer-only checks never use a registration receipt or a staged guest'
 }
 if($RegistrationContract -or $RegistrationSha256){
   $summary.registrationEvidence='invalid'
   if(!$RegistrationContract -or !$RegistrationSha256){throw 'Incomplete independent evidence'}
   $verified=node (Join-Path $PSScriptRoot 'offline-update-contract.cjs') $RegistrationContract $RegistrationSha256 $revision
   if($LASTEXITCODE -ne 0 -or $verified -cne 'verified-independent'){throw 'Invalid or unrelated independent evidence'}
   $summary.registrationEvidence='verified-independent'
 }
 if($SyntheticAccount){
   if($MeasureStartup -or $NativeRelaunch -or $StageOnly -or $summary.registrationEvidence -cne 'verified-independent'){
     throw 'Synthetic billing status requires a separate full offline run and independent registration'
   }
   $summary['accountScenario']='loopback-fixture'
 }
 if($MeasureStartup -and ($NativeRelaunch -or $StageOnly -or $summary.registrationEvidence -cne 'verified-independent')){
   throw 'Startup diagnostics require independent registration and a new full offline run'
 }
 if($InspectInventory){
  if($Base -cne '2.7.65' -or $Target -cne '2.8.0' -or $StageOnly -or $NativeRelaunch -or $MeasureStartup -or
     $summary.registrationEvidence -cne 'verified-independent' -or $InstallerSha256 -ine '0c139ef6004d34c2df9affaac9cadc1b20991065f2b38ed2b99541c3eb673e82'){
   throw 'Unexpected inventory scenario'
  }
  $summary['inspectInventory']=$true
 }
 $versionRx='^(0|[1-9][0-9]{0,7})(\.(0|[1-9][0-9]{0,7})){2}$'
 if($Base -notmatch $versionRx -or $Target -notmatch $versionRx -or [version]$Base -ge [version]$Target){throw 'Expected a forward version pair'}
 if($VmRecord -cne (Join-Path $report.FullName 'ready.json')){throw 'A new guest record in this run is required'}
 foreach($name in @('machine.json','ready.json','guest-setup.json')){
  $item=Get-Item -LiteralPath (Join-Path $report.FullName $name)
  if($item.LinkType -or $item.PSIsContainer -or $item.Length -gt 8192){throw 'Invalid guest evidence'}
 }
 $record=Get-Content -LiteralPath $VmRecord -Raw -Encoding UTF8|ConvertFrom-Json
 $created=Get-Content -LiteralPath (Join-Path $report.FullName 'machine.json') -Raw -Encoding UTF8|ConvertFrom-Json
 $prepared=Get-Content -LiteralPath (Join-Path $report.FullName 'guest-setup.json') -Raw -Encoding UTF8|ConvertFrom-Json
 foreach($key in @('Name','Id','root','disk','diskId','parent','setupSha256','runId')){
  if(!$created.$key -or $created.$key -cne $record.$key){throw 'New guest and creation record do not match'}
 }
 if($record.runId -cne $runId -or $prepared.runId -cne $runId -or
    $prepared.schema -cne 'editorlm.qa.windows.setup.v1' -or $prepared.base -cne $Base -or
    $prepared.installerSha256 -cne $record.setupSha256 -or $record.setupSha256 -cnotmatch '^[0-9a-f]{64}$' -or
    $prepared.isolated -isnot [bool] -or !$prepared.isolated -or $prepared.fresh -isnot [bool] -or !$prepared.fresh -or
    !(Test-LabExitSuccess $prepared.exitCode) -or $prepared.timedOut -isnot [bool] -or $prepared.timedOut -or
    ($prepared.elapsedMs -isnot [int] -and $prepared.elapsedMs -isnot [long]) -or $prepared.elapsedMs -le 0 -or $prepared.elapsedMs -gt 600000 -or (Test-Path -LiteralPath (Join-Path $report.FullName 'guest-cleanup.json'))){
    throw 'Only a fresh guest created and verified for this run may be exercised'
 }
 $expectedRoot=Join-Path (Join-Path $env:LOCALAPPDATA 'Temp') $VMName
 if($VMName -cnotmatch '^EditorLM-UpdateQA-[a-f0-9]{12}$' -or
    $record.Name -cne $VMName -or $record.Id -ne $VMId.Guid -or $Credential.UserName -cne 'Tester' -or
    $record.root -ne $expectedRoot -or $record.disk -ne (Join-Path $expectedRoot 'profile.vhdx') -or
    $record.parent -ne 'C:\HyperV\EditorLM-Clean\EditorLM-Clean.vhdx' -or
    $record.guest -cnotmatch '^C:\\Users\\Tester\\AppData\\Local\\Temp\\elm-[A-Za-z0-9]{6}$' -or
    (Get-Item -LiteralPath $record.disk).LinkType -or (Get-Item -LiteralPath $expectedRoot).LinkType){throw 'Not a dedicated isolated update guest'}
 Assert-LabUpdateVM
 $candidate=Get-Item -LiteralPath $Installer
 if($NativeRelaunch){
  $entry=Get-Item -LiteralPath (Join-Path $report.FullName 'unattended-host.json')
  if($entry.LinkType -or $entry.Length -gt 256KB -or $HostDigest -cnotmatch '^[a-f0-9]{64}$' -or
     (Get-LabSha $entry.FullName) -cne $HostDigest){throw 'Unverified installer-only operator'}
  $review=Get-Content -Raw -LiteralPath $entry.FullName -Encoding UTF8|ConvertFrom-Json
  $after=$review.inputs.after
  $relative="EditorLM\Development\Candidates\$Target-$($after.source.Substring(0,8))\windows\EditorLM-Setup-$Target.exe"
  if($review.mode -cne 'relaunch' -or $review.runId -cne $runId -or $review.revision -cne $revision -or
     $review.cleanSource -ne $true -or $review.artifacts -cne 'passed' -or $review.registration.state -cne 'not-run' -or
     $review.inputs.before.version -cne $Base -or $review.inputs.before.sha256 -cne $record.setupSha256 -or
     $after.version -cne $Target -or $after.sha256 -cne $InstallerSha256 -or
     $candidate.FullName -cne (Join-Path $env:LOCALAPPDATA $relative)){throw 'Unmatched installer-only inputs'}
 }
 if($candidate.Name -cne ('EditorLM-Setup-'+$Target+'.exe') -or $candidate.LinkType -or
    $candidate.PSIsContainer -or $candidate.Length -lt 1MB -or $candidate.Length -gt 4GB -or
    $candidate.FullName -match '\\(Downloads|EditorLM Updates)\\' -or
    @(Get-Item -LiteralPath $candidate.FullName -Stream *|Where-Object {$_.Stream -eq 'Zone.Identifier'}).Count -or
    (Get-LabSha $candidate.FullName) -ne $InstallerSha256){throw 'Local pre-authorized QA media only. Refusing a download or digest mismatch.'}
 $source=Join-Path $repo 'desktop\access'
 $agent=(Get-Content -Raw -LiteralPath (Join-Path $source 'agents.json')|ConvertFrom-Json)|Where-Object id -eq 'openai.chatgpt'
 $audio=Get-Content -Raw -LiteralPath (Join-Path $source 'codex-audio.json')|ConvertFrom-Json
 if($agent.version -notmatch $versionRx -or $audio.version -notmatch $versionRx){throw 'Invalid agent pins'}
 $media=[ordered]@{}
 $media[$candidate.Name]=$InstallerSha256.ToLowerInvariant()
 if(!$NativeRelaunch){
  $media['openai.chatgpt-'+$agent.version+'@win32-x64.vsix']=$agent.windows
  $media['openai.codex-audio-'+$audio.version+'.vsix']=$audio.sha256
 }
 if ($LabCore -or $LabVsix) {
  if(!$SyntheticAccount -or !$LabCore -or !$LabVsix -or $Base -cne '2.7.65' -or $Target -cne '2.8.0' -or
     $LabCore.mode -cnotin @('active','retry','expiry') -or $LabCore.version -cne '2.8.1' -or
     ($LabCore.mode -ceq 'expiry' -and !$InspectInventory) -or
     (Split-Path -Leaf $LabVsix) -cne 'editorlm-2.8.1.vsix' -or $LabVsix -match 'Dropbox' -or
     (Get-Item -LiteralPath $LabVsix).LinkType -or (Get-Item -LiteralPath $LabVsix).Length -ne $LabCore.bytes -or
     $LabCore.vsixSha256 -cnotmatch '^[a-f0-9]{64}$' -or
     @(Get-Item -LiteralPath $LabVsix -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count) {throw 'Invalid core experiment'}
  $summary['labCore']=$LabCore
  $media['editorlm-2.8.1.vsix']=$LabCore.vsixSha256
 }
 $labSession=New-PSSession -VMId $VMId -Credential $Credential
 $lab=Invoke-Command -Session $labSession -ArgumentList $record.guest,$Base,([bool]$StageOnly),$runId,$VMId.Guid,$record.diskId -ScriptBlock {
  param($folder,$base,$preflight,$run,$identity,$disk)
  $ErrorActionPreference='Stop'
  $machine=Get-CimInstance -ClassName Win32_ComputerSystem
  if($machine.Model -ne 'Virtual Machine' -or $machine.Manufacturer -ne 'Microsoft Corporation' -or
     $env:USERNAME -cne 'Tester' -or $env:USERPROFILE -ne 'C:\Users\Tester' -or
     @(Get-Process -Name EditorLM,VSCodium,node,setup,'EditorLM-Setup*' -ErrorAction SilentlyContinue).Count -or
     @( [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback'}).Count){throw 'Disconnected idle Tester guest required'}
  $folder=Get-Item -LiteralPath $folder
  if($folder.LinkType -or $folder.Parent.FullName -ne (Join-Path $env:LOCALAPPDATA 'Temp') -or $folder.Parent.LinkType -or
     [IO.DriveInfo]::new('C:\').AvailableFreeSpace -lt 10GB -or
     (Test-Path -LiteralPath (Join-Path $env:APPDATA 'EditorLM\desktop-account.bin'))){throw 'Unsafe temporary profile or insufficient space'}
  $app=Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop\resources\app'
  if((Get-Content -Raw -LiteralPath (Join-Path $app 'out\editorlm-access\product-version.json')|ConvertFrom-Json).version -ne $base){throw 'Installed base mismatch'}
  $marker=Get-Item -LiteralPath (Join-Path $folder.FullName 'new-lab.json')
  if($marker.LinkType -or $marker.Length -gt 1024){throw 'Unexpected isolated guest marker'}
  $guest=Get-Content -LiteralPath $marker.FullName -Raw -Encoding UTF8|ConvertFrom-Json
  if($guest.runId -cne $run -or $guest.id -cne $identity -or $guest.diskId -cne $disk){throw 'The guest is not owned by this run'}
  $assets=Join-Path $folder.FullName 'offline-qa-media'
  if(!(Test-Path -LiteralPath $assets)){New-Item -ItemType Directory -Path $assets|Out-Null}
  if((Get-Item -LiteralPath $assets).LinkType){throw 'Invalid media directory'}
  $unique=if(!$preflight){New-Item -ItemType Directory -Path (Join-Path $folder.FullName ('upd-'+[guid]::NewGuid().ToString('N').Substring(0,10)))}
  [pscustomobject]@{assets=$assets;dir=$unique.FullName}
 }
 foreach($name in $media.Keys){
  $inputFile=if($name -eq $candidate.Name){$candidate.FullName}elseif($LabCore -and $name -ceq 'editorlm-2.8.1.vsix'){$LabVsix}else{Join-Path $Agents $name}
  if((Get-LabSha $inputFile) -ne $media[$name]){throw 'Input does not match the independently pinned hash'}
  $dest=Join-Path $lab.assets $name
  $exists=Invoke-Command -Session $labSession -ArgumentList $dest -ScriptBlock {param($f);Test-Path -LiteralPath $f}
  if(!$exists){Copy-Item -ToSession $labSession -LiteralPath $inputFile -Destination $dest}
  Invoke-Command -Session $labSession -ArgumentList $dest,$media[$name] -ScriptBlock {
   param($f,$expected)
   $ErrorActionPreference='Stop'
   if((Get-Item -LiteralPath $f).LinkType -or (Get-FileHash -LiteralPath $f).Hash -ne $expected -or
      ($f.EndsWith('.exe') -and @(Get-Item -LiteralPath $f -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count)){throw 'Unsafe or unmatched guest media'}
  }
  Write-Host ('Verified isolated input '+$name)
 }

 if($StageOnly){$summary.result='prepared';return}
 if(!$lab.dir -or (Split-Path -Parent $lab.dir) -cne $record.guest -or (Split-Path -Leaf $lab.dir) -cnotmatch '^upd-[a-f0-9]{10}$'){throw 'Stage creation mismatch'}
 $pins=[ordered]@{}
 foreach($item in Get-ChildItem -LiteralPath $source -File|Where-Object {$_.Extension -in @('.js','.cjs','.html','.json','.css')}){
  $hash=[Security.Cryptography.SHA256]::Create()
  try{$pins[$item.Name]=[BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.File]::ReadAllText($item.FullName).Replace(([string][char]13+[char]10),[string][char]10)))).Replace('-','').ToLowerInvariant()}
  finally{$hash.Dispose()}
 }
 $config=[ordered]@{runId=$runId;vmId=$VMId.Guid;diskId=$record.diskId;base=$Base;target=$Target;sha256=$InstallerSha256.ToLowerInvariant();source=$pins;revision=$revision}
 if($NativeRelaunch){$config.nativeRelaunch=$true}
 if($MeasureStartup){$config.measureStartup=$true}
 if($SyntheticAccount){$config.syntheticAccount=$true}
 if($LabCore){$config.labCore=$LabCore}
 if($InspectInventory){
  $config.inventoryReferences=[ordered]@{before=(Get-LabInventoryReference $Base);after=(Get-LabInventoryReference $Target)}
 }
 if($PreviousAccess){
  foreach($prop in $PreviousAccess.PSObject.Properties) {
   if($prop.Name -cnotmatch '^[a-z0-9.-]+[.](js|cjs|html|json|css)$' -or $prop.Value -cnotmatch '^[a-f0-9]{64}$'){throw 'Invalid previous source pin'}
  }
  $config.baseAccess=$PreviousAccess
 }
 $inputs=$config|ConvertTo-Json -Depth 5 -Compress
 $runner=Invoke-Command -Session $labSession -ArgumentList $lab.dir,$inputs -ScriptBlock {
  param($where,$text)
  $ErrorActionPreference='Stop'
  if((Get-Item -LiteralPath $where).LinkType){throw 'Invalid stage'}
  $app=Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop\resources\app'
  $node=Join-Path $where 'node.exe'
  $real=Join-Path $app 'editorlm-runtime\node\node.exe'
  Copy-Item -LiteralPath $real -Destination $node
  if((Get-FileHash -LiteralPath $node).Hash -ne (Get-FileHash -LiteralPath $real).Hash){throw 'Node mismatch'}
  New-Item -ItemType Directory -Path (Join-Path $where 'scripts')|Out-Null
  [IO.File]::WriteAllText((Join-Path $where 'input.json'),$text,[Text.UTF8Encoding]::new($false))
  $node
 }
 $support=@('windows-update-lab.cjs','windows-update-lab-main.cjs','windows-update-lab-readiness.cjs','windows-update-lab-startup.cjs','windows-update-lab-native.cjs','windows-update-lab-provider.cjs','windows-update-lab-probe.cjs','scripts\test-report.cjs')
 if($LabCore){$support+='windows-update-lab-isolation.cjs'}
 foreach($name in $support){
  $src=if($name.StartsWith('scripts\')){Join-Path $repo $name}else{Join-Path $PSScriptRoot $name}
  $dest=Join-Path $lab.dir $name
  Copy-Item -ToSession $labSession -LiteralPath $src -Destination $dest
  Invoke-Command -Session $labSession -ArgumentList $dest,(Get-LabSha $src) -ScriptBlock {
   param($file,$expected)
   if((Get-FileHash -LiteralPath $file -ErrorAction Stop).Hash -ne $expected){throw 'Test input changed in transfer'}
  }
 }
 Assert-LabUpdateVM
 $result=Invoke-Command -Session $labSession -ArgumentList $lab.dir,$runner -ScriptBlock {
  param($where,$exe)
  $ErrorActionPreference='Stop'
  Set-Location -LiteralPath $where
  $log=Join-Path $where 'run.log'
  $p=Start-Process -WindowStyle Hidden -FilePath $exe -WorkingDirectory $where -ArgumentList @('scripts\test-report.cjs','offline-update','node','windows-update-lab.cjs') -PassThru -RedirectStandardOutput $log -RedirectStandardError (Join-Path $where 'stderr.log')
  [void]$p.Handle
  if(!$p.WaitForExit(1650000)){
    return [pscustomobject]@{timedOut=$true}
  }
  $files=@(Get-ChildItem -LiteralPath (Join-Path $where 'test-reports') -Recurse -Filter 'lab-result.json' -File)
  if($files.Count -ne 1){throw ('Isolated run failed before writing evidence in '+$where)}
  [pscustomobject]@{status=$p.ExitCode;path=$files[0].FullName;digest=(Get-FileHash -LiteralPath $files[0].FullName).Hash}
 }
 if($result.timedOut){$summary['runnerTimedOut']=$true;throw 'Isolated runner timeout. Preserve any active process.'}
 $evidence=Join-Path $report.FullName 'lab-result.json'
 Copy-Item -FromSession $labSession -LiteralPath $result.path -Destination $evidence
 if((Get-LabSha $evidence) -ne $result.digest){throw 'Evidence copy mismatch'}
 $summary.details=Get-Content -Raw -LiteralPath $evidence|ConvertFrom-Json
 if($SyntheticAccount){
   if($summary.details.accountScenario -cne 'loopback-fixture' -or $summary.details.provider.syntheticAccount.source -cne 'loopback-fixture'){
     throw 'Missing synthetic account evidence'
   }
 }elseif($null -ne $summary.details.accountScenario -or $null -ne $summary.details.provider.syntheticAccount){
   throw 'Unexpected synthetic account evidence'
 }
 if($MeasureStartup){
  Assert-LabUpdateVM
  $trace=Invoke-Command -Session $labSession -ArgumentList $result.path,$lab.dir -ScriptBlock {
   param($receipt,$where)
   $ErrorActionPreference='Stop'
   $root=Join-Path $where 'test-reports'
   $folder=Get-Item -LiteralPath (Split-Path -Parent $receipt)
   if($folder.LinkType -or $folder.Parent.LinkType -or $folder.Parent.Parent.FullName -cne $root -or
      $folder.Name -cnotmatch '^\d{6}-offline-update-[\w-]{6}$'){throw 'Unexpected startup proof location'}
   $f=Get-Item -LiteralPath (Join-Path $folder.FullName 'startup-observations.json')
   if($f.LinkType -or $f.Length -gt 2MB -or $f.PSIsContainer){throw 'Unsafe startup proof'}
   [pscustomobject]@{path=$f.FullName;sha256=(Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash}
  }
  $copy=Join-Path $report.FullName 'startup-observations.json'
  if(Test-Path -LiteralPath $copy){throw 'Existing startup observations'}
  Copy-Item -FromSession $labSession -LiteralPath $trace.path -Destination $copy
  $stamp=Get-LabSha $copy
  if($stamp -ne $trace.sha256){throw 'Startup proof changed in transit'}
  $data=Get-Content -Raw -LiteralPath $copy -Encoding UTF8|ConvertFrom-Json
  if($data.schema -cne 'editorlm.qa.startup.v1' -or $data.revision -cne $revision -or
     $data.runId -cne $runId -or $data.base -cne $Base -or $data.target -cne $Target -or
     $data.releaseEligible -isnot [bool] -or $data.releaseEligible){throw 'Unrelated startup observations'}
  $summary['startupObservationsSha256']=$stamp
 }
 if(!(Test-LabExitSuccess $result.status) -or $summary.details.passed -ne $true -or $summary.details.revision -ne $revision -or $summary.details.runId -cne $runId -or $summary.details.installerSha256 -ne $InstallerSha256){throw 'Guest test failed. Inspect lab-result.json'}
 $steps=@('baseVerified','browserCallback','editorReady','cancel','corruptionRejected','verifiedDownload','deferred','saved','handoffStopped','gateQuit','fullInstall','targetVerified','reopened','savedContentAfterExplicitOpen','agentReused','automaticRestore')
 if($NativeRelaunch){$steps=@('baseVerified','nativeLauncher','targetVerified','installerTitleSignal','installerRelaunch')}
 foreach($step in $steps){
   if($summary.details.checks.$step -isnot [bool] -or !$summary.details.checks.$step){throw 'Incomplete guest results'}
 }
 Assert-LabUpdateVM
 if($NativeRelaunch){
  # Only the successful installer-only trial leaves an account window open.
  # Recheck its installer log in the same guest before normal OS shutdown.
  $witness=$summary.details.native.titleWitness
  if($witness.logSha256 -cnotmatch '^[0-9a-f]{64}$' -or $witness.version -cne $Target -or
     $summary.details.native.timedOut -isnot [bool] -or $summary.details.native.timedOut){throw 'Missing title witness'}
  Invoke-Command -Session $labSession -ArgumentList $record.guest,$runId,$record.diskId,$VMId.Guid,$witness.logSha256,$Target -ScriptBlock {
   param($folder,$run,$disk,$identity,$pin,$targetVersion)
   $ErrorActionPreference='Stop'
   $tmp=Join-Path $folder 'relaunch-temp'
   if($env:USERNAME -cne 'Tester' -or $env:USERPROFILE -ne 'C:\Users\Tester' -or
      (Get-Item -LiteralPath $folder).LinkType -or (Get-Item -LiteralPath $tmp).LinkType -or
      (Test-Path -LiteralPath (Join-Path $env:APPDATA 'EditorLM\desktop-account.bin')) -or
      @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback'}).Count){throw 'Unexpected guest status'}
   $marker=Get-Item -LiteralPath (Join-Path $folder 'new-lab.json')
   if($marker.LinkType -or $marker.Length -gt 1024){throw 'Unverified guest marker'}
   $m=Get-Content -Raw -LiteralPath $marker.FullName|ConvertFrom-Json
   if($m.id -cne $identity -or $m.diskId -cne $disk -or $m.runId -cne $run){throw 'Guest identity changed'}
   $log=@(Get-ChildItem -LiteralPath $tmp -Filter 'Setup Log*.txt' -File -Force)
   if($log.Count -ne 1 -or $log[0].LinkType -or (Get-FileHash -LiteralPath $log[0].FullName).Hash -ne $pin){throw 'Setup log changed'}
   $app=Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop'
   $editor=Join-Path $app 'EditorLM.exe'
   $product=Join-Path $app 'resources\app\out\editorlm-access\product-version.json'
   if((Get-Content -LiteralPath $product -Raw|ConvertFrom-Json).version -cne $targetVersion -or
      @(Get-Process -Name EditorLM -ErrorAction SilentlyContinue|Where-Object {$_.Path -ne $editor -or $_.SessionId -ne 0}).Count -or
      @(Get-Process -Name 'EditorLM-Setup*',setup,VSCodium,node -ErrorAction SilentlyContinue).Count){throw 'Unexpected guest process'}
   & (Join-Path $env:WINDIR 'System32\shutdown.exe') /s /t 0
   if($LASTEXITCODE){throw 'Guest declined orderly shutdown'}
  }
  Remove-PSSession -Session $labSession
  $labSession=$null
  $end=[datetime]::UtcNow.AddSeconds(90)
  do{Start-Sleep -Seconds 1;$vm=Get-VM -Id $VMId}while($vm.State -ne 'Off' -and [datetime]::UtcNow -lt $end)
  if($vm.State -ne 'Off' -or $vm.Name -cne $record.Name -or $vm.Id -ne $VMId -or
     (Get-VHD -Path $record.disk).Attached){throw 'Normal guest shutdown not confirmed'}
  $summary['orderlyShutdown']=$true
 }
 $summary.result='passed'
} finally {
 if($labSession){
  Remove-PSSession -Session $labSession
  # Allow the transient PowerShell Direct session to finish. Cleanup still
  # refuses to stop the VM if any editor or installer remains active.
  if($NativeRelaunch){Start-Sleep -Seconds 4}
 }
 [IO.File]::WriteAllText($outFile,($summary|ConvertTo-Json -Depth 15),[Text.UTF8Encoding]::new($false))
}
