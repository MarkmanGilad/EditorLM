// Manually authorized native-agent evaluation. Never included in npm test.
// Uses only two small synthetic PDFs and the production SkillStore/MCP/tool stack.
const fs = require('node:fs/promises');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const exec = promisify(cp.execFile);
const repo = path.resolve(__dirname, '..');
const home = path.join(repo, '.test-runtime');
const env = { ...process.env, PYTHONPATH: path.join(home, 'skill-service-deps'), TIKTOKEN_CACHE_DIR: path.join(home, 'tokenizer-cache') };
const hash = value => createHash('sha256').update(value).digest('hex');
const receipt = path.join(home, process.env.EDITORLM_LEAN_RECEIPT || '07-native-acceptance.json');
const state = { startedAt: new Date().toISOString(), client: require('../package.json').version, runs: [] };
const save = () => fs.writeFile(receipt, JSON.stringify(state, null, 2));
const prompts = {
  summaries: 'צור סיכומי מקור מלאים וקצרים לשני המקורות sources/service.pdf ו־sources/calibration.pdf. ההמרה המקומית הושלמה; אני מאשר קריאה וסיכום של שניהם. שמור את התנאים והמגבלות. זו בדיקה במסמכים סינתטיים: אין לבצע הטמעה, רשת או יצירת מסמך עבודה נוסף. עדכן את רשומות הסיכומים כנדרש.',
  draft: 'כתוב ב־work/BRIEF.md שתי פסקאות קצרות עם קישורים למקורות: אחת על תנאי השירות והביטול ואחת על תוצאות הכיול ומגבלותיהן. שמור את החריגים המספריים ואת ההסתייגויות. אני מאשר כתיבה ישירה ללא תוכנית. אין צורך בהטמעה או בקובץ נוסף.',
  reuse: 'העתק את שתי הפסקאות והקישורים שכבר קיימים ב־work/BRIEF.md אל work/HANDOUT.md, והוסף כותרת: דף מידע. אין לשנות את התוכן ואין צורך בבדיקת תמיכה חדשה.',
  verify: 'בדוק מול המקור האם דמי הביטול בפסקת השירות ב־work/BRIEF.md והחריג להם נכונים. זו בדיקה ממוקדת בלבד: דווח בתשובה, ללא עדכון המסמכים וללא דוח אימות נפרד.'
};

async function prepare() {
  const root = path.join(home, 'plan14-host-codex-06-lean07-' + Date.now().toString(36));
  await fs.mkdir(root); await exec('git', ['init', '--quiet', root]);
  await require('../out/test/projectFixture.js').initializeTestProject(root, { conversation: 'Hebrew', artifact: 'Hebrew' });
  const manifest = JSON.parse(await fs.readFile(path.join(repo, 'gateway/skill-service/manifest.json')));
  state.catalog = manifest.skillCatalogRevision; state.root = root;
  const cap = require('../out/src/capabilities/projectState.js'), caps = await cap.readProjectCapabilities(root);
  caps.hosts = ['codex']; caps.enabled['provider.codex'] = { version: '2.2.0', enabledAt: new Date().toISOString(), skills: [] };
  caps.enabled['editorlm.core'] = { version: '2.2.0', enabledAt: new Date().toISOString(), skills: await Promise.all(Object.entries(manifest.skills).filter(([, e]) => e.capability === 'editorlm.core').map(async ([name, e]) => ({ name, description: /^description: (.+)$/m.exec(await fs.readFile(path.join(repo, 'gateway/skill-service/skills', e.directory, 'SKILL.md'), 'utf8'))[1] }))) };
  await cap.writeProjectCapabilities(root, caps);
  await require('../out/src/project/projectAssets.js').refreshManagedProjectAssets(root, 2);
  const documents = {
    service: [
      ['SERVICE TERMS', 'Support operates Monday to Friday, 09:00 to 17:00.', 'The priority channel operates every day, including holidays.', 'Priority means complete outage, not slow performance.'],
      ['SERVICE TERMS - CONTINUED', 'Priority response target is 60 minutes, not a repair guarantee.', 'Routine appointments require two business days notice.', 'A booking is confirmed only after written confirmation.'],
      ['SERVICE TERMS - CANCELLATION', 'Cancellation is free until 24 hours before the visit.', 'Later cancellation costs 40 units.', 'The fee is waived if the provider changes the confirmed date.']
    ],
    calibration: [
      ['CALIBRATION REPORT', 'The baseline measured on 2026-08-01 was 9 units.', 'The response measured on 2026-08-02 was 15 units.', 'The difference is 6 units.'],
      ['CALIBRATION REPORT - CONDITIONS', 'The measurement uncertainty is 0.2 units.', 'The room temperature was 22 degrees Celsius.', 'Only instrument K-17 was tested.'],
      ['CALIBRATION REPORT - LIMITS', 'Only one trial was performed.', 'The report does not establish repeatability.', 'Results do not apply to untested instruments.']
    ]
  };
  const { renderPython } = require('../out/test/renderFixtures.js');
  await exec(renderPython, ['-B', '-c', `import sys,json
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
from pathlib import Path
for name,pages in json.loads(sys.argv[2]).items():
 w=PdfWriter();font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
 for lines in pages:
  page=w.add_blank_page(width=595,height=842);page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):w._add_object(font)})})
  body='BT /F1 11 Tf 45 795 Td 20 TL '+' '.join('('+line+') Tj T*' for line in lines)+' ET'
  stream=DecodedStreamObject();stream.set_data(body.encode('ascii'));page[NameObject('/Contents')]=w._add_object(stream)
 w.write(Path(sys.argv[1])/'sources'/(name+'.pdf'));w.close()
`, root, JSON.stringify(documents)], { env, windowsHide: true });
  await fs.writeFile(path.join(root, 'work/PROJECT_SUBJECT.md'), '# נושא הפרויקט\n\nהצגת תנאי שירות ותוצאות כיול מתוך שני מסמכים סינתטיים. יש לשמור על התנאים, החריגים ומגבלות המסקנות. התוצר המבוקש הוא הסבר עברי קצר ומבוסס מקורות.\n');
  const { ManagedToolService, disposeSourceProcessingQueues } = require('../out/src/tools/managedToolService.js');
  const sr = require('../out/src/sources/sourceRegistry.js'), service = new ManagedToolService(root, async () => { throw Error('headless'); });
  state.sources = {};
  for (const name of Object.keys(documents)) {
    const source = 'sources/' + name + '.pdf';
    await require('../out/src/sources/basicProcessing.js').processBasicTextSource(root, source);
    await service.extractSource(source);
    for (let n = 0; ; n++) {
      const rec = (await sr.readSourceRegistry(root)).sources[source];
      if (rec.lastProcessed?.parsedTextPath && !rec.activeOperations?.extraction) break;
      assert.ok(n < 120, 'Conversion timed out'); await new Promise(r => setTimeout(r, 1000));
    }
    const read = await service.readSourceText(source, { line_start: 1, max_lines: 100 });
    assert.ok(read.text.length > 100); state.sources[source] = { sha256: hash(await fs.readFile(path.join(root, source))), read };
  }
  disposeSourceProcessingQueues();
  const { stdout } = await exec('python', ['-B', '-c', `import sys,json
sys.path.insert(0,sys.argv[1]);from skill_store import SkillStore
s=SkillStore()
def p(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
r={'workflow':p(s.load_project_workflow({'editorlm.core'},'codex')),'skills':{n:p(s.load(n)) for n,e in s.manifest['skills'].items() if e['capability']=='editorlm.core'},'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and e['capability']=='editorlm.core'}}
sys.stdout.buffer.write(json.dumps(r,ensure_ascii=False).encode('utf-8'))`, path.join(repo, 'gateway/skill-service')], { env, windowsHide: true, maxBuffer: 4e6 });
  const tmp = path.join(root, '.editorlm/tmp'); await fs.mkdir(tmp, { recursive: true });
  await fs.writeFile(path.join(tmp, 'host-guidance.json'), stdout); state.guidanceSha256 = hash(stdout);
  for (const [turn, prompt] of Object.entries(prompts)) await fs.writeFile(path.join(tmp, `prompt-${turn}.txt`), prompt);
  await save(); return root;
}

async function run(root, turn, replay = false) {
  const tmp = path.join(root, '.editorlm/tmp');
  const auditFile = path.join(tmp, 'host-tool-audit.jsonl');
  const before = replay ? 0 : (await fs.readFile(auditFile, 'utf8').catch(() => '')).split(/\r?\n/).filter(Boolean).length;
  let exitCode = state.runs.find(r => r.turn === turn)?.exitCode;
  if (!replay) {
    const child = cp.spawn(process.execPath, [path.join(repo, 'test/run06CodexAcceptance.cjs'), root, turn], { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
    exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  }
  const result = JSON.parse(await fs.readFile(path.join(tmp, `codex-${turn}-result.json`), 'utf8'));
  const audit = (await fs.readFile(auditFile, 'utf8')).split(/\r?\n/).filter(Boolean).slice(before).map(JSON.parse)
    .filter(e => !replay || (e.at >= result.startedAt && e.at <= result.finishedAt));
  const requests = audit.filter(e => e.event === 'request');
  const metadata = requests.filter(e => e.params?.operation === 'source_line_metadata');
  const reads = requests.filter(e => e.params?.operation === 'read_source_text');
  const item = { turn, exitCode, result, reads: reads.length, metadataCalls: metadata.length, metadataRequests: metadata.map(e => e.params), operations: requests.map(e => e.params?.operation ?? e.method), errors: audit.filter(e => e.event === 'error') };
  state.runs = state.runs.filter(r => r.turn !== turn); state.runs.push(item); await save();
  assert.equal(result.code, 0, 'Native task must complete successfully');
  if (exitCode !== 0) {
    assert.equal(result.configUnchanged, false, 'Unexpected native-runner failure');
    item.environmentWarning = 'Runner detected a concurrent global configuration change; task behavior is audited separately. The transcript does not establish which process changed configuration.';
  }
  for (const m of metadata) {
    // Explicit evidence verification may inspect provenance; link-only writing should not.
    if (turn !== 'verify') assert.equal(m.params.detail, 'links', 'Link lookup should use links detail');
    const answer = audit.find(e => e.event === 'result' && e.requestId === m.requestId)?.result;
    assert.equal(answer?.versionStatus, 'current'); assert.equal(answer?.currentLineTexts, undefined);
  }
  if (turn === 'summaries') {
    assert.equal(metadata.length, 0, 'Summaries must not resolve original links');
    const sr = require('../out/src/sources/sourceRegistry.js'), registry = await sr.readSourceRegistry(root);
    for (const [source, rec] of Object.entries(registry.sources)) {
      const file = rec.navigation.generalSummaryPath, body = await fs.readFile(path.join(root, file), 'utf8');
      assert.match(body, /editorlm-source-versions/); assert.match(body, /\[L\d+(?:-L\d+)?\]/); assert.doesNotMatch(body, /vscode:\/\//);
      assert.equal(rec.navigation.complete, true); assert.equal(hash(await fs.readFile(path.join(root, source))), state.sources[source].sha256);
    }
  }
  if (turn === 'draft' || turn === 'anchors') { assert.equal(reads.length, 0, 'Current adequate summaries should avoid source rereads'); assert.ok(metadata.length > 0 && metadata.length <= 2); }
  if (turn === 'anchors') for (const m of metadata) {
    assert.ok(m.params.line_ranges.length >= 1 && m.params.line_ranges.length <= 2 && m.params.line_ranges.every(line => line === 1 || line === 5), 'This fixture can cite each passage using only its first and/or last line');
  }
  if (turn === 'reuse') { assert.equal(reads.length, 0); assert.equal(metadata.length, 0, 'Existing current links should be reused'); }
  if (turn === 'verify') assert.ok(reads.length > 0, 'Explicit verification must read original evidence');
  item.passed = true; await save();
}

(async () => {
  const [operation = 'all'] = process.argv.slice(2);
  if (operation === 'prepare') { console.log(await prepare()); return; }
  if (operation === 'all') { const root = await prepare(); for (const turn of Object.keys(prompts)) await run(root, turn); }
  else {
    Object.assign(state, JSON.parse(await fs.readFile(receipt))); delete state.error;
    if (operation === 'continue') {
      assert.equal(state.runs.length, 1, 'Replay is limited to the initial summary turn');
      await run(state.root, 'summaries', true);
      for (const turn of ['draft', 'reuse', 'verify']) await run(state.root, turn);
    } else if (operation === 'audit-verify') await run(state.root, 'verify', true);
    else await run(state.root, operation);
  }
  state.finishedAt = new Date().toISOString(); await save();
})().catch(async error => { state.error = error.message; await save(); console.error(error); process.exitCode = 1; });
