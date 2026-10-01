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

module.exports = { preparePrint, guardSettingsWrite };
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('print_startup_path_required');
    console.log(JSON.stringify(preparePrint(process.argv[2])));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
