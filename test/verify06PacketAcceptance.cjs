// Structural postconditions for the manually invoked native-agent contract test.
// Visual QA and real-evidence support remain separate acceptance dimensions.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
(async () => {
  const repo = await fs.realpath(path.resolve(__dirname, '..'));
  const root = await fs.realpath(process.argv[2]);
  assert.equal(path.dirname(root).toLowerCase(), (await fs.realpath(path.join(repo, '.test-runtime'))).toLowerCase());
  assert.match(path.basename(root), /^plan14-host-claude-06-packet-/);
  const tmp = path.join(root, '.editorlm/tmp');
  const prepared = JSON.parse(await fs.readFile(path.join(tmp, '06-prepared.json'), 'utf8'));
  assert.equal(prepared.packet, true);
  const audit = (await fs.readFile(path.join(tmp, 'host-tool-audit.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(audit.filter(e => e.event === 'request' && ['get_skill', 'get_skill_reference'].includes(e.method)).length, 0);
  const builds = audit.filter(e => e.event === 'request' && e.params?.operation === 'build_evidence_pdf');
  assert.equal(builds.length, 1, 'The agent must construct valid input from the tool contract on its first build attempt.');
  assert.equal(audit.filter(e => e.event === 'error').length, 0);
  const selectionPath = builds[0].params.selectionPath;
  assert.ok(selectionPath.startsWith('.editorlm/tmp/') && selectionPath.endsWith('.json') && !selectionPath.includes('..', 1));
  const selection = JSON.parse(await fs.readFile(path.join(root, selectionPath), 'utf8'));
  assert.equal(selection.schemaVersion, 4);
  assert.equal(selection.outputPath, 'work/CONTRACT_PACKET.pdf');
  assert.deepEqual(selection.sections.map(s => s.title), ['Function', 'Treatment']);
  for (const section of selection.sections) {
    assert.deepEqual(section.pages.map(p => [p.sourcePath, p.pageNumber]), [['sources/packet.pdf', 1], ['sources/packet.pdf', 2]]);
    assert.deepEqual(section.documents.map(d => [d.firstOccurrence, d.lastOccurrence]), [[1, 1], [1, 2], [2, 2]]);
    assert.deepEqual(section.documents.map(d => d.dateType), ['visit', 'followup', 'unknown']);
    assert.deepEqual(section.documents.slice(0, 2).map(d => d.date), ['2026-09-01', '2026-09-02']);
    assert.match(section.documents[2].date, /unknown/i);
    assert.ok(section.documents.every(d => !('kind' in d) && /blank|synthetic/i.test(d.summary)));
  }
  const digest = data => createHash('sha256').update(data).digest('hex');
  const manifestId = digest(selection.outputPath).slice(0, 16);
  const manifest = JSON.parse(await fs.readFile(path.join(root, `.editorlm/knowledge/evidence/${manifestId}.manifest.json`), 'utf8'));
  assert.equal(manifest.schemaVersion, 4);
  for (const key of ['pageOrder', 'links', 'outlines']) assert.equal(manifest.verification[key], 'passed');
  assert.equal(manifest.verification.visualReview, 'not_performed');
  assert.deepEqual(manifest.pages.filter(p => p.type === 'source').map(p => p.sourcePage), [1, 2, 1, 2]);
  assert.ok(manifest.sections.every(s => s.documents.length === 3));
  assert.equal(digest(await fs.readFile(path.join(root, 'sources/packet.pdf'))), prepared.sourceSha256);
  assert.equal(digest(await fs.readFile(path.join(root, selection.outputPath))), manifest.outputSha256);
  const receipt = { passed: true, schemaVersion: 4, buildAttempts: 1, skillLoads: 0, sections: 2, documentOccurrences: 6,
    sharedAndOverlappingPages: true, originalUnchanged: true, outputSha256: manifest.outputSha256,
    visualReview: 'not_performed', limitation: 'Synthetic blank pages test input construction and structure, not evidence support or visual QA.' };
  await fs.writeFile(path.join(tmp, '06-packet-postconditions.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
})().catch(error => { console.error(error); process.exitCode = 1; });
