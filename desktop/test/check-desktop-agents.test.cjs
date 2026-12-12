'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {check} = require('../../scripts/check-desktop-agents.cjs');

const agents = ['openai.chatgpt', 'anthropic.claude-code'].map(id => ({
  name:id, id, version:'1.9.0', windows:'a'.repeat(64), macos:'b'.repeat(64)
}));
function store(mutate) {
  return async url => {
    const {origin, pathname} = new URL(url);
    assert.equal(origin, 'https://open-vsx.org');
    const [, api, publisher, name, targetPlatform, tag, op, filename] = pathname.split('/');
    assert.equal(api, 'api');
    const id = publisher + '.' + name;
    const platform = targetPlatform === 'darwin-arm64' ? 'macos' : 'windows';
    const agent = agents.find(row => row.id === id);
    if (op) {
      assert.equal(op, 'file');
      assert.equal(filename, id + '-' + agent.version + '@' + targetPlatform + '.sha256');
      return new Response(agent[platform].toUpperCase() + '  download.vsix\n');
    }
    const data = {namespace:publisher.toUpperCase(), name, targetPlatform,
      version:tag === 'latest' ? agent.version : tag, preRelease:false,
      allVersions:{latest:'', '1.9.0':'', '1.8.1':''}};
    return mutate?.(data, id, platform, tag) ?? Response.json(data);
  };
}

test('reports both targets, distinguishes a newer preview and leaves approved pins unchanged', async () => {
  const pins = structuredClone(agents);
  const rows = await check(pins, store((data, id) => {
    if (id === 'openai.chatgpt') {
      data.allVersions['1.10.0'] = 'https://ignored.invalid/';
      data.preRelease = data.version === '1.10.0';
    }
  }));
  assert.deepEqual(rows.map(row => row.status), ['review','review','current','current']);
  assert.equal(rows[1].highest, '1.10.0');
  assert.equal(rows[1].highestPreRelease, true);
  assert.deepEqual(pins, agents);
});

test('a newer stable release on one target leaves the other at the approved preview', async () => {
  const rows = await check(agents, store((data, id, platform, tag) => {
    if (id !== 'openai.chatgpt') return;
    if (platform === 'windows' && tag === 'latest') {
      data.version = '2.0.0';
      data.allVersions[data.version] = '';
    } else data.preRelease = true;
  }));
  assert.deepEqual(rows.map(row => row.status), ['review','current','current','current']);
  assert.equal(rows[0].preRelease, true);
  assert.equal(rows[0].highestPreRelease, false);
});

test('store failures, inconsistent metadata and checksum mismatches never appear current', async () => {
  for (const mutate of [
    data => {data.namespace = 'unrelated';}, data => {data.targetPlatform = 'linux-arm64';},
    data => {delete data.allVersions;}, () => new Response('',{status:503})
  ]) {
    const rows = await check(agents, store(mutate));
    assert(rows.every(row => row.status === 'unknown'));
  }
  const pins = structuredClone(agents);
  pins[0].windows = 'd'.repeat(64);
  const rows = await check(pins, store());
  assert.match(rows[0].error, /checksum/);
  assert.deepEqual(rows.map(row => row.status), ['unknown','current','current','current']);
  pins[0].id = 'unapproved.host';
  await assert.rejects(check(pins, store()), /Invalid approved agent versions/);
});
