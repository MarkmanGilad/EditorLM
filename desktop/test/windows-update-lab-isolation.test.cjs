'use strict';
// No guest, host Hyper-V API, profile, account, or network is used. All machine
// commands are in-process PowerShell doubles. The disk is a tiny ordinary file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');

test('a lost Direct session preserves the guest, wrong ownership is refused, and cleanup can retry without ready.json',
  {skip:process.platform !== 'win32'}, t => {
  const tmp = fs.realpathSync.native(require('node:os').tmpdir());
  const local = fs.realpathSync.native(path.join(process.env.LOCALAPPDATA,'Temp'));
  assert.equal(path.dirname(tmp).toLowerCase(),local.toLowerCase());
  assert.match(path.basename(tmp),/^elm-[a-zA-Z0-9]{6}$/);
  assert.doesNotMatch(local,/dropbox/i);
  const nonce=randomUUID().replaceAll('-','').slice(0,12);
  const folder=path.join(local,'EditorLM-UpdateQA-'+nonce);
  fs.mkdirSync(folder);
  const cfg=path.join(folder,path.basename(folder));
  const disk=path.join(folder,'profile.vhdx');
  const cleanup=()=> {
    if (!fs.existsSync(folder)) return;
    assert.equal(fs.realpathSync.native(folder),folder);
    if (fs.existsSync(disk)) {assert.equal(fs.readFileSync(disk,'utf8'),'fixture');fs.unlinkSync(disk);}
    if (fs.existsSync(cfg)) fs.rmdirSync(cfg);
    fs.rmdirSync(folder);
  };
  t.after(cleanup);
  fs.mkdirSync(cfg);
  fs.writeFileSync(disk,'fixture',{flag:'wx'});
  const day='2026-01-01', label='000000-simulated-'+nonce;
  const report=path.join(tmp,'test-reports',day,label);
  fs.mkdirSync(report,{recursive:true});
  const id=randomUUID();
  const state={runId:day+'/'+label,Name:path.basename(folder),Id:id,root:folder,disk,
    parent:'C:\\HyperV\\EditorLM-Clean\\EditorLM-Clean.vhdx',diskId:randomUUID(),setupSha256:'e'.repeat(64)};
  fs.writeFileSync(path.join(report,'machine.json'),JSON.stringify(state));
  const source=String.raw`
$ErrorActionPreference='Stop'
$global:mock=Get-Content -Raw -LiteralPath (Join-Path $env:ELM_MOCK 'machine.json')|ConvertFrom-Json
$global:off=$false
$global:removed=$false
$global:attach=$false
$global:failures=0
function Get-VM([guid]$Id){
 if($Id -ne [guid]$global:mock.Id){throw 'Wrong mock ID'}
 if(!$global:removed){
  [pscustomobject]@{Name=$global:mock.Name;Id=$Id;State=$(if($global:off){'Off'}else{'Running'})
    ConfigurationLocation=(Join-Path $global:mock.root $global:mock.Name);Notes=('EditorLM offline QA '+$global:mock.runId)}
 }
}
function Get-VHD([string]$Path){
 [pscustomobject]@{Path=$global:mock.disk;VhdType='Differencing';ParentPath=$global:mock.parent
  DiskIdentifier=$global:mock.diskId;Attached=$global:attach}
}
function Get-VMHardDiskDrive($VM){[pscustomobject]@{Path=$global:mock.disk}}
function Get-VMSnapshot($VM){}
function Get-VMNetworkAdapter($VM){}
function New-PSSession($VMId,$Credential){throw 'simulated-session-failure'}
function Remove-VM($VM,[switch]$Force,[switch]$Confirm){
 if($VM.Id -ne $global:mock.Id -or !$global:off -or $global:attach){throw 'Unsafe operation attempted'}
 $global:removed=$true
}
$credential=[pscredential]::new('Tester',[Security.SecureString]::new())
$opt=@{Action='Cleanup';ReportDirectory=$env:ELM_MOCK;Credential=$credential;VMId=[guid]::NewGuid()}
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -notmatch 'identity mismatch'){throw};$global:failures++}
$opt.VMId=[guid]$global:mock.Id
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -ne 'simulated-session-failure'){throw};$global:failures++}
$global:off=$true
$global:attach=$true
try{& $env:ELM_HELPER @opt}catch{if($_.Exception.Message -notmatch 'detached disk required'){throw};$global:failures++}
if($global:removed -or $global:failures -ne 3 -or !(Test-Path -LiteralPath $global:mock.disk)){throw 'Premature removal'}
$global:attach=$false
& $env:ELM_HELPER @opt
if(!$global:removed){throw 'Missing removal'}
`;
  const ps=path.join(process.env.WINDIR,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const r=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',source],{
    windowsHide:true,encoding:'utf8',env:{...process.env,ELM_MOCK:report,
      ELM_HELPER:path.join(__dirname,'Windows-UpdateLabGuest.ps1')},
  });
  assert.equal(r.status,0,r.stderr);
  const attempts=fs.readdirSync(report).filter(f=>f.startsWith('guest-cleanup')).map(f=>JSON.parse(fs.readFileSync(path.join(report,f))));
  assert.equal(attempts.length,4);
  assert.equal(attempts.filter(a=>a.attempted && a.removedDisk && a.removedVM && a.removedTemporaryFiles).length,1);
  assert.equal(fs.existsSync(folder),false);
});
