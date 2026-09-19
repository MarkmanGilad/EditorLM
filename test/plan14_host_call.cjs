#!/usr/bin/env node
// Single-call transport for the actual Codex acceptance agent. This launches the
// real product MCP through the restricted local fixture bridge. It never infers
// that a returned image was visually inspected.
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');

function argument(name) { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; }
function inside(parent, child) { const rel = path.relative(parent, child); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); }
async function main() {
  const supplied = argument('--project-root'), host = argument('--host') ?? 'codex';
  if (!supplied || !path.isAbsolute(supplied) || !['codex', 'claude-code'].includes(host)) throw Error('Use --project-root ABS --host codex|claude-code --tool NAME [--arguments-file ABS], or --list.');
  const root = await fs.realpath(supplied), testBase = await fs.realpath(path.resolve(__dirname, '../.test-runtime'));
  if (path.dirname(root).toLowerCase() !== testBase.toLowerCase() || !/^plan14-host-[a-z0-9-]+$/i.test(path.basename(root))) throw Error('Only direct synthetic .test-runtime/plan14-host-* projects are permitted.');
  const tool = argument('--tool'), list = process.argv.includes('--list');
  if (Boolean(tool) === list) throw Error('Specify exactly one of --tool NAME or --list.');
  let args = {};
  const argsFile = argument('--arguments-file');
  if (argsFile) {
    const file = await fs.realpath(argsFile);
    if (!inside(root, file)) throw Error('Arguments file must belong to the synthetic project.');
    args = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!args || Array.isArray(args) || typeof args !== 'object') throw Error('Arguments must be a JSON object.');
  }
  const child = spawn(process.execPath, [path.join(__dirname, 'plan14_host_bridge.cjs'), '--project-root', root, '--host', host], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.pipe(process.stderr);
  let nextId = 0;
  const pending = new Map();
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const stopped = new Promise(resolve => child.once('close', code => resolve(code)));
  function fail(error) { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); }
  child.on('error', fail); child.stdin.on('error', fail);
  child.on('close', code => fail(Error(`Acceptance MCP stopped before reply (exit ${code}).`)));
  lines.on('line', line => {
    let response; try { response = JSON.parse(line); } catch { fail(Error('MCP emitted non-JSON stdout.')); return; }
    const request = pending.get(response.id); if (!request) return;
    pending.delete(response.id); clearTimeout(request.timer);
    if (response.error) request.reject(Object.assign(Error(response.error.message), { data: response.error.data }));
    else request.resolve(response.result);
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(Error('MCP call exceeded 17 minutes.')); }, 17 * 60_000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const initialization = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'plan14-codex-controlled-call', version: '1.0.0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const result = await rpc(list ? 'tools/list' : 'tools/call', list ? {} : { name: tool, arguments: args });
    if (Array.isArray(result.content)) {
      for (const block of result.content) {
        if (block.type !== 'image') continue;
        if (!['image/png', 'image/jpeg'].includes(block.mimeType) || typeof block.data !== 'string') throw Error('Unexpected MCP image format.');
        const bytes = Buffer.from(block.data, 'base64');
        if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw Error('MCP image size outside fixture bounds.');
        const folder = path.join(root, '.editorlm/tmp/host-images');
        const tmp = await fs.realpath(path.dirname(folder));
        if (!inside(root, tmp)) throw Error('Image folder parent escapes project.');
        await fs.mkdir(folder, { recursive: true });
        const actual = await fs.realpath(folder);
        if (!inside(root, actual)) throw Error('Image folder escapes project.');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const imagePath = path.join(actual, `${sha256}.${block.mimeType === 'image/png' ? 'png' : 'jpg'}`);
        try { await fs.writeFile(imagePath, bytes, { flag: 'wx' }); } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if ((await fs.lstat(imagePath)).isSymbolicLink() || !bytes.equals(await fs.readFile(imagePath))) throw Error('Existing fixture image is invalid.');
        }
        delete block.data;
        Object.assign(block, { imagePath, sha256, visuallyInspected: false, instruction: 'The agent must open this image using its image-viewing tool before making visual claims.' });
      }
    }
    process.stdout.write(JSON.stringify({ transport: 'real product MCP over controlled local fixture bridge', host, initialization, result }, null, 2) + '\n');
    if (result.isError) process.exitCode = 2;
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    await stopped; clearTimeout(timer); lines.close();
  }
}
main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
