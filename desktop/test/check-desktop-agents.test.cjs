'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {check} = require('../../scripts/check-desktop-agents.cjs');

const agents = ['openai.chatgpt', 'anthropic.claude-code'].map(id => ({
  name:id, id, version:'1.9.0', windows:'a'.repeat(64), macos:'b'.repeat(64)
}));
function store(mutate, changePage) {
  return async url => {
    const {origin, pathname, searchParams} = new URL(url);
    assert.equal(origin, 'https://open-vsx.org');
    const query = pathname === '/api/v2/-/query';
    const [, api, publisher, name, target, tag, op, filename] = pathname.split('/');
    assert.equal(api, 'api');
    const id = query ? searchParams.get('extensionId') : publisher + '.' + name;
    const targetPlatform = query ? searchParams.get('targetPlatform') : target;
    const platform = targetPlatform === 'darwin-arm64' ? 'macos' : 'windows';
    const agent = agents.find(row => row.id === id);
    if (op) {
      assert.equal(op, 'file');
      assert.equal(filename, id + '-' + agent.version + '@' + targetPlatform + '.sha256');
      return new Response(agent[platform].toUpperCase() + '  download.vsix\n');
    }
    function build(ref) {
      const data = {namespace:id.split('.')[0].toUpperCase(), name:id.split('.')[1], targetPlatform,
        version:ref === 'latest' ? agent.version : ref, preRelease:false,
        allVersions:{latest:'', '1.9.0':'', '1.8.1':''}};
      const response = mutate?.(data, id, platform, ref);
      data.timestamp ??= data.version === '1.9.0' ? '2026-01-02T10:00:00Z' :
        data.version === '1.8.1' ? '2026-01-01T10:00:00Z' : '2026-01-03T10:00:00Z';
      return response ?? data;
    }
    const latest = build('latest');
    if (latest instanceof Response) return latest;
    if (!query) return Response.json(tag === 'latest' ? latest : build(tag));
    assert.equal(searchParams.get('includeAllVersions'), 'true');
    const extensions = Object.keys(latest.allVersions ?? {}).filter(v => v !== 'latest')
      .map(v => v === latest.version ? latest : build(v));
    const page = {offset:Number(searchParams.get('offset')), totalSize:extensions.length, extensions};
    changePage?.(page, id, platform);
    return Response.json(page);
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
  assert.equal(rows[0].commonVersion, null);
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

test('publication dates can put a lower numbered stable release after a preview, even on a later page', async () => {
  const rows = await check(agents, store((data, id) => {
    if (id !== 'openai.chatgpt') return;
    // The alias still points at the older preview.
    data.preRelease = data.version === '1.9.0';
    if (data.version === '1.8.1') data.timestamp = '2026-02-03T12:00:00Z';
    data.allVersions['2.0.0'] = 'https://ignored.invalid/';
    if (data.version === '2.0.0') data.timestamp = '2026-01-01T00:00:00Z';
  }, page => { page.extensions = page.extensions.slice(page.offset, page.offset + 1); }));
  for (const row of rows.slice(0,2)) {
    assert.equal(row.status,'review');
    assert.equal(row.highest,'1.8.1');
    assert.equal(row.highestPreRelease,false);
    assert.equal(row.commonVersion,'1.8.1');
    assert.deepEqual(row.newer.map(b => b.version),['1.8.1']);
  }
});

test('the same build must be published on both targets in the same channel', async () => {
  const rows = await check(agents, store((data, id, platform) => {
    if (id !== 'openai.chatgpt') return;
    data.allVersions['2.1.0'] = '';
    if (data.version === '2.1.0') data.preRelease = platform === 'windows';
  }));
  for (const row of rows.slice(0,2)) {
    assert.equal(row.status,'review');
    assert.equal(row.commonVersion,null);
  }
});

test('a partial rollout keeps the newest matching cross-platform release', async () => {
  const rows = await check(agents, store((data, id, platform) => {
    data.allVersions['2.0.0'] = '';
    if (platform === 'windows') data.allVersions['2.1.0'] = '';
    if (data.version === '2.1.0') data.timestamp = '2026-01-04T10:00:00Z';
  }));
  assert.equal(rows[0].highest,'2.1.0');
  assert.equal(rows[1].highest,'2.0.0');
  assert.ok(rows.every(row => row.commonVersion === '2.0.0'));
});

test('missing, duplicated or contradictory store data cannot be reported as current', async () => {
  for (const corrupt of [
    p => {p.extensions[0].timestamp = 'unknown';},
    p => {p.extensions[0].targetPlatform = 'linux-x64';},
    p => {p.extensions[0].preRelease = true;},
    p => {p.extensions[0].timestamp = '2026-12-01T10:00:00Z';},
    p => {p.extensions[1] = p.extensions[0];},
    p => {p.extensions.length = 0;},
    p => {p.offset = 123;},
    p => {p.totalSize = 1;}
  ]) {
    const rows = await check(agents,store(undefined,corrupt));
    assert.ok(rows.every(row => row.status === 'unknown' && !row.commonVersion));
  }
});

test('an older high-numbered preview alias does not prompt a stable install to go back', async () => {
  const rows = await check(agents,store((data,id,platform,tag) => {
    data.allVersions['1.90.0'] = '';
    if (tag === 'latest' || tag === '1.90.0') {
      data.version = '1.90.0';
      data.timestamp = '2026-01-02T09:59:59Z';
      data.preRelease = true;
    }
  }));
  assert.ok(rows.every(row => row.latest === '1.90.0' && row.highest === '1.9.0' &&
    row.status === 'current' && row.newer.length === 0 && !row.commonVersion));
});

test('an unavailable release cannot become the common target during a staggered rollout', async () => {
  for (const flags of [{downloadable:false}, {deprecated:true}, {verified:false}]) {
    const rows = await check(agents,store((data,id,platform) => {
      data.allVersions['1.10.0'] = '';
      if (data.version === '1.10.0' && platform === 'macos') Object.assign(data,flags);
    }));
    assert.equal(rows[0].status,'review');
    assert.equal(rows[1].status,'current');
    assert.ok(rows.every(row => !row.commonVersion));
  }
});

test('a newer preview never hides a shared stable candidate or becomes the stable recommendation',async()=>{
  for(const stable of [true,false]){
    const rows=await check(agents,store((data,id,platform)=>{
      data.allVersions['2.2.0']='';
      if(stable || platform==='windows') data.allVersions['2.1.0']='';
      if(data.version==='2.2.0'){
        data.preRelease=true;
        data.timestamp='2026-02-01T00:00:00Z';
      }
      if(data.version==='2.1.0')data.timestamp='2026-01-30T00:00:00Z';
    }));
    for(const row of rows){
      assert.equal(row.commonVersion,'2.2.0');
      assert.equal(row.commonStableVersion,stable?'2.1.0':null);
    }
  }
});
