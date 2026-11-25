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
    try {
      report(providers[id], 'connecting');
      const url = 'https://open-vsx.org/api/' + id.replace('.', '/') + '/' + target + '/' + agent.version + '/file/' + id + '-' + agent.version + '@' + target + '.vsix';
      const response = await fetch(url, {signal: AbortSignal.timeout(20*60000)});
      if (!response.ok || !response.body) throw Error('agent_store');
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
      report(providers[id], 'installing');
      const env = {...process.env, ELECTRON_RUN_AS_NODE:'1'};
      delete env.VSCODE_IPC_HOOK_CLI;
      await execute(executable, [path.join(appRoot, 'out', 'cli.js'), '--user-data-dir', userData, '--extensions-dir', extensions,
        '--install-extension', file, '--force'], {env, timeout:240000, windowsHide:true});
      if (!await complete()) throw Error('agent_registration');
      report(providers[id], 'ready');
    } finally { await fs.rm(folder, {recursive:true, force:true, maxRetries:5, retryDelay:250}).catch(() => {}); }
  }
}
module.exports = {prepareAgents};
