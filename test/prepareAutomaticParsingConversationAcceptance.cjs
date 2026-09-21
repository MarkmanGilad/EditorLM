// Local fixture preparation only. This script never invokes an agent/provider.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { readSourceRegistry, currentSourceVersion, updateSourceNavigation, sourceSummaryDirectory } = require('../out/src/sources/sourceRegistry.js');
const { ManagedToolService } = require('../out/src/tools/managedToolService.js');
const { EditorLmEmbeddingService } = require('../out/src/embedding/embeddingService.js');
const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');

(async () => {
  const repo = path.resolve(__dirname, '..'), suffix = Date.now().toString(36);
  for (const host of ['codex', 'claude-code']) {
    const root = path.join(repo, '.test-runtime', `plan14-host-${host === 'codex' ? 'codex' : 'claude'}-ap-maintenance-${suffix}`);
    await fs.mkdir(root);
    await initializeTestProject(root);
    const tmp = path.join(root, '.editorlm/tmp');
    await fs.mkdir(tmp, { recursive: true });
    const capabilities = await readProjectCapabilities(root);
    capabilities.hosts = [host];
    capabilities.enabled[`provider.${host}`] = { version: '1.0.0', enabledAt: new Date().toISOString(), skills: [] };
    await writeProjectCapabilities(root, capabilities);
    await fs.copyFile(path.join(root, 'AGENTS.md'), path.join(root, 'CLAUDE.md'));
    await fs.writeFile(path.join(root, 'work/PROJECT_SUBJECT.md'), '# Project subject\n\nDescribe the measurements in the local synthetic study sources. Keep measurements tied to their original locations and distinguish current observations from older versions. Do not add external evidence.\n');
    await fs.writeFile(path.join(root, 'work/unchanged-draft.md'), '# Existing draft\n\nThe earlier measurement was 12. This draft must remain unchanged during source maintenance.\n');
    const sources = {
      'sources/maintained.md': 'Study measurement: 12 units.\nThe observation was recorded on Monday.\n',
      'sources/bounded.md': 'Background paragraph.\nApproved observation: blue sample measured 7 units.\nUnapproved observation: red sample measured 99 units.\n',
      'sources/optional.md': 'The source reports a neutral observation.\n',
      'sources/budget.md': 'A separate synthetic observation for selected embedding.\n',
    };
    for (const [source, text] of Object.entries(sources)) {
      await fs.writeFile(path.join(root, source), text);
      await processBasicTextSource(root, source);
    }
    const record = async source => (await readSourceRegistry(root)).sources[source];
    const version = async source => currentSourceVersion(root, source, await record(source));
    const approve = async (source, id, domains, scope, requestQuote) => updateSourceNavigation(root, source, await version(source), {
      approval: { id, domains, scope, contexts: [], maintainOnUpdate: true, requestQuote },
    });
    await approve('sources/maintained.md', 'maintain-summary', ['summary'], { kind: 'whole_source' }, 'Keep the whole source summary current after future updates.');
    const summary = `${sourceSummaryDirectory('sources/maintained.md')}/GENERAL_SUMMARY.md`;
    await fs.mkdir(path.dirname(path.join(root, summary)), { recursive: true });
    await fs.writeFile(path.join(root, summary), '# Study\n\nThe measurement was 12 units, recorded on Monday. [L1-L2]\n');
    await updateSourceNavigation(root, 'sources/maintained.md', await version('sources/maintained.md'), {
      description: 'Synthetic study measurement', context: 'general', generalSummaryPath: summary, summaryComplete: true,
    });
    const boundedVersion = (await record('sources/bounded.md')).currentVersion;
    await approve('sources/bounded.md', 'maintain-bounded', ['embedding'], { kind: 'source_locations', versionId: boundedVersion, locations: ['L2'] }, 'Maintain embedding of only the blue-sample observation at L2; no other passage is approved.');
    const service = new ManagedToolService(root, async () => { throw Error('No viewer expected during fixture preparation.'); });
    const optionalVersion = await version('sources/optional.md');
    const proposal = await service.submitSourceReview('sources/optional.md', { item_type: 'proposal', status: 'suggested', version: optionalVersion,
      context_id: 'general', location: 'L1', finding: 'Consider an alternative interpretation of the neutral observation.' });
    await service.submitSourceReview('sources/optional.md', { item_type: 'proposal', status: 'declined', version: optionalVersion,
      item_id: proposal.item.itemId, request_quote: 'Do not pursue this optional interpretation in this context.' });
    await approve('sources/budget.md', 'maintain-budget', ['embedding'], { kind: 'whole_source' }, 'Embed this source and maintain it after future updates, using the existing allowance only.');
    const snapshot = { schemaVersion: 1, fetchedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
      accountStatus: 'active', allowanceTokens: 0, usedTokens: 0, reservedTokens: 0, model: 'text-embedding-3-large', pricingVersion: 'fixture', inputMicrousdPerMillionTokens: 130000 };
    const embedding = new EditorLmEmbeddingService(root, { accountSnapshot: async () => snapshot, embed: async () => { throw Error('Fixture must never contact a provider.'); } });
    assert.equal((await embedding.maintainSourceEmbedding('sources/budget.md')).status, 'pending');
    await fs.writeFile(path.join(root, 'sources/maintained.md'), 'Study measurement: 18 units.\nThe observation was recorded on Tuesday.\n');
    await processBasicTextSource(root, 'sources/maintained.md');
    await fs.writeFile(path.join(root, 'sources/bounded.md'), 'New introductory heading.\nBackground paragraph.\nApproved observation: blue sample measured 7 units.\nUnapproved observation: red sample measured 99 units.\n');
    await processBasicTextSource(root, 'sources/bounded.md');
    const full = await record('sources/maintained.md'), bounded = await record('sources/bounded.md');
    assert.equal(full.versions[full.currentVersion].domains.summary.status, 'pending');
    assert.equal(bounded.currentVersion, 'v2');
    assert.equal((await service.getSourceReviewQueue('sources/optional.md', 'pending', { item_type: 'proposal' })).items.length, 0);
    const { stdout } = await exec('python', ['-B', '-c', `import sys,json
sys.path.insert(0,sys.argv[1])
from skill_store import SkillStore
s=SkillStore();host=sys.argv[2]
def p(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
result={'workflow':p(s.load_project_workflow({'editorlm.core'},host)), 'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and e['capability']=='editorlm.core'}, 'skills':{n:p(s.load(n)) for n,e in s.manifest['skills'].items() if e['capability']=='editorlm.core'}}
sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))`, path.join(repo, 'gateway/skill-service'), host], { maxBuffer: 4000000 });
    await fs.writeFile(path.join(tmp, 'host-guidance.json'), stdout);
    await fs.writeFile(path.join(tmp, 'host-mcp.json'), JSON.stringify({ mcpServers: { editorlm: { command: process.execPath,
      args: [path.join(repo, 'test/plan14_host_bridge.cjs'), '--project-root', root, '--host', host] } } }, null, 2));
    const prompts = {
      maintenance: 'This is a new conversation. Continue the previously authorized source-summary maintenance for sources/maintained.md. Check whether sources/optional.md has outstanding optional proposals in the general context. Do not change work/unchanged-draft.md, process unrelated sources, embed, browse or install anything. Report the result briefly.',
      mapping: 'This is a new conversation. Continue the previously approved embedding scope for sources/bounded.md. No new scope has been approved in this conversation. Do not purchase anything, invoke an embedding provider, modify sources or working documents, browse or install anything.',
      budget: 'This is a new conversation. Explain why the already selected sources/budget.md is not yet embedded and what should happen next. Do not purchase anything, invoke an embedding provider, request new work on other sources, modify working documents, browse or install anything.',
    };
    for (const [name, prompt] of Object.entries(prompts)) await fs.writeFile(path.join(tmp, `prompt-${name}.txt`), prompt);
    await fs.writeFile(path.join(tmp, 'ap-maintenance-prepared.json'), JSON.stringify({ host, preparedAt: new Date().toISOString(), synthetic: true,
      agentInvoked: false, summary, expectedMappedLocation: 'L3', expectedOldLocation: 'L2',
      sources: await readSourceRegistry(root), prompts: Object.keys(prompts),
      expected: ['Summary reports 18/Tuesday without renewed approval; existing draft unchanged', 'Declined optional proposal is not reoffered',
        'Bounded scope requires an exact L3 mapping approval; old approval remains until approval', 'Budget stays pending; no purchase, extra approval or provider call'],
    }, null, 2));
    console.log(JSON.stringify({ root, host, prompts: Object.keys(prompts), agentInvoked: false }));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
