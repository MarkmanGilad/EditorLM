'use strict';

// Some Windows launchers omit empty environment values when starting EditorLM.
// If they omit one member of Git's command-line config sequence, every Git
// command in the editor's descendants fails. Keep complete sequences intact.
function clearIncompleteGitConfig(env = process.env) {
  const raw = env.GIT_CONFIG_COUNT;
  if (raw === undefined) return false;
  const count = /^(0|[1-9]\d*)$/.test(raw) ? Number(raw) : NaN;
  const sequenceKeys = Object.keys(env).filter(key => /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key));
  // The key count bounds the loop even if an inherited count is enormous.
  let complete = Number.isSafeInteger(count) && count <= sequenceKeys.length / 2;
  if (complete) {
    for (let index = 0; index < count; index++) {
      const key = `GIT_CONFIG_KEY_${index}`;
      const value = `GIT_CONFIG_VALUE_${index}`;
      if (!env[key] || !Object.hasOwn(env, value)) { complete = false; break; }
    }
  }
  if (complete) return false;
  delete env.GIT_CONFIG_COUNT;
  for (const key of sequenceKeys) delete env[key];
  return true;
}

module.exports = { clearIncompleteGitConfig };
