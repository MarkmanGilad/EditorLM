'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// In-place upgrades can preserve both the extensions directory timestamp
// and the upstream editor build. VSCodium otherwise returns old manifests
// to the first extension host and only invalidates them after activation.
async function refreshBuiltinCache(userData, extensionPath) {
  const parent = path.join(userData, 'CachedProfilesData');
  const folder = path.join(parent, '__default__profile__');
  try {
    // System extensions use the default profile even for a named profile.
    if (!(await fs.lstat(parent)).isDirectory() || !(await fs.lstat(folder)).isDirectory()) return;
    const version = JSON.parse(await fs.readFile(path.join(extensionPath, 'package.json'), 'utf8')).version;
    if (typeof version !== 'string' || !version) return;
    for (const entry of await fs.readdir(folder, {withFileTypes:true})) {
      if (!entry.isFile() || !/^extensions\.builtin(?:\.[a-z0-9][a-z0-9-]{0,31})?\.cache$/.test(entry.name)) continue;
      const file = path.join(folder, entry.name);
      try {
        const cache = JSON.parse(await fs.readFile(file, 'utf8'));
        if (cache.input?.type !== 0 || !Array.isArray(cache.result)) continue;
        const editor = cache.result.find(item => item?.identifier?.id === 'editorlm.editorlm');
        if (editor?.manifest?.version !== version) await fs.unlink(file);
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('EditorLM could not refresh the built-in extension cache', error.code || error.name);
      }
    }
  } catch (error) {
    // A new profile has no cache. Cache maintenance must never block sign-in.
    if (error.code !== 'ENOENT') console.warn('EditorLM could not check the built-in extension cache', error.code || error.name);
  }
}

module.exports = {refreshBuiltinCache};
