import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';

// Claude Code may deliver structuredContent to the model instead of text blocks.
// Exercise the real stdio server: metadata alone must never replace a skill body.
for (const host of ['codex', 'claude-code'] as const) {
  test(`MCP ${host} preserves complete managed guidance for its native consumer`, { timeout: 15_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'editorlm-mcp-guidance-'));
    const secret = randomUUID();
    const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\editorlm-guidance-${randomUUID()}` : join(root, 'bridge.sock');
    const descriptor = join(root, 'bridge.json');
    const bodies: Record<string, string> = {
      get_project_workflow: '# Full workflow\n\nUse current canonical text while pending reviews remain visible.\n\nסוף הוראות העבודה.\n',
      get_project_tool_guide: '# Full tool guide\n\nRead status without mutation. Never equate metadata with guidance.\n\nסוף מדריך הכלים.\n',
      get_skill: '# Full draft skill\n\nOne notice per new writing request; continue supported writing.\n\nסוף הסקיל.\n',
    };
    let dropped: Array<{ id: string; version: string; reason: string }> = [];
    const observed: string[] = [];
    const generalCalls: string[] = [];
    const generalResult = { head: 'HEAD_ENVELOPE', rows: [{ line: 1532, text: 'טקסט "מצוטט"\nsecond line \\ source',
      sourceId: 'source-fixture', versionId: 'v1', link: 'vscode://editorlm.editorlm/open-pdf?page=1', warning: '?' }],
      middle: 'MIDDLE_ENVELOPE', state: 'awaiting_review', continuation: { start_line: 1533 }, tail: 'TAIL_ENVELOPE' };
    const sockets = new Set<net.Socket>();
    const server = net.createServer(socket => {
      sockets.add(socket); socket.once('close', () => sockets.delete(socket)); socket.on('error', () => undefined);
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('data', chunk => {
        buffer += chunk;
        const end = buffer.indexOf('\n');
        if (end < 0) return;
        const request = JSON.parse(buffer.slice(0, end));
        buffer = '';
        if (request.secret !== secret || request.projectRoot !== root || request.host !== host || (!bodies[request.method] && request.method !== 'managed_tool')) {
          socket.end(JSON.stringify({ ok: false, error: { code: 'fixture_scope', message: 'Unexpected bridge request.' } }) + '\n');
          return;
        }
        if (request.method === 'managed_tool') {
          generalCalls.push(request.params.operation);
          socket.end(JSON.stringify({ ok: true, result: generalResult }) + '\n');
          return;
        }
        observed.push(request.method);
        const body = bodies[request.method]!;
        socket.end(JSON.stringify({ ok: true, result: {
          name: request.params.name, body, version: '1.2.3', minimumClientVersion: '2.3.0',
          sha256: createHash('sha256').update(body).digest('hex'), requestId: request.params.requestId,
          expiresAt: new Date(Date.now() + 60_000).toISOString(), droppedCapabilities: dropped,
          topic: request.method === 'get_project_tool_guide' ? request.params.topic ?? null : undefined,
        } }) + '\n');
      });
    });
    let child: ChildProcessWithoutNullStreams | undefined;
    let childClosed: Promise<void> | undefined;
    let closeLines: (() => void) | undefined;
    try {
      await mkdir(join(root, '.editorlm', 'state'), { recursive: true });
      await writeFile(join(root, '.editorlm', 'state', 'capabilities.json'), JSON.stringify({ schemaVersion: 1, hosts: [host], enabled: {}, pendingReload: false }));
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve); });
      await writeFile(descriptor, JSON.stringify({ schemaVersion: 2, workspaceRoot: root, pipeName: pipe, secret,
        expiresAt: new Date(Date.now() + 60_000).toISOString() }));
      child = spawn(process.execPath, [join(process.cwd(), 'out/src/mcp/server.js'), '--bridge', descriptor, '--project-root', root, '--agent-host', host], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      childClosed = new Promise(resolve => child!.once('close', () => resolve()));
      let stderr = '';
      child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => { stderr += chunk; });
      const replies = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      closeLines = () => lines.close();
      lines.on('line', line => {
        const response = JSON.parse(line), reply = replies.get(response.id);
        if (!reply) return;
        replies.delete(response.id); clearTimeout(reply.timer); reply.resolve(response);
      });
      child.on('error', error => { for (const reply of replies.values()) { clearTimeout(reply.timer); reply.reject(error); } replies.clear(); });
      let nextId = 0;
      const call = (method: string, params: unknown): Promise<any> => new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => { replies.delete(id); reject(Error(`MCP guidance call timed out: ${stderr}`)); }, 5000);
        replies.set(id, { resolve, reject, timer });
        child!.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
      assert.equal((await call('initialize', {})).result.serverInfo.name, 'editorlm');
      for (const method of Object.keys(bodies)) {
        for (const withDrop of method === 'get_skill' ? [false] : [false, true]) {
          dropped = withDrop ? [{ id: 'optional.fixture', version: '1.0.0', reason: 'access unavailable' }] : [];
          const response = await call('tools/call', { name: method, arguments: method === 'get_skill' ? { name: 'editorlm-draft' } : {} });
          assert.equal(response.error, undefined, stderr);
          assert.notEqual(response.result.isError, true, JSON.stringify(response.result));
          const result = response.result;
          assert.equal(result.content.length, 1);
          assert.equal(result.content[0].type, 'text');
          const text = result.content[0].text;
          assert.equal(typeof text, 'string');
          assert.ok(text.endsWith(bodies[method]!), `${method} lost or truncated the complete body`);
          if (withDrop) assert.match(text, /optional\.fixture@1\.0\.0 \(access unavailable\).*Manage Capabilities/);
          else assert.equal(text, bodies[method]);
          assert.equal(result.structuredContent.sha256, createHash('sha256').update(bodies[method]!).digest('hex'));
          if (host === 'claude-code') {
            // Mirrors the native host transcript's structured-only delivery.
            const delivered = JSON.parse(JSON.stringify(result.structuredContent));
            assert.equal(delivered.body, text, `${method} structured consumer must receive the whole guidance including notices`);
          }
          if (method === 'get_skill') assert.equal(result.structuredContent.name, 'editorlm-draft');
        }
      }
      assert.deepEqual(observed, ['get_project_workflow', 'get_project_workflow', 'get_project_tool_guide', 'get_project_tool_guide', 'get_skill']);
      for (const name of ['editorlm_read_source_text', 'editorlm_get_source_processing_status', 'editorlm_update_source_record']) {
        const response = await call('tools/call', { name, arguments: { source: 'sources/fixture.txt', fields: { description: 'fixture' } } });
        assert.equal(response.error, undefined, stderr);
        const result = response.result;
        assert.notEqual(result.isError, true, JSON.stringify(result));
        assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(generalResult) }]);
        assert.deepEqual(JSON.parse(result.content[0].text), generalResult);
        if (host === 'claude-code') assert.deepEqual(result.structuredContent, generalResult);
        else {
          assert.equal(Object.hasOwn(result, 'structuredContent'), false);
          const old = JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(generalResult, null, 2) }], structuredContent: generalResult });
          const current = JSON.stringify(result);
          assert.ok(current.length < old.length);
          assert.ok(Buffer.byteLength(current) < Buffer.byteLength(old));
          if (name === 'editorlm_read_source_text') t.diagnostic(JSON.stringify({ host, measurement: 'serialized MCP result',
            before: { characters: old.length, utf8Bytes: Buffer.byteLength(old) },
            after: { characters: current.length, utf8Bytes: Buffer.byteLength(current) } }));
          for (const marker of ['HEAD_ENVELOPE', 'MIDDLE_ENVELOPE', 'TAIL_ENVELOPE']) assert.equal(current.split(marker).length - 1, 1);
        }
      }
      assert.deepEqual(generalCalls, ['read_source_text', 'source_processing_status', 'update_source_record']);
    } finally {
      child?.stdin.end();
      if (childClosed) {
        const timer = setTimeout(() => child?.kill(), 1000);
        await childClosed; clearTimeout(timer);
      }
      closeLines?.();
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
}
