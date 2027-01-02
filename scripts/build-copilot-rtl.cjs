// Offline package from maintained, GPL-licensed source; no Marketplace input.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
require('./desktop-service-costs.cjs').enforce('package', require('../vendor/copilot-rtl/package.json').version);
const source = path.join(root, 'vendor/copilot-rtl');
const output = path.join(root, 'release/copilot-rtl/editorlm-copilot-rtl-2.3.9.vsix');
fs.mkdirSync(path.dirname(output), { recursive: true });
const vsce = process.env.EDITORLM_VSCE_PATH || require.resolve('@vscode/vsce/vsce');
execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--out', output],
  { cwd: source, stdio: 'inherit' });
console.log(output);
