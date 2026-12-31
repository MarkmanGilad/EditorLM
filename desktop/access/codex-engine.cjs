'use strict';
// Windows can block the *calling thread* for seconds on first process creation.
// Keep that work out of both Electron's main thread and the extension host.
// This helper runs under the same Node runtime as the installation CLI.
const path = require('node:path');
const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');

async function verifiedEngine(extensions, folder, version, expected) {
  if (!path.isAbsolute(extensions) || !/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/.test(expected))
    throw Error('agent_registration');
  const base = 'openai.chatgpt-' + version;
  if (folder !== base && folder !== base + '-win32-x64') throw Error('agent_registration');
  let current = extensions;
  for (const name of ['',folder,'bin','windows-x86_64']) {
    current = path.join(current,name);
    if (!(await fs.lstat(current)).isDirectory()) throw Error('agent_registration');
  }
  const file = path.join(current,'codex.exe');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !stat.size || stat.size > 1024 ** 3) throw Error('agent_registration');
  const hash = createHash('sha256');
  const read = require('node:fs').createReadStream(file,{highWaterMark:1024 ** 2});
  for await (const chunk of read) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw Error('agent_registration');
  return file;
}

function isolatedEnvironment(root, windows) {
  return {SystemRoot:windows, WINDIR:windows, PATH:path.join(windows, 'System32'),
    HOME:root, USERPROFILE:root, APPDATA:root, LOCALAPPDATA:root, CODEX_HOME:root, TEMP:root, TMP:root};
}

// The outer worker has a 75 s deadline. Leave time for process startup and
// cleanup. A cold Windows version check can take more than ten seconds.
const ENGINE_TIMEOUT_EXIT = 72;
function stopped(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (error) { return error.code === 'ESRCH'; }
  return false;
}

async function probeEngine(args, {launch = execFileSync, now = () => performance.now(), exited = stopped} = {}) {
  const deadline = now() + 60000;
  for (let attempt = 0; ; attempt++) {
    // Revalidate both the path and the bytes after a timeout.
    const engine = await verifiedEngine(...args);
    const timeout = Math.min(30000, Math.floor(deadline - now()));
    if (timeout < 1000) throw Error('agent_engine_timeout');
    let version;
    try {
      version = launch(engine, ['--version'], {encoding:'utf8', windowsHide:true,
        timeout, maxBuffer:16384, stdio:['ignore','pipe','ignore'],
        env:isolatedEnvironment(process.cwd(),process.env.SystemRoot || 'C:\\Windows')});
    } catch (error) {
      if (error.code !== 'ETIMEDOUT') throw Error('agent_registration');
      // A kill request alone does not prove that the previous process ended.
      if (attempt || !exited(error.pid)) throw Error('agent_engine_timeout');
      continue;
    }
    if (!/^codex-cli \d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?\r?\n?$/.test(version))
      throw Error('agent_registration');
    return;
  }
}

if (require.main === module) {
  if (process.platform !== 'win32' || process.argv.length !== 6) process.exitCode=1;
  else probeEngine(process.argv.slice(2)).catch(error => {
    process.exitCode = error.message === 'agent_engine_timeout' ? ENGINE_TIMEOUT_EXIT : 1;
  });
}
module.exports = {verifiedEngine, isolatedEnvironment, probeEngine, ENGINE_TIMEOUT_EXIT};
