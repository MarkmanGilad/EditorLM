# A disposable variant of scripts/hyperv/New-Clean-Test-VM.ps1. The persistent
# ISO machine and account reset tools are never used. The caller owns the new
# child until Cleanup, which takes the returned GUID as a separate argument.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidateSet('Prepare','Cleanup')][string]$Action,
 [Parameter(Mandatory)][PSCredential]$Credential,
 [Parameter(Mandatory)][string]$ReportDirectory,
 [string]$Installer, [string]$InstallerSha256, [guid]$VMId
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$parent='C:\HyperV\EditorLM-Clean\EditorLM-Clean.vhdx'
$report=Get-Item -LiteralPath $ReportDirectory -Force
$temp=Get-Item -LiteralPath (Join-Path $env:LOCALAPPDATA 'Temp')
if($Credential.UserName -cne 'Tester' -or $report.LinkType -or $temp.LinkType -or !$report.PSIsContainer -or
   $report.FullName -ne $ReportDirectory.TrimEnd([char]92) -or $temp.FullName -notmatch '^C:\\Users\\[^\\]+\\AppData\\Local\\Temp$' -or
   $report.FullName -notmatch '\\test-reports\\\d{4}-\d\d-\d\d\\\d{6}-[\w-]+$' -or
   $report.FullName -match 'Dropbox|OneDrive|Google Drive'){throw 'Dedicated local report and lab profile required'}
$runId=$report.Parent.Name+'/'+$report.Name
$ready=Join-Path $report.FullName 'ready.json'
$machine=Join-Path $report.FullName 'machine.json'
$cleanup=Join-Path $report.FullName 'guest-cleanup.json'
$installed=Join-Path $report.FullName 'guest-setup.json'
$unregistered=Join-Path $report.FullName 'guest-unregistered.json'
if($Action -eq 'Cleanup' -and (Test-Path -LiteralPath $cleanup)){
 $cleanup=Join-Path $report.FullName ('guest-cleanup-'+[guid]::NewGuid().ToString('N')+'.json')
}
function Save-LabState([string]$file,$data){
 if(Test-Path -LiteralPath $file){throw 'Existing evidence may not be overwritten'}
 [IO.File]::WriteAllText($file,($data|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
}
function Get-LabDigest([string]$file){
 $hash=[Security.Cryptography.SHA256]::Create()
 $stream=[IO.File]::OpenRead($file)
 try{[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant()}
 finally{$hash.Dispose();$stream.Dispose()}
}
function Confirm-LabOwnership([object]$r,[guid]$id){
 if($r.runId -cne $runId -or !$r.diskId -or $r.Name -cnotmatch '^EditorLM-UpdateQA-[0-9a-f]{12}$' -or $r.Id -ne $id.Guid -or $id -eq [guid]::Empty -or
    $r.root -cne (Join-Path $temp.FullName $r.Name) -or $r.disk -cne (Join-Path $r.root 'profile.vhdx') -or $r.parent -cne $parent -or
    (Get-Item -LiteralPath $r.root).LinkType -or (Get-Item -LiteralPath $r.disk).LinkType){throw 'Lab identity mismatch'}
 $expected=Get-Item -LiteralPath $r.root -Force
 $disk=Get-Item -LiteralPath $r.disk -Force
 if($expected.FullName -cne $r.root -or $disk.FullName -cne $r.disk -or $disk.PSIsContainer -or
    ($expected.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ($disk.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected ownership path'}
}
function Confirm-UpdateLab([object]$r,[guid]$id){
 Confirm-LabOwnership $r $id
 $m=Get-VM -Id $id
 $h=@(Get-VMHardDiskDrive -VM $m)
 $v=Get-VHD -Path $r.disk
 if($m.Name -cne $r.Name -or $m.Id -ne $id -or $m.ConfigurationLocation -ne (Join-Path $r.root $r.Name) -or
    $h.Count -ne 1 -or $h[0].Path -ne $r.disk -or $v.VhdType -ne 'Differencing' -or $v.ParentPath -ne $parent -or
    $v.Path -ne $r.disk -or [string]$v.DiskIdentifier -ne $r.diskId -or
    @(Get-VMSnapshot -VM $m).Count -or @(Get-VMNetworkAdapter -VM $m|Where-Object {$_.SwitchName}).Count){
   throw 'Unexpected lab configuration. Preserving for review.'
 }
 return $m
}
function Remove-EmptyLabDirectory([string]$folder,[string]$boundary){
 $item=Get-Item -LiteralPath $folder -Force
 if(!$item.PSIsContainer -or $item.FullName -cne $folder -or $item.LinkType -or
    ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ($folder -cne $boundary -and !$folder.StartsWith($boundary+'\',[StringComparison]::OrdinalIgnoreCase))){throw 'Unknown lab directory'}
 foreach($entry in Get-ChildItem -LiteralPath $folder -Force){
   if(!$entry.PSIsContainer -or $entry.LinkType){throw 'Residual file, preserving lab'}
   Remove-EmptyLabDirectory $entry.FullName $boundary
 }
 if(@(Get-ChildItem -LiteralPath $folder -Force).Count){throw 'Non-empty lab directory'}
 [IO.Directory]::Delete($folder,$false)
}
function Confirm-LabUnregistered($r,[guid]$id){
 Confirm-LabOwnership $r $id
 # A failed Hyper-V query must not be treated as proof of absence.
 $scope="Name='$($id.Guid)' OR ElementName='$($r.Name)'"
 if(@(Get-CimInstance -Namespace 'root\virtualization\v2' -ClassName Msvm_ComputerSystem -Filter $scope -ErrorAction Stop).Count){
  throw 'Lab name or identity is still registered'
 }
 $cfg=Join-Path $r.root $r.Name
 if(@(Get-ChildItem -LiteralPath $r.root -Force|Where-Object {$_.FullName -notin @($r.disk,$cfg)}).Count){
  throw 'Unexpected run directory contents'
 }
}
function Remove-UpdateLab($r,[guid]$id){
 $proof=[ordered]@{runId=$runId;schema='editorlm.qa.windows.cleanup.v1';attempted=$true;removedVM=$false;removedDisk=$false;removedTemporaryFiles=$false}
 try{
  if(!(Test-Path -LiteralPath $unregistered)){
   $m=Confirm-UpdateLab $r $id
   if($m.State -eq 'Running' -and $m.Notes -cne ('EditorLM offline QA '+$runId)){throw 'Unexpected running guest'}
   if($m.State -eq 'Running'){
    $s=New-PSSession -VMId $id -Credential $Credential
    try{
     Invoke-Command -Session $s -ScriptBlock {
      $ErrorActionPreference='Stop'
      if($env:USERNAME -cne 'Tester' -or @(Get-Process -Name EditorLM,VSCodium,node,setup,'EditorLM-Setup*' -ErrorAction SilentlyContinue).Count -or
         (Test-Path -LiteralPath (Join-Path $env:APPDATA 'EditorLM\desktop-account.bin')) -or
         @( [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback'}).Count){
        throw 'A session or test is active. Retaining guest.'
      }
      & (Join-Path $env:WINDIR 'System32\shutdown.exe') /s /t 0
      if($LASTEXITCODE){throw 'Guest declined shutdown'}
     }
    }finally{Remove-PSSession -Session $s}
    $deadline=[datetime]::UtcNow.AddSeconds(75)
    do{Start-Sleep -Milliseconds 750}while((Get-VM -Id $id).State -ne 'Off' -and [datetime]::UtcNow -lt $deadline)
   }
   $m=Confirm-UpdateLab $r $id
   if($m.State -ne 'Off' -or (Get-VHD -Path $r.disk).Attached){throw 'Offline and detached disk required'}
   $cfg=Join-Path $r.root $r.Name
   if((Get-Item -LiteralPath $cfg).LinkType -or @(Get-ChildItem -LiteralPath $r.root -Force|Where-Object {$_.FullName -notin @($cfg,$r.disk)}).Count){throw 'Unknown contents'}
   # Force suppresses only the confirmation for unregistering the verified, powered-off lab.
   Remove-VM -VM $m -Force -Confirm:$false
   Confirm-LabUnregistered $r $id
   $proof.removedVM=$true
   $item=Get-Item -LiteralPath $r.disk -Force
   Save-LabState $unregistered ([ordered]@{schema='editorlm.qa.windows.unregistered.v1';runId=$runId;vmId=$id.Guid;
     machineSha256=(Get-LabDigest $machine);diskBirth=[string]$item.CreationTimeUtc.Ticks;diskBytes=$item.Length})
  }
  # Retry only after a previous *verified* removal. No live machine may be
  # touched on this path, even if a newer VM acquired the same name.
  Confirm-LabUnregistered $r $id
  $prior=Get-Item -LiteralPath $unregistered -Force
  if($prior.LinkType -or $prior.PSIsContainer -or $prior.Length -gt 2048){throw 'Untrusted removal proof'}
  $verified=Get-Content -LiteralPath $unregistered -Raw -Encoding UTF8|ConvertFrom-Json
  $item=Get-Item -LiteralPath $r.disk -Force
  if($verified.schema -cne 'editorlm.qa.windows.unregistered.v1' -or $verified.runId -cne $runId -or
     $verified.vmId -cne $id.Guid -or $verified.machineSha256 -cne (Get-LabDigest $machine) -or
     $verified.diskBirth -cne [string]$item.CreationTimeUtc.Ticks -or $verified.diskBytes -ne $item.Length){
   throw 'Unmatched prior removal proof'
  }
  $proof.removedVM=$true
  $disk=Get-VHD -Path $r.disk
  if($disk.Attached -or $disk.ParentPath -ne $parent -or $disk.VhdType -ne 'Differencing' -or
     [string]$disk.DiskIdentifier -ne $r.diskId -or $disk.Path -ne $r.disk -or
     (Get-Item -LiteralPath $r.disk).LinkType -or (Get-Item -LiteralPath $r.root).LinkType){throw 'Unexpected detached disk'}
  $exclusive=[IO.File]::Open($r.disk,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
  $exclusive.Dispose()
  $cfg=Join-Path $r.root $r.Name
  if(Test-Path -LiteralPath $cfg){Remove-EmptyLabDirectory $cfg $r.root}
  Remove-Item -LiteralPath $r.disk -ErrorAction Stop
  $proof.removedDisk=!(Test-Path -LiteralPath $r.disk)
  Remove-EmptyLabDirectory $r.root $r.root
  $proof.removedTemporaryFiles=!(Test-Path -LiteralPath $r.root)
  if(!$proof.removedDisk -or !$proof.removedTemporaryFiles){throw 'Incomplete cleanup'}
 }finally{Save-LabState $cleanup $proof}
}
if($Action -eq 'Cleanup'){
 $sourceRecord=Get-Item -LiteralPath $machine
 if($sourceRecord.LinkType -or $sourceRecord.Length -gt 4096){throw 'Unexpected creation record'}
 $created=Get-Content -Raw -LiteralPath $machine -Encoding UTF8|ConvertFrom-Json
 # A failed first PowerShell Direct connection has only the creation record.
 # The separate caller-supplied GUID and all live disk checks still apply.
 if(Test-Path -LiteralPath $ready){
  $readyFile=Get-Item -LiteralPath $ready
  if($readyFile.LinkType -or $readyFile.Length -gt 4096){throw 'Unexpected ready record'}
  $record=Get-Content -Raw -LiteralPath $ready -Encoding UTF8|ConvertFrom-Json
  foreach($key in @('Name','Id','disk','diskId','root','parent','setupSha256','runId')){
   if(!$created.$key -or $created.$key -cne $record.$key){throw 'Lab proof mismatch'}
  }
 }
 Remove-UpdateLab $created $VMId
 return
}
foreach($f in @($ready,$machine,$cleanup,$installed,$unregistered)){if(Test-Path -LiteralPath $f){throw 'Fresh report required'}}
$source=Get-Item -LiteralPath $Installer
if($source.LinkType -or $source.PSIsContainer -or $source.FullName -match '\\(Downloads|EditorLM Updates)\\' -or
   $source.Name -cnotmatch '^EditorLM-Setup-(\d+[.]\d+[.]\d+)[.]exe$' -or $InstallerSha256 -notmatch '^[a-f0-9]{64}$' -or
   @(Get-Item -LiteralPath $source.FullName -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count){throw 'A local independently pinned installer is required'}
$version=$source.Name -replace '^EditorLM-Setup-','' -replace '[.]exe$',''
$actual=Get-LabDigest $source.FullName
if($actual -ne $InstallerSha256){throw 'Installer hash mismatch'}
$sourceDisk=Get-VHD -Path $parent
if($sourceDisk.Path -ne $parent -or $sourceDisk.ParentPath -or (Get-Item -LiteralPath $parent).LinkType -or
   [IO.DriveInfo]::new('C:\').AvailableFreeSpace -lt 40GB -or (Get-CimInstance -ClassName Win32_OperatingSystem).FreePhysicalMemory -lt 10MB){throw 'Inadequate host resources or unexpected base disk'}
$name='EditorLM-UpdateQA-'+[guid]::NewGuid().ToString('N').Substring(0,12)
$dir=Join-Path $temp.FullName $name
$file=Join-Path $dir 'profile.vhdx'
if((Test-Path -LiteralPath $dir) -or (Get-VM -Name $name -ErrorAction SilentlyContinue)){throw 'Existing workspace'}
$folder=New-Item -ItemType Directory -Path $dir
if($folder.LinkType -or $folder.FullName -cne $dir){throw 'Unexpected temporary folder'}
$guestVM=$null;$session=$null;$complete=$false;$childDisk=$null;$state=$null
try{
 $childDisk=New-VHD -ParentPath $parent -Differencing -Path $file
 if($childDisk.Path -ne $file -or $childDisk.ParentPath -ne $parent -or $childDisk.VhdType -ne 'Differencing' -or !$childDisk.DiskIdentifier){throw 'Disk mismatch'}
 $guestVM=New-VM -Name $name -Generation 2 -MemoryStartupBytes 6GB -Path $dir -VHDPath $file
 $state=[ordered]@{runId=$runId;Name=$name;Id=$guestVM.Id.Guid;root=$dir;disk=$file;diskId=[string]$childDisk.DiskIdentifier;parent=$parent;setupSha256=$actual}
 Save-LabState $machine $state
 $null=Confirm-UpdateLab $state $guestVM.Id
 Set-VMMemory -VM $guestVM -DynamicMemoryEnabled $false
 Set-VMProcessor -VM $guestVM -Count 4
 Set-VMFirmware -VM $guestVM -EnableSecureBoot On -SecureBootTemplate 'MicrosoftWindows'
 Set-VMKeyProtector -VM $guestVM -NewLocalKeyProtector
 Enable-VMTPM -VM $guestVM
 Set-VM -VM $guestVM -AutomaticCheckpointsEnabled $false -AutomaticStopAction ShutDown -AutomaticStartAction Nothing -Notes ('EditorLM offline QA '+$runId)
 Start-VM -VM $guestVM
 $limit=[datetime]::UtcNow.AddMinutes(4)
 do{Start-Sleep -Seconds 3;$guestVM=Get-VM -Id $guestVM.Id}until($guestVM.Heartbeat -like 'Ok*' -or [datetime]::UtcNow -gt $limit)
 if($guestVM.Heartbeat -notlike 'Ok*'){throw 'Hyper-V heartbeat timeout'}
 $null=Confirm-UpdateLab $state $guestVM.Id
 $session=New-PSSession -VMId $guestVM.Id -Credential $Credential
 $work=Invoke-Command -Session $session -ArgumentList $runId,$state.Id,$state.diskId -ScriptBlock {
  param($run,$identity,$disk)
  $ErrorActionPreference='Stop'
  $tmp=Get-Item -LiteralPath ([IO.Path]::GetTempPath())
  if($env:USERNAME -cne 'Tester' -or $tmp.LinkType -or $tmp.FullName.TrimEnd([char]92) -ne 'C:\Users\Tester\AppData\Local\Temp' -or
     @( [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback'}).Count -or
     [IO.DriveInfo]::new('C:\').AvailableFreeSpace -lt 18GB){throw 'Unexpected guest or storage'}
  foreach($item in @((Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop'),(Join-Path $env:APPDATA 'EditorLM'),(Join-Path $env:USERPROFILE '.editorlm-desktop'),'HKCU:\Software\Classes\editorlm')){
   if(Test-Path -LiteralPath $item){throw 'A clean guest is required'}
  }
  $new=New-Item -ItemType Directory -Path (Join-Path $tmp.FullName ('elm-'+[guid]::NewGuid().ToString('N').Substring(0,6)))
  $marker=@{runId=$run;id=$identity;diskId=$disk}|ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $new.FullName 'new-lab.json'),$marker,[Text.UTF8Encoding]::new($false))
  $new.FullName
 }
 $state['guest']=[string]$work
 $dest=Join-Path $work $source.Name
 Copy-Item -ToSession $session -LiteralPath $source.FullName -Destination $dest
 $null=Confirm-UpdateLab $state $guestVM.Id
 $proof=Invoke-Command -Session $session -ArgumentList $dest,$actual,$version -ScriptBlock {
  param($f,$expected,$base)
  $ErrorActionPreference='Stop'
  $info=Get-Item -LiteralPath $f
  if($info.LinkType -or $info.Directory.LinkType -or @(Get-Item -LiteralPath $f -Stream *|Where-Object Stream -eq 'Zone.Identifier').Count){throw 'Unsafe guest media'}
  $locked=[IO.File]::OpenRead($f)
  try{
   $verified=(Get-FileHash -LiteralPath $f).Hash.ToLowerInvariant()
   if($verified -ne $expected){throw 'Guest hash mismatch'}
   $timer=[Diagnostics.Stopwatch]::StartNew()
   $p=Start-Process -FilePath $f -WindowStyle Hidden -PassThru -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-')
   [void]$p.Handle
   $finished=$p.WaitForExit([int][Math]::Max(0L,(600000L-$timer.ElapsedMilliseconds)))
   $code=if($finished){$p.ExitCode}else{$null}
   $timer.Stop()
  }finally{$locked.Dispose()}
  $v=$null
  if($finished -and $code -is [int] -and $code -eq 0){
   $v=(Get-Content -Raw -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop\resources\app\out\editorlm-access\product-version.json')|ConvertFrom-Json).version
  }
  [pscustomobject]@{schema='editorlm.qa.windows.setup.v1';base=$v;installerSha256=$verified;exitCode=$code;isolated=$true;
   fresh=!(Test-Path -LiteralPath (Join-Path $env:APPDATA 'EditorLM'));elapsedMs=$timer.ElapsedMilliseconds;timedOut=!$finished}
 }
 $null=Confirm-UpdateLab $state $guestVM.Id
 Save-LabState $installed ($proof|Select-Object schema,base,installerSha256,exitCode,isolated,fresh,elapsedMs,timedOut,@{Name='runId';Expression={$runId}})
 if($proof.timedOut -or $proof.elapsedMs -gt 600000){throw 'Base install timeout. Never force-stop an active installer.'}
 if(!$proof.fresh -or $proof.base -cne $version -or $proof.exitCode -ne 0){throw 'Unsuccessful base installation'}
 Save-LabState $ready $state
 $complete=$true
 [pscustomobject]@{Name=$name;Id=$guestVM.Id.Guid;RecordPath=$ready}
}finally{
 if($session){Remove-PSSession -Session $session}
 if(!$complete){
  if($state){Remove-UpdateLab $state $guestVM.Id}
  elseif(!$guestVM -and !(Get-VM -Name $name -ErrorAction SilentlyContinue)){
   if($childDisk){
    $child=Get-VHD -Path $file
    if(!$child.Attached -and $child.Path -eq $file -and $child.VhdType -eq 'Differencing' -and $child.ParentPath -eq $parent -and
       $child.DiskIdentifier -eq $childDisk.DiskIdentifier -and !(Get-Item -LiteralPath $dir).LinkType -and !(Get-Item -LiteralPath $file).LinkType){Remove-Item -LiteralPath $file}
   }
   Remove-EmptyLabDirectory $dir $dir
  }
 }
}
