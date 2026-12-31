'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {updateStatus} = require('../access/update-status.cjs');

test('panel update metadata exposes only a newer validated release and no download or account data', () => {
  for (const platform of ['windows', 'macos']) {
    const release = {version:'2.7.9', file:'EditorLM-Setup-2.7.9' + (platform === 'windows' ? '.exe' : '.pkg'),
      path:'/download?platform=' + platform, bytes:1234, sha256:'a'.repeat(64), accessToken:'private', url:'https://private.invalid'};
    const input = {base:'2.7.8', platform, release};
    assert.deepEqual(updateStatus(input), {currentVersion:'2.7.8', busy:false, availableVersion:'2.7.9'});
    assert.deepEqual(updateStatus({...input, busy:true}), {currentVersion:'2.7.8', busy:true, availableVersion:'2.7.9'});
    assert.deepEqual(updateStatus({...input, installerReady:true}), {currentVersion:'2.7.8', busy:false,
      availableVersion:'2.7.9', installerReady:true});
    for (const patch of [{version:'invalid'}, {version:'2.7.8'}, {version:'2.7.7'}, {file:'other.exe'},
      {path:'https://other.invalid'}, {sha256:'bad'}, {bytes:-1}, {bytes:2 ** 33}]) {
      assert.deepEqual(updateStatus({...input, release:{...release, ...patch}}), {currentVersion:'2.7.8', busy:false});
      assert.deepEqual(updateStatus({...input, release:{...release, ...patch}, installerReady:true}),
        {currentVersion:'2.7.8', busy:false});
    }
  }
});

test('the local metadata/download routes retain the broker origin and bearer protections', () => {
  const {mkdtempSync, rmSync} = require('node:fs');
  const {tmpdir} = require('node:os');
  const path = require('node:path'), {spawnSync} = require('node:child_process');
  const directory = mkdtempSync(path.join(tmpdir(), 'editorlm-update-broker-'));
  try {
    const script = `const assert=require('node:assert/strict'),fs=require('node:fs');
      const {startBroker}=require(${JSON.stringify(require.resolve('../access/session-broker.cjs'))});
      (async()=>{await startBroker(process.argv[1],async route=>({route}));
        const {port,secret}=JSON.parse(fs.readFileSync(process.env.EDITORLM_DESKTOP_SESSION_FILE));
        for(const route of ['update-status','download-update','workspace-agent-recovery','agent-startup',
          'agent-startup/legacy/openai.chatgpt', 'agent-startup/openai.chatgpt,anthropic.claude-code/openai.chatgpt']) {
          const url='http://127.0.0.1:'+port+'/'+route;
          const headers={Authorization:'Bearer '+secret};
          assert.equal((await fetch(url,{method:'POST'})).status,403);
          assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'http://hostile.invalid'}})).status,403);
          assert.equal((await fetch(url,{method:'GET',headers})).status,403);
          const response=await fetch(url,{method:'POST',headers});assert.equal(response.status,200);
          assert.equal(response.headers.get('cache-control'),'no-store');
          assert.equal((await response.json()).route,'/'+route);
        }
      })().then(()=>{process.exitCode=0},error=>{console.error(error);process.exitCode=1});`;
    const result = spawnSync(process.execPath, ['-e', script, directory], {timeout:10000, encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
  } finally { rmSync(directory, {recursive:true, force:true}); }
});
