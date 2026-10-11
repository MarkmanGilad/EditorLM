// Read-only comparison with hashes collected from the owner's old-Azure VM.
// Run after TypeScript compilation. Optional --output writes a separate local artifact only.
// This does not deploy or rewrite build output. Every reconstructed file must match its deployed hash.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const baseline = JSON.parse(fs.readFileSync(path.join(root, 'infrastructure/azure/old-production-baseline-20261011.json'), 'utf8'));
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function canonical(bytes, name) {
  let text = bytes.toString('utf8').replace(/\r\n/g, '\n');
  if (name === 'out/src/extension.js') {
    text = text.replaceAll('/*EDITORLM-ACCOUNT-NOTICE-f7556b4*/\n', '');
    for (const line of [
      'const accountConnectionNotice_js_1 = require("./ui/accountConnectionNotice.js");\n',
      'const officeCommands_js_1 = require("./ui/officeCommands.js");\n',
      'const cloudAccountConnection_js_1 = require("./gateway/cloudAccountConnection.js");\n',
    ]) {
      if (text.split(line).length !== 2) throw Error('Historical import differs: ' + line.trim());
      text = text.replace(line, '');
    }
    text = text.replace('"use strict";\n\nvar __createBinding', '"use strict";\nvar __createBinding')
      .replace('    }).catch(() => { });\n\n    // Account/setup visibility', '    }).catch(() => { });\n    // Account/setup visibility');
  }
  return text;
}
function installedSerialization(bytes, name) {
  const lf = bytes.toString('utf8').replace(/\r\n/g, '\n');
  const candidates = [bytes, Buffer.from(lf), Buffer.from(lf.replace(/\n/g, '\r\n'))];
  if (name === 'out/src/embedding/indexStore.js') {
    // One historical overlay edit used LF inside an otherwise CRLF SQL template.
    candidates.push(Buffer.from(bytes.toString('utf8').replace('SELECT source_id, source_path, source_revision_json, model, embedding_scope_json,\r\n', 'SELECT source_id, source_path, source_revision_json, model, embedding_scope_json,\n')));
  }
  if (name === 'out/src/extension.js') {
    const imports = [
      'const accountConnectionNotice_js_1 = require("./ui/accountConnectionNotice.js");\n',
      'const officeCommands_js_1 = require("./ui/officeCommands.js");\n',
      'const cloudAccountConnection_js_1 = require("./gateway/cloudAccountConnection.js");\n',
    ];
    let legacy = lf;
    for (const line of imports) {
      if (legacy.split(line).length !== 2) throw Error('Historical import differs');
      legacy = legacy.replace(line, '');
    }
    legacy = legacy.replace('"use strict";\n', '"use strict";\n/*EDITORLM-ACCOUNT-NOTICE-f7556b4*/\n' + imports.join('') + '\n')
      .replace('    // The account panel may be closed while an agent is using the cloud session.', '/*EDITORLM-ACCOUNT-NOTICE-f7556b4*/\n    // The account panel may be closed while an agent is using the cloud session.')
      .replace('    }).catch(() => { });\n    // Account/setup visibility', '    }).catch(() => { });\n\n    // Account/setup visibility');
    candidates.push(Buffer.from(legacy));
  }
  return candidates;
}
const outputArg = process.argv.indexOf('--output');
let output;
if (outputArg >= 0) {
  if (!process.argv[outputArg + 1]) throw Error('Missing output directory');
  output = path.resolve(process.argv[outputArg + 1]);
  if (!output.startsWith(path.join(root, '.test-runtime') + path.sep) || fs.existsSync(output))
    throw Error('Output must be a new directory under this checkout test-runtime');
}
let exact = 0, reconstructed = 0;
const failures = [], artifacts = [];
for (const file of baseline.files) {
  const target = path.resolve(root, file.path);
  if (!target.startsWith(root + path.sep)) throw Error('Baseline path escaped repository');
  if (!fs.existsSync(target)) { failures.push(file.path + ': missing'); continue; }
  const bytes = fs.readFileSync(target);
  if (sha(canonical(bytes, file.path)) !== file.canonicalSha256) { failures.push(file.path + ': source differs'); continue; }
  const installed = installedSerialization(bytes, file.path).find(candidate => sha(candidate) === file.deployedSha256);
  if (!installed) { failures.push(file.path + ': deployed bytes cannot be reconstructed'); continue; }
  if (sha(bytes) === file.deployedSha256) exact++; else reconstructed++;
  artifacts.push([file.path, installed]);
}
// Validate every file before writing the optional local comparison artifact.
if (output && !failures.length) {
  for (const [name, bytes] of artifacts) {
    const target = path.join(output, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: 'wx' });
  }
}
console.log(JSON.stringify({ checked: baseline.files.length, exact, reconstructed, failures, ...(output ? { output } : {}) }, null, 2));
process.exitCode = failures.length ? 1 : 0;
