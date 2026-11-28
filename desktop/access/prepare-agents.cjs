'use strict';
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const {createWriteStream} = require('node:fs');
const {Readable, Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const path = require('node:path');
const os = require('node:os');
const execute = promisify(execFile);
const installTimeout = 15 * 60000;
const providers = {'openai.chatgpt':'Codex', 'anthropic.claude-code':'Claude Code'};

async function registered(extensions, id, version) {
  try {
    const records = JSON.parse(await fs.readFile(path.join(extensions, 'extensions.json'), 'utf8'));
    const row = records.find(item => item.identifier?.id === id && (!version || item.version === version));
    if (!row || typeof row.relativeLocation !== 'string' || path.basename(row.relativeLocation) !== row.relativeLocation) return false;
    const manifest = JSON.parse(await fs.readFile(path.join(extensions, row.relativeLocation, 'package.json'), 'utf8'));
    if ((manifest.publisher + '.' + manifest.name).toLowerCase() !== id || manifest.version !== row.version) return false;
    if (manifest.main) await fs.access(path.join(extensions, row.relativeLocation, manifest.main));
    return true;
  } catch { return false; }
}

async function prepareAgents({appRoot, executable, extensions, userData, catalog, platform, report}) {
  const rows = JSON.parse(await fs.readFile(catalog, 'utf8'));
  const ids = Object.keys(providers);
  if (!['windows','macos'].includes(platform) || !Array.isArray(rows) || rows.length !== ids.length) throw Error('agent_catalog');
  const target = platform === 'windows' ? 'win32-x64' : 'darwin-arm64';
  for (const id of ids) {
    const agent = rows.find(row => row.id === id);
    if (!agent || !/^\d+\.\d+\.\d+$/.test(agent.version) || !/^[0-9a-f]{64}$/.test(agent[platform])) throw Error('agent_catalog');
    const complete = async () => await registered(extensions, id, agent.version) &&
      (id !== 'openai.chatgpt' || await registered(extensions, 'openai.codex-audio'));
    if (await complete()) { report(providers[id], 'ready'); continue; }
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-agent-'));
    const file = path.join(folder, id + '.vsix');
    let stage = 'download', started = Date.now();
    try {
      for (let attempt=0; ; attempt++) {
        try {
          report(providers[id], 'connecting');
          const url = 'https://open-vsx.org/api/' + id.replace('.', '/') + '/' + target + '/' + agent.version + '/file/' + id + '-' + agent.version + '@' + target + '.vsix';
          const response = await fetch(url, {signal: AbortSignal.timeout(10*60000)});
          if (!response.ok || !response.body) throw Object.assign(Error('agent_store'), {retryable:response.status === 429 || response.status >= 500});
          const hash = createHash('sha256');
          let bytes = 0, last = 0;
          const total = Number(response.headers.get('content-length'));
          const meter = new Transform({ transform(chunk, encoding, next) {
            bytes += chunk.length;
            if (bytes > 1024**3) return next(Error('agent_size'));
            hash.update(chunk);
            if (bytes - last >= 4*1024**2) { report(providers[id], 'downloading', bytes, total); last = bytes; }
            next(null,chunk);
          }});
          await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(file, {flags:'wx'}));
          if (hash.digest('hex') !== agent[platform]) throw Error('agent_checksum');
          break;
        } catch (error) {
          const permanent = ['agent_checksum','agent_size'].includes(error.message)
            || error.message === 'agent_store' && !error.retryable;
          if (attempt || permanent) throw error;
          await fs.rm(file, {force:true});
          report(providers[id], 'retrying');
        }
      }
      stage = 'install'; started = Date.now();
      report(providers[id], 'installing');
      const env = {...process.env, ELECTRON_RUN_AS_NODE:'1'};
      delete env.VSCODE_IPC_HOOK_CLI;
      await execute(executable, [path.join(appRoot, 'out', 'cli.js'), '--user-data-dir', userData, '--extensions-dir', extensions,
        '--install-extension', file, '--force'], {env, timeout:installTimeout, windowsHide:true});
      stage = 'registration';
      if (!await complete()) throw Error('agent_registration');
      report(providers[id], 'ready');
      await fs.rm(path.join(userData, 'agent-preparation-failure.json'), {force:true}).catch(()=>{});
    } catch (error) {
      // Never persist provider output, request URLs, local paths or credentials.
      const known = new Set(['agent_store','agent_size','agent_checksum','agent_registration']);
      const reason = known.has(error.message) ? error.message : stage === 'install'
        ? (error.killed ? 'agent_install_timeout' : 'agent_install_exit')
        : (error.name === 'TimeoutError' ? 'agent_download_timeout' : 'agent_download_network');
      const failure = {schema:1, agent:id, stage, reason, elapsedMs:Date.now()-started, time:Math.floor(Date.now()/1000)};
      await fs.mkdir(userData, {recursive:true, mode:0o700});
      await fs.writeFile(path.join(userData, 'agent-preparation-failure.json'), JSON.stringify(failure)+'\n', {mode:0o600}).catch(()=>{});
      throw Object.assign(Error(reason), {preparation:failure});
    } finally { await fs.rm(folder, {recursive:true, force:true, maxRetries:5, retryDelay:250}).catch(() => {}); }
  }
}
module.exports = {prepareAgents};
