/** Explicit local acceptance only; never run private documents from npm test.
 * Usage: node out/test/repairOsmoAcceptance.js <approved-source-directory> [isolated-project-to-resume]
 * Keeps the isolated project and a text-free report for inspection.
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { initializeTestProject } from './projectFixture.js';
import { processExistingBasicTextSources } from '../src/sources/basicProcessing.js';
import { readSourceRegistry } from '../src/sources/sourceRegistry.js';
import { ManagedToolService, disposeSourceProcessingQueues } from '../src/tools/managedToolService.js';

const digest = async (file: string) => createHash('sha256').update(await fs.readFile(file)).digest('hex');
async function settled(root: string, source: string) {
  const until = Date.now() + 3_600_000;
  while (Date.now() < until) {
    const r = (await readSourceRegistry(root)).sources[source]!;
    if (!r.extractionRequest && !r.activeOperations?.extraction) return r;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw Error('Acceptance OCR deadline exceeded');
}

async function main() {
  assert.ok([3, 4].includes(process.argv.length), 'Supply the approved original sources directory and optional isolated project');
  const sourceRoot = path.resolve(process.argv[2]!);
  const resuming = process.argv[3] !== undefined;
  const root = resuming ? path.resolve(process.argv[3]!) : await fs.mkdtemp(path.join(tmpdir(), 'editorlm-repair-'));
  assert.notEqual(root, sourceRoot);
  if (resuming) {
    const saved = JSON.parse(await fs.readFile(path.join(root, 'acceptance-report.json'), 'utf8'));
    assert.equal(saved.isolatedProject, root, 'Only this isolated acceptance project can be resumed');
  }
  console.log(JSON.stringify({ isolatedProject: root }));
  const report: any = { isolatedProject: root, startedAt: new Date().toISOString(), sources: [] };
  try {
    if (!resuming) await initializeTestProject(root);
    const originals = [
      { name: 'אוסמו - תביעה מלאה.pdf', copy: 'claim.pdf', pages: 111 },
      { name: 'אוסמו תיק רפואי.pdf', copy: 'medical.pdf', pages: 185 },
    ];
    for (const item of originals) {
      const sha256 = await digest(path.join(sourceRoot, item.name));
      if (!resuming) await fs.copyFile(path.join(sourceRoot, item.name), path.join(root, 'sources', item.copy));
      assert.equal(await digest(path.join(root, 'sources', item.copy)), sha256);
      report.sources.push({ source: `sources/${item.copy}`, sha256, expectedPages: item.pages });
    }
    await processExistingBasicTextSources(root);
    const service = new ManagedToolService(root, async () => { throw Error('No provider or viewer calls permitted'); });
    for (const entry of report.sources) {
      const record = (await readSourceRegistry(root)).sources[entry.source]!;
      if (!record.lastProcessed?.ocrManifestPath) await service.startSourceOcr(entry.source, 'ocr', undefined, ['eng', 'heb']);
    }
    for (const entry of report.sources) {
      const record = await settled(root, entry.source);
      assert.notEqual(record.lastAttempt?.outcome, 'failed', JSON.stringify(record.lastAttempt));
      const p = record.lastProcessed!;
      const manifest = JSON.parse(await fs.readFile(path.join(root, p.ocrManifestPath), 'utf8'));
      const mapping = JSON.parse(await fs.readFile(path.join(root, p.locationMapPath), 'utf8'));
      const inventory = mapping.pdfInventory;
      assert.equal(inventory.inventoryVersion, 3);
      assert.equal(inventory.pageCount, entry.expectedPages);
      assert.equal(p.coverage.adapter, 'pdf:5');
      const queue: any[] = [];
      let cursor: string | undefined;
      do {
        const result = await service.getSourceReviewQueue(entry.source, 'all', { limit: 50, cursor });
        queue.push(...result.items); cursor = result.nextCursor ?? undefined;
      } while (cursor);
      entry.engine = manifest.engineVersion; entry.languages = manifest.languages; entry.dpi = manifest.dpi;
      entry.runtimeSignature = manifest.ocrRuntimeSignature; entry.languageData = manifest.languageData;
      entry.ocrTriage = manifest.ocrTriage;
      entry.inventoryPages = inventory.pages.length;
      entry.appearanceRequired = inventory.pages.filter((p: any) => p.appearanceRequired).length;
      assert.equal(entry.appearanceRequired, 0, 'Scan masks must not impose blanket appearance review');
      entry.pages = [];
      for (const page of manifest.pages) {
        const physical = inventory.pages[page.page - 1];
        const raw = await fs.readFile(path.join(root, page.rawTextPath), 'utf8');
        const row = queue.find(item => item.page === page.page);
        const reasons = page.ocrReviewReasons ?? [];
        const mandatory = page.mode === 'ocr' && reasons.length > 0;
        assert.equal(row?.transcription?.status === 'pending', mandatory, `OCR queue disagrees on page ${page.page}`);
        if (mandatory) assert.deepEqual(row.transcription.reviewReasons, reasons);
        assert.notEqual(row?.appearance?.required, true);
        entry.pages.push({ page: page.page, mode: page.mode, textCharacters: raw.length, scanPage: physical.scanPage,
          imageCount: physical.imageCount, maskCount: physical.scanEvidence?.maskElementIds.length ?? 0,
          ocrReviewReasons: reasons, queuedTextReview: mandatory, appearanceRequired: physical.appearanceRequired });
      }
      // Try the actual worker route that previously erased canonical OCR.
      const protectedPaths = [p.parsedTextPath, p.locationMapPath, p.ocrManifestPath,
        path.posix.join(path.posix.dirname(p.ocrManifestPath), 'corrections.jsonl'),
        path.posix.join(path.posix.dirname(p.ocrManifestPath), 'review-queue.json')];
      const hashes = await Promise.all(protectedPaths.map((file: string) => digest(path.join(root, file))));
      const selected = manifest.pages.find((page: any) => page.mode === 'ocr');
      assert.ok(selected, 'Actual OCR must have run');
      await service.startSourceOcr(entry.source, 'agent_vision_pages', String(selected.page));
      const rejected = await settled(root, entry.source);
      assert.equal(rejected.lastAttempt?.errorCode, 'source_review_route_conflict');
      assert.equal(rejected.lastProcessed?.parsedTextPath, p.parsedTextPath);
      assert.equal(rejected.lastProcessed?.locationMapPath, p.locationMapPath);
      assert.deepEqual(await Promise.all(protectedPaths.map((file: string) => digest(path.join(root, file)))), hashes);
      const status = await service.sourceProcessingStatus(entry.source, { detail: 'record' });
      assert.equal(status.sources[0]?.errorCode, 'source_review_route_conflict');
      assert.equal(status.sources[0]?.canonicalText?.usable, true);
      entry.routeRejection = { code: rejected.lastAttempt.errorCode, protectedArtifactHashes: hashes,
        state: status.sources[0]?.state, nextAction: status.sources[0]?.nextAction, canonicalTextUsable: true };
      entry.canonicalTextSha256 = p.canonicalTextSha256;
      entry.locationMapSha256 = p.locationMapSha256;
      console.log(JSON.stringify({ source: entry.source, pages: entry.inventoryPages,
        ocrReviews: entry.pages.filter((p: any) => p.queuedTextReview).length, appearanceReviews: entry.appearanceRequired, routeRejection: 'passed' }));
      await fs.writeFile(path.join(root, 'acceptance-report.json'), JSON.stringify(report, null, 2));
    }
    for (let i = 0; i < originals.length; i++) {
      assert.equal(await digest(path.join(sourceRoot, originals[i]!.name)), report.sources[i].sha256);
      assert.equal(await digest(path.join(root, 'sources', originals[i]!.copy)), report.sources[i].sha256);
    }
    report.completedAt = new Date().toISOString(); report.passed = true;
  } catch (error) {
    report.passed = false; report.error = String(error); throw error;
  } finally {
    await fs.writeFile(path.join(root, 'acceptance-report.json'), JSON.stringify(report, null, 2));
    disposeSourceProcessingQueues();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
