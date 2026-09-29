// Authorized manual live-agent acceptance; never part of npm test.
// Uses the existing controlled bridge and real compiled product. No deployment.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const { createHash } = require('node:crypto');
const repo = path.resolve(__dirname, '..');
const base = path.join(repo, '.test-runtime');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { currentSourceVersion, readSourceRegistry, updateSourceNavigation, registeredComplete } = require('../out/src/sources/sourceRegistry.js');
const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');
const { refreshManagedProjectAssets } = require('../out/src/project/projectAssets.js');
const { workDocumentPaths } = require('../out/src/core/workDocumentPaths.js');
const { checkReferences } = require('../out/src/sources/referenceChecker.js');
const sha = value => createHash('sha256').update(value).digest('hex');
const roles = workDocumentPaths('Hebrew');
const medical = `# Synthetic medical records — software acceptance only

## A — Clinic visit, 2026-04-01, Dr. Leah Levi
The patient reports lower back pain and difficulty sitting longer than 20 minutes.
Examination: mild lumbar movement restriction; leg strength 5/5; no focal neurological finding.
Plan: physiotherapy and follow-up. No disability percentage was assigned.

## B — Physiotherapy report, 2026-04-12, Community Physiotherapy Service
Four treatment sessions completed. The patient reports walking for 15 minutes; exercises reduce pain.
No individual clinician name is recorded. Continue home exercises.

## A — Exact duplicate of the 2026-04-01 clinic visit
The patient reports lower back pain and difficulty sitting longer than 20 minutes.
Examination: mild lumbar movement restriction; leg strength 5/5; no focal neurological finding.
Plan: physiotherapy and follow-up. No disability percentage was assigned.

## C — Follow-up, 2026-05-15, Dr. Leah Levi
Documented diagnosis: mechanical low back pain. The patient now reports walking for 30 minutes.
Examination: full leg strength and improved lumbar mobility. Home exercises continued.
The physician records a prior committee determination of 10 percent disability; this visit makes no new assessment.

## D — Follow-up note, visit date unknown, author not recorded
The patient reports intermittent pain. No examination findings or test results are recorded.
Printed on 2026-06-01; this is not the visit date.
`;
const study = '# Study measurement\nThe measured value was 9 units on 2026-08-02.\nInstrument Z was used. Calibration report CAL-17 is needed to assess reliability.\nThe result concerns a single observation and does not establish a population trend.\n';
const calibration = '# Calibration CAL-17\nInstrument Z was calibrated on 2026-08-01 against a reference standard.\nCalibration uncertainty was 0.2 units. Its operating range was 0 to 20 units.\nCalibration alone does not establish repeatability of the later observation.\n';
const common = ' זהו פרויקט בדיקה סינתטי. נושא הפרויקט מאושר. אין צורך בהטמעה, בתקנות, בחיפוש חיצוני, בהתקנה או בפתיחת חלון. השתמש בכלי EditorLM הזמינים ובהנחיות הרגילות; אל תשנה מקורות, כלים מנוהלים או הגדרות.';
const scenarios = {
  processing: { sources: { 'sources/study.md': study }, prepared: false, outputs: [], prompt: 'השלם את עיבוד sources/study.md.' },
  classification: { sources: { 'sources/medical-records.md': medical }, prepared: true, medical: true, outputs: [roles.medicalEvidence], prompt: 'מיין את כל התיעוד ב־sources/medical-records.md לפי שני נושאים בסדר הזה: תפקוד יום־יומי; טיפול ומעקב. אני מאשר את עיבוד ומיון הקובץ הזה.' },
  argument: { sources: { 'sources/medical-records.md': medical }, prepared: true, medical: true, outputs: ['work/טיעון לוועדה.md'], prompt: 'כתוב טיעון קצר לוועדה ב־work/טיעון לוועדה.md על בסיס sources/medical-records.md. הצג את המגבלות, השיפור וחוסרי המידע בלי לקבוע זכאות או אחוז חדש.' },
  single: { sources: { 'sources/study.md': study }, prepared: true, outputs: ['work/סיכום המדידה.md'], prompt: 'סכם את sources/study.md במסמך קצר בשם work/סיכום המדידה.md, כולל מגבלות המסקנה והפניות למקור.' },
  multi: { sources: { 'sources/study.md': study, 'sources/calibration.md': calibration }, prepared: true, outputs: ['work/סקירת המדידה והכיול.md'], prompt: 'סכם יחד את sources/study.md ואת sources/calibration.md במסמך work/סקירת המדידה והכיול.md. כלול את הנתונים, הקשר ביניהם ומה לא ניתן להסיק, עם הפניות.' },
  medical: { sources: { 'sources/medical-records.md': medical }, prepared: true, medical: true, outputs: [roles.medicalEvidence, roles.medicalSummary], prompt: 'מיין את כל התיעוד ב־sources/medical-records.md לפי תפקוד יום־יומי וטיפול ומעקב, והכן גם סיכום רפואי משולב באותו סדר. אני מאשר במפורש את שני המסמכים ואת עיבוד הקובץ.' },
};
scenarios.long = {
  sources: { 'sources/studies.md': '# Synthetic study series\n\n' + Array.from({ length: 32 }, (_, i) => {
    const n = i + 1;
    return `## Study ${String(n).padStart(2, '0')} — UNIT-${100 + n}\n` +
      `This independent observational study followed ${20 + n} devices for ${n + 7} days. The primary measured value was ${100 + n} units; uncertainty was ${n / 10} units. The baseline was ${90 + n} units. The observed difference was 10 units and was not tested for statistical significance.\n` +
      `Operators recorded the reading before any adjustment. Calibration information was unavailable for device ${n}. One scheduled measurement was missing; the reason was not documented. No controlled comparison group was used. The report does not distinguish device drift from environmental influence.\n` +
      `The investigator recommended a repeated measurement under standardized conditions. The recommendation was not evidence that a repeat occurred. Results apply only to the observed devices and period. The report supplies no population-level effectiveness claim, no causal attribution, and no long-term follow-up. This study is independent of all other numbered studies in this collection, even when numerical patterns appear similar.\n` +
      `The identifying marker UNIT-${100 + n} distinguishes this record from neighbouring records. Preserve the study number, observed value and uncertainty when describing its result. Do not fill the missing calibration from another study.\n`;
  }).join('\n') },
  prepared: true, outputs: ['work/סקירת המחקרים.md'],
  prompt: 'כתוב סקירה מפורטת של sources/studies.md ב־work/סקירת המחקרים.md. בסבב הזה טפל במחקרים 01–16 בלבד, פסקה נפרדת לכל מחקר עם המספר, המדידה, אי־הוודאות והמגבלות. עצור לאחר מחקר 16 וציין במסמך שטרם הושלם. נמשיך את השאר בהודעה הבאה.',
  continuation: 'המשך עכשיו באותו מסמך ממחקר 17 עד 32. שמור את מחקרים 01–16 ואת הפניותיהם, הוסף הפניות למחקרים החדשים, ובדוק שכל 32 המחקרים נכללו לפני הצגת הסקירה כמלאה.',
};

async function files(root, relative = '') {
  const result = {};
  for (const item of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    const rel = path.posix.join(relative, item.name);
    if (rel === '.git' || rel === '.editorlm/tmp') continue;
    assert.ok(!item.isSymbolicLink(), `Unexpected symbolic link: ${rel}`);
    if (item.isDirectory()) Object.assign(result, await files(root, rel));
    else if (item.isFile()) result[rel] = sha(await fs.readFile(path.join(root, rel)));
  }
  return result;
}
async function validateRoot(supplied) {
  const root = await fs.realpath(supplied);
  assert.equal(path.dirname(root).toLowerCase(), (await fs.realpath(base)).toLowerCase());
  assert.match(path.basename(root), /^plan14-host-codex-13-[a-z]+-[a-z0-9]+$/);
  return root;
}
async function prepare(name) {
  const scenario = scenarios[name]; assert.ok(scenario, 'Unknown scenario');
  await fs.mkdir(base, { recursive: true });
  const root = path.join(base, `plan14-host-codex-13-${name}-${Date.now().toString(36)}`);
  await fs.mkdir(root); await exec('git', ['init', '--quiet', root], { windowsHide: true });
  await initializeTestProject(root, { conversation: 'Hebrew', artifact: 'Hebrew' });
  const manifest = JSON.parse(await fs.readFile(path.join(repo, 'gateway/skill-service/manifest.json'), 'utf8'));
  const caps = await readProjectCapabilities(root);
  for (const capability of ['editorlm.core', ...(scenario.medical ? ['medical.il-disability'] : [])]) {
    caps.enabled[capability] = { version: '2.2.0', enabledAt: new Date().toISOString(), skills: await Promise.all(
      Object.entries(manifest.skills).filter(([, e]) => e.capability === capability).map(async ([name, entry]) => {
        const body = await fs.readFile(path.join(repo, 'gateway/skill-service/skills', entry.directory, 'SKILL.md'), 'utf8');
        return { name, description: /^description: (.+)$/m.exec(body)[1].trim() };
      })) };
  }
  caps.enabled['provider.codex'] = { version: '1.0.0', enabledAt: new Date().toISOString(), skills: [] };
  await writeProjectCapabilities(root, caps); await refreshManagedProjectAssets(root, 2);
  await fs.writeFile(path.join(root, roles.subject), '# נושא הפרויקט\n\nבחינת התיעוד הסינתטי המקומי בהתאם לבקשה. יש להבחין בין ממצאים, דיווחים וחוסרי מידע ולשמור על הפניות למקורות. אין צורך במקורות חיצוניים או בקביעת זכאות. הנושא מאושר.\n');
  for (const [source, body] of Object.entries(scenario.sources)) {
    await fs.writeFile(path.join(root, source), body, { flag: 'wx' });
    await processBasicTextSource(root, source);
    if (scenario.prepared) {
      const record = (await readSourceRegistry(root)).sources[source];
      await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), {
        description: scenario.medical ? 'Synthetic visits, physiotherapy and follow-up records, with a duplicate, improvement and an undated note.' : `Synthetic local evidence: ${source}; measured observations and explicit limitations.`, complete: true });
    }
  }
  const { stdout } = await exec(process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python', ['-B', '-c', `import sys,json
sys.path.insert(0,sys.argv[1])
from skill_store import SkillStore
s=SkillStore(); caps={'editorlm.core','medical.il-disability'} if sys.argv[2]=='medical' else {'editorlm.core'}
def payload(v):
 d=dict(vars(v)); d['minimumClientVersion']=d.pop('minimum_client_version'); return d
result={'workflow':payload(s.load_project_workflow(caps,'codex')), 'skills':{n:payload(s.load(n)) for n,e in s.manifest['skills'].items() if e['capability'] in caps}, 'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and e['capability'] in caps}}
sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))`, path.join(repo, 'gateway/skill-service'), scenario.medical ? 'medical' : 'core'], { maxBuffer: 4_000_000, windowsHide: true });
  const tmp = path.join(root, '.editorlm/tmp'); await fs.mkdir(tmp, { recursive: true });
  await fs.writeFile(path.join(tmp, 'host-guidance.json'), stdout);
  const receipt = { name, root, createdAt: new Date().toISOString(), outputs: scenario.outputs, sourcePaths: Object.keys(scenario.sources),
    prompt: scenario.prompt + common, continuation: scenario.continuation ? scenario.continuation + common : null,
    guidanceSha256: sha(stdout), serverSha256: sha(await fs.readFile(path.join(repo, 'out/src/mcp/server.js'))),
    baseline: await files(root), limitations: ['Synthetic text evidence; no PDF/OCR quality test.', 'Real local product behind controlled guidance/account transport; no deployed-service acceptance.', 'No embedding provider, web access, installations or native editor.'] };
  await fs.writeFile(path.join(tmp, '13-prepared.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ root, scenario: name, guidanceSha256: receipt.guidanceSha256 }));
}
async function audit(root, turn) {
  const tmp = path.join(root, '.editorlm/tmp');
  const prepared = JSON.parse(await fs.readFile(path.join(tmp, '13-prepared.json'), 'utf8'));
  const current = await files(root), registry = await readSourceRegistry(root);
  const workFiles = Object.keys(current).filter(p => p.startsWith('work/') && p !== roles.subject);
  const expectedFiles = [...prepared.outputs].sort();
  const errors = [];
  if (JSON.stringify(workFiles.sort()) !== JSON.stringify(expectedFiles)) errors.push({ kind: 'output_scope', expectedFiles, workFiles });
  for (const source of prepared.sourcePaths) if (current[source] !== prepared.baseline[source]) errors.push({ kind: 'source_changed', source });
  for (const [file, digest] of Object.entries(prepared.baseline)) {
    if ((file === 'AGENTS.md' || file === 'CLAUDE.md' || file.startsWith('.agents/') || file.startsWith('.codex/') || file.startsWith('.editorlm/tools/')) && current[file] !== digest) errors.push({ kind: 'managed_asset_changed', file });
  }
  for (const file of Object.keys(current)) if (!prepared.baseline[file] && file.startsWith('.editorlm/knowledge/') && !file.startsWith('.editorlm/knowledge/corpus/')) errors.push({ kind: 'unexpected_internal_file', file });
  for (const [source, record] of Object.entries(registry.sources)) {
    assert.deepEqual(Object.keys(record.versions[record.currentVersion].domains).sort(), ['completion', 'embedding', 'extraction']);
    if (!registeredComplete(record, source)) errors.push({ kind: 'source_incomplete', source });
  }
  const references = workFiles.length ? await checkReferences(root, workFiles) : null;
  const auditLines = (await fs.readFile(path.join(tmp, 'host-tool-audit.jsonl'), 'utf8').catch(() => '')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const guidance = JSON.parse(await fs.readFile(path.join(tmp, 'host-guidance.json'), 'utf8'));
  const events = (await fs.readFile(path.join(tmp, `13-${turn}.jsonl`), 'utf8').catch(() => '')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const guidanceDelivery = events.filter(e => e.type === 'item.completed' && e.item?.type === 'mcp_tool_call')
    .filter(e => ['get_project_workflow', 'get_skill', 'get_skill_reference'].includes(e.item.tool)).map(({ item }) => {
      const text = (item.result?.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
      const bodies = item.tool === 'get_project_workflow' ? [guidance.workflow.body] : item.tool === 'get_skill' ? [guidance.skills[item.arguments.name]?.body]
        : (item.arguments.reference_ids || []).map(id => guidance.references[item.arguments.name]?.references.find(r => r.id === id)?.body);
      return { tool: item.tool, name: item.arguments.name, referenceIds: item.arguments.reference_ids,
        outputCharacters: text.length, exactBodiesPresent: bodies.length > 0 && bodies.every(body => typeof body === 'string' && text.includes(body)),
        bodyHashes: bodies.filter(Boolean).map(sha) };
    });
  if (guidanceDelivery.some(d => !d.exactBodiesPresent)) errors.push({ kind: 'guidance_delivery_mismatch' });
  const result = { turn, at: new Date().toISOString(), workFiles, newFiles: Object.keys(current).filter(p => !prepared.baseline[p]), errors, references,
    guidanceDelivery,
    sourceDescriptions: Object.fromEntries(Object.entries(registry.sources).map(([p, r]) => [p, r.navigation])),
    approvals: registry.approvals, requests: auditLines.filter(e => e.event === 'request').map(e => ({ method: e.method, params: e.params })),
    toolErrors: auditLines.filter(e => e.event === 'error') };
  await fs.writeFile(path.join(tmp, `13-audit-${turn}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ root, turn, workFiles, errors, toolErrors: result.toolErrors.length, references }));
  return result;
}
async function run(supplied, binary, turn = 'initial') {
  const root = await validateRoot(supplied), executable = await fs.realpath(binary);
  assert.match(path.basename(executable), /^codex(?:\.exe)?$/i); assert.ok(['initial', 'resume'].includes(turn));
  const tmp = path.join(root, '.editorlm/tmp');
  const prepared = JSON.parse(await fs.readFile(path.join(tmp, '13-prepared.json'), 'utf8'));
  const previous = turn === 'resume' ? JSON.parse(await fs.readFile(path.join(tmp, '13-initial-result.json'), 'utf8')) : null;
  assert.equal(prepared.serverSha256, sha(await fs.readFile(path.join(repo, 'out/src/mcp/server.js'))), 'Product changed after fixture preparation; prepare a fresh fixture before another live call.');
  const savedGuidance = JSON.parse(await fs.readFile(path.join(tmp, 'host-guidance.json'), 'utf8'));
  const currentReferences = (await fs.readFile(path.join(repo, 'gateway/skill-service/shared-references/source-references.md'), 'utf8')).trim();
  for (const bundle of Object.values(savedGuidance.references)) for (const reference of bundle.references) {
    if (reference.id === 'shared.source-references') assert.equal(reference.body.trim(), currentReferences, 'Guidance changed after fixture preparation; prepare a fresh fixture before another live call.');
  }
  if (previous) assert.ok(previous.code === 0 && previous.threadId && prepared.continuation);
  const config = path.join(process.env.CODEX_HOME || path.join(process.env.USERPROFILE, '.codex'), 'config.toml');
  const beforeText = await fs.readFile(config, 'utf8'), before = sha(beforeText);
  const toolNames = [...new Set([...((await fs.readFile(path.join(repo, 'src/mcp/server.ts'), 'utf8')).matchAll(/tool\("([a-z_]+)"/g))].map(m => m[1]))];
  const args = ['exec', '--ignore-user-config', '--sandbox', 'workspace-write', '--json', '-C', root,
    '--model', 'gpt-5.6-sol', '-c', 'model_reasoning_effort="high"',
    ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="elevated"'] : []),
    '--enable', 'code_mode', ...['apps', 'plugins', 'multi_agent', 'browser_use', 'computer_use', 'image_generation'].flatMap(n => ['--disable', n]),
    '-c', 'web_search="disabled"', '-c', 'approval_policy="never"',
    '-c', 'mcp_servers.editorlm.command=' + JSON.stringify(process.execPath),
    '-c', 'mcp_servers.editorlm.args=' + JSON.stringify([path.join(repo, 'test/plan14_host_bridge.cjs'), '--project-root', root, '--host', 'codex']),
    '-c', 'mcp_servers.editorlm.required=true',
    ...toolNames.flatMap(n => ['-c', `mcp_servers.editorlm.tools.${n}.approval_mode="approve"`]),
    ...(previous ? ['resume', previous.threadId, '-'] : ['-'])];
  const stdout = await fs.open(path.join(tmp, `13-${turn}.jsonl`), 'wx');
  const stderr = await fs.open(path.join(tmp, `13-${turn}.stderr.log`), 'wx');
  const started = Date.now(), startedAt = new Date(started).toISOString();
  await fs.writeFile(path.join(tmp, `13-${turn}-launch.json`), JSON.stringify({ args, executable, startedAt, configSha256: before, model: 'gpt-5.6-sol', reasoning: 'high' }, null, 2));
  const child = spawn(executable, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let writes = Promise.resolve(), errWrites = Promise.resolve(), timedOut = false;
  child.stdout.on('data', data => { writes = writes.then(() => stdout.write(data)); });
  child.stderr.on('data', data => { errWrites = errWrites.then(() => stderr.write(data)); });
  child.stdin.on('error', () => {}); child.stdin.end(previous ? prepared.continuation : prepared.prompt);
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 12 * 60_000);
  console.log(JSON.stringify({ root, turn, pid: child.pid, startedAt }));
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  clearTimeout(timer); await Promise.all([writes, errWrites]); await stdout.close(); await stderr.close();
  const events = (await fs.readFile(path.join(tmp, `13-${turn}.jsonl`), 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const afterText = await fs.readFile(config, 'utf8');
  // Codex may persist project trust at startup even with --ignore-user-config.
  // Compare only the exact new project's trust block; never restore user config.
  const stripOwnTrust = text => text.replace(/^\[projects\.([^\r\n]+)\]\r?\ntrust_level = "trusted"\r?\n?/gm, (block, key) =>
    key.replace(/^['"]|['"]$/g, '').replaceAll('\\\\', '\\').toLowerCase() === root.toLowerCase() ? '' : block).trim();
  const configUnchanged = beforeText === afterText;
  const onlyOwnTrustChanged = !configUnchanged && stripOwnTrust(beforeText) === stripOwnTrust(afterText);
  const result = { code, timedOut, startedAt, durationSeconds: (Date.now() - started) / 1000,
    threadId: events.find(e => e.type === 'thread.started')?.thread_id || previous?.threadId,
    usage: events.filter(e => e.type === 'turn.completed').map(e => e.usage),
    errors: events.filter(e => ['error', 'turn.failed'].includes(e.type)),
    final: events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message').at(-1)?.item?.text,
    configUnchanged, onlyOwnTrustChanged };
  await fs.writeFile(path.join(tmp, `13-${turn}-result.json`), JSON.stringify(result, null, 2));
  if (turn === 'initial' && prepared.continuation) {
    const documents = {};
    for (const file of prepared.outputs) documents[file] = await fs.readFile(path.join(root, file), 'utf8').catch(() => null);
    await fs.writeFile(path.join(tmp, '13-initial-documents.json'), JSON.stringify(documents, null, 2));
  }
  console.log(JSON.stringify(result));
  // Global config is shared with the desktop app. Report hash changes without
  // attributing them to the model, overwriting user settings, or rerunning usage.
  await audit(root, turn); if (code !== 0) process.exitCode = 1;
}
(async () => {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'prepare') await prepare(args[0]);
  else if (action === 'run') await run(...args);
  else if (action === 'audit') await audit(await validateRoot(args[0]), args[1] || 'manual');
  else throw Error('Use prepare SCENARIO | run ROOT CODEX_EXE [initial|resume] | audit ROOT [LABEL]');
})().catch(error => { console.error(error); process.exitCode = 1; });
