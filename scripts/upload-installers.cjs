// Installer assets only. Never push source, upload a directory, or change visibility.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const REPOSITORY = 'MarkmanGilad/EditorLM-Downloads';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function installerNames(version) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return [`editorlm-${version}.vsix`, `EditorLM-Setup-${version}.exe`, `EditorLM-Setup-${version}-macOS.zip`];
}
function githubClient(run = spawnSync) {
  function gh(args, allowMissing = false) {
    const result = run('gh', args, { encoding: 'utf8', windowsHide: true, timeout: 180000 });
    if (allowMissing && result.status !== 0 && /HTTP 404/.test(result.stderr ?? '')) return null;
    assert.equal(result.status, 0, `GitHub installer upload failed: ${result.error?.message ?? result.stderr}`);
    return result.stdout.trim() ? JSON.parse(result.stdout) : null;
  }
  return {
    // Draft tags do not exist yet: GitHub's tag endpoint returns 404 until publication.
    get: tag => gh(['api', `repos/${REPOSITORY}/releases/tags/${tag}`], true)
      ?? gh(['api', `repos/${REPOSITORY}/releases?per_page=100`, '--paginate', '--slurp']).flat().find(release => release.tag_name === tag)
      ?? null,
    create: (tag, notes) => gh(['api', `repos/${REPOSITORY}/releases`, '-f', `tag_name=${tag}`, '-f', `name=EditorLM ${tag} Beta`, '-f', `body=${notes}`, '-F', 'draft=true', '-F', 'prerelease=true']),
    upload: (tag, file) => gh(['release', 'upload', tag, file, '--repo', REPOSITORY]),
    publish: id => gh(['api', '--method', 'PATCH', `repos/${REPOSITORY}/releases/${id}`, '-F', 'draft=false', '-F', 'prerelease=true', '-f', 'make_latest=false']),
  };
}
async function uploadInstallers({ root, version, client = githubClient() }) {
  const names = installerNames(version);
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'release', `verified-${version}.json`), 'utf8'));
  assert.equal(receipt.clientVersion, version, 'Installer receipt version mismatch.');
  assert.ok(Number.isFinite(Date.parse(receipt.verifiedAt)), 'Missing installer verification time.');
  assert.deepEqual(receipt.artifacts.map(a => a.name).sort(), [...names].sort(), 'A verified Windows/macOS/VSIX set is required.');
  const artifacts = await Promise.all(names.map(async name => {
    const bytes = await fs.readFile(path.join(root, 'release', name));
    const recorded = receipt.artifacts.find(a => a.name === name);
    assert.equal(recorded.bytes, bytes.length, `Installer size changed: ${name}`);
    assert.equal(recorded.sha256, sha256(bytes), `Installer hash changed: ${name}`);
    return { name, bytes, digest: `sha256:${recorded.sha256}` };
  }));
  const tag = `v${version}`;
  const notes = `Windows and macOS installers use the same verified EditorLM ${version} VSIX.\n\nBeta test builds. Archive/build verification passed. Clean Windows first-run and native Mac installation acceptance remain separate checks; macOS Apple signing/notarization, OCR and native Word automation are not verified.\n\nSHA-256:\n${artifacts.map(a => `- ${a.name}: ${a.digest.slice(7)}`).join('\n')}\n`;
  function validate(release, complete = false) {
    assert.equal(release.tag_name, tag);
    assert.ok(Array.isArray(release.assets));
    assert.equal(new Set(release.assets.map(a => a.name)).size, release.assets.length, 'Duplicate release asset.');
    for (const asset of release.assets) {
      const expected = artifacts.find(a => a.name === asset.name);
      assert.ok(expected, 'Refusing a release containing unexpected assets.');
      assert.equal(asset.size, expected.bytes.length, 'Remote installer size differs.');
      assert.equal(asset.digest, expected.digest, 'Remote installer SHA-256 differs or is unavailable.');
      assert.equal(asset.state, 'uploaded', 'Remote installer upload is incomplete.');
    }
    if (complete) assert.equal(release.assets.length, names.length, 'Remote installer set is incomplete.');
  }
  let release = await client.get(tag);
  if (release) {
    validate(release, !release.draft);
    if (!release.draft) return { url: release.html_url, version, unchanged: true };
  } else release = await client.create(tag, notes);
  validate(release);
  const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-upload-'));
  try {
    for (const artifact of artifacts) {
      if (release.assets.some(a => a.name === artifact.name)) continue;
      const file = path.join(staging, artifact.name);
      await fs.writeFile(file, artifact.bytes, { flag: 'wx' });
      await client.upload(tag, file);
    }
    release = await client.get(tag);
    validate(release, true); // Do not expose a partial or corrupted upload.
    if (release.draft) await client.publish(release.id);
    release = await client.get(tag);
    validate(release, true);
    assert.equal(release.draft, false, 'Release is still a draft.');
    return { url: release.html_url, version, unchanged: false };
  } finally {
    // Only this freshly created staging directory is ever removed.
    assert.equal(path.dirname(path.resolve(staging)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(staging).startsWith('editorlm-upload-'));
    await fs.rm(staging, { recursive: true, force: true });
  }
}
module.exports = { installerNames, uploadInstallers, githubClient };
if (require.main === module) {
  require('./desktop-release-retired.cjs').rejectDesktopRelease();
  const root = path.resolve(__dirname, '..');
  fs.readFile(path.join(root, 'package.json'), 'utf8').then(JSON.parse)
    .then(({ version }) => uploadInstallers({ root, version })).then(result => console.log(JSON.stringify(result)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
