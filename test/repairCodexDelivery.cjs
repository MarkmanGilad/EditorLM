// Explicit acceptance experiment, never launched by npm test. Requires user approval
// for one Codex conversation. Uses synthetic data and process-local MCP settings only.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');

if (process.argv[2] === '--proxy') {
  const [root, serverPath] = process.argv.slice(3);
  const child = spawn(process.execPath, [serverPath, '--bridge', path.join(root, 'bridge.json'),
    '--project-root', root, '--agent-host', 'codex'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const log = (direction, line) => fs.appendFileSync(path.join(root, 'mcp-traffic.jsonl'),
    JSON.stringify({ direction, message: JSON.parse(line) }) + '\n');
  createInterface({ input: process.stdin }).on('line', line => {
    log('request', line); child.stdin.write(line + '\n');
  }).on('close', () => child.stdin.end());
  createInterface({ input: child.stdout }).on('line', line => {
    log('response', line); process.stdout.write(line + '\n');
  });
  child.stderr.pipe(process.stderr);
  child.on('error', error => { process.stderr.write(String(error)); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else if (process.argv[2] === '--verify') {
  verify(process.argv[3], process.argv[4]);
} else {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}

function verify(root, rolloutPath) {
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const jsonl = file => fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
  const fixture = read('fixture.json'), receipt = read('receipt.json'), launch = read('launch.json');
  assert.equal(receipt.exitCode, 0); assert.equal(receipt.configUnchanged, true);
  assert.equal(createHash('sha256').update(fs.readFileSync(path.resolve(__dirname, '../out/src/mcp/server.js')))
    .digest('hex'), launch.serverSha256, 'The current compiled server must match the measured build');
  const events = jsonl(path.join(root, 'events.jsonl'));
  const threadId = events.find(event => event.type === 'thread.started').thread_id;
  const records = jsonl(rolloutPath);
  assert.equal(records.find(record => record.type === 'session_meta').payload.id, threadId);
  const calls = new Map();
  const measurements = [];
  for (const { direction, message } of jsonl(path.join(root, 'mcp-traffic.jsonl'))) {
    if (direction === 'request' && message.method === 'tools/call') calls.set(message.id, message.params.name);
    if (direction !== 'response' || !calls.has(message.id)) continue;
    assert.deepEqual(message.result, { content: [{ type: 'text', text: JSON.stringify(fixture) }] });
    const raw = JSON.stringify(message.result);
    measurements.push({ tool: calls.get(message.id), raw, rawMcpResult: size(raw),
      rawJsonRpc: size(JSON.stringify(message)) });
  }
  assert.deepEqual(measurements.map(item => item.tool), ['editorlm_read_source_text', 'editorlm_get_source_processing_status']);
  const outputs = records.map((record, index) => ({ ...record, line: index + 1 })).filter(record =>
    record.type === 'response_item' && record.payload.type === 'custom_tool_call_output');
  assert.equal(outputs.length, 2);
  const markers = [fixture.head, fixture.middle, fixture.tail];
  outputs.forEach((record, index) => {
    const payload = record.payload;
    const call = records.find(entry => entry.type === 'response_item' && entry.payload.type === 'custom_tool_call'
      && entry.payload.call_id === payload.call_id).payload;
    assert.equal(call.name, 'exec');
    assert.ok(call.input.includes(index === 0 ? 'read_source_text' : 'get_source_processing_status'));
    const texts = payload.output.filter(block => block.type === 'input_text').map(block => block.text);
    assert.equal(texts.length, 2);
    assert.equal(texts[1], measurements[index].raw);
    assert.deepEqual(JSON.parse(JSON.parse(texts[1]).content[0].text), fixture);
    const allText = texts.join('');
    for (const marker of markers) assert.equal(allText.split(marker).length - 1, 1);
    assert.ok(!allText.includes('truncated output'));
    measurements[index] = { ...measurements[index], raw: undefined, callId: payload.call_id, rolloutLine: record.line,
      modelBoundBody: size(texts[1]), modelBoundTextIncludingHeader: size(allText),
      bodyMatchesRawEnvelopeExactly: true, decodedBodyMatchesFixture: true, markerCounts: [1, 1, 1] };
  });
  assert.equal(jsonl(path.join(root, 'bridge-calls.jsonl')).length, 2);
  const report = { passed: true, version: receipt.version,
    model: records.find(record => record.type === 'turn_context').payload.model,
    threadId, startedAt: receipt.startedAt, completedAt: receipt.completedAt,
    codeModeEnabledForExperiment: true, layer: 'rollout response_item.custom_tool_call_output input_text blocks',
    serverSha256: launch.serverSha256, configUnchanged: true,
    rolloutFile: path.basename(rolloutPath),
    rolloutSha256: createHash('sha256').update(fs.readFileSync(rolloutPath)).digest('hex'), measurements };
  fs.writeFileSync(path.join(root, 'delivery-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

function size(text) { return { characters: text.length, utf8Bytes: Buffer.byteLength(text) }; }

async function main() {
  const repo = path.resolve(__dirname, '..');
  const serverPath = path.join(repo, 'out/src/mcp/server.js');
  const cliPath = path.join(process.env.APPDATA, 'npm/node_modules/@openai/codex/bin/codex.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-codex-delivery-'));
  const codexRoot = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const config = path.join(codexRoot, 'config.toml');
  const fingerprint = file => fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
  const configBefore = fingerprint(config);
  const startedAt = new Date().toISOString();
  const version = execFileSync(process.execPath, [cliPath, '--version'], { encoding: 'utf8', windowsHide: true }).trim();
  const nonce = randomUUID().replaceAll('-', '');
  const markers = ['HEAD', 'MIDDLE', 'TAIL'].map(position => `${position}_DELIVERY_${nonce}`);
  const fixture = { head: markers[0], sourceId: 'synthetic-source', versionId: 'v1', canonicalRevision: 1,
    rows: [{ line: 1532, text: 'טקסט סינתטי "מצוטט"\nsecond line \\ source',
      link: 'vscode://editorlm.editorlm/open-pdf?sourceId=synthetic-source&versionId=v1&page=1', warning: '?' }],
    middle: markers[1], continuation: { start_line: 1533 }, tail: markers[2] };
  fs.writeFileSync(path.join(root, 'fixture.json'), JSON.stringify(fixture, null, 2));
  fs.mkdirSync(path.join(root, '.editorlm/state'), { recursive: true });
  fs.writeFileSync(path.join(root, '.editorlm/state/capabilities.json'), JSON.stringify({
    schemaVersion: 1, hosts: ['codex'], enabled: {}, pendingReload: false }));
  const secret = randomUUID();
  const pipeName = `\\\\.\\pipe\\editorlm-delivery-${randomUUID()}`;
  const sockets = new Set();
  const bridge = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const request = JSON.parse(buffer.slice(0, end));
      buffer = '';
      let response;
      if (request.secret !== secret || request.projectRoot !== root || request.host !== 'codex') {
        response = { ok: false, error: { code: 'fixture_scope', message: 'Unexpected scope.' } };
      } else if (request.method === 'project_capabilities') {
        response = { ok: true, result: { hosts: ['codex'], enabled: {} } };
      } else if (request.method === 'managed_tool' && ['read_source_text', 'source_processing_status'].includes(request.params.operation)) {
        fs.appendFileSync(path.join(root, 'bridge-calls.jsonl'), JSON.stringify({ operation: request.params.operation }) + '\n');
        response = { ok: true, result: fixture };
      } else {
        response = { ok: false, error: { code: 'fixture_read_only', message: 'Only synthetic read operations are allowed.' } };
      }
      socket.end(JSON.stringify(response) + '\n');
    });
  });
  await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(pipeName, resolve); });
  fs.writeFileSync(path.join(root, 'bridge.json'), JSON.stringify({ schemaVersion: 2, workspaceRoot: root,
    pipeName, secret, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }));
  const args = [cliPath, 'exec', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only', '--json', '-C', root,
    '--enable', 'code_mode', '--disable', 'apps', '--disable', 'plugins', '--disable', 'multi_agent',
    '--disable', 'browser_use', '--disable', 'computer_use', '--disable', 'image_generation', '--disable', 'shell_tool',
    '-c', 'web_search="disabled"', '-c', 'mcp_servers.editorlm.command=' + JSON.stringify(process.execPath),
    '-c', 'mcp_servers.editorlm.args=' + JSON.stringify([__filename, '--proxy', root, serverPath]),
    '-c', 'mcp_servers.editorlm.required=true',
    '-c', 'mcp_servers.editorlm.tools.editorlm_read_source_text.approval_mode="approve"',
    '-c', 'mcp_servers.editorlm.tools.editorlm_get_source_processing_status.approval_mode="approve"',
    '-c', 'mcp_servers.editorlm.enabled_tools=["editorlm_read_source_text","editorlm_get_source_processing_status"]', '-'];
  const prompt = 'This is an approved synthetic MCP delivery acceptance test, not document processing. ' +
    'Do not read files, search the web, load skills, run shell commands, delegate, or modify anything. ' +
    'Call editorlm_read_source_text once with source="sources/fixture.txt" and ' +
    'editorlm_get_source_processing_status once with source="sources/fixture.txt", refresh=false. ' +
    'Resolve the actual callable names from ALL_TOOLS in functions.exec, matching name.includes("read_source_text") ' +
    'and name.includes("get_source_processing_status"). MCP callable names include namespace prefixes; ' +
    'do not assume tools.editorlm_read_source_text exists. Invoke tools[matchedEntry.name](arguments). ' +
    'Use two separate functions.exec cells, each awaiting its one MCP tool and displaying the ENTIRE returned object with text(result). ' +
    'Do not print only content or parse fields before displaying; do not combine the two results. ' +
    'After both calls, reply only with the head, middle, and tail marker values that you actually received. ' +
    'If a tool or functions.exec is unavailable, report that and stop. Do not invent results.';
  fs.writeFileSync(path.join(root, 'launch.json'), JSON.stringify({ version, startedAt, args, prompt,
    serverSha256: fingerprint(serverPath), configBefore }, null, 2));
  console.log(JSON.stringify({ root, version, startedAt }));
  const out = fs.openSync(path.join(root, 'events.jsonl'), 'w');
  const err = fs.openSync(path.join(root, 'stderr.log'), 'w');
  let child;
  try {
    child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: ['pipe', out, err] });
    child.stdin.end(prompt);
    const timer = setTimeout(() => child.kill(), 180_000);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    clearTimeout(timer);
    const receipt = { root, version, exitCode: code, startedAt, completedAt: new Date().toISOString(),
      configUnchanged: fingerprint(config) === configBefore };
    fs.writeFileSync(path.join(root, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify(receipt));
    if (code !== 0 || !receipt.configUnchanged) process.exitCode = 1;
  } finally {
    fs.closeSync(out); fs.closeSync(err);
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => bridge.close(resolve));
  }
}
