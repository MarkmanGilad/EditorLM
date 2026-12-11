if (require.main === module) require('./test-report.cjs').superviseEntry('test-skill-publisher');
// Exercises the actual Windows publisher against disposable LOCAL bare remotes.
// No production repo, credentials, network, Docker, release or cloud deployment.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { join, resolve, dirname, relative, isAbsolute } = require('node:path');
const { tmpdir } = require('node:os');
if (process.platform !== 'win32') throw Error('This publisher acceptance suite requires Windows PowerShell.');
const source = resolve(__dirname, '..');
let checks = 0;
async function fixture(action, validation = 'Write-Host "Fixture validation passed."\n') {
  const root = await fs.mkdtemp(join(tmpdir(), 'editorlm-publisher-test-'));
  const work = join(root, 'working copy'), remote = join(root, 'remote.git');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'git-config'), GIT_TERMINAL_PROMPT: '0' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_CONFIG_COUNT']) delete env[name];
  const run = (command, arguments_, cwd = work) => new Promise((accept, reject) => {
    const child = spawn(command, arguments_, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill(), 60000);
    child.stdout.on('data', value => stdout += value);
    child.stderr.on('data', value => stderr += value);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => { clearTimeout(timer); accept({ code, stdout: stdout.trim(), stderr: stderr.trim() }); });
  });
  const git = async (...arguments_) => {
    const result = await run('git', arguments_);
    if (result.code !== 0) throw Error(`Fixture git failed: ${result.stderr}`);
    return result.stdout;
  };
  const write = async (file, value) => { const target = join(work, file); await fs.mkdir(dirname(target), { recursive: true }); await fs.writeFile(target, value); };
  try {
    await fs.mkdir(work);
    await fs.writeFile(env.GIT_CONFIG_GLOBAL, '');
    await git('init', '--bare', '--initial-branch=cloud-legacy', remote);
    await git('init', '--initial-branch=cloud-legacy');
    await git('config', 'user.name', 'Publisher Fixture');
    await git('config', 'user.email', 'publisher@example.invalid');
    await git('config', 'core.autocrlf', 'false');
    await git('config', 'commit.gpgsign', 'false');
    await fs.copyFile(join(source, '.gitattributes'), join(work, '.gitattributes'));
    await write('.gitignore', '__pycache__/\n');
    await fs.mkdir(join(work, 'scripts'));
    await fs.copyFile(join(source, 'scripts/publish-server-skills.ps1'), join(work, 'scripts/publish-server-skills.ps1'));
    await write('scripts/validate-skill-service.ps1', validation);
    // Real release preparation and all current native skill bodies. Only the
    // expensive service test runner is replaced by a fixture validation hook;
    // production Python validation runs independently in the normal test suite.
    for (const name of ['release_skill.py', 'skill_store.py', 'manifest.json', 'PROTECTION.md', 'skills', 'workflow', 'shared-references']) {
      await fs.cp(join(source, 'gateway/skill-service', name), join(work, 'gateway/skill-service', name), { recursive: true });
    }
    await git('add', '--all');
    await git('commit', '-m', 'Fixture initial state');
    await git('remote', 'add', 'origin', remote);
    await git('push', '--set-upstream', 'origin', 'cloud-legacy');
    const base = await git('rev-parse', 'HEAD');
    const manifestFile = join(work, 'gateway/skill-service/manifest.json');
    const manifest = await fs.readFile(manifestFile, 'utf8');
    const edit = () => fs.appendFile(join(work, 'gateway/skill-service/skills/draft/SKILL.md'), '\n<!-- Publisher fixture wording. -->\n');
    const publish = (message = 'Update fixture guidance') => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(work, 'scripts/publish-server-skills.ps1'), '-Message', message]);
    const remoteHead = () => git('--git-dir', remote, 'rev-parse', 'refs/heads/cloud-legacy');
    const checkEarlyRefusal = async (pattern) => {
      const before = await git('rev-parse', 'HEAD'), remoteBefore = await remoteHead();
      const result = await publish();
      assert.notEqual(result.code, 0, result.stdout);
      assert.match(result.stderr + '\n' + result.stdout, pattern);
      assert.equal(await git('rev-parse', 'HEAD'), before);
      assert.equal(await remoteHead(), remoteBefore);
      assert.equal(await fs.readFile(manifestFile, 'utf8'), manifest);
    };
    await action({ root, work, remote, git, write, run, base, manifest, manifestFile, edit, publish, remoteHead, checkEarlyRefusal });
  } finally {
    // Only the random directory created by this invocation; never the repo.
    const scoped = relative(resolve(tmpdir()), resolve(root));
    if (isAbsolute(scoped) || scoped.startsWith('..') || !scoped.startsWith('editorlm-publisher-test-')) throw Error('Unsafe fixture cleanup path');
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
const check = async (name, action, validation) => {
  await fixture(action, validation);
  process.stdout.write(`ok ${++checks} - ${name}\n`);
};
async function main() {
  await check('non-cloud-legacy branch stops before versioning', async f => {
    await f.edit(); await f.git('switch', '-c', 'fixture-other');
    await f.checkEarlyRefusal(/only from cloud-legacy/);
  });
  await check('detached HEAD stops before versioning', async f => {
    await f.edit(); await f.git('switch', '--detach');
    await f.checkEarlyRefusal(/Could not verify the Git publication state/);
  });
  await check('unexpected upstream stops before versioning', async f => {
    await f.edit(); await f.git('config', 'branch.cloud-legacy.merge', 'refs/heads/elsewhere');
    await f.git('update-ref', 'refs/remotes/origin/elsewhere', f.base);
    await f.checkEarlyRefusal(/cloud-legacy must track origin\/cloud-legacy/);
  });
  await check('earlier unpushed service-code commit cannot ride along', async f => {
    await f.write('gateway/skill-service/app.py', '# earlier unrelated code\n');
    await f.git('add', 'gateway/skill-service/app.py'); await f.git('commit', '-m', 'Earlier local code'); await f.edit();
    await f.checkEarlyRefusal(/cloud-legacy must exactly match/);
  });
  await check('stale remote-tracking state is refreshed before versioning', async f => {
    const advanced = await f.git('commit-tree', `${f.base}^{tree}`, '-p', f.base, '-m', 'Remote changed');
    await f.git('push', 'origin', `${advanced}:refs/heads/cloud-legacy`);
    await f.git('update-ref', 'refs/remotes/origin/cloud-legacy', f.base); await f.edit();
    await f.checkEarlyRefusal(/cloud-legacy must exactly match/);
    assert.equal(await f.git('rev-parse', 'refs/remotes/origin/cloud-legacy'), advanced);
  });
  await check('existing staged work is preserved and blocks publication', async f => {
    await f.write('unrelated.txt', 'keep\n'); await f.git('add', 'unrelated.txt'); await f.edit();
    await f.checkEarlyRefusal(/Commit or unstage/);
    assert.equal(await f.git('diff', '--cached', '--name-only'), 'unrelated.txt');
  });
  await check('different push destination stops before versioning', async f => {
    await f.edit(); await f.git('config', 'remote.origin.pushurl', join(f.root, 'another.git'));
    await f.checkEarlyRefusal(/matching fetch and push destination/);
  });
  await check('multiple push destinations stop before versioning', async f => {
    await f.edit(); await f.git('config', '--add', 'remote.origin.pushurl', f.remote); await f.git('config', '--add', 'remote.origin.pushurl', f.remote);
    await f.checkEarlyRefusal(/Could not verify the Git publication state/);
  });
  await check('uncommitted service code is not published through the wording path', async f => {
    await f.edit(); await f.write('gateway/skill-service/app.py', '# not wording\n');
    await f.checkEarlyRefusal(/simple skill publisher accepts only/);
  });
  await check('one validated wording commit is pushed, without configured extra branches or tags', async f => {
    await f.edit(); await f.git('branch', 'side'); await f.git('tag', '-a', 'local-only', '-m', 'Do not push');
    await f.git('config', 'push.followTags', 'true');
    await f.git('config', 'remote.origin.push', 'refs/heads/side:refs/heads/side');
    const result = await f.publish();
    assert.equal(result.code, 0, result.stdout + '\n' + result.stderr);
    const published = await f.git('rev-parse', 'HEAD');
    assert.equal(await f.remoteHead(), published);
    assert.equal(await f.git('rev-parse', 'HEAD^'), f.base);
    assert.deepEqual((await f.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).split(/\r?\n/), [
      'gateway/skill-service/manifest.json', 'gateway/skill-service/skills/draft/SKILL.md',
    ]);
    assert.equal(await f.git('--git-dir', f.remote, 'for-each-ref', '--format=%(refname)'), 'refs/heads/cloud-legacy');
    assert.match(result.stdout, /Deployment has not been verified/);
    const before = JSON.parse(f.manifest), after = JSON.parse(await fs.readFile(f.manifestFile, 'utf8'));
    assert.equal(Number(after.skillCatalogRevision), Number(before.skillCatalogRevision) + 1);
  });
  await check('shared reference publication versions every consumer and preserves unrelated skills', async f => {
    const before = JSON.parse(f.manifest);
    const referenceId = 'shared.source-references';
    const file = before.references[referenceId].file;
    await fs.appendFile(join(f.work, 'gateway/skill-service', file), '\n<!-- Shared-reference publisher fixture. -->\n');
    const result = await f.publish('Update shared source references');
    assert.equal(result.code, 0, result.stdout + '\n' + result.stderr);
    assert.equal(await f.remoteHead(), await f.git('rev-parse', 'HEAD'));
    const after = JSON.parse(await fs.readFile(f.manifestFile, 'utf8'));
    for (const [name, skill] of Object.entries(before.skills)) {
      const consumes = Object.hasOwn(skill.references, referenceId);
      const expected = consumes ? skill.version.replace(/\d+$/, patch => String(Number(patch) + 1)) : skill.version;
      assert.equal(after.skills[name].version, expected, name);
    }
    assert.equal(Number(after.skillCatalogRevision), Number(before.skillCatalogRevision) + 1);
    assert.deepEqual((await f.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).split(/\r?\n/).sort(), [
      'gateway/skill-service/manifest.json', `gateway/skill-service/${file}`,
    ].sort());
  });
  await check('new staging during validation is preserved and stops the publisher', async f => {
    await f.edit(); const result = await f.publish();
    assert.notEqual(result.code, 0); assert.match(result.stderr, /Commit or unstage/);
    assert.equal(await f.remoteHead(), f.base);
    assert.equal(await f.git('diff', '--cached', '--name-only'), 'injected.txt');
  }, "[IO.File]::WriteAllText((Join-Path (Get-Location) 'injected.txt'), 'fixture')\ngit add -- injected.txt\n");
  await check('a commit hook cannot add unreviewed content to the pushed commit', async f => {
    await f.write('.git/hooks/pre-commit', '#!/bin/sh\nprintf fixture > injected.txt\ngit add -- injected.txt\n');
    await f.edit(); const result = await f.publish();
    assert.notEqual(result.code, 0); assert.match(result.stderr, /differs from the reviewed wording-only change/);
    assert.equal(await f.remoteHead(), f.base);
    assert.notEqual(await f.git('rev-parse', 'HEAD'), f.base); // Kept, not reset away.
  });
  await check('remote advancement during validation prevents the final push', async f => {
    await f.edit(); const result = await f.publish();
    assert.notEqual(result.code, 0); assert.match(result.stderr, /origin\/cloud-legacy changed during validation/);
    const local = await f.git('rev-parse', 'HEAD'), remote = await f.remoteHead();
    assert.notEqual(remote, f.base); assert.notEqual(remote, local);
    assert.equal(await f.git('rev-parse', 'HEAD^'), f.base);
  }, '$fixtureBase = git rev-parse HEAD\n$fixtureRemote = git commit-tree "$fixtureBase`^{tree}" -p $fixtureBase -m "Concurrent remote change"\ngit push origin "${fixtureRemote}:refs/heads/cloud-legacy"\n');
  await check('a rejected push retains the local commit and refuses a blind re-versioning retry', async f => {
    await fs.writeFile(join(f.remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n');
    await f.edit(); const result = await f.publish();
    assert.notEqual(result.code, 0); assert.match(result.stderr, /Push failed or its result is uncertain/);
    assert.equal(await f.remoteHead(), f.base);
    const commit = await f.git('rev-parse', 'HEAD'), prepared = await fs.readFile(f.manifestFile, 'utf8');
    const retry = await f.publish();
    assert.notEqual(retry.code, 0); assert.match(retry.stderr, /cloud-legacy must exactly match/);
    assert.equal(await f.git('rev-parse', 'HEAD'), commit);
    assert.equal(await fs.readFile(f.manifestFile, 'utf8'), prepared);
  });
  process.stdout.write(`PASS ${checks} isolated Windows publisher checks.\n`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
