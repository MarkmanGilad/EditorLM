// Build candidates locally; expose installers only after an authenticated live check.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { installerNames, uploadInstallers } = require('./upload-installers.cjs');

async function verifyLiveRelease({ expected, catalogRevision, datasetVersion, readHealth, readCatalog }) {
  const health = await readHealth();
  assert.equal(health.status, 'ok', 'Release blocked: service is unavailable.');
  assert.equal(health.skillCatalogRevision, catalogRevision, 'Release blocked: service catalog is not deployed.');
  assert.equal(health.datasetVersion, datasetVersion, 'Release blocked: service dataset is not deployed.');
  const catalog = await readCatalog();
  assert.ok(Array.isArray(catalog), 'Release blocked: authenticated catalog unavailable.');
  for (const release of expected) {
    const published = catalog.find(item => item.id === release.id && item.version === release.version);
    assert.deepEqual(published, release, `Release blocked: ${release.id}@${release.version} is not published with the verified bytes.`);
  }
  return { catalogRevision, datasetVersion, releases: expected.map(({ id, version }) => ({ id, version })) };
}

async function promote({ root, version, verify, validateArtifacts }) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const names = installerNames(version);
  const candidate = path.join(root, 'release', 'candidates');
  const buffers = await Promise.all(names.map(name => fs.readFile(path.join(candidate, name))));
  await validateArtifacts(candidate, names);
  const proof = await verify(); // Fresh check on every promotion; a stale receipt cannot authorize it.
  for (let i = 0; i < names.length; i++) {
    assert.deepEqual(await fs.readFile(path.join(candidate, names[i])), buffers[i], 'Candidate changed during verification.');
    const existing = await fs.readFile(path.join(root, 'release', names[i])).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (existing) assert.deepEqual(existing, buffers[i], 'Refusing to replace an existing version with different bytes.');
  }
  for (let i = 0; i < names.length; i++) await fs.writeFile(path.join(root, 'release', names[i]), buffers[i], { flag: 'wx' }).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    assert.deepEqual(await fs.readFile(path.join(root, 'release', names[i])), buffers[i], 'Published artifact changed concurrently.');
  });
  const receipt = { verifiedAt: new Date().toISOString(), clientVersion: version, ...proof,
    artifacts: names.map((name, i) => ({ name, bytes: buffers[i].length, sha256: createHash('sha256').update(buffers[i]).digest('hex') })) };
  await fs.writeFile(path.join(root, 'release', `verified-${version}.json`), JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

async function main() {
  require('./desktop-release-retired.cjs').rejectDesktopRelease();
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--project') throw Error('Usage: node scripts/promote-installers.cjs --project OPEN_EDITORLM_PROJECT');
  const root = path.resolve(__dirname, '..');
  const readJson = async name => JSON.parse(await fs.readFile(path.join(root, name), 'utf8'));
  const manifest = await readJson('gateway/skill-service/manifest.json');
  const dataset = await readJson('gateway/skill-service/law/editorlm_manifest.json');
  const { version } = await readJson('package.json');
  const trust = await readJson('resources/capability-trust.json');
  const { verifyCapabilityRelease } = require('../out/src/capabilities/signatures.js');
  const { compareVersions } = require('../out/src/capabilities/contracts.js');
  const { resolveCapabilityReleases } = require('../out/src/capabilities/resolver.js');
  const { validateCoreSkillDeclaration } = require('../out/src/project/coreSkillDeclaration.js');
  const keys = new Map(trust.keys.map(key => [key.id, key.publicKey]));
  const directory = path.join(root, 'gateway/skill-service/capability-releases');
  const expected = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const versions = (await fs.readdir(path.join(directory, entry.name))).filter(value => /^\d+\.\d+\.\d+$/.test(value)).sort(compareVersions);
    const latest = versions.at(-1);
    assert.ok(latest, 'Missing signed release.');
    expected.push(verifyCapabilityRelease(await readJson(`gateway/skill-service/capability-releases/${entry.name}/${latest}/envelope.json`), keys));
  }
  resolveCapabilityReleases(expected.map(({ id, version }) => ({ id, version })), expected, { clientVersion: version, os: 'win32', arch: 'x64' });
  const copilot = expected.find(release => release.id === 'provider.github-copilot');
  assert.ok(copilot, 'Copilot requires a signed package.');
  for (const arch of ['arm64', 'x64']) {
    resolveCapabilityReleases(['editorlm.core', 'provider.codex', 'provider.claude-code', 'provider.github-copilot'].map(id => {
      const release = expected.find(item => item.id === id);
      assert.ok(release, `Missing Mac setup package: ${id}`);
      return { id, version: release.version };
    }), expected, { clientVersion: version, os: 'darwin', arch });
  }
  const core = expected.find(release => release.id === 'editorlm.core');
  assert.ok(core, 'Missing core release.');
  await validateCoreSkillDeclaration(core.components.filter(item => item.type === 'managed-skills').flatMap(item => item.config.skills.map(skill => skill.name)));
  const { LocalExtensionBridgeClient } = require('../out/src/mcp/bridgeClient.js');
  assert.ok(process.env.LOCALAPPDATA, 'Run from the Windows release workstation.');
  const bridge = new LocalExtensionBridgeClient(path.join(process.env.LOCALAPPDATA, 'EditorLM', 'mcp-bridges'));
  await promote({ root, version, verify: () => verifyLiveRelease({ expected, catalogRevision: manifest.skillCatalogRevision,
    datasetVersion: dataset.datasetVersion,
    readHealth: async () => {
      const response = await fetch('https://skills.editorlm.com/healthz', { redirect: 'error', signal: AbortSignal.timeout(30000), cache: 'no-store' });
      assert.equal(response.status, 200, 'Service health failed.');
      return response.json();
    },
    // The installed app authenticates and verifies signatures; no token export or project writes.
    readCatalog: () => bridge.capabilities(path.resolve(args[1]), { action: 'catalog' }),
  }), validateArtifacts: async (candidate, names) => {
    const checked = spawnSync('python', [path.join(root, 'scripts/verify-vsix.py'), path.join(candidate, names[0])], { stdio: 'inherit' });
    assert.equal(checked.status, 0, 'Candidate VSIX verification failed.');
    const checkedExe = spawnSync('powershell.exe', ['-NoProfile', '-Command',
      '$item = Get-Item -LiteralPath $env:EDITORLM_CANDIDATE_EXE; if ($item.VersionInfo.ProductVersion.Trim() -ne $env:EDITORLM_CANDIDATE_VERSION) { exit 1 }'],
      { env: { ...process.env, EDITORLM_CANDIDATE_EXE: path.join(candidate, names[1]), EDITORLM_CANDIDATE_VERSION: version } });
    assert.equal(checkedExe.status, 0, 'Candidate EXE version verification failed.');
    const checkedMac = spawnSync('python', [path.join(root, 'scripts/verify-macos-installer.py'),
      path.join(candidate, names[0]), path.join(candidate, names[2])], { stdio: 'inherit' });
    assert.equal(checkedMac.status, 0, 'Candidate macOS archive verification failed.');
  } });
  const published = await uploadInstallers({ root, version });
  console.log(`Published verified Windows/macOS installer set ${version}: ${published.url}`);
}

module.exports = { verifyLiveRelease, promote };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
