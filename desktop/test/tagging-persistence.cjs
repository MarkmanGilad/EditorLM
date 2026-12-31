'use strict';
// Exercise only the modules shipped in a candidate. The two profiles share
// a synthetic project, as when a user leaves an interrupted app update.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');
const {createHash} = require('node:crypto');

const work = 'work/טיוטה [1] #אב.md';
const source = 'sources/מאמר 2.txt';
const words = 'ליווי שבועי';
const note = 'הערה פרטית לניסוי';
const label = 'שנת הלימודים';
const text = 'פתיח\n' + words + ' א\n' + words + ' ב\nמשפט חיצוני';
const at = (ext, name) => import(pathToFileURL(join(ext,'out','src',name+'.js')).href);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function snapshot(project) {
  const dir = '.editorlm/tagging-backups';
  const names = fs.readdirSync(join(project,dir));
  assert.equal(names.length,1);
  assert.match(names[0],/\.sqlite$/);
  return [work,source,'.editorlm/tagging.sqlite',join(dir,names[0])].map(name=>digest(join(project,name)));
}

async function verify(ext, project, saved) {
  assert.deepEqual(snapshot(project),saved.hashes);
  const {readTags,availableBackups} = await at(ext,'tagging/store');
  const {readTagQuery} = await at(ext,'tagging/query');
  const state = readTags(project,'editor');
  assert.equal(state.token,saved.token);
  assert.equal(state.passages.size,1);
  assert.equal(state.documents.size,1);
  assert.equal(state.tags.size,1);
  assert.equal(availableBackups(project).length,1);
  const passage = state.passages.get(saved.id);
  assert.equal(passage.note.text,note);
  assert.equal(passage.anchor.start,text.lastIndexOf(words));
  const filter = {scope:'passages',passage_tags:[label]};
  const plain = await readTagQuery(project,'find_tagged',filter);
  assert.equal(plain.count,1);
  assert.equal(plain.records[0].row.id,saved.id);
  assert.equal(plain.records[0].row.text,words);
  assert.doesNotMatch(JSON.stringify(plain),/הערה פרטית|משפט חיצוני|userNote/);
  const annotated = await readTagQuery(project,'find_tagged',{...filter,include_notes:true});
  assert.equal(annotated.records[0].row.userNote,note);
  assert.deepEqual(snapshot(project),saved.hashes);
}

async function seed(ext, project) {
  assert(process.env.EDITORLM_TEST_REPORT);
  fs.mkdirSync(project);
  for(const folder of ['.editorlm','sources','work']) fs.mkdirSync(join(project,folder));
  const {writeProjectSettings} = await at(ext,'core/projectSettings');
  await writeProjectSettings(project,{conversation:'Hebrew',artifact:'Hebrew',layoutVersion:2});
  fs.writeFileSync(join(project,source),'מקור לניסוי בלבד',{flag:'wx'});
  fs.writeFileSync(join(project,work),text,{flag:'wx'});
  const {TagFiles} = await at(ext,'tagging/files');
  const {TagEdit} = await at(ext,'tagging/model');
  const {anchorFor} = await at(ext,'tagging/anchors');
  const {readTags,writeTags,backupTags} = await at(ext,'tagging/store');
  const files = new TagFiles(project);
  const doc = await files.read(work);
  const initial = readTags(project);
  const edit = new TagEdit(initial);
  const target = edit.document(doc.identity);
  const offset = text.lastIndexOf(words);
  const part = edit.passage(target.id,anchorFor(doc.content,offset,offset+words.length));
  edit.link('passages',[part.id],[{id:edit.editTag(label).id}]);
  edit.memo(part.id,note);
  const token = await writeTags(project,initial.token,edit.changes(),{validate:()=>files.validate()});
  await backupTags(project,token);
  const saved = {id:part.id,token,hashes:snapshot(project)};
  await verify(ext,project,saved);
  return saved;
}

async function registerOnFallback(ext, project, saved) {
  assert.deepEqual(snapshot(project),saved.hashes);
  const {processExistingBasicTextSources} = await at(ext,'sources/basicProcessing');
  const result = await processExistingBasicTextSources(project);
  assert.equal(result.length,1);
  assert.equal(result[0].outcome,'processed');
  assert.deepEqual(snapshot(project),saved.hashes);
}

async function editAgain(ext, project, saved) {
  await verify(ext,project,saved);
  const {writeTags,readTags} = await at(ext,'tagging/store');
  const {TagEdit} = await at(ext,'tagging/model');
  const change = new TagEdit(readTags(project));
  change.memo(saved.id,'בדיקה אחרי חזרה לעבודה');
  const token = await writeTags(project,saved.token,change.changes());
  assert.notEqual(token,saved.token);
  assert.equal(readTags(project).passages.get(saved.id).note.text,'בדיקה אחרי חזרה לעבודה');
  await writeTags(project,token,'undo');
  assert.equal(readTags(project).passages.get(saved.id).note.text,note);
  const now=snapshot(project);
  assert.equal(now[0],saved.hashes[0]);
  assert.equal(now[1],saved.hashes[1]);
  assert.equal(now[3],saved.hashes[3]);
}

module.exports = {seed,verify,registerOnFallback,editAgain};
