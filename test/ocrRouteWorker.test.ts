import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { initializeTestProject, submitFixturePageReview } from './projectFixture.js';
import { readSourceRegistry } from '../src/sources/sourceRegistry.js';
import { ManagedToolService, disposeSourceProcessingQueues } from '../src/tools/managedToolService.js';
import { waitForSourceProcessing } from './sourceProcessingFixtures.js';

for (const lowWords of [0, 21]) test(`real queued route rejection preserves Python diagnosis and usable text (${lowWords} low-confidence words)`, async t => {
  const runtime = path.join(process.env.LOCALAPPDATA ?? '', 'EditorLM/runtime/python-3.12.10/Scripts/python.exe');
  if (process.platform !== 'win32' || !await fs.access(runtime).then(() => true, () => false)) {
    t.skip('Installed managed Python runtime required for actual worker acceptance'); return;
  }
  const root = await fs.mkdtemp(path.join(tmpdir(), 'editorlm-route-worker-'));
  const source = 'sources/targeted.pdf';
  try {
    await initializeTestProject(root);
    await promisify(execFile)('python', ['-B', '-c', `import sys,shutil
sys.path.insert(0,'test')
from pdf_targeted_review_test import reviewed_ocr_fixture
with reviewed_ocr_fixture(publish_review=False,low_words=${lowWords}) as (root,source,relative,registry,*_):
 if ${lowWords}: (root/registry['sources'][relative]['ocrPending']['correctionsPath']).write_text('')
 shutil.copytree(root,sys.argv[1],dirs_exist_ok=True)`, root]);
    const service = new ManagedToolService(root, async () => { throw Error('No external calls'); });
    const first = (await readSourceRegistry(root)).sources[source]!;
    const p = structuredClone(first.lastProcessed!);
    const files = [p.parsedTextPath, p.locationMapPath, p.ocrManifestPath,
      path.posix.join(path.posix.dirname(p.ocrManifestPath), 'corrections.jsonl'),
      path.posix.join(path.posix.dirname(p.ocrManifestPath), 'review-queue.json')];
    const bytes = await Promise.all(files.map(file => fs.readFile(path.join(root, file))));
    for (const mode of ['agent_vision', 'agent_vision_pages'] as const) {
      await service.startSourceOcr(source, mode, mode === 'agent_vision_pages' ? '1' : undefined);
      const failed = await waitForSourceProcessing(root, source);
      assert.equal(failed.lastAttempt.errorCode, 'source_review_route_conflict');
      assert.match(failed.lastAttempt.error, /Review route conflict on pages 1/,
        'Python diagnosis must survive queue finalization, not become its generic worker message');
      assert.equal(failed.activeOperations, undefined);
      assert.equal(failed.extractionRequest, undefined);
      assert.deepEqual(failed.lastProcessed, p);
      assert.deepEqual(await Promise.all(files.map(file => fs.readFile(path.join(root, file)))), bytes);
      for (const detail of ['summary', 'record']) {
        const response = await service.sourceProcessingStatus(source, { detail });
        const item = response.sources[0]!;
        assert.equal(item.errorCode, 'source_review_route_conflict');
        assert.match(item.error!, /Review route conflict on pages 1/,
          'Both summary and record detail must identify the affected pages');
        assert.equal(item.canonicalText?.usable, true);
        if (lowWords) assert.equal(item.nextAction, 'editorlm_get_source_review_queue');
        else assert.match(item.nextAction!, /No supported route change/,
          'A resolved source has no pending transcription item to recommend');
      }
    }
    // A normal same-mode rerun clears the rejected-attempt diagnostic. Complete
    // its genuine OCR queue rather than changing routes to review its text.
    await service.startSourceOcr(source, 'ocr');
    const resumed = await waitForSourceProcessing(root, source);
    assert.notEqual(resumed.lastAttempt.outcome, 'failed', JSON.stringify(resumed.lastAttempt));
    assert.equal((await service.sourceProcessingStatus(source)).sources[0]?.errorCode, undefined);
    const queue = await service.getSourceReviewQueue(source);
    for (const item of queue.items) await submitFixturePageReview(service, source, item.itemId, 'corrected', 'Complete synthetic verified transcription.');
    if (queue.items.length) await service.completeSourceReview(source);
    assert.equal((await service.sourceProcessingStatus(source)).sources[0]?.canonicalText?.usable, true);
  } finally { disposeSourceProcessingQueues(); await fs.rm(root, { recursive: true, force: true }); }
});
