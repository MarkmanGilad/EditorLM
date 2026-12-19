// Local Windows acceptance using already installed binaries; no installation.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

(async () => {
  assert.equal(process.platform, 'win32');
  // Check before the supervisor creates any scratch files, including through junctions.
  const base = await fs.realpath(require('node:os').tmpdir());
  assert.doesNotMatch(base, /[\\/][^\\/]*dropbox[^\\/]*(?:[\\/]|$)/i, 'Choose a TEMP directory outside Dropbox');
  require('../scripts/test-report.cjs').superviseEntry('automatic-parsing-host');
  // The supervisor owns this per-run directory and saves stdout (including
  // phase proofs) and the outcome before removing it, even on failure.
  assert.match(path.basename(base), /^elm-[a-zA-Z0-9]{6}$/);
  const repo = path.resolve(__dirname, '..');
  const id = Date.now().toString(36);
  const root = path.join(base, `automatic-parsing-vscode-${id}`);
  const state = path.join(base, `automatic-parsing-vscode-state-${id}`);
  await fs.mkdir(root); await fs.mkdir(state);
  const { initializeTestProject } = require('../out/test/projectFixture.js');
  await initializeTestProject(root);
  const appData = path.join(state, 'local-app-data');
  const extensions = path.join(state, 'extensions');
  const userData = path.join(state, 'user-data');
  const userHome = path.join(state, 'user-home');
  const roamingData = path.join(state, 'roaming-app-data');
  await fs.mkdir(userHome); await fs.mkdir(roamingData);
  await fs.mkdir(path.join(userData, 'User'), { recursive: true });
  await fs.mkdir(extensions, { recursive: true });
  const installed = path.join(process.env.USERPROFILE, '.vscode/extensions');
  const dependencies = ['editorlm.office-open-xml-viewer-0.86.5', 'editorlm.rtf-markdown-editor-3.3.8', 'pdconsec.vscode-print-1.6.0'];
  const assets = [
    [path.join(process.env.LOCALAPPDATA, 'EditorLM/runtime/python-3.12.10'), path.join(appData, 'EditorLM/runtime/python-3.12.10')],
    ...dependencies.map(name => [path.join(installed, name), path.join(extensions, name)]),
  ];
  for (const [source, target] of assets) await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false });
  const settings = {
    'security.workspace.trust.enabled': true, 'security.workspace.trust.startupPrompt': 'never',
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
    'workbench.startupEditor': 'none',
    'extensions.confirmedUriHandlerExtensionIds': ['editorlm.editorlm'],
  };
  await fs.writeFile(path.join(userData, 'User/settings.json'), JSON.stringify(settings));
  let extensionRoot = repo;
  const vsixIndex = process.argv.indexOf('--vsix');
  if (vsixIndex !== -1) {
    const vsix = await fs.realpath(process.argv[vsixIndex + 1]);
    assert.ok(['release', 'release/candidates'].some(directory => path.dirname(vsix).toLowerCase() === path.join(repo, directory).toLowerCase()));
    assert.match(path.basename(vsix), /^editorlm-\d+\.\d+\.\d+\.vsix$/);
    const exec = require('node:util').promisify(require('node:child_process').execFile);
    await exec('python', [path.join(repo, 'scripts/verify-vsix.py'), vsix], { windowsHide: true });
    const unpacked = path.join(state, 'packaged-extension');
    await exec('python', ['-c', `from pathlib import Path
import sys,zipfile
target=Path(sys.argv[2]).resolve()
with zipfile.ZipFile(sys.argv[1]) as archive:
 for entry in archive.infolist():
  destination=(target/entry.filename).resolve()
  if not destination.is_relative_to(target): raise ValueError('Unsafe VSIX path')
 archive.extractall(target)
`, vsix, unpacked], { windowsHide: true });
    extensionRoot = path.join(unpacked, 'extension');
  }
  await fs.writeFile(path.join(root, 'host-test-scope.json'), JSON.stringify({ synthetic: true, isolatedProfile: true, state, appData, userData, userHome, extensions, extensionRoot }));
  const executable = path.join(process.env.LOCALAPPDATA, 'Programs/Microsoft VS Code/Code.exe');
  const args = ['--new-window', '--user-data-dir', userData, '--extensions-dir', extensions, '--sync', 'off',
    '--disable-gpu', `--extensionDevelopmentPath=${extensionRoot}`, `--extensionTestsPath=${path.join(__dirname, 'automaticParsingHostAcceptance.cjs')}`, root];
  // Installed Windows builds disable portable mode. Isolate the child user's
  // home as well: VS Code stores argv.json/shared storage outside user-data-dir.
  const environment = { ...process.env, LOCALAPPDATA: appData, APPDATA: roamingData,
    USERPROFILE: userHome, EDITORLM_AP_HOST_TEST_ROOT: root, EDITORLM_AP_HOST_EXTENSION_ROOT: extensionRoot };
  delete environment.ELECTRON_RUN_AS_NODE;
  const launch = async (phase, proofName) => {
    const child = spawn(executable, args, { env: { ...environment, EDITORLM_AP_HOST_TEST_PHASE: phase }, windowsHide: phase !== 'trust-grant', stdio: ['ignore', 'pipe', 'pipe'] });
    console.log(JSON.stringify({ root, state, phase, pid: child.pid }));
    child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    const proof = await fs.readFile(path.join(root, '.editorlm/tmp', proofName), 'utf8').catch(() => null);
    console.log(JSON.stringify({ code, root, phase, proof: proof ? JSON.parse(proof) : null }));
    assert.equal(code, 0, `${phase} host failed`);
    assert.ok(proof, `${phase} proof missing`);
  };
  if (process.argv.includes('--trust-grant')) {
    await launch('trust-grant', 'native-trust-grant-proof.json');
    return;
  }
  if (process.argv.includes('--account')) {
    settings['security.workspace.trust.enabled'] = false;
    settings['editorlm.supabaseUrl'] = 'https://kggaqypblwbpttlovtns.supabase.co';
    settings['editorlm.supabasePublishableKey'] = 'synthetic-host-test-key';
    await fs.writeFile(path.join(userData, 'User/settings.json'), JSON.stringify(settings));
    await launch('account', 'native-account-proof.json');
    return;
  }
  if (process.argv.includes('--citations')) {
    settings['security.workspace.trust.enabled'] = false;
    await fs.writeFile(path.join(userData, 'User/settings.json'), JSON.stringify(settings));
    const pdfScript = `from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
import sys
writer=PdfWriter()
for n in range(2):
    page=writer.add_blank_page(width=612,height=792)
    font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
    page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
    stream=DecodedStreamObject();stream.set_data(('BT /F1 12 Tf 72 700 Td (Synthetic citation page %d with selectable evidence text.) Tj ET'%(n+1)).encode())
    page[NameObject('/Contents')]=writer._add_object(stream)
with open(sys.argv[1],'wb') as output: writer.write(output)
`;
    await require('node:util').promisify(require('node:child_process').execFile)(path.join(appData, 'EditorLM/runtime/python-3.12.10/Scripts/python.exe'),
      ['-B', '-c', pdfScript, path.join(root, 'sources/host-citation.pdf')], { windowsHide: true, timeout: 15000 });
    await launch('citations', 'native-citation-proof.json');
    return;
  }
  await launch('untrusted', 'native-untrusted-proof.json');
  // Only the isolated acceptance profile changes. This verifies startup under
  // both trust states, not the interactive onDidGrantWorkspaceTrust event.
  settings['security.workspace.trust.enabled'] = false;
  await fs.writeFile(path.join(userData, 'User/settings.json'), JSON.stringify(settings));
  await launch('events', 'native-host-proof.json');
  const registry = JSON.parse(await fs.readFile(path.join(root, '.editorlm/state/source-registry.json'), 'utf8'));
  const baseline = Object.fromEntries(['sources/host-table.csv', 'sources/host-moved.txt'].map(key => [key, registry.sources[key]]));
  await fs.writeFile(path.join(root, '.editorlm/tmp/restart-baseline.json'), JSON.stringify(baseline));
  // The first host has exited. Discovery must happen during the next activation.
  await fs.writeFile(path.join(root, 'sources/host-offline.csv'), 'label,value\noffline,0099\n', { flag: 'wx' });
  // Fault injection at the real ownership boundary: terminate only our child,
  // after it has persisted its request/claim and before converter publication.
  await fs.writeFile(path.join(root, 'sources/host-interrupted.csv'), 'label,value\ninterrupted,0088\n', { flag: 'wx' });
  const ownerScript = `
    (async () => {
      const root = process.argv[1], source = 'sources/host-interrupted.csv';
      await require('./out/src/sources/basicProcessing.js').processBasicSourcePath(root, source);
      const request = await require('./out/src/sources/sourceProcessingRequests.js').enqueueSourceProcessingRequest(root, source, {processor:'extract',mode:'ocr',languages:[]});
      const record = (await require('./out/src/sources/sourceRegistry.js').readSourceRegistry(root)).sources[source];
      const operation = await require('./out/src/sources/sourceOperationRegistry.js').acquireRegisteredSourceOperation(root, source,
        require('./out/src/shared/sourceState.js').sourceRevision(record), 'extraction', {ownerId:'host-acceptance-interrupted',ownerPid:process.pid},request.id);
      if (!operation) throw new Error('No ownership acquired');
      process.send(operation);
      setInterval(() => {}, 1000);
    })().catch(error => { console.error(error); process.exit(1); });
  `;
  const owner = spawn(process.execPath, ['-e', ownerScript, root], { cwd: repo, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const closed = new Promise((resolve, reject) => { owner.once('error', reject); owner.once('close', resolve); });
  try {
    const operation = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Ownership preparation timed out')), 15000);
      owner.once('message', value => { clearTimeout(timeout); resolve(value); });
      owner.once('exit', () => { clearTimeout(timeout); reject(new Error('Owner exited before handoff')); });
      owner.once('error', error => { clearTimeout(timeout); reject(error); });
    });
    await fs.writeFile(path.join(root, '.editorlm/tmp/interrupted-owner.json'), JSON.stringify(operation));
  } finally { owner.kill(); await closed; }
  await launch('restart', 'native-restart-proof.json');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
