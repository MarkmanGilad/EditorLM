// Run only with an isolated VS Code profile, a fresh .test-runtime/plan17-native/project,
// this repository as extensionDevelopmentPath and the already installed Office viewer dependency.
// No account, package download, release installation or real user project is used.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const repo = path.resolve(__dirname, "..");
exports.run = async function () {
  const vscode = require('vscode');
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  assert.equal(path.resolve(root), path.join(repo, '.test-runtime/plan17-native/project'));
  assert.equal(await fs.access(path.join(root,'.editorlm/state/source-registry.json')).then(()=>true,()=>false),false,'Use a fresh isolated native fixture');
  const extension = vscode.extensions.getExtension('editorlm.editorlm');
  await extension.activate();
  const commands = await vscode.commands.getCommands();
  assert.ok(commands.includes('editorlm.upgradeProject'));
  assert.ok(commands.includes('editorlm.recoverProjectUpgrade'));
  const { createSourceLifecycle } = require(path.join(repo,'out/src/shared/sourceState.js'));
  const { upgradeExistingProject } = require(path.join(repo,'out/src/project/projectMigrationService.js'));
  const { restoreMigration, snapshotSqlite } = require(path.join(repo,'out/src/project/projectMigrationTransaction.js'));
  const { inspectProjectMigration } = require(path.join(repo,'out/src/project/projectMigrationInspection.js'));
  const digest = createHash('sha256').update('original').digest('hex');
  const record = {...createSourceLifecycle(digest,'native-source'), sourceSha256:digest,format:'markdown',lastAttempt:{outcome:'processed'}};
  record.versions.v1.domains.summary={status:'pending',note:'historical'};
  await fs.mkdir(path.join(root,'.editorlm/state'),{recursive:true});
  await fs.mkdir(path.join(root,'sources'),{recursive:true});
  await fs.writeFile(path.join(root,'.editorlm/state/source-registry.json'),JSON.stringify({schemaVersion:2,sources:{'sources/a.md':record},deletedSources:{},approvals:{},unresolvedIdentities:{}}));
  await fs.writeFile(path.join(root,'sources/a.md'),'original');
  await fs.writeFile(path.join(root,'.editorlm/PROJECT_MAP.md'),'fixture');
  const db=new DatabaseSync(path.join(root,'.editorlm/index.sqlite'));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE value(v TEXT); INSERT INTO value VALUES('preserved')");
  const snapshot=path.join(root,'.editorlm/migrations/native-sqlite.sqlite');
  await snapshotSqlite(root,snapshot);
  const copy=new DatabaseSync(snapshot,{readOnly:true});
  assert.equal(copy.prepare('SELECT v FROM value').get().v,'preserved');copy.close();db.close();
  await fs.unlink(path.join(root,'.editorlm/index.sqlite'));
  await assert.rejects(upgradeExistingProject(root,{prepareShell:async()=>{},afterChange:async()=>{throw Error('native crash')}}),/native crash/);
  await restoreMigration(root);
  assert.equal((await inspectProjectMigration(root)).state,'upgrade_available');
  const result=await upgradeExistingProject(root,{prepareShell:async()=>{}});
  assert.equal(result.state,'completed');
  assert.equal((await inspectProjectMigration(root)).state,'current');
  assert.equal(await fs.readFile(path.join(root,'sources/a.md'),'utf8'),'original');
  await fs.writeFile(path.join(repo,'.test-runtime/plan17-native/result.json'),JSON.stringify({passed:true,node:process.version,electron:process.versions.electron,vscode:vscode.version,commands:true,sqliteWalBackup:true,crashRestore:true,upgrade:true}));
};
