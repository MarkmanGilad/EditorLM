const fs = require('node:fs');
const path = require('node:path');

// Compare the paths consumed by setup with their actual Inno extraction paths.
// A stale archive on the build machine must not hide a missing runtime dependency.
function verifyWindowsInstallerInputs(root, version) {
  const installer = fs.readFileSync(path.join(root, 'installer/Install-EditorLM.ps1'), 'utf8');
  const definition = fs.readFileSync(path.join(root, 'installer/EditorLM.iss'), 'utf8');
  const files = definition.match(/^\[Files\]\s*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1];
  if (!files) throw new Error('Inno installer has no Files section.');
  const bundled = new Map();
  for (const line of files.split(/\r?\n/)) {
    const entry = line.match(/^Source: "\{#RepositoryRoot\}\\([^"]+\.vsix)"; DestDir: "\{tmp\}([^"\r\n]*)";(.*)$/i);
    if (!entry) continue;
    if (/\b(DestName|Check|Components|Tasks):|\b(dontcopy|external)\b/i.test(entry[3])) {
      throw new Error(`Unsupported conditional or renamed VSIX payload: ${line}`);
    }
    const relative = entry[1].replaceAll('{#Version}', version);
    const source = path.resolve(root, ...relative.split('\\'));
    const destination = path.win32.join(entry[2] || '.', path.win32.basename(relative)).replace(/^\\/, '').toLowerCase();
    if (bundled.has(destination)) throw new Error(`Duplicate bundled VSIX destination: ${destination}`);
    if (!fs.statSync(source, { throwIfNoEntry: false })?.isFile()) throw new Error(`Bundled VSIX file is missing: ${source}`);
    bundled.set(destination, source);
  }
  const required = new Set([`editorlm-${version}.vsix`]);
  for (const match of installer.matchAll(/Join-Path\s+\$PSScriptRoot\s+(['"])([^'"\r\n]+\.vsix)\1/gi)) {
    required.add(path.win32.normalize(match[2]).toLowerCase());
  }
  if (required.size < 2) throw new Error('No bundled extension references found in Windows setup.');
  for (const destination of required) {
    if (!bundled.has(destination)) throw new Error(`Windows setup requires a VSIX absent from the Inno payload: ${destination}`);
  }
  return [...required];
}

module.exports = { verifyWindowsInstallerInputs };
if (require.main === module) {
  const [root, version] = process.argv.slice(2);
  if (!root || !/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('Usage: node verify-windows-installer-inputs.cjs <repository-root> <version>');
  const required = verifyWindowsInstallerInputs(root, version);
  console.log(`Verified ${required.length} Windows VSIX payload paths against setup requirements.`);
}
