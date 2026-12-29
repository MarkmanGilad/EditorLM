param([Parameter(Mandatory=$true)][string]$Fixtures)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -and !(Test-Path -LiteralPath 'C:\EditorLM-2711-UpgradeCheck\.isolated-test')) {throw 'Disposable test machine required'}
$target=Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop'
if(Test-Path -LiteralPath $target){throw 'Fresh test profile required'}
$shell=New-Object -ComObject WScript.Shell
function Install-Fixture([string]$version) {
  $file=Join-Path $Fixtures "EditorLM-Setup-$version.exe"
  $setup=Start-Process -FilePath $file -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-',('/LOG="'+(Join-Path $Fixtures "setup-$version.log")+'"')) -WindowStyle Hidden -Wait -PassThru
  return $setup.ExitCode
}
if((Install-Fixture '9.9.0') -ne 0){throw 'Baseline installation failed'}
$old=Join-Path $target '9.9.0\EditorLM.exe'
$oldHash=(Get-FileHash -LiteralPath $old).Hash
$pins=Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
New-Item -ItemType Directory -Path $pins -Force | Out-Null
$pin=Join-Path $pins 'EditorLM fixture.lnk'
$link=$shell.CreateShortcut($pin);$link.TargetPath=$old;$link.Arguments='"C:\Project With Spaces" --reuse-window';$link.Description='Preserve custom description';$link.WorkingDirectory=Split-Path -Parent $old;$link.IconLocation="$old,0";$link.WindowStyle=7;$link.Save()
$desktop=[Environment]::GetFolderPath('Desktop')
if(!$desktop){$desktop=Join-Path $env:USERPROFILE 'Desktop'}
New-Item -ItemType Directory -Path $desktop -Force | Out-Null
$desktopPin=Join-Path $desktop 'EditorLM fixture.lnk'
Copy-Item -LiteralPath $pin -Destination $desktopPin
$customFolder=Join-Path $target 'custom';New-Item -ItemType Directory -Path $customFolder | Out-Null
$custom=Join-Path $customFolder 'EditorLM.exe';Copy-Item -LiteralPath $old -Destination $custom
$otherPin=Join-Path $pins 'Other application fixture.lnk';$other=$shell.CreateShortcut($otherPin);$other.TargetPath=$custom;$other.Save()
$otherHash=(Get-FileHash -LiteralPath $otherPin).Hash
$profile=Join-Path $env:APPDATA 'EditorLM';New-Item -ItemType Directory -Path $profile | Out-Null
$sentinel=Join-Path $profile 'preserve-fixture.txt';Set-Content -LiteralPath $sentinel -Value 'Synthetic account/settings preservation marker'
$sentinelHash=(Get-FileHash -LiteralPath $sentinel).Hash
$hold=Start-Process -FilePath $old -ArgumentList '--hold' -WindowStyle Hidden -PassThru
try {
  Start-Sleep -Milliseconds 400
  if((Install-Fixture '9.9.1') -eq 0){throw 'Upgrade must wait for the old editor to close'}
  if(Test-Path -LiteralPath (Join-Path $target 'EditorLM.exe')){throw 'Blocked upgrade changed the active installation'}
  if(($shell.CreateShortcut($pin)).TargetPath -ne $old){throw 'Blocked upgrade changed pin'}
} finally {
  $running=Get-Process -Id $hold.Id -ErrorAction SilentlyContinue
  if($running){if($running.Path -ne $old){throw 'Fixture process identity changed'};Stop-Process -Id $hold.Id -Force}
}
if((Install-Fixture '9.9.1') -ne 0){throw 'First stable-path upgrade failed'}
$stable=Join-Path $target 'EditorLM.exe'
foreach($shortcut in @($pin,$desktopPin)){
  $link=$shell.CreateShortcut($shortcut)
  if($link.TargetPath -ne $stable -or $link.Arguments -ne '"C:\Project With Spaces" --reuse-window' -or $link.Description -ne 'Preserve custom description' -or $link.WindowStyle -ne 7 -or $link.WorkingDirectory -ne $target -or $link.IconLocation -ne "$stable,0"){throw 'Owned shortcut target or preserved fields mismatch'}
}
$stablePinHash=(Get-FileHash -LiteralPath $pin).Hash
# Exercise only the Windows launcher with a fixture EXE. This cannot certify
# the in-editor update, confirmation dialog, saving, or shutdown of a live editor.
$receipt=Join-Path $target 'launch-receipt.txt'
if(Test-Path -LiteralPath $receipt){throw 'An unattended fixture launched the editor'}
$setup=Join-Path $Fixtures 'EditorLM-Setup-9.9.2.exe'
$hash=(Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant()
$launcher=Join-Path $PSScriptRoot '..\access\windows-update.cjs'
& node -e 'require(process.argv[1]).openWindowsUpdate(process.argv[2],process.argv[3]).catch(e=>{console.error(e);process.exitCode=1})' $launcher $setup $hash
if($LASTEXITCODE -ne 0){throw 'Confirmed updater launch failed'}
$deadline=(Get-Date).AddSeconds(45)
while(!(Test-Path -LiteralPath $receipt) -and (Get-Date) -lt $deadline){Start-Sleep -Milliseconds 200}
if(!(Test-Path -LiteralPath $receipt)){throw 'Confirmed update did not finish and reopen automatically'}
$reopened=Get-Content -LiteralPath $receipt
if($reopened[0] -ne $stable){throw 'Updater did not reopen the stable entry point'}
if($reopened[2] -ne '0'){throw 'An in-app upgrade must not trigger first sign-in'}
if($reopened[4]){throw 'An in-app upgrade must not change the initial assistant'}
if($reopened[3] -ne '1'){throw 'The in-app restart did not notify the new editor to reveal its window'}
Write-Output 'Installer fixture launched and reopened the stub. Live in-app update remains a separate check.'
if((Get-FileHash -LiteralPath $pin).Hash -ne $stablePinHash){throw 'Stable pin was rewritten on ordinary upgrade'}
if((Get-Content -LiteralPath (Join-Path $target 'resources\app\out\editorlm-access\product-version.json') -Raw | ConvertFrom-Json).version -ne '9.9.2'){throw 'Active version did not advance'}
$null=$shell.Run('"'+$pin+'"',0,$true)
$launched=Get-Content -LiteralPath (Join-Path $target 'launch-receipt.txt')
if($launched[0] -ne $stable -or $launched[1] -ne 'C:\Project With Spaces|--reuse-window'){throw 'Pinned launch did not reach active executable with original arguments'}
if((Get-FileHash -LiteralPath $old).Hash -ne $oldHash -or (Get-FileHash -LiteralPath $otherPin).Hash -ne $otherHash -or (Get-FileHash -LiteralPath $sentinel).Hash -ne $sentinelHash){throw 'Unrelated files, earlier binary or profile changed'}
$callback=(Get-Item 'HKCU:\Software\Classes\editorlm\shell\open\command').GetValue('')
if(!$callback.Contains('"'+$stable+'"')){throw 'Browser callback is not stable'}
[ordered]@{Kind='real-windows-entry-point-upgrade-fixture';Passed=$true;LiveInAppUpdateTested=$false;RunningOldAppBlocksUpgrade=$true;OwnedPinsRepaired=$true;StablePinLaunchVerified=$true;SecondUpgradeUsesSamePin=$true;ArgumentsAndLinkPropertiesPreserved=$true;UnrelatedShortcutAndUserDataPreserved=$true;EarlierBinaryPreserved=$true;StableCallbackVerified=$true} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Fixtures 'verification.json') -Encoding utf8
'Real baseline, pinned-link launch, running-app protection and two upgrades passed.'
