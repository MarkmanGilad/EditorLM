#!/usr/bin/env node
// Controlled acceptance transport, not a production/account bridge. The child is
// the real product MCP server and local mutations use the real ManagedToolService.
// Guidance JSON is composed by the product SkillStore for the selected host.
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFile } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { ManagedToolService, disposeSourceProcessingQueues } = require('../out/src/tools/managedToolService.js');
const { dispatchRenderedRequest } = require('../out/src/tools/renderedSourcePage.js');
const { readProjectCapabilities } = require('../out/src/capabilities/projectState.js');
const { publicError, fallbackErrorDiagnostic } = require('../out/src/shared/publicError.js');

function argument(name) { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; }
function fault(code, message) { return Object.assign(new Error(message), { code, publicMessage: true }); }
function inside(parent, child) { const rel = path.relative(parent, child); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel); }
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
function metadata(value, key = '', depth = 0) {
  if (/secret|token|authorization|password|imageBase64|^data$/i.test(key)) return '[redacted]';
  if (depth > 15) return '[depth bounded]';
  if (typeof value === 'string') return /^(body|text|reviewed_text|corrected_text|content)$/i.test(key) || value.length > 600
    ? { characters: value.length, sha256: digest(value) } : value;
  if (Array.isArray(value)) return value.slice(0, 1000).map(item => metadata(item, key, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, metadata(v, k, depth + 1)]));
  return value;
}

async function main() {
  const supplied = argument('--project-root');
  const host = argument('--host');
  if (!supplied || !path.isAbsolute(supplied) || !['codex', 'claude-code'].includes(host)) throw Error('Use --project-root ABS --host codex|claude-code.');
  const repo = await fs.realpath(path.resolve(__dirname, '..'));
  const testBase = await fs.realpath(path.join(repo, '.test-runtime'));
  const root = await fs.realpath(supplied);
  const externalTestBase = path.join(require('node:os').tmpdir(), 'editorlm-06-native');
  const allowedBases = [testBase, await fs.realpath(externalTestBase).catch(() => undefined)].filter(Boolean);
  if (!allowedBases.some(base => path.dirname(root).toLowerCase() === base.toLowerCase()) || !/^plan14-host-[a-z0-9-]+$/i.test(path.basename(root))) {
    throw Error('Acceptance bridge only allows direct roots in the dedicated local test directories.');
  }
  const tmp = await fs.realpath(path.join(root, '.editorlm', 'tmp'));
  if (!inside(root, tmp)) throw Error('Synthetic project temporary directory escapes its root.');
  const guidancePath = await fs.realpath(path.join(tmp, 'host-guidance.json'));
  if (!inside(root, guidancePath)) throw Error('Guidance file escapes the synthetic root.');
  const guidance = JSON.parse(await fs.readFile(guidancePath, 'utf8'));
  const auditPath = path.join(tmp, 'host-tool-audit.jsonl');
  const auditStat = await fs.lstat(auditPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (auditStat?.isSymbolicLink()) throw Error('Audit log cannot be a link.');
  let auditTail = Promise.resolve();
  const audit = entry => { auditTail = auditTail.then(() => fs.appendFile(auditPath, JSON.stringify({ at: new Date().toISOString(), host, pid: process.pid, ...entry }) + '\n', 'utf8')); return auditTail; };
  const service = new ManagedToolService(root, async () => { throw fault('acceptance_ui_unavailable', 'Native PDF opening is unavailable in this controlled bridge. Use the rendered-page tool.'); });
  if (guidance.automaticSourceConversion === true) await service.resumeSourceProcessing();

  function bodyPayload(payload, request) {
    if (!payload || typeof payload.body !== 'string' || digest(payload.body) !== payload.sha256
      || typeof payload.version !== 'string' || typeof payload.minimumClientVersion !== 'string') {
      throw fault('acceptance_guidance_invalid', 'Missing or digest-invalid composed fixture guidance.');
    }
    return { ...payload, requestId: request.requestId, expiresAt: new Date(Date.now() + 3600_000).toISOString(), droppedCapabilities: [] };
  }
  async function managed(p) {
    const localPath = async value => {
      if (typeof value !== 'string' || !value.trim() || path.isAbsolute(value)
        || !inside(root, path.resolve(root, value))) throw fault('acceptance_path_scope', 'Only paths within this synthetic project are permitted.');
      let existing = path.resolve(root, value);
      for (;;) {
        try {
          const actual = await fs.realpath(existing);
          if (actual !== root && !inside(root, actual)) throw fault('acceptance_path_scope', 'Path resolves outside this synthetic project.');
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          existing = path.dirname(existing);
        }
      }
    };
    if (p.source !== undefined) await localPath(p.source);
    for (const field of ['sources', 'documents']) {
      if (p[field] !== undefined) {
        if (!Array.isArray(p[field])) throw fault('invalid_tool_request', `${field} must be an array.`);
        for (const value of p[field]) await localPath(value);
      }
    }
    const source = () => { if (typeof p.source !== 'string' || !p.source.trim()) throw fault('invalid_tool_request', 'source is required.'); return p.source; };
    switch (p.operation) {
      case 'read_source_text': return service.readSourceText(source(), p);
      case 'source_line_metadata': return service.getSourceLineMetadata(source(), p);
      case 'check_references': return service.checkReferences(p.documents);
      case 'correct_source_text': return service.correctDirectSourceText(source(), p.version, p.text, p.text_origin);
      case 'update_source_record': return service.updateSourceRecord(source(), p.version, p.fields);
      case 'source_processing_status': return service.sourceProcessingStatus(p.source === undefined ? undefined : source(), { detail: p.detail, refresh: p.refresh });
      case 'extract_source': return service.extractSource(source(), p.notebook_output_limits);
      case 'start_source_ocr': return service.startSourceOcr(source(), p.mode ?? 'ocr', p.pages, p.languages);
      case 'get_source_review_queue': return service.getSourceReviewQueue(source(), p.status ?? 'pending', { item_type: p.item_type, view: p.view, cursor: p.cursor, limit: p.limit, context_id: p.context_id });
      case 'get_rendered_source_page': return dispatchRenderedRequest(service, p);
      case 'submit_source_page_review': { const { operation, source: suppliedSource, ...request } = p; return service.submitSourceReview(source(), request); }
      case 'submit_source_coverage': { const { operation, source: suppliedSource, ...request } = p; return service.submitSourceCoverage(source(), request); }
      case 'complete_source_review': return service.completeSourceReview(source());
      case 'update_corpus_map': return service.updateCorpusMap();
      case 'estimate_embedding_tokens': return service.estimateEmbeddingTokens(p.sources);
      case 'build_evidence_pdf': await localPath(p.selectionPath); return service.buildEvidencePdf(p.selectionPath);
      default: throw fault('acceptance_operation_unavailable', `Operation ${String(p.operation)} is outside the controlled local acceptance bridge.`);
    }
  }
  async function dispatch(request) {
    if (request.host !== host || path.resolve(request.projectRoot ?? '').toLowerCase() !== root.toLowerCase()) throw fault('workspace_mismatch', 'Acceptance request host or workspace differs.');
    const p = request.params ?? {};
    if (guidance.unavailable?.includes(request.method) && ['get_project_workflow', 'get_skill', 'get_skill_reference'].includes(request.method)) {
      throw fault('managed_service_unavailable', 'Managed guidance is temporarily unavailable.');
    }
    switch (request.method) {
      case 'project_capabilities': return readProjectCapabilities(root);
      case 'get_skill': return bodyPayload(guidance.skills?.[p.name], p);
      case 'get_project_workflow': return bodyPayload(guidance.workflow, p);
      case 'get_skill_reference': {
        const bundle = guidance.references?.[p.name];
        if (!bundle || bundle.version !== p.version) throw fault('skill_binding_stale', 'Reload the selected core.');
        const references = p.referenceIds.map(id => {
          const reference = bundle.references.find(value => value.id === id);
          if (!reference) throw fault('skill_reference_not_declared', 'Use declared reference IDs.');
          return reference;
        });
        return { ...bundle, references, remaining_reference_ids: [], requestId: p.requestId, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      }
      case 'managed_tool': return managed(p);
      case 'lookup_impairment_schedule': {
        if (!(await readProjectCapabilities(root)).enabled['medical.il-disability']) throw fault('capability_not_enabled', 'Medical capability is not enabled.');
        const lookup = {};
        for (const key of ['action', 'cursor', 'query', 'chapter', 'limit', 'view']) if (p[key] !== undefined) lookup[key] = p[key];
        if (p.provisionId !== undefined) lookup.provision_id = p.provisionId;
        const { stdout } = await exec('python', ['-B', '-c',
          'import sys,json; from pathlib import Path; sys.path.insert(0,sys.argv[1]); from schedule_store import ScheduleStore; r=ScheduleStore(Path(sys.argv[1])/"law").lookup(**json.loads(sys.argv[2])); sys.stdout.buffer.write(json.dumps(r,ensure_ascii=False).encode("utf-8"))',
          path.join(repo, 'gateway/skill-service'), JSON.stringify(lookup)], { maxBuffer: 2_000_000, windowsHide: true,
          env: { ...process.env, PYTHONPATH: path.join(repo, '.test-runtime/skill-service-deps'),
            TIKTOKEN_CACHE_DIR: path.join(repo, '.test-runtime/tokenizer-cache') } });
        return { ...JSON.parse(stdout), requestId: p.requestId };
      }
      case 'extract_law_provision': {
        if (!(await readProjectCapabilities(root)).enabled['medical.il-disability']) throw fault('capability_not_enabled', 'Medical capability is not enabled.');
        const { extractLawProvision } = require('../out/src/impairmentSchedule/sourceExtractor.js');
        return extractLawProvision(path.join(root, '.editorlm/law/impairment-schedule/DisabilityStatue.html'), p);
      }
      case 'open_project_file': throw fault('acceptance_ui_unavailable', 'The controlled headless acceptance host has no editor window. Report the file path for the user to open; do not claim it was opened.');
      case 'account_snapshot': return {
        schemaVersion: 1, accountStatus: 'active', model: 'text-embedding-3-large',
        pricingVersion: 'synthetic-acceptance-status-only', allowanceTokens: 0, usedTokens: 0, reservedTokens: 0,
        fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
      };
      case 'embed': throw fault('acceptance_external_provider_disabled', 'Embedding-provider calls are disabled in this local acceptance bridge. Account status is synthetic; use per-source status and the local token estimate.');
      default: throw fault('acceptance_operation_unavailable', `Bridge method ${String(request.method)} is unavailable in this controlled local test.`);
    }
  }
  const secret = randomBytes(32).toString('hex');
  const id = randomUUID();
  const pipeName = process.platform === 'win32' ? `\\\\.\\pipe\\editorlm-plan14-${id}` : path.join(tmp, `bridge-${id}.sock`);
  const descriptorPath = path.join(tmp, `bridge-${id}.json`);
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.setEncoding('utf8'); socket.setTimeout(17 * 60_000, () => socket.destroy());
    let buffer = ''; let consumed = false;
    socket.on('data', chunk => {
      if (consumed) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 8_000_000) { consumed = true; socket.destroy(); return; }
      const end = buffer.indexOf('\n'); if (end < 0) return;
      consumed = true;
      void (async () => {
        let request; const requestId = randomUUID(); const started = Date.now();
        try {
          request = JSON.parse(buffer.slice(0, end));
          const provided = Buffer.from(String(request.secret ?? ''));
          const expected = Buffer.from(secret);
          if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) throw fault('acceptance_unauthorized', 'Invalid local bridge credential.');
          await audit({ event: 'request', requestId, method: request.method, params: metadata(request.params) });
          const result = await dispatch(request);
          await audit({ event: 'result', requestId, method: request.method, durationMs: Date.now() - started, result: metadata(result) });
          socket.end(JSON.stringify({ ok: true, result }) + '\n');
        } catch (error) {
          const failure = publicError(error, 'acceptance_bridge_error');
          await audit({ event: 'error', requestId, method: request?.method, durationMs: Date.now() - started, error: failure,
            diagnostic: fallbackErrorDiagnostic(error, 'acceptance_bridge_error', request?.params?.operation ?? request?.method) });
          socket.end(JSON.stringify({ ok: false, error: failure }) + '\n');
        }
      })().catch(error => { process.stderr.write(`Acceptance bridge: ${error.message}\n`); socket.destroy(); });
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipeName, resolve); });
  await fs.writeFile(descriptorPath, JSON.stringify({ schemaVersion: 2, workspaceRoot: root, pipeName, secret, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 12 * 3600_000).toISOString() }), { flag: 'wx' });
  await audit({ event: 'start', transport: 'controlled local named-pipe bridge', productMcp: 'out/src/mcp/server.js', guidanceSha256: digest(JSON.stringify(guidance)), providerCallsDisabled: true });
  const child = spawn(process.execPath, [path.join(repo, 'out/src/mcp/server.js'), '--bridge', descriptorPath, '--project-root', root, '--agent-host', host], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  process.stdin.pipe(child.stdin); child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
  child.stdin.on('error', () => {});
  let stopping = false;
  async function stop(code) {
    if (stopping) return; stopping = true;
    disposeSourceProcessingQueues();
    if (child.exitCode === null) child.kill();
    for (const socket of sockets) socket.destroy();
    server.close();
    await fs.unlink(descriptorPath).catch(() => {});
    await audit({ event: 'stop', code });
    process.exit(code);
  }
  child.on('error', error => { process.stderr.write(`${error.message}\n`); void stop(1); });
  child.on('close', code => { void stop(code ?? 1); });
  process.once('SIGTERM', () => { void stop(0); }); process.once('SIGINT', () => { void stop(0); });
}
main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
