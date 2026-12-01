'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {clearIncompleteGitConfig} = require('../access/inherited-git-config.cjs');

test('complete inherited Git config, including an empty value, is preserved', () => {
  const env = {GIT_CONFIG_COUNT:'2', GIT_CONFIG_KEY_0:'test.one', GIT_CONFIG_VALUE_0:'',
    GIT_CONFIG_KEY_1:'test.two', GIT_CONFIG_VALUE_1:'two'};
  assert.equal(clearIncompleteGitConfig(env), false);
  assert.deepEqual(env, {GIT_CONFIG_COUNT:'2', GIT_CONFIG_KEY_0:'test.one', GIT_CONFIG_VALUE_0:'',
    GIT_CONFIG_KEY_1:'test.two', GIT_CONFIG_VALUE_1:'two'});
});

test('an omitted Git config value clears only the broken command-line sequence', () => {
  const env = {GIT_CONFIG_COUNT:'2', GIT_CONFIG_KEY_0:'test.one',
    GIT_CONFIG_KEY_1:'test.two', GIT_CONFIG_VALUE_1:'two',
    GIT_CONFIG_GLOBAL:'custom', OTHER:'preserved'};
  assert.equal(clearIncompleteGitConfig(env), true);
  assert.deepEqual(env, {GIT_CONFIG_GLOBAL:'custom', OTHER:'preserved'});
});

test('invalid counts are cleared without reading arbitrary indexes', () => {
  const env = {GIT_CONFIG_COUNT:'invalid', GIT_CONFIG_KEY_0:'test.one', GIT_CONFIG_VALUE_0:'one'};
  assert.equal(clearIncompleteGitConfig(env), true);
  assert.deepEqual(env, {});
  assert.equal(clearIncompleteGitConfig(env), false);
});

test('clearing an omitted value restores Git commands', () => {
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete env[key];
  }
  env.GIT_CONFIG_COUNT = '1';
  env.GIT_CONFIG_KEY_0 = 'test.one';
  const runGit = () => spawnSync('git', ['config', '--list'], {env, encoding:'utf8'});
  assert.notEqual(runGit().status, 0);
  assert.equal(clearIncompleteGitConfig(env), true);
  assert.equal(runGit().status, 0);
});
