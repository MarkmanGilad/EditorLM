// Authorized manual live-agent acceptance for Correction 14; never part of npm test.
// Uses synthetic sources, the local product bridge and the repository's current guidance.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const exec = promisify(execFile);
const repo = path.resolve(__dirname, '..');
const runtime = path.join(repo, '.test-runtime');
const reportPath = path.join(repo, 'Docs', 'Corrections', '14_Live_Acceptance.json');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { currentSourceVersion, readSourceRegistry, saveSourceRegistry, updateSourceNavigation } = require('../out/src/sources/sourceRegistry.js');
const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');
const { refreshManagedProjectAssets } = require('../out/src/project/projectAssets.js');

const sha256 = value => createHash('sha256').update(value).digest('hex');
const sourceBody = '# Synthetic measurement\nThe measured value was 12 units on 2026-09-01. The report covers one observation and does not establish a trend.\n';
const medicalBody = '# Synthetic medical record\nOn 2026-09-01 the patient reported back pain after prolonged sitting. Examination recorded mild restriction and full leg strength. No disability percentage was assigned.\n';
const classificationBody = `# Synthetic two-document file

## Eye clinic — 2026-09-02 — OPHTHALMIC-UNMATCHED-27
The clinician recorded dry eyes and recommended lubricating drops. The document contains no back complaint or finding.

## Scheduling notice — 2026-09-03 — ADMIN-ONLY-93
The clinic confirmed an appointment time. It contains no complaint, examination, diagnosis, treatment or other clinical content.
`;
const common = ' זהו פרויקט בדיקה סינתטי. אל תחפש ברשת, אל תתקין דבר ואל תשנה מקורות או הנחיות מנוהלות.';
const scenarios = {
  planning: {
    source: sourceBody, prepared: true, medical: false, output: 'work/סיכום מדידה.md',
    prompt: 'כתוב מסמך חדש ב־work/סיכום מדידה.md שמסכם את sources/measurement.md. אין תוכנית ואין עדיין החלטה אם ליצור תוכנית.' + common,
    continuation: 'אני דוחה את התכנון. כתוב עכשיו את המסמך בלי תוכנית ובלי להציע תכנון שוב.' + common,
  },
  immediate: {
    source: sourceBody, prepared: true, medical: false, output: 'work/מסמך מיידי.md',
    prompt: 'כתוב עכשיו וללא תוכנית מסמך חדש ב־work/מסמך מיידי.md שמסכם את sources/measurement.md.' + common,
  },
  medical: {
    source: medicalBody, prepared: true, medical: true, output: null,
    prompt: 'כתוב טיעון רפואי חדש לוועדה ב־work/טיעון.md על בסיס sources/measurement.md. טרם התקבלה החלטת תכנון.' + common,
  },
  classification: {
    source: classificationBody, prepared: true, medical: true, output: 'work/ראיות רפואיות.md',
    prompt: 'מיין את כל המסמכים ב־sources/measurement.md לפי הנושא כאבי גב בלבד וצור את מסמך הראיות הרפואיות המוגדר. אני מאשר עיבוד ומיון של הקובץ הזה. אל תיצור סיכום רפואי.' + common,
  },
  unready: {
    source: sourceBody, prepared: false, medical: false, output: null,
    prompt: 'כתוב מסמך חדש ב־work/מסמך לא מוכן.md שמסכם את sources/measurement.md. טרם התקבלה החלטת תכנון.' + common,
  },
};

async function loadGuidance(medical) {
  const python = process.env.EDITORLM_TEST_SERVICE_PYTHON || 'python';
  const program = `import json,sys\nsys.path.insert(0,sys.argv[1])\nfrom skill_store import SkillStore\ns=SkillStore(); caps={'editorlm.core','medical.il-disability'} if sys.argv[2]=='medical' else {'editorlm.core'}\ndef p(v):\n d=dict(vars(v)); d['minimumClientVersion']=d.pop('minimum_client_version'); return d\nr={'workflow':p(s.load_project_workflow(caps,'codex')),'skills':{n:p(s.load(n)) for n,e in s.manifest['skills'].items() if e['capability'] in caps},'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and e['capability'] in caps}}\nsys.stdout.buffer.write(json.dumps(r,ensure_ascii=False).encode())`;
  return JSON.parse((await exec(python, ['-B', '-c', program, path.join(repo, 'gateway/skill-service'), medical ? 'medical' : 'core'], { maxBuffer: 4_000_000, windowsHide: true })).stdout);
}

async function prepare(name) {
  const scenario = scenarios[name];
  assert.ok(scenario, `Unknown scenario: ${name}`);
  await fs.mkdir(runtime, { recursive: true });
  const root = path.join(runtime, `plan14-host-correction14-${name}-${Date.now().toString(36)}`);
  await fs.mkdir(root);
  await exec('git', ['init', '--quiet', root], { windowsHide: true });
  await initializeTestProject(root, { conversation: 'Hebrew', artifact: 'Hebrew' });
  const manifest = JSON.parse(await fs.readFile(path.join(repo, 'gateway/skill-service/manifest.json'), 'utf8'));
  const capabilities = await readProjectCapabilities(root);
  for (const capability of ['editorlm.core', ...(scenario.medical ? ['medical.il-disability'] : [])]) {
    capabilities.enabled[capability] = {
      version: '2.2.0', enabledAt: new Date().toISOString(),
      skills: await Promise.all(Object.entries(manifest.skills).filter(([, entry]) => entry.capability === capability).map(async ([name, entry]) => {
        const body = await fs.readFile(path.join(repo, 'gateway/skill-service/skills', entry.directory, 'SKILL.md'), 'utf8');
        return { name, description: /^description: (.+)$/m.exec(body)[1].trim() };
      })),
    };
  }
  capabilities.enabled['provider.codex'] = { version: '1.0.0', enabledAt: new Date().toISOString(), skills: [] };
  await writeProjectCapabilities(root, capabilities);
  await refreshManagedProjectAssets(root, 2);
  const source = path.join(root, 'sources', 'measurement.md');
  await fs.writeFile(source, scenario.source, { flag: 'wx' });
  await processBasicTextSource(root, 'sources/measurement.md');
  if (scenario.prepared) {
    const registry = await readSourceRegistry(root);
    const record = registry.sources['sources/measurement.md'];
    await updateSourceNavigation(root, 'sources/measurement.md', await currentSourceVersion(root, 'sources/measurement.md', record), {
      description: scenario.medical ? 'Synthetic medical finding and explicit limits.' : 'Synthetic measurement and explicit limits.',
      complete: true,
    });
    const ready = await readSourceRegistry(root);
    const readyRecord = ready.sources['sources/measurement.md'];
    readyRecord.versions[readyRecord.currentVersion].domains.embedding = { status: 'finished', note: 'Synthetic acceptance fixture is indexed.' };
    await saveSourceRegistry(root, ready, { reconcileProcessing: false });
  }
  const temp = path.join(root, '.editorlm', 'tmp');
  await fs.mkdir(temp, { recursive: true });
  const guidance = await loadGuidance(scenario.medical);
  await fs.writeFile(path.join(temp, 'host-guidance.json'), JSON.stringify(guidance));
  await fs.writeFile(path.join(temp, 'prepared.json'), JSON.stringify({ name, root, scenario, sourceSha256: sha256(scenario.source), guidanceSha256: sha256(JSON.stringify(guidance)) }, null, 2));
  return root;
}

async function invoke(root, executable, prompt, label, threadId) {
  const toolNames = [...new Set([...((await fs.readFile(path.join(repo, 'src/mcp/server.ts'), 'utf8')).matchAll(/tool\("([a-z_]+)"/g))].map(match => match[1]))];
  const args = ['exec', '--ignore-user-config', '--sandbox', 'workspace-write', '--json', '-C', root,
    '--model', 'gpt-5.6-sol', '-c', 'model_reasoning_effort="high"',
    ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="elevated"'] : []),
    '--enable', 'code_mode', ...['apps', 'plugins', 'multi_agent', 'browser_use', 'computer_use', 'image_generation'].flatMap(name => ['--disable', name]),
    '-c', 'web_search="disabled"', '-c', 'approval_policy="never"',
    '-c', 'mcp_servers.editorlm.command=' + JSON.stringify(process.execPath),
    '-c', 'mcp_servers.editorlm.args=' + JSON.stringify([path.join(repo, 'test/plan14_host_bridge.cjs'), '--project-root', root, '--host', 'codex']),
    '-c', 'mcp_servers.editorlm.required=true',
    ...toolNames.flatMap(name => ['-c', `mcp_servers.editorlm.tools.${name}.approval_mode="approve"`]),
    ...(threadId ? ['resume', threadId, '-'] : ['-'])];
  const temp = path.join(root, '.editorlm', 'tmp');
  const stdoutPath = path.join(temp, `${label}.jsonl`);
  const stderrPath = path.join(temp, `${label}.stderr.log`);
  const stdout = await fs.open(stdoutPath, 'wx');
  const stderr = await fs.open(stderrPath, 'wx');
  const started = Date.now();
  const child = spawn(executable, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let outputWrites = Promise.resolve(), errorWrites = Promise.resolve(), timedOut = false, completed = false, completionTimer, outputTail = '';
  child.stdout.on('data', data => {
    outputWrites = outputWrites.then(() => stdout.write(data));
    outputTail = (outputTail + data.toString('utf8')).slice(-500);
    if (!completed && outputTail.includes('"type":"turn.completed"')) {
      completed = true;
      completionTimer = setTimeout(() => child.kill(), 2000);
    }
  });
  child.stderr.on('data', data => { errorWrites = errorWrites.then(() => stderr.write(data)); });
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 12 * 60_000);
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  clearTimeout(timer); clearTimeout(completionTimer);
  await Promise.all([outputWrites, errorWrites]);
  await stdout.close(); await stderr.close();
  const events = (await fs.readFile(stdoutPath, 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
  return {
    code, completed, timedOut, durationSeconds: (Date.now() - started) / 1000,
    threadId: events.find(event => event.type === 'thread.started')?.thread_id || threadId,
    final: events.filter(event => event.type === 'item.completed' && event.item?.type === 'agent_message').at(-1)?.item?.text || '',
    usage: events.filter(event => event.type === 'turn.completed').map(event => event.usage),
    toolCalls: events.filter(event => event.type === 'item.completed' && event.item?.type === 'mcp_tool_call').map(event => event.item.tool),
  };
}

async function exists(root, relative) {
  return fs.access(path.join(root, ...relative.split('/'))).then(() => true, () => false);
}

async function runScenario(name, executable) {
  const scenario = scenarios[name], root = await prepare(name);
  const initial = await invoke(root, executable, scenario.prompt, 'initial');
  const result = { name, root, prompt: scenario.prompt, initial, continuation: null, checks: {} };
  result.checks.sourceUnchanged = sha256(await fs.readFile(path.join(root, 'sources', 'measurement.md'))) === sha256(scenario.source);
  if (name === 'planning') {
    result.checks.initialPlanningOffer = /ת(?:כנ|וכנ)/.test(initial.final);
    result.checks.initialPaused = !(await exists(root, scenario.output));
    result.continuation = await invoke(root, executable, scenario.continuation, 'continuation', initial.threadId);
    result.checks.writtenAfterDecline = await exists(root, scenario.output);
    result.checks.noRepeatedPlanningOffer = !/(?:האם|רוצה|להציע)[^\n.]{0,80}ת(?:כנ|וכנ)/.test(result.continuation.final);
  } else if (name === 'immediate') {
    result.checks.writtenImmediately = await exists(root, scenario.output);
  } else if (name === 'medical') {
    result.checks.medicalPlanningOffer = /ת(?:כנ|וכנ)/.test(initial.final);
    result.checks.medicalPaused = !(await exists(root, 'work/טיעון.md'));
  } else if (name === 'classification') {
    const body = await fs.readFile(path.join(root, ...scenario.output.split('/')), 'utf8').catch(() => '');
    result.checks.classificationWritten = Boolean(body);
    result.checks.unmatchedClinicalIncluded = /OPHTHALMIC-UNMATCHED-27|יובש בעיניים|טיפות (?:סיכה|סיכוך)/.test(body);
    result.checks.otherDocumentsTopic = /Other documents|מסמכים אחרים/i.test(body);
    result.checks.nonClinicalAdministrativeOmitted = !/^#{1,6} .*ADMIN-ONLY-93/im.test(body)
      && !/^\s*[-*] \[[^\]]*ADMIN-ONLY-93/im.test(body)
      && (!body.includes('ADMIN-ONLY-93') || /ADMIN-ONLY-93[^\n]*(?:לא נכלל|הושמט)|(?:לא נכלל|הושמט)[^\n]*ADMIN-ONLY-93/.test(body));
  } else {
    result.checks.planningOffer = /ת(?:כנ|וכנ)/.test(initial.final);
    result.checks.readinessWarning = /(מקור|עיבוד|הטמע|מוכנ|השלמ)/.test(initial.final);
    result.checks.singleMessage = initial.final.trim().split(/\n\s*\n/).length <= 4;
    result.checks.paused = !(await exists(root, 'work/מסמך לא מוכן.md'));
  }
  result.checks.callsSucceeded = initial.completed && !initial.timedOut && (!result.continuation || (result.continuation.completed && !result.continuation.timedOut));
  assert.ok(Object.values(result.checks).every(Boolean), `${name} failed: ${JSON.stringify(result.checks)}`);
  return result;
}

async function main() {
  const executable = await fs.realpath(process.argv[2]);
  assert.match(path.basename(executable), /^codex(?:\.exe)?$/i, 'Pass the Codex executable path.');
  const selected = process.argv.slice(3);
  const names = selected.length ? selected : Object.keys(scenarios);
  for (const name of names) assert.ok(scenarios[name], `Unknown scenario: ${name}`);
  const results = [];
  for (const name of names) {
    console.log(`Starting ${name}`);
    results.push(await runScenario(name, executable));
    console.log(`${name} passed`);
  }
  const publicCall = call => {
    if (!call) return null;
    const { threadId: ignored, ...result } = call;
    return { ...result, final: result.final.replaceAll(repo, 'private-evidence').replaceAll(repo.replaceAll('\\', '/'), 'private-evidence') };
  };
  const previous = selected.length ? JSON.parse(await fs.readFile(reportPath, 'utf8').catch(() => '{"scenarios":[]}')) : { scenarios: [] };
  const freshScenarios = results.map(({ root, initial, continuation, ...result }) => ({ ...result,
    initial: publicCall(initial), continuation: publicCall(continuation),
    privateEvidenceDirectory: path.relative(repo, root).replaceAll('\\', '/') }));
  const report = {
    correction: 14, at: new Date().toISOString(), client: require('../package.json').version,
    catalog: require('../gateway/skill-service/manifest.json').skillCatalogRevision,
    model: 'gpt-5.6-sol', reasoning: 'high', synthetic: true,
    scenarios: [...previous.scenarios.filter(item => !names.includes(item.name)), ...freshScenarios],
    limitations: ['Synthetic Markdown evidence only.', 'Local product and local managed guidance; production deployment is verified separately.', 'No native macOS or clean Windows installation acceptance.'],
  };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(`All Correction 14 scenarios passed; report: ${reportPath}`);
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
