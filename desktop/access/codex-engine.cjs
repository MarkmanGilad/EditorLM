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

if (require.main === module) {
  (async () => {
    if (process.platform !== 'win32' || process.argv.length !== 6) throw Error('agent_registration');
    const engine = await verifiedEngine(...process.argv.slice(2));
    const version = execFileSync(engine, ['--version'], {encoding:'utf8', windowsHide:true,
      timeout:10000, maxBuffer:16384, stdio:['ignore','pipe','ignore'],
      env:isolatedEnvironment(process.cwd(),process.env.SystemRoot)});
    if (!/^codex-cli \d+\.\d+\.\d+\b/.test(version)) throw Error('agent_registration');
  })().catch(() => { process.exitCode=1; });
}
module.exports = {verifiedEngine, isolatedEnvironment};
