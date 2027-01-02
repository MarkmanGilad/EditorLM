'use strict';
// Pass unpacked EditorLM extensions from the packaging stage. Every release
// includes all overrides required relative to its minimum supported base.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, createPrivateKey, createPublicKey, sign } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { compare, validateEnvelope, managed, validComponentPath, validateAgents } = require('./access/updates.cjs');

const { completeSnapshot, checkStagedExtensions } = require('./component_continuity.cjs');

function checkProductionPath(relative) {
  const lower = relative.toLowerCase();
  const name = path.posix.basename(lower);
  if (name === 'mac-hidden-test.request' || name === 'native-update-probe.cjs' ||
      /^editorlm\.editorlm\/(?:desktop\/test|test|out\/test|test-reports)\//.test(lower))
    throw Error('Unexpected test-only component input: '+relative);
}

async function collect(root, prefix, files) {
  for (const entry of (await fs.readdir(root, {withFileTypes:true})).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
    const relative = prefix + '/' + entry.name;
    if (!validComponentPath(relative)) throw Error('Unsupported component path: ' + relative);
    const source = path.join(root, entry.name);
    if (entry.isDirectory()) await collect(source, relative, files);
    else if (entry.isFile()) {
      checkProductionPath(relative);
      const stat = await fs.stat(source);
      files.push({path:relative, data:(await fs.readFile(source)).toString('base64'), executable:!!(stat.mode & 0o111)});
    } else throw Error('Only regular package files are supported');
  }
}

async function extensionFiles(directories) {
  const files = [], ids = new Set();
  for (const folder of directories) {
    const manifest = JSON.parse(await fs.readFile(path.join(folder,'package.json'),'utf8'));
    const id = manifest.publisher + '.' + manifest.name;
    if (!managed.has(id) || ids.has(id)) throw Error('Unexpected extension: ' + id);
    compare(manifest.version, manifest.version);
    ids.add(id);
    await collect(folder,id,files);
  }
  return files;
}

async function checkBase(extensions) {
  const files = await extensionFiles([...managed].map(id =>
    path.join(extensions,id === 'editorlm.editorlm' ? 'editorlm' : id)));
  const folder = path.join(extensions,'markdown-language-features','dist');
  const markdown = {};
  for (const file of ['extension.js','editorlm-markdown-direction.cjs','editorlm-preview-refresh.cjs'])
    markdown[file] = await fs.readFile(path.join(folder,file),'utf8');
  checkStagedExtensions(files,markdown);
}

async function prepare(options) {
  const {version, minBase, platform, directories, agents} = options;
  compare(version, version); compare(minBase, minBase);
  if (!['windows','macos'].includes(platform)) throw Error('Unsupported platform');
  if (agents !== undefined) validateAgents(agents);
  if (!directories.length && !agents) throw Error('Empty component release');
  const files = await extensionFiles(directories);
  const snapshot = completeSnapshot(options,files);
  // Agent-only updates can also carry files from an earlier signed snapshot.
  if (options.previous) for (const file of snapshot.files) checkProductionPath(file.path);
  const raw = Buffer.from(JSON.stringify(snapshot));
  if (raw.length > 384 * 1024 ** 2 || snapshot.files.length > 25000) throw Error('Component bundle too large');
  // The read-only verification commands and in-memory test fixtures do not sign release files.
  if (require.main === module) require('../scripts/desktop-service-costs.cjs').enforce('package', version);
  const archive = gzipSync(raw);
  const payload = Buffer.from(JSON.stringify({kind:'editorlm.desktop-components.v1', platform, version, minBase,
    bytes:archive.length, sha256:createHash('sha256').update(archive).digest('hex')}));
  return {archive,payload};
}

async function build(options) {
  const prepared = await prepare(options);
  return signPrepared(options,prepared);
}

function signPrepared({key,keys,platform},{archive,payload}) {
  const publicKey = createPublicKey(key);
  const signer = keys.find(k => createPublicKey(k.publicKey).equals(publicKey));
  if (!signer) throw Error('Signing key is not trusted by the desktop base');
  const envelope = {keyId:signer.id,payload:payload.toString('base64url'),signature:sign(null,payload,key).toString('base64url')};
  validateEnvelope(envelope,keys,platform);
  return {archive,envelope};
}

module.exports = {build,prepare};
if (require.main === module) (async () => {
  if (process.argv[2] === '--verify-base') {
    if (process.argv.length !== 4) throw Error('Expected the staged extensions folder');
    await checkBase(process.argv[3]);
    return;
  }
  if (process.argv[2] === '--verify-envelope') {
    const [file, target] = process.argv.slice(3);
    if (process.argv.length !== 5 || !['windows','macos'].includes(target)) throw Error('Expected envelope and target platform');
    const raw = file === '-' ? require('node:fs').readFileSync(0, 'utf8') : await fs.readFile(file, 'utf8');
    const envelope = JSON.parse(raw);
    console.log(JSON.stringify(validateEnvelope(envelope,require('../resources/capability-trust.json').keys,target)));
    return;
  }
  const [platform,version,minBase,output,keyFile,agentFile,mode,...directories] = process.argv.slice(2);
  if (!agentFile || !['--previous','--from-base'].includes(mode) || (mode === '--previous' && !directories.length))
    throw Error('Usage: node desktop/package_components.cjs windows|macos VERSION MIN_BASE NEW_OUTPUT KEY_FILE AGENTS_JSON_OR_DASH (--previous SIGNED_FOLDER | --from-base) [EXTENSION_DIR ...]');
  const keys = require('../resources/capability-trust.json').keys;
  let previous = null;
  if (mode === '--previous') {
    const folder = directories.shift();
    const envelope = JSON.parse(await fs.readFile(path.join(folder,'envelope.json'),'utf8'));
    const parent = validateEnvelope(envelope,keys,platform);
    const archive = await fs.readFile(path.join(folder,'EditorLM-Components-'+parent.version+'.json.gz'));
    previous = {archive,envelope};
  }
  const agents = agentFile === '-' ? undefined : JSON.parse(await fs.readFile(agentFile,'utf8'));
  const prepared = await prepare({platform,version,minBase,directories,agents,keys,previous});
  const bytes = await fs.readFile(keyFile,'utf8');
  const key = bytes.trimStart().startsWith('{') ? require('../scripts/protected-signing-key.cjs').loadProtectedKey(JSON.parse(bytes)) : createPrivateKey(bytes);
  const result = signPrepared({key,keys,platform},prepared);
  await fs.mkdir(output);
  await fs.writeFile(path.join(output,'EditorLM-Components-' + version + '.json.gz'),result.archive,{flag:'wx'});
  await fs.writeFile(path.join(output,'envelope.json'),JSON.stringify(result.envelope,null,2) + '\n',{flag:'wx'});
})().catch(error => { console.error(error.message); process.exitCode = 1; });
