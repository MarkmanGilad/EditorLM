'use strict';

// The signed, per-user Mac installer must run outside the editor. Never replace
// the bundle while Code is still saving state, or on an aborted/failed quit.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {spawn, execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {setTimeout:delay} = require('node:timers/promises');
const run = promisify(execFile);
const team = '3N5S2U6L22';
const requirement = 'identifier "com.editorlm.desktop" and anchor apple generic and certificate leaf[subject.OU] = "' + team + '"';
const bundle = path.join(os.homedir(), 'Applications', 'EditorLM.app');
const root = path.join(bundle, 'Contents/Resources/app');
const node = path.join(root, 'editorlm-runtime/node/node');
const versionPattern = /^\d{1,8}\.\d{1,8}\.\d{1,8}$/;

function updateDirectory(userData) { return path.join(userData, 'updates', 'macos'); }
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
function lockOwner(dir) {
  try {
    const pid = Number(fs.readFileSync(path.join(dir,'installing'), 'utf8'));
    if (Number.isSafeInteger(pid) && pid > 1 && alive(pid)) return pid;
  } catch { /* No active helper. */ }
}
function installing(userData) {
  return Boolean(lockOwner(updateDirectory(userData)));
}
function releaseLock(dir, pid) {
  if (lockOwner(dir) === pid) {
    try { fs.unlinkSync(path.join(dir,'installing')); } catch { /* A stale PID is ignored. */ }
  }
}
function commitUpdate(stage, pid) {
  // Hold the launch guard before Electron releases its single-instance lock.
  // A crashed helper's stale PID must not block a later update.
  const dir = path.dirname(stage);
  if (lockOwner(dir)) throw Error('Another update is running');
  const lock = path.join(dir, 'installing');
  fs.rmSync(lock, {force:true});
  fs.writeFileSync(lock, String(pid), {flag:'wx',mode:0o600});
  try { fs.writeFileSync(path.join(stage,'commit'), '', {flag:'wx',mode:0o600}); }
  catch (error) { releaseLock(dir, pid); throw error; }
}

function takeFailure(userData) {
  try { fs.unlinkSync(path.join(updateDirectory(userData),'failed')); return true; }
  catch { return false; }
}

async function checkDigest(file, {bytes,sha256}) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size !== bytes) throw Error('Invalid update size or type');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== sha256) throw Error('Update changed');
}

async function checkPackage(file, release, execute=run) {
  await checkDigest(file, release);
  const {stdout} = await execute('/usr/sbin/pkgutil', ['--check-signature', file], {timeout:30000});
  const leaf = stdout.split('\n').find(line => /^\s*1\. /.test(line));
  if (!leaf?.trim().startsWith('1. Developer ID Installer: ') || !leaf.trim().endsWith('(' + team + ')'))
    throw Error('Wrong installer signing identity');
  await execute('/usr/sbin/spctl', ['--assess','--type','install',file], {timeout:90000});
}

async function verifyApp(execute=run) {
  await execute('/usr/bin/codesign', ['--verify','--deep','--strict','-R='+requirement,bundle], {timeout:90000});
  await execute('/usr/sbin/spctl', ['--assess','--type','execute',bundle], {timeout:90000});
  const readVersion = name => JSON.parse(fs.readFileSync(path.join(root,name),'utf8')).version;
  const version = readVersion('out/editorlm-access/product-version.json');
  if (!versionPattern.test(version) || version !== readVersion('extensions/editorlm/package.json'))
    throw Error('Incomplete application');
  return version;
}

// A separate copy prevents a retry, a cleanup or a replacement of the download
// after confirmation from changing the package handed to Installer.
async function worker({file,stage,version,bytes,sha256,parent}, ready) {
  const dir = path.dirname(stage);
  // Never clean a directory supplied by an arbitrary command line.
  if (process.platform !== 'darwin' || parent !== process.ppid || !Number.isSafeInteger(parent) || parent <= 1 ||
      !/^apply-[a-zA-Z0-9]{6}$/.test(path.basename(stage)) || fs.realpathSync(stage) !== stage ||
      dir !== updateDirectory(path.join(os.homedir(),'Library/Application Support/EditorLM')) ||
      fs.readdirSync(stage).length !== 0) throw Error('Invalid update staging directory');
  const target = path.join(stage, path.basename(file));
  const failure = path.join(dir, 'failed');
  const release = {bytes,sha256};
  let committed = false, reopen = false;
  try {
    if (!versionPattern.test(version) || !/^[0-9a-f]{64}$/.test(sha256) ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 4 * 1024 ** 3 ||
        file !== path.join(dir, 'EditorLM-Setup-' + version + '.pkg') ||
        !(await fs.promises.lstat(file)).isFile()) throw Error('Invalid update request');
    await fs.promises.copyFile(file, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    await checkPackage(target, release);
    ready();
    const deadline = Date.now() + 240000;
    while (alive(parent)) {
      if (Date.now() > deadline || fs.existsSync(path.join(stage,'cancel'))) return;
      await delay(200);
    }
    // Only Electron's final quit event can authorize installation. Closing the
    // progress view, a save failure, a veto or a crash leaves no authorization.
    if (!fs.existsSync(path.join(stage,'commit')) || fs.existsSync(path.join(stage,'cancel')) ||
        lockOwner(dir) !== process.pid) return;
    committed = true;
    await checkDigest(target,release);
    await run('/usr/sbin/installer', ['-pkg',target,'-target','CurrentUserHomeDirectory']);
    if (await verifyApp() !== version) throw Error('Wrong installed version');
    reopen = true;
    await fs.promises.unlink(file).catch(()=>{});
  } catch (error) {
    if (!committed) throw error;
    // Reopen a still-valid previous installation after an installer failure.
    // Never launch a damaged or untrusted application.
    await fs.promises.writeFile(failure,version,{mode:0o600}).catch(()=>{});
    reopen = await verifyApp().then(()=>true,()=>false);
  } finally {
    releaseLock(dir, process.pid);
    await fs.promises.rm(stage,{recursive:true,force:true}).catch(()=>{});
    if (reopen) {
      try { await run('/usr/bin/open',[bundle]); }
      catch { await fs.promises.writeFile(failure,version,{mode:0o600}); }
    }
  }
}

// Only the bundled signed Node runtime receives this job. Do not pass through
// the editor's environment, credentials, paths to user documents or shell text.
async function prepareMacUpdate(file, release, signal) {
  signal.throwIfAborted();
  if (process.platform !== 'darwin' || process.execPath !== path.join(bundle,'Contents/MacOS/VSCodium'))
    throw Error('Update requires the installed per-user application');
  const dir = path.dirname(file);
  const stage = fs.mkdtempSync(path.join(dir,'apply-'));
  const {version,bytes,sha256} = release;
  const job = {file,stage,version,bytes,sha256,parent:process.pid};
  let child;
  try {
    child = spawn(node, [__filename, JSON.stringify(job)], {
      cwd:dir, detached:true, stdio:['ignore','pipe','ignore'],
      env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'}
    });
    await new Promise((resolve,reject) => {
      function done(error) {
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        child.removeListener('exit',fail);
        child.stdout.removeListener('data',onData);
        if (error) reject(error);
        else resolve();
      }
      const fail = () => done(Error('Mac update preflight failed'));
      const onData = data => data.toString()==='1' ? done() : fail();
      const timer = setTimeout(fail,150000);
      const cancel = () => done(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
      child.once('error',fail);
      child.once('exit',fail);
      child.stdout.once('error',fail);
      child.stdout.once('data',onData);
    });
    child.unref();
    child.stdout.unref();
    signal.throwIfAborted();
    return {
      commit() {
        if (child.exitCode !== null || child.signalCode !== null) throw Error('Mac helper stopped');
        commitUpdate(stage, child.pid);
      },
      cancel() {
        try { fs.writeFileSync(path.join(stage,'cancel'),'',{flag:'wx',mode:0o600}); } catch { /* Already gone or cancelled. */ }
      },
      running:()=>child.exitCode===null && child.signalCode===null
    };
  } catch (err) {
    child?.kill();
    await fs.promises.rm(stage,{recursive:true,force:true}).catch(()=>{});
    throw err;
  }
}

function quitForUpdate(app, job, canInstall, timeout=30000) {
  return new Promise((resolve,reject)=>{
    const cleanup = () => {
      clearTimeout(timer);
      app.removeListener('quit',commit);
      app.removeListener('before-quit',beforeQuit);
      app.removeListener('window-all-closed',flushing);
      app.removeListener('will-quit',flushing);
    };
    const stop = () => {
      cleanup();
      job.cancel();
      reject(Error('Mac update cancelled before shutdown'));
    };
    // Code calls quit synchronously inside window-all-closed, then again
    // after will-quit when storage has flushed. Observe the former BEFORE
    // Code's own listener. Only a new quit with editors still open is a veto.
    let requested = false;
    const beforeQuit = () => {
      if (requested) return stop();
      requested = true;
    };
    const flushing = () => { requested = false; };
    const commit = (_event,code) => {
      cleanup();
      try {
        if (code !== 0 || !canInstall()) return stop();
        job.commit();
        resolve();
      } catch { stop(); }
    };
    const timer=setTimeout(stop,timeout);
    app.on('before-quit',beforeQuit);
    app.prependListener('window-all-closed',flushing);
    app.on('will-quit',flushing);
    app.once('quit',commit);
    try { app.quit(); } catch { stop(); }
  });
}

module.exports = {updateDirectory,installing,takeFailure,prepareMacUpdate,quitForUpdate,checkPackage,verifyApp};
if (require.main === module) {
  worker(JSON.parse(process.argv[2]),()=>process.stdout.end('1')).catch(()=>{process.exitCode=1;});
}
