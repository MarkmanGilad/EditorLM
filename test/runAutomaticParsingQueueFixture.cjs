// Holds two real registry slots, then releases them after the actual MCP start
// response and a queued status observation. The queue itself is production code.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readSourceRegistry } = require('../out/src/sources/sourceRegistry.js');
const { sourceRevision } = require('../out/src/shared/sourceState.js');
const { acquireRegisteredSourceOperation, finishRegisteredSourceOperation } = require('../out/src/sources/sourceOperationRegistry.js');
const { ManagedToolService, disposeSourceProcessingQueues } = require('../out/src/tools/managedToolService.js');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const root = await fs.realpath(process.argv[2]), base = await fs.realpath(path.resolve(__dirname, '../.test-runtime'));
  assert.equal(path.dirname(root).toLowerCase(), base.toLowerCase());
  assert.match(path.basename(root), /^plan14-host-[a-z0-9-]+$/);
  const tmp = path.join(root, '.editorlm/tmp'), marker = JSON.parse(await fs.readFile(path.join(tmp, 'queue-fixture.json'), 'utf8'));
  assert.equal(marker.synthetic, true); assert.equal(marker.source, 'sources/queue-target.pdf');
  const held = [], owner = { ownerId: randomUUID(), ownerPid: process.pid };
  try {
    for (const source of ['sources/queue-slot-1.md', 'sources/queue-slot-2.md']) {
      const record = (await readSourceRegistry(root)).sources[source];
      const operation = await acquireRegisteredSourceOperation(root, source, sourceRevision(record), 'extraction', owner);
      assert.ok(operation); held.push(operation);
    }
    console.log(JSON.stringify({ ready: true, root, ownerPid: process.pid, occupiedSlots: held.length }));
    const deadline = Date.now() + 300000;
    let queuedStart = false, queuedStatus = false;
    while (Date.now() < deadline) {
      const lines = await fs.readFile(path.join(tmp, 'host-tool-audit.jsonl'), 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; });
      const entries = lines.trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
      const targetRequests = entries.filter(e => e.event === 'request' && e.params?.source === marker.source);
      const results = new Map(entries.filter(e => e.event === 'result').map(e => [e.requestId, e.result]));
      queuedStart = targetRequests.some(e => e.params.operation === 'start_source_ocr' && results.get(e.requestId)?.status === 'queued');
      queuedStatus = targetRequests.some(e => e.params.operation === 'source_processing_status' && results.get(e.requestId)?.sources?.some(s => s.path === marker.source && s.state === 'queued'));
      if (queuedStart && queuedStatus) break;
      await delay(200);
    }
    assert.ok(queuedStart && queuedStatus, 'No observed queued start plus status before the deadline');
    for (const operation of held.splice(0)) await finishRegisteredSourceOperation(root, 'extraction', operation);
    const service = new ManagedToolService(root, async () => { throw Error('Viewer is outside the queue fixture.'); });
    await service.resumeSourceProcessing();
    while (Date.now() < deadline) {
      const record = (await readSourceRegistry(root)).sources[marker.source];
      const state = record.versions[record.currentVersion].domains.extraction;
      assert.notEqual(state.status, 'failed', state.note);
      if (state.status === 'finished' && !record.activeOperations?.extraction && !record.extractionRequest) {
        const proof = { checkedAt: new Date().toISOString(), realQueue: true, capacityReservationsSynthetic: true,
          queuedStart, queuedStatus, finished: true, sourceId: record.sourceId, versionId: record.currentVersion };
        await fs.writeFile(path.join(tmp, 'queue-run-proof.json'), JSON.stringify(proof, null, 2));
        console.log(JSON.stringify(proof)); return;
      }
      await delay(200);
    }
    throw Error('Queued extraction did not finish before the deadline');
  } finally {
    disposeSourceProcessingQueues();
    for (const operation of held) await finishRegisteredSourceOperation(root, 'extraction', operation);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
