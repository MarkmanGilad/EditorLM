'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// In-place upgrades can preserve both the extensions directory timestamp
// and the upstream editor build. VSCodium otherwise returns old manifests
// to the first extension host and only invalidates them after activation.
async function inspectBuiltinCache(userData, extensionPath, refresh) {
  let incomplete = false, healthy = false;
  const parent = path.join(userData, 'CachedProfilesData');
  const folder = path.join(parent, '__default__profile__');
  try {
    // System extensions use the default profile even for a named profile.
    if (!(await fs.lstat(parent)).isDirectory() || !(await fs.lstat(folder)).isDirectory()) return;
    const manifest = JSON.parse(await fs.readFile(path.join(extensionPath, 'package.json'), 'utf8'));
    const version = manifest.version;
    const required = Array.isArray(manifest.extensionDependencies) ? manifest.extensionDependencies : [];
    if (typeof version !== 'string' || !version) return;
    for (const entry of await fs.readdir(folder, {withFileTypes:true})) {
      if (!entry.isFile() || !/^extensions\.builtin(?:\.[a-z0-9][a-z0-9-]{0,31})?\.cache$/.test(entry.name)) continue;
      const file = path.join(folder, entry.name);
      try {
        const cache = JSON.parse(await fs.readFile(file, 'utf8'));
        if (cache.input?.type !== 0 || !Array.isArray(cache.result)) continue;
        const editor = cache.result.find(item => item?.identifier?.id === 'editorlm.editorlm');
        // A matching core alone is not sufficient. Without its required viewer
        // the extension host never activates EditorLM and cannot signal ready.
        // A viewer can ship alongside the core. Even when both are present,
        // a component-only scan is still missing every packaged host extension.
        const overlay = /\/desktop-components\/\d+\.\d+\.\d+\/[a-f0-9]{64}$/i.test(cache.input.location?.path);
        const stock = !overlay || cache.result.some(item =>
          typeof item?.identifier?.id === 'string' && !item.identifier.id.startsWith('editorlm.'));
        const complete = stock && required.every(id => cache.result.some(item =>
          item?.identifier?.id === id && item.isValid !== false));
        if (editor?.manifest?.version === version && editor?.isValid !== false && complete) healthy = true;
        else {
          if (editor?.manifest?.version === version) incomplete = true;
          if (refresh) await fs.unlink(file);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') console.warn('EditorLM could not refresh the built-in extension cache', error.code || error.name);
      }
    }
  } catch (error) {
    // A new profile has no cache. Cache maintenance must never block sign-in.
    if (error.code !== 'ENOENT') console.warn('EditorLM could not check the built-in extension cache', error.code || error.name);
  }
  return incomplete && !healthy;
}

async function refreshBuiltinCache(userData, extensionPath) {
  await inspectBuiltinCache(userData, extensionPath, true);
}

// Never delete caches from a running workbench. A missing file, ambiguous
// locale, or older version does not prove that the current scan failed.
async function incompleteBuiltinCache(userData, extensionPath) {
  return await inspectBuiltinCache(userData, extensionPath, false) === true;
}

module.exports = {refreshBuiltinCache, incompleteBuiltinCache};
