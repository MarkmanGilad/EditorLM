'use strict';
// Operator check only. Never download a VSIX, change the approved pins or sign a release.
const { compare, validateAgents } = require('../desktop/access/updates.cjs');
const targets = { windows: 'win32-x64', macos: 'darwin-arm64' };

// Codex can publish a stable build (26.12xx) after its higher-numbered
// preview (26.51xxx). The "latest" alias and the first 100 links can miss it.
function validateBuild(data, id, target) {
  if ((data.namespace + '.' + data.name).toLowerCase() !== id || data.targetPlatform !== target ||
      typeof data.preRelease !== 'boolean' || typeof data.timestamp !== 'string' ||
      !Number.isFinite(Date.parse(data.timestamp))) throw Error('Unexpected Open VSX metadata');
  compare(data.version, data.version); // Apply the same version syntax as the installer.
  return {version:data.version, preRelease:data.preRelease, publishedAt:data.timestamp,
    available:data.downloadable !== false && !data.deprecated && data.verified !== false};
}

async function published(request, id, target) {
  const builds = new Map();
  let total;
  do {
    const query = new URLSearchParams({extensionId:id, targetPlatform:target,
      includeAllVersions:'true', size:'100', offset:String(builds.size)});
    const page = await (await request('https://open-vsx.org/api/v2/-/query?' + query)).json();
    total ??= page.totalSize;
    if (!Number.isSafeInteger(total) || total <= 0 || total !== page.totalSize || page.offset !== builds.size ||
        !Array.isArray(page.extensions) || !page.extensions.length || builds.size + page.extensions.length > total)
      throw Error('Incomplete Open VSX release history');
    for (const entry of page.extensions) {
      const build = validateBuild(entry, id, target);
      if (builds.has(build.version)) throw Error('Inconsistent Open VSX release history');
      builds.set(build.version, build);
    }
  } while (builds.size < total);
  return builds;
}

async function inspect(agent, platform, request) {
  const target = targets[platform];
  const base = 'https://open-vsx.org/api/' + agent.id.replace('.', '/') + '/' + target + '/';
  async function get(url) {
    const response = await request(url, {signal: AbortSignal.timeout(30_000)});
    if (!response.ok) throw Error('Open VSX returned HTTP ' + response.status);
    return response;
  }
  const history = await published(get, agent.id, target);
  async function metadata(version) {
    // Construct every URL from the approved ID, target and validated version.
    const data = await (await get(base + version)).json();
    const build = validateBuild(data, agent.id, target);
    const item = history.get(build.version);
    if (!item || (version !== 'latest' && version !== build.version) ||
        item.preRelease !== build.preRelease || Date.parse(item.publishedAt) !== Date.parse(build.publishedAt) ||
        !item.available || !build.available)
      throw Error('Inconsistent Open VSX metadata');
    if (version === 'latest' && !Object.hasOwn(data.allVersions ?? {}, data.version))
      throw Error('Incomplete Open VSX version list');
    return build;
  }
  const latest = await metadata('latest');
  const fixed = agent.version === latest.version ? latest : await metadata(agent.version);
  const newer = [...history.values()].filter(row => row.available && Date.parse(row.publishedAt) > Date.parse(fixed.publishedAt))
    .sort((a,b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || Number(a.preRelease) - Number(b.preRelease));
  const newest = newer[0] ?? fixed;
  if (newest !== fixed && newest.version !== latest.version) await metadata(newest.version);
  const sha = await get(base + fixed.version + '/file/' + agent.id + '-' + fixed.version + '@' + target + '.sha256');
  if ((await sha.text()).trim().split(/\s+/)[0].toLowerCase() !== agent[platform]) {
    throw Error('Approved checksum differs from the store');
  }
  return {agent:agent.name, platform, approved:fixed.version, preRelease:fixed.preRelease,
    latest:latest.version, highest:newest.version, highestPreRelease:newest.preRelease,
    approvedPublishedAt:fixed.publishedAt, publishedAt:newest.publishedAt, newer,
    status:newer.length ? 'review' : 'current'};
}

async function check(agents, request = fetch) {
  validateAgents(agents);
  const results = await Promise.all(agents.map(async agent => {
    const rows = await Promise.all(Object.keys(targets).map(platform => inspect(agent, platform, request)
      .catch(error => ({agent:agent.name, platform, approved:agent.version, status:'unknown', error:error.message}))));
    // A one-platform rollout is useful information, but not a shared candidate.
    const [windows, macos] = rows;
    const mac = new Map(macos.newer?.map(build => [build.version, build]));
    const common = (windows.newer ?? []).filter(build => mac.get(build.version)?.preRelease === build.preRelease);
    // Review the newest build by the time it became available on both targets.
    const readyAt = build => Math.max(Date.parse(build.publishedAt), Date.parse(mac.get(build.version).publishedAt));
    common.sort((a,b) => readyAt(b) - readyAt(a) || Number(a.preRelease) - Number(b.preRelease));
    // Keep preview visibility for operators. Only show a stable candidate
    // when the same non-preview build is available on both targets.
    const stable = common.find(build => !build.preRelease);
    for (const row of rows) {
      row.commonVersion = common[0]?.version ?? null;
      row.commonStableVersion = stable?.version ?? null;
    }
    return rows;
  }));
  return results.flat();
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
    for (const row of rows.filter(r => r.platform === 'windows' &&
      rows.some(peer => peer.agent === r.agent && peer.status === 'review'))) {
      console.log(row.agent, row.commonStableVersion ? 'Stable on both targets for review: ' + row.commonStableVersion : 'No matching stable update on both targets');
    }
    if (rows.some(r => r.status === 'unknown')) process.exitCode = 1;
    else if (rows.some(r => r.status === 'review')) console.log('Review newer builds on both platforms before approving an update.');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
