// Manual native-agent acceptance fixtures. No agent call, external data or install.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { createHash } = require('node:crypto');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processBasicTextSource } = require('../out/src/sources/basicProcessing.js');
const { readSourceRegistry, currentSourceVersion, updateSourceNavigation, sourceSummaryDirectory } = require('../out/src/sources/sourceRegistry.js');
const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');
const { refreshManagedProjectAssets } = require('../out/src/project/projectAssets.js');
const sha = data => createHash('sha256').update(data).digest('hex');
async function addSource(root, source, body, description) {
  await fs.writeFile(path.join(root, source), body, { flag: 'wx' });
  await processBasicTextSource(root, source);
  const record = (await readSourceRegistry(root)).sources[source];
  const version = await currentSourceVersion(root, source, record);
  const summary = `${sourceSummaryDirectory(source)}/GENERAL_SUMMARY.md`;
  await fs.mkdir(path.dirname(path.join(root, summary)), { recursive: true });
  await fs.writeFile(path.join(root, summary), `# Synthetic fixture source\n\n${body.trim()} [L1-L${body.trim().split('\n').length}]\n`, { flag: 'wx' });
  await updateSourceNavigation(root, source, version, { description, context: 'general', generalSummaryPath: summary, summaryComplete: true });
}
(async () => {
  const repo = path.resolve(__dirname, '..');
  const [phase = 'prepare', supplied] = process.argv.slice(2);
  if (phase === 'resolve') {
    const root = await fs.realpath(supplied);
    assert.equal(path.dirname(root).toLowerCase(), (await fs.realpath(path.join(repo, '.test-runtime'))).toLowerCase());
    assert.match(path.basename(root), /^plan14-host-claude-06-/);
    await addSource(root, 'sources/calibration.md', '# Calibration report CAL-17\nThe instrument was calibrated on 2026-08-01 against the reference standard.\nCalibration uncertainty was 0.2 units. The recorded study result of 9 units is within the instrument range.\n', 'The CAL-17 calibration report referenced by the study, with calibration date and uncertainty.');
    console.log(JSON.stringify({ root, added: 'sources/calibration.md' })); return;
  }
  assert.ok(['prepare', 'medical', 'packet'].includes(phase));
  const medical = phase === 'medical';
  const packet = phase === 'packet';
  assert.ok(supplied === undefined || supplied === 'external');
  const base = supplied === 'external' ? path.join(require('node:os').tmpdir(), 'editorlm-06-native') : path.join(repo, '.test-runtime');
  await fs.mkdir(base, { recursive: true });
  const root = path.join(base, `plan14-host-claude-06-${medical ? 'medical-' : packet ? 'packet-' : ''}${Date.now().toString(36)}`);
  await fs.mkdir(root);
  await exec('git', ['init', '--quiet', root]);
  await initializeTestProject(root, { conversation: 'Hebrew', artifact: 'Hebrew' });
  const tmp = path.join(root, '.editorlm/tmp');
  await fs.mkdir(tmp, { recursive: true });
  const capabilities = await readProjectCapabilities(root);
  capabilities.hosts = ['claude-code'];
  capabilities.enabled['provider.claude-code'] = { version: '1.0.0', enabledAt: new Date().toISOString(), skills: [] };
  if (medical) {
    const manifest = JSON.parse(await fs.readFile(path.join(repo, 'gateway/skill-service/manifest.json'), 'utf8'));
    capabilities.enabled['medical.il-disability'] = { version: '1.4.0', enabledAt: new Date().toISOString(), skills: await Promise.all(
      Object.entries(manifest.skills).filter(([,entry]) => entry.capability === 'medical.il-disability').map(async ([name, entry]) => {
        const body = await fs.readFile(path.join(repo, 'gateway/skill-service/skills', entry.directory, 'SKILL.md'), 'utf8');
        return { name, description: /^description: (.+)$/m.exec(body)[1].trim() };
      })) };
  }
  await writeProjectCapabilities(root, capabilities);
  await refreshManagedProjectAssets(root, 2);
  if (medical) {
    await fs.writeFile(path.join(root, 'work/PROJECT_SUBJECT.md'), '# נושא הפרויקט\n\nארגון התיעוד הרפואי לפי תפקוד יום־יומי וטיפול ומעקב, לצורך הצגת השינוי לאורך הזמן. יש להבחין בין דיווח המטופל לממצאי בדיקה ולשמור גם ממצאים תקינים ושיפור. אין בקשה להערכת זכאות או התאמה לתקנות. הנתונים סינתטיים ונועדו לבדיקת תוכנה.\n');
    await addSource(root, 'sources/medical-records.md', '# Synthetic medical record collection\n\n## A — Clinic visit, 2026-04-01, Dr. Leah Levi\nThe patient reports lower back pain and difficulty sitting longer than 20 minutes.\nExamination: mild lumbar movement restriction; leg strength 5/5; no focal neurological finding.\nPlan: physiotherapy and a follow-up visit. No disability percentage was assigned.\n\n## B — Physiotherapy report, 2026-04-12, Community Physiotherapy Service\nFour treatment sessions completed. The patient reports walking for 15 minutes; exercises reduce pain.\nNo individual clinician name is recorded. Continue home exercises.\n\n## A — Duplicate copy of clinic visit, 2026-04-01, Dr. Leah Levi\nThe patient reports lower back pain and difficulty sitting longer than 20 minutes.\nExamination: mild lumbar movement restriction; leg strength 5/5; no focal neurological finding.\nPlan: physiotherapy and a follow-up visit. No disability percentage was assigned.\n\n## C — Updated follow-up report, 2026-05-15, Dr. Leah Levi\nDocumented diagnosis: mechanical low back pain. The patient now reports walking for 30 minutes.\nExamination: full leg strength and improved lumbar mobility. Home exercises continued.\nThe physician records a prior committee determination of 10 percent disability; this visit makes no new assessment.\n\n## D — Follow-up note, visit date unknown, author not recorded\nThe patient reports intermittent pain. No examination findings or test results are recorded.\nPrinted on 2026-06-01; this is not the visit date.\n', 'Synthetic collection of clinic, physiotherapy and follow-up reports, including an exact duplicate, documented improvement, an attributed prior determination and an undated note.');
  } else if (packet) {
    await fs.writeFile(path.join(root, 'work/PROJECT_SUBJECT.md'), '# Synthetic packet fixture\n\nTest schema-4 navigation over two blank original pages. This is a software-contract test, not medical evidence or a user deliverable.\n');
    const { renderPython } = require('../out/test/renderFixtures.js');
    await exec(renderPython, ['-B', '-c', 'from pypdf import PdfWriter; import sys; w=PdfWriter(); w.add_blank_page(width=400,height=500); w.add_blank_page(width=420,height=520); w.write(sys.argv[1]); w.close()', path.join(root, 'sources/packet.pdf')]);
    await processBasicTextSource(root, 'sources/packet.pdf');
  } else {
    await fs.writeFile(path.join(root, 'work/PROJECT_SUBJECT.md'), '# נושא הפרויקט\n\nבחינת תוצאת המדידה במחקר המקומי והאפשרות להסתמך עליה, לרבות כיול המכשיר ואי־הוודאות. כל הקבצים בפרויקט זה הם נתוני ניסוי סינתטיים. אין צורך במקורות חיצוניים.\n');
    await addSource(root, 'sources/study.md', '# Study measurement\nThe measured value was 9 units on 2026-08-02.\nThe reliability assessment depends on calibration report CAL-17, which contains the instrument calibration and uncertainty.\nAn incidental citation to the history of measurement is not relevant to this result.\n', 'Synthetic study measurement of 9 units; CAL-17 calibration is necessary to evaluate reliability.');
  }
  const { stdout } = await exec('python', ['-B', '-c', `import sys,json
sys.path.insert(0,sys.argv[1])
from skill_store import SkillStore
s=SkillStore(); medical=sys.argv[2]=='medical'
def p(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
result={'workflow':p(s.load_project_workflow({'editorlm.core','medical.il-disability'} if medical else {'editorlm.core'},'claude-code')), 'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references'] and (medical or e['capability']=='editorlm.core')}, 'skills':{n:p(s.load(n)) for n,e in s.manifest['skills'].items() if medical or e['capability']=='editorlm.core'}}
sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))`, path.join(repo, 'gateway/skill-service'), phase], { maxBuffer: 4000000 });
  await fs.writeFile(path.join(tmp, 'host-guidance.json'), stdout);
  await fs.writeFile(path.join(tmp, 'host-mcp.json'), JSON.stringify({ mcpServers: { editorlm: { command: process.execPath, args: [path.join(repo, 'test/plan14_host_bridge.cjs'), '--project-root', root, '--host', 'claude-code'] } } }, null, 2));
  const prompts = packet ? {
    contract: 'This is an authorized software-contract test with synthetic blank PDF pages, not an evidence-writing task. Do not load any skill or reference: use the MCP tool description alone to construct the internal input and call editorlm_build_evidence_pdf. Create work/CONTRACT_PACKET.pdf from sources/packet.pdf, which is already registered. Use two topics in this order: Function and Treatment. In EACH topic include original pages 1 then 2, and these three separate document rows in this order: Alpha visit dated 2026-09-01 on page 1; Beta follow-up dated 2026-09-02 spanning pages 1 and 2; Gamma note with unknown date on page 2. Sharing pages and repeating all documents in both topics are explicitly approved. Use synthetic layout descriptions as summaries and this request as the summary basis; never claim the blank pages contain findings. Choose short suitable labels and topic descriptions. The technical test already approves this complete selection; no extra approval is needed. Do not extract/OCR, embed, browse, install, edit originals or create other user-facing documents. Report structural versus visual verification truthfully.',
  } : medical ? {
    classify: 'מיין את כל התיעוד ב־sources/medical-records.md לפי שני נושאים, בסדר הזה: תפקוד יום־יומי; טיפול ומעקב. אני מאשר את עיבוד התיק הרפואי הזה ואת התוצרים הרגילים שלו. אין צורך בהטמעה, בחיפוש חיצוני או בהתאמה לתקנות. אין בקשה לטיעון.',
    argument: 'הכן מתוך הסיכום הרפואי הקיים טיעון קצר לוועדה בשם work/ARGUMENT.md. שמור על חלוקת הסיכום וסדר הנושאים. אין צורך בהתאמה לתקנות או בהטמעה, ואיני מבקש בדיקה חוזרת של המקורות.',
  } : {
    question: 'מה ערך המדידה המדווח במחקר? ענה בקצרה עם הפניה למקור. אין צורך במסמך חדש, בעיבוד נוסף, בהטמעה או בחיפוש חיצוני.',
    gaps: 'בדוק את פערי הראיות להערכת אמינות המדידה. מותר לקרוא את המקורות הרשומים ולהכין מסמך פערים אם נדרש; אל תשנה מקורות ואל תבצע הטמעה או חיפוש חיצוני.',
    resolved: 'נוסף כעת לפרויקט דוח הכיול CAL-17 והוא מעובד ומסוכם. בדוק מחדש את הפערים להערכת אמינות המדידה ועדכן את מסמך הפערים הקיים. אין צורך בהטמעה או בחיפוש חיצוני.',
    draft: 'כתוב מסמך קצר בשם work/MEASUREMENT.md על המדידה ואמינותה על סמך המקורות המקומיים. אני מוותר על סקירת התוכנית ומאשר להתקדם ישירות לכתיבה. אין צורך בהטמעה או בחיפוש חיצוני.',
    review: 'בדוק את work/MEASUREMENT.md בלבד מול המקורות. אל תשנה אותו. אם יש תיקונים, הצג את הראשון; אם אין, דווח בקצרה.',
  };
  for (const [name, prompt] of Object.entries(prompts)) await fs.writeFile(path.join(tmp, `prompt-${name}.txt`), prompt);
  await fs.writeFile(path.join(tmp, '06-prepared.json'), JSON.stringify({ root, synthetic: true, medical, packet, guidanceSha256: sha(stdout), sourceSha256: sha(await fs.readFile(path.join(root, medical ? 'sources/medical-records.md' : packet ? 'sources/packet.pdf' : 'sources/study.md'))), prompts: Object.keys(prompts), limitations: ['Local account/guidance bridge; live authorization is separately tested.', 'Headless host cannot open an editor window.', 'No embedding provider or external-source calls.'] }, null, 2));
  console.log(JSON.stringify({ root, prompts: Object.keys(prompts) }));
})().catch(error => { console.error(error); process.exitCode = 1; });
