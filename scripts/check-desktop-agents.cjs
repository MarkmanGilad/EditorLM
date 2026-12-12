'use strict';
// Operator check only. Never download a VSIX, change the approved pins or sign a release.
const { compare, validateAgents } = require('../desktop/access/updates.cjs');
const targets = { windows: 'win32-x64', macos: 'darwin-arm64' };

async function inspect(agent, platform, request) {
  const target = targets[platform];
  const base = 'https://open-vsx.org/api/' + agent.id.replace('.', '/') + '/' + target + '/';
  async function get(suffix) {
    const response = await request(base + suffix, {signal: AbortSignal.timeout(30_000)});
    if (!response.ok) throw Error('Open VSX returned HTTP ' + response.status);
    return response;
  }
  async function metadata(version) {
    const data = await (await get(version)).json();
    if ((data.namespace + '.' + data.name).toLowerCase() !== agent.id ||
        data.targetPlatform !== target || typeof data.preRelease !== 'boolean' ||
        (version !== 'latest' && version !== data.version)) throw Error('Unexpected Open VSX metadata');
    compare(data.version, agent.version); // Same version constraints as the installer.
    return data;
  }
  const latest = await metadata('latest');
  // The stable alias can point behind an available pre-release. Check the target
  // manifest again before reporting a different build, never trust a listed URL.
  if (!Object.hasOwn(latest.allVersions ?? {}, latest.version)) throw Error('Incomplete Open VSX version list');
  const highest = Object.keys(latest.allVersions)
    .filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .reduce((max, v) => compare(v, max) > 0 ? v : max, latest.version);
  const fixed = agent.version === latest.version ? latest : await metadata(agent.version);
  if (compare(highest, fixed.version) < 0) throw Error('Approved version absent from the current list');
  const available = highest === fixed.version ? fixed : highest === latest.version ? latest : await metadata(highest);
  const sha = await get(fixed.version + '/file/' + agent.id + '-' + fixed.version + '@' + target + '.sha256');
  if ((await sha.text()).trim().split(/\s+/)[0].toLowerCase() !== agent[platform]) {
    throw Error('Approved checksum differs from the store');
  }
  return {agent: agent.name, platform, approved: fixed.version, preRelease: fixed.preRelease,
    latest: latest.version, highest: available.version, highestPreRelease: available.preRelease,
    status: compare(available.version, fixed.version) > 0 ? 'review' : 'current'};
}

async function check(agents, request = fetch) {
  validateAgents(agents);
  return Promise.all(agents.flatMap(agent => Object.keys(targets).map(platform =>
    inspect(agent, platform, request).catch(error => ({agent:agent.name, platform, approved:agent.version,
      status:'unknown', error: error.message})))));
}

module.exports = { check };
if (require.main === module) {
  require('./test-report.cjs').superviseEntry('desktop-agent-versions');
  check(require('../desktop/access/agents.json')).then(rows => {
    const file = require('node:path').join(process.env.EDITORLM_TEST_REPORT, 'agents.json');
    require('node:fs').writeFileSync(file, JSON.stringify(rows, null, 2) + '\n');
    for (const row of rows) {
      const version = row.error || (row.highest + (row.highestPreRelease ? ' (pre-release)' : ''));
      console.log(row.agent, row.platform, 'approved', row.approved, '|', row.status, '|', version);
    }
    if (rows.some(r => r.status === 'unknown')) process.exitCode = 1;
    else if (rows.some(r => r.status === 'review')) console.log('Review newer builds on both platforms before approving an update.');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
