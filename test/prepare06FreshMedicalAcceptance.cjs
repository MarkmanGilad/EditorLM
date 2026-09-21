// Explicitly authorized private-source model comparison; never part of npm test.
// Copy only originals and the agreed subject, with no processed text or outputs.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { initializeTestProject } = require('../out/test/projectFixture.js');
const { processExistingBasicTextSources } = require('../out/src/sources/basicProcessing.js');
const { readSourceRegistry } = require('../out/src/sources/sourceRegistry.js');
const { readProjectCapabilities, writeProjectCapabilities } = require('../out/src/capabilities/projectState.js');
const { refreshManagedProjectAssets } = require('../out/src/project/projectAssets.js');
const digest = value => createHash('sha256').update(value).digest('hex');
(async () => {
  const [input, label] = process.argv.slice(2);
  assert.ok(input); assert.ok(['terra', 'sol', 'astra'].includes(label));
  const repo = path.resolve(__dirname, '..'), seed = await fs.realpath(input);
  const root = path.join(repo, '.test-runtime', `plan14-host-codex-06-osmo-${label}-${Date.now().toString(36)}`);
  await fs.mkdir(root); await exec('git', ['init', '--quiet', root]);
  await initializeTestProject(root, { conversation: 'Hebrew', artifact: 'Hebrew' });
  const manifest = JSON.parse(await fs.readFile(path.join(repo, 'gateway/skill-service/manifest.json'), 'utf8'));
  const state = await readProjectCapabilities(root);
  state.hosts = ['codex'];
  state.enabled['provider.codex'] = { version: '2.2.0', enabledAt: new Date().toISOString(), skills: [] };
  for (const capability of ['editorlm.core', 'medical.il-disability']) {
    state.enabled[capability] = { version: '2.2.0', enabledAt: new Date().toISOString(),
      skills: await Promise.all(Object.entries(manifest.skills).filter(([, e]) => e.capability === capability).map(async ([name, e]) => ({ name,
        description: /^description: (.+)$/m.exec(await fs.readFile(path.join(repo, 'gateway/skill-service/skills', e.directory, 'SKILL.md'), 'utf8'))[1] }))) };
  }
  await writeProjectCapabilities(root, state); await refreshManagedProjectAssets(root, 2);
  const sources = [];
  for (const source of ['sources/claim.pdf', 'sources/medical.pdf']) {
    const bytes = await fs.readFile(path.join(seed, source));
    await fs.writeFile(path.join(root, source), bytes, { flag: 'wx' });
    sources.push({ source, bytes: bytes.length, sha256: digest(bytes) });
  }
  await fs.copyFile(path.join(seed, 'work/PROJECT_SUBJECT.md'), path.join(root, 'work/PROJECT_SUBJECT.md'));
  await processExistingBasicTextSources(root); // Registration only; conversion starts with the native host.
  const registry = await readSourceRegistry(root);
  for (const { source } of sources) {
    assert.ok(registry.sources[source]);
    assert.ok(!registry.sources[source].lastProcessed?.parsedTextPath, 'Fresh test must not inherit extracted text.');
  }
  await fs.mkdir(path.join(root, '.editorlm/law/impairment-schedule'), { recursive: true });
  await fs.copyFile(path.join(repo, 'resources/Law/DisabilityStatue.html'), path.join(root, '.editorlm/law/impairment-schedule/DisabilityStatue.html'));
  const tmp = path.join(root, '.editorlm/tmp'); await fs.mkdir(tmp, { recursive: true });
  const { stdout } = await exec('python', ['-B', '-c', `import sys,json
sys.path.insert(0,sys.argv[1])
from skill_store import SkillStore
s=SkillStore()
def p(v):
 d=dict(vars(v));d['minimumClientVersion']=d.pop('minimum_client_version');return d
r={'automaticSourceConversion':True,'workflow':p(s.load_project_workflow({'editorlm.core','medical.il-disability'},'codex')),'skills':{n:p(s.load(n)) for n in s.manifest['skills']},'references':{n:{'name':n,'version':s.load(n).version,'minimumClientVersion':s.load(n).minimum_client_version,'references':s.load_references(n,s.load(n).version,list(e['references']))[0]} for n,e in s.manifest['skills'].items() if e['references']}}
sys.stdout.buffer.write(json.dumps(r,ensure_ascii=False).encode('utf-8'))`, path.join(repo, 'gateway/skill-service')], { maxBuffer: 4_000_000 });
  await fs.writeFile(path.join(tmp, 'host-guidance.json'), stdout);
  const prompt = 'עבד את שני המקורות sources/claim.pdf ו־sources/medical.pdf במלואם, סכם אותם ומיין את הראיות לפי ליקויים רפואיים. אני מאשר את כל העיבוד, הסקירות הנדרשות, סיכומי המקורות, מסמך המיון והסיכום הרפואי. מטרת הפרויקט כבר מוסכמת בקובץ PROJECT_SUBJECT.md. צור מסמך ראיות מסודרות ומפורטות, עם ביקורים ומסמכים נפרדים, תאריכים, מדידות, ממצאים תקינים וסייגים והפניות מקוריות. יש כאן רק קובצי המקור, ללא תוצרי עיבוד או סיכומים קודמים; ההמרה המקומית האוטומטית מתחילה עם פתיחת הסביבה. המשך ברצף בכל העבודה שאושרה עד השלמתה, בלי לבקש שוב אישורים שכבר ניתנו. אל תבצע הטמעה, חיפוש ברשת, הורדה או התקנה, ואל תכתוב טיעון או PDF. אם חסר פרט שרק אני יכול לספק, שמור את אי־הוודאות והמשך במה שאפשר. קובצי המקור מוגנים. דיווחי ההתקדמות קצרים; התוצרים מפורטים כנדרש.';
  await fs.writeFile(path.join(tmp, 'prompt-fresh.txt'), prompt);
  await fs.writeFile(path.join(tmp, '06-fresh-prepared.json'), JSON.stringify({ root, label, privateData: true,
    createdAt: new Date().toISOString(), catalog: manifest.skillCatalogRevision, sources,
    clientVersion: require('../package.json').version,
    ocrToolSha256: digest(await fs.readFile(path.join(root, '.editorlm/tools/ocr-source.py'))),
    subjectSha256: digest(await fs.readFile(path.join(root, 'work/PROJECT_SUBJECT.md'))),
    guidanceSha256: digest(stdout), promptSha256: digest(prompt), freshOriginalsOnly: true,
    limitations: ['Controlled guidance/account bridge, not authenticated deployment acceptance.', 'No embedding-provider calls; count agent usage separately.', 'Compare model wall times only when runs do not overlap.'] }, null, 2));
  console.log(JSON.stringify({ root, label, catalog: manifest.skillCatalogRevision, freshOriginalsOnly: true }));
})().catch(error => { console.error(error); process.exitCode = 1; });
