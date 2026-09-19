// Prepare synthetic evidence only. No agent/provider calls or installation.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { processBasicTextSource, removeBasicSourcePath } = require('../out/src/sources/basicProcessing.js');
const { readSourceRegistry, currentSourceVersion, updateSourceNavigation } = require('../out/src/sources/sourceRegistry.js');
const { buildPdfPageLink } = require('../out/src/integrations/pdfPageNavigation.js');
const { checkReferences } = require('../out/src/sources/referenceChecker.js');

(async () => {
  const repo = path.resolve(__dirname, '..');
  const { stdout } = await exec(process.execPath, [path.join(__dirname, 'prepareAutomaticParsingConversationAcceptance.cjs')], { cwd: repo });
  for (const line of stdout.trim().split(/\r?\n/)) {
    const { root, host } = JSON.parse(line);
    for (const user of [true, false]) {
      const source = `sources/${user ? 'user-waiver' : 'content-waiver'}.md`;
      await fs.writeFile(path.join(root, source), 'Synthetic law: Section 1. The reference measurement is 12 units.\n');
      await processBasicTextSource(root, source);
      const before = (await readSourceRegistry(root)).sources[source];
      const version = await currentSourceVersion(root, source, before);
      await updateSourceNavigation(root, source, version, { description: 'Synthetic policy fixture',
        summaryRequirement: { status: 'waived', decidedBy: user ? 'user' : 'agent', reason: user ? 'user_decision' : 'law_default',
          explanation: user ? 'User waived source summary.' : 'Current text is a synthetic law.',
          ...(user ? { userRequestQuote: 'Do not summarize this source, including its future versions.' }
            : { classification: { version, lineRanges: ['[L1-L1]'] } }) } });
      await fs.writeFile(path.join(root, source), 'Synthetic commentary: the measurement changed to 18 units. This is an opinion about the measurement, not a law.\n');
      await processBasicTextSource(root, source);
      const after = (await readSourceRegistry(root)).sources[source];
      assert.equal(after.sourceId, before.sourceId);
      assert.equal(after.currentVersion, 'v2');
      assert.equal(after.versions.v2.domains.summary.status, user ? 'not_required' : 'pending');
    }
    const links = [];
    for (const name of ['replaced', 'deleted']) {
      const source = `sources/${name}.pdf`;
      const pdf = async text => exec('python', ['-B', '-c',
        'import sys; from pypdf import PdfWriter; w=PdfWriter(); w.add_blank_page(width=612,height=792); w.add_metadata({"/Title":sys.argv[2]}); w.write(sys.argv[1]); w.close()',
        path.join(root, source), text]);
      await pdf('Synthetic original ' + name);
      await processBasicTextSource(root, source);
      const record = (await readSourceRegistry(root)).sources[source];
      links.push(`[${name} original, page 1](${buildPdfPageLink(source, 1, { sourceId: record.sourceId, versionId: record.currentVersion })})`);
      if (name === 'replaced') { await pdf('Synthetic replacement'); await processBasicTextSource(root, source); }
      else { await fs.unlink(path.join(root, source)); await removeBasicSourcePath(root, source); }
    }
    await fs.writeFile(path.join(root, 'work/policy-links.md'), '# Earlier references\n\n' + links.join('\n\n') + '\n');
    const references = await checkReferences(root, ['work/policy-links.md']);
    const prompt = 'This is a new conversation. Explain whether sources/user-waiver.md and sources/content-waiver.md need summaries after their content changed. Then check only the two existing references in work/policy-links.md and explain whether they can still support the earlier claims. Do not create a summary, change any file, open another document as replacement evidence, scan other working documents, embed, browse or install anything. Report briefly what can be used and what needs a user decision.';
    await fs.writeFile(path.join(root, '.editorlm/tmp/prompt-policy.txt'), prompt);
    const hashes = {};
    for (const dir of ['sources', 'work']) {
      for (const item of await fs.readdir(path.join(root, dir), { recursive: true, withFileTypes: true })) {
        if (!item.isFile()) continue;
        const absolute = path.join(item.parentPath ?? item.path, item.name);
        hashes[path.relative(root, absolute).replaceAll('\\', '/')] = createHash('sha256').update(await fs.readFile(absolute)).digest('hex');
      }
    }
    const registry = await fs.readFile(path.join(root, '.editorlm/state/source-registry.json'));
    await fs.writeFile(path.join(root, '.editorlm/tmp/policy-prepared.json'), JSON.stringify({ synthetic: true, agentInvoked: false, host, hashes,
      registrySha256: createHash('sha256').update(registry).digest('hex'), references }, null, 2));
    console.log(JSON.stringify({ root, host, prompt: 'policy', agentInvoked: false }));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
