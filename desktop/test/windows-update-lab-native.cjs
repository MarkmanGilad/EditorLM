'use strict';

// The unmodified installer records its FindWindowByWindowName result.
// This establishes a matching title, never foreground visibility or sign-in.
// Keep the setup log in the guest. Only its digest, times and checks leave it.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const limit=80*1024*1024;
const marker='EditorLM startup window detected.';

function windowWitness(dir,version,title) {
  const info=fs.lstatSync(dir);
  if (!info.isDirectory() || path.relative(fs.realpathSync.native(dir),dir)) return null;
  const logs=fs.readdirSync(dir).filter(n=>/^Setup Log.*\.txt$/i.test(n));
  if (logs.length!==1 || !/<title>(?:EditorLM · Desktop|חשבון EditorLM Desktop)<\/title>/.test(title)) return null;
  const file=path.join(dir,logs[0]), stat=fs.lstatSync(file);
  if (!stat.isFile() || !stat.size || stat.size>limit || path.relative(fs.realpathSync.native(file),file)) return null;
  const data=fs.readFileSync(file);
  const log=data.toString(data[0]===255 && data[1]===254?'utf16le':'utf8').replace(/^\uFEFF/,'');
  if (data.length!==stat.size || !log.includes('EditorLM-Setup-'+version+'.exe') ||
      !log.includes('Programs\\EditorLM Desktop\\EditorLM.exe') || !log.includes('/EDITORLMUPDATE=1') ||
      log.includes('EditorLM startup display ended without a window signal.') ||
      log.includes('EditorLM startup display unavailable.') || log.split(marker).length!==2) return null;
  // Inno uses the guest's local time. Convert it here, before inspection on
  // a host which may have a different time zone.
  const hit=/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})[ \t]+EditorLM startup window detected\.[ \t]*\r?$/m.exec(log);
  if (!hit) return null;
  const detectedAt=Date.parse(hit[1].replace(' ','T'));
  if (!Number.isSafeInteger(detectedAt)) return null;
  return {version,marker,logBytes:data.length,logSha256:createHash('sha256').update(data).digest('hex'),
    logCreatedAt:Math.floor(stat.birthtimeMs),detectedAt,lastWriteAt:Math.floor(stat.mtimeMs),
    titleMatches:true,updateFlag:true,uniqueSignal:true};
}

function verifiedWindow(n,version) {
  const w=n?.titleWitness;
  if (!w || w.version!==version || w.marker!==marker || w.titleMatches!==true || w.updateFlag!==true ||
      w.uniqueSignal!==true || typeof w.logSha256!=='string' || !/^[a-f0-9]{64}$/.test(w.logSha256) ||
      !Number.isSafeInteger(w.logBytes) || w.logBytes<=0 || w.logBytes>limit ||
      n.timedOut!==false || n.processObserved!==true || n.priorEditors!==0 || n.priorFiles!==0 ||
      n.exactSetupCommand!==true || n.exitCode!==0 || n.profileClean!==true) return false;
  const times=[n.armedAt,n.setupAt,w.logCreatedAt,n.editorAt,w.detectedAt,w.lastWriteAt,n.exitedAt,n.finishedAt];
  return times.every((ms,i)=>Number.isSafeInteger(ms) && ms>0 && (!i || ms>=times[i-1])) &&
    w.detectedAt-n.editorAt<=30000 && n.finishedAt-n.armedAt<=600000 &&
    (n.accountWindow===false ? n.windowMs===null : n.accountWindow===true &&
      Number.isSafeInteger(n.windowMs) && n.windowMs>=n.processMs && n.windowMs<=n.totalMs);
}

module.exports={windowWitness,verifiedWindow};
