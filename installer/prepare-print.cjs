// Narrow startup correction for PDConSec Print 1.6.0, downloaded normally by VS Code.
// Its old settings copier mistakes the current alternateBrowser namespace for a
// setting and writes it to an unregistered key. Skip unregistered destinations.
// This does not redistribute Print, change user settings, or edit VS Code itself.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const originalHash = '8cb7a0569b839d9eeb43cb9c699a084800b8af3a3a869c0195127f4f3ecfef73';
const before = 'void 0===a?l.logger.debug(`Settings migration: ${s} was not set`)';
const after = 'void 0===a||void 0===e.inspect(r)?.defaultValue?l.logger.debug(`Settings migration: ${s} was not set`)';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// VS Code's --locate-extension scans the default profile even when --profile is
// supplied. Read the selected profile's registration instead; never guess the
// newest directory or silently use a copy registered only in another profile.
function locateProfilePrint(userRoot, profileName, extensionsRoot) {
  const readJson = file => {
    if (fs.lstatSync(file).isSymbolicLink()) throw Error('print_profile_unsafe_path');
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  };
  const registry = readJson(path.join(userRoot, 'globalStorage/storage.json'));
  const profiles = (registry.userDataProfiles || []).filter(profile => profile.name === profileName);
  if (profiles.length !== 1 || !/^[a-zA-Z0-9_-]+$/.test(profiles[0].location)) throw Error('print_profile_identity_ambiguous');
  const profile = profiles[0];
  const inventory = profile.useDefaultFlags?.extensions
    ? path.join(extensionsRoot, 'extensions.json')
    : path.join(userRoot, 'profiles', profile.location, 'extensions.json');
  const entries = readJson(inventory);
  if (!Array.isArray(entries)) throw Error('print_profile_inventory_invalid');
  const matches = entries.filter(entry => entry.identifier?.id?.toLowerCase() === 'pdconsec.vscode-print');
  if (matches.length !== 1) throw Error('print_profile_extension_missing_or_ambiguous');
  const entry = matches[0];
  // VS Code resolves relativeLocation against its current extensions root.
  // It remains authoritative when a portable installation has been moved.
  let directory;
  if (typeof entry.relativeLocation === 'string') {
    if (!/^[a-zA-Z0-9_.-]+$/.test(entry.relativeLocation) || ['.', '..'].includes(entry.relativeLocation)) throw Error('print_profile_unsafe_location');
    directory = path.resolve(extensionsRoot, entry.relativeLocation);
  } else {
    const uri = entry.location;
    if (uri?.scheme !== 'file' || uri.authority || typeof uri.path !== 'string') throw Error('print_profile_unsafe_location');
    const localPath = process.platform === 'win32' ? uri.path.replace(/^\/(?=[a-zA-Z]:\/)/, '') : uri.path;
    if (!path.isAbsolute(localPath)) throw Error('print_profile_unsafe_location');
    directory = path.resolve(localPath);
  }
  for (const item of [directory, path.join(directory, 'package.json')]) {
    if (fs.lstatSync(item).isSymbolicLink()) throw Error('print_profile_unsafe_path');
  }
  const manifest = readJson(path.join(directory, 'package.json'));
  if (manifest.publisher !== 'pdconsec' || manifest.name !== 'vscode-print' || manifest.version !== entry.version) throw Error('print_profile_manifest_mismatch');
  return directory;
}

function guardSettingsWrite(source) {
  if (source.split(before).length !== 2) throw Error('print_startup_layout_changed');
  return source.replace(before, after);
}

function preparePrint(directory) {
  const root = path.resolve(directory);
  for (const item of [root, path.join(root, 'package.json'), path.join(root, 'dist'), path.join(root, 'dist/extension.js')]) {
    if (fs.lstatSync(item).isSymbolicLink()) throw Error('print_startup_unsafe_path');
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (manifest.publisher !== 'pdconsec' || manifest.name !== 'vscode-print' || manifest.main !== './dist/extension.js') throw Error('print_startup_identity_mismatch');
  if (manifest.version !== '1.6.0') return { status: 'not-applicable', version: manifest.version };
  const target = path.join(root, 'dist/extension.js');
  const source = fs.readFileSync(target, 'utf8');
  if (source.split(after).length === 2 && digest(source.replace(after, before)) === originalHash) return { status: 'already-prepared' };
  if (digest(source) !== originalHash) throw Error('print_startup_integrity_mismatch');
  const fixed = guardSettingsWrite(source);
  const backup = target + '.editorlm-original';
  try { fs.writeFileSync(backup, source, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (fs.lstatSync(backup).isSymbolicLink() || digest(fs.readFileSync(backup)) !== originalHash) throw Error('print_startup_backup_conflict');
  }
  const temporary = target + '.editorlm-' + crypto.randomUUID();
  try {
    fs.writeFileSync(temporary, fixed, { flag: 'wx', mode: fs.statSync(target).mode });
    if (digest(fs.readFileSync(target)) !== originalHash) throw Error('print_startup_concurrent_edit');
    fs.renameSync(temporary, target);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return { status: 'prepared' };
}

module.exports = { preparePrint, guardSettingsWrite, locateProfilePrint };
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const directory = args.length === 4 && args[0] === '--profile'
      ? locateProfilePrint(args[1], args[2], args[3])
      : args.length === 1 ? args[0] : undefined;
    if (!directory) throw Error('print_startup_path_required');
    console.log(JSON.stringify({ directory, ...preparePrint(directory) }));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
