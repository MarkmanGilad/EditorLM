// Explicit VS Code Extension Development Host acceptance; not a node:test suite.
// Launch only in a fresh isolated user-data profile and a dedicated initialized
// synthetic project. No provider, installer, or direct processing-service call.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

exports.run = async () => {
  const vscode = require('vscode');
  const base = await fs.realpath(require('node:os').tmpdir());
  assert.doesNotMatch(base, /[\\/][^\\/]*dropbox[^\\/]*(?:[\\/]|$)/i);
  assert.match(path.basename(base), /^elm-[a-zA-Z0-9]{6}$/);
  const root = await fs.realpath(process.env.EDITORLM_AP_HOST_TEST_ROOT);
  assert.equal(path.relative(base, path.dirname(root)), '');
  const id = path.basename(root).match(/^automatic-parsing-vscode-([a-z0-9]+)$/)?.[1];
  assert.ok(id, 'Expected a synthetic host test project');
  const state = path.join(base, 'automatic-parsing-vscode-state-' + id);
  assert.equal(vscode.workspace.workspaceFolders?.length, 1);
  assert.equal(await fs.realpath(vscode.workspace.workspaceFolders[0].uri.fsPath), root);
  const grantTrust = process.env.EDITORLM_AP_HOST_TEST_PHASE === 'trust-grant';
  const untrusted = grantTrust || process.env.EDITORLM_AP_HOST_TEST_PHASE === 'untrusted';
  assert.equal(vscode.workspace.isTrusted, !untrusted);
  const marker = JSON.parse(await fs.readFile(path.join(root, 'host-test-scope.json'), 'utf8'));
  assert.equal(marker.synthetic, true);
  assert.equal(marker.isolatedProfile, true);
  assert.equal(await fs.realpath(process.env.LOCALAPPDATA), await fs.realpath(marker.appData));
  assert.equal(await fs.realpath(require('node:os').homedir()), await fs.realpath(marker.userHome));
  for (const [actual, expected] of [
    [marker.state, state], [marker.appData, path.join(state, 'local-app-data')],
    [marker.userHome, path.join(state, 'user-home')], [marker.userData, path.join(state, 'user-data')],
    [marker.extensions, path.join(state, 'extensions')], [process.env.APPDATA, path.join(state, 'roaming-app-data')],
  ]) assert.equal(path.relative(expected, await fs.realpath(actual)), '', 'Profile must belong to this run');
  const extension = vscode.extensions.getExtension('editorlm.editorlm');
  assert.ok(extension, 'Development extension must be present.');
  const expectedExtension = process.env.EDITORLM_AP_HOST_EXTENSION_ROOT || path.resolve(__dirname, '..');
  const expectedPath = await fs.realpath(expectedExtension);
  assert.equal(await fs.realpath(extension.extensionPath), expectedPath);
  // Windows may load this module with a lower-case drive letter even when
  // the test launcher passed the same checkout with an upper-case drive.
  if (expectedPath !== await fs.realpath(path.resolve(__dirname, '..'))) {
    assert.equal(path.dirname(path.dirname(path.resolve(expectedExtension))), path.resolve(marker.state));
    assert.equal(extension.packageJSON.version, require('../package.json').version);
  }
  let accountFixture;
  if (process.env.EDITORLM_AP_HOST_TEST_PHASE === 'account') {
    assert.equal(extension.isActive, false, 'Install isolated account transport before activation');
    accountFixture = await require('./automaticParsingAccountHostFixture.cjs').prepare(root, vscode);
  }
  await extension.activate();
  const registryFile = path.join(root, '.editorlm/state/source-registry.json');
  const awaitRecord = async (source, predicate) => {
    const deadline = Date.now() + 30_000;
    let last;
    while (Date.now() < deadline) {
      try {
        const registry = JSON.parse(await fs.readFile(registryFile, 'utf8'));
        last = registry.sources[source];
        if (last && predicate(last)) return last;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(`Host did not publish ${source}: ${JSON.stringify(last?.lastAttempt)}`);
  };
  const finished = record => record.versions[record.currentVersion].domains.extraction.status === 'finished'
    && !record.extractionRequest && !record.activeOperations?.extraction;
  if (accountFixture) {
    await accountFixture.verify(awaitRecord);
    return;
  }
  if (process.env.EDITORLM_AP_HOST_TEST_PHASE === 'citations') {
    const source = 'sources/host-citation.pdf';
    const record = await awaitRecord(source, () => true);
    const { buildPdfPageLink } = require(path.join(extension.extensionPath, 'out/src/integrations/pdfPageNavigation.js'));
    const link = buildPdfPageLink(source, 2, { sourceId: record.sourceId, versionId: record.currentVersion });
    // A stock VSCodium test host handles its own URI scheme. Keep the identity,
    // path and query from the actual link, and verify its public scheme first.
    const uri = vscode.Uri.parse(link);
    assert.equal(uri.scheme, 'vscode');
    const hostLink = vscode.env.uriScheme === 'vscodium' ? uri.with({ scheme: vscode.env.uriScheme }) : uri;
    const pdfTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
      tab.input instanceof vscode.TabInputCustom && tab.input.viewType === 'editorlm.pdfView');
    const awaitTab = async (expectedPath, page) => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const tab = pdfTabs().find(tab => path.resolve(tab.input.uri.fsPath).toLowerCase() === path.resolve(root, expectedPath).toLowerCase()
          && new URLSearchParams(tab.input.uri.query).get('page') === String(page));
        if (tab) return tab;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.fail(`Citation did not open ${expectedPath} at page ${page}: ${JSON.stringify(vscode.window.tabGroups.all.flatMap(group => group.tabs).map(tab => ({ label: tab.label, input: tab.input })))}`);
    };
    const open = async expectedPath => {
      await Promise.race([
        vscode.commands.executeCommand('vscode.open', hostLink),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Citation open timed out')), 10000)),
      ]);
      return awaitTab(expectedPath, 2);
    };
    const tab = await open(source);
    await vscode.window.tabGroups.close(tab);
    const moved = 'sources/host-citation-moved.pdf';
    await fs.rename(path.join(root, source), path.join(root, moved));
    await awaitRecord(moved, item => item.sourceId === record.sourceId && item.currentVersion === record.currentVersion);
    await vscode.window.tabGroups.close(await open(moved)); // Same identity link, new path.
    await fs.appendFile(path.join(root, moved), '\n% updated synthetic evidence version\n');
    await awaitRecord(moved, item => item.sourceId === record.sourceId && item.currentVersion !== record.currentVersion);
    await vscode.commands.executeCommand('notifications.clearAll');
    const pendingOpen = vscode.commands.executeCommand('vscode.open', hostLink);
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal(pdfTabs().length, 0, 'Old version must await the notification choice');
    await vscode.commands.executeCommand('notification.acceptPrimaryAction');
    await Promise.race([pendingOpen, new Promise((_, reject) => setTimeout(() => reject(new Error('Current-document choice timed out')), 10000))]);
    // Only after approval, use the cited page as an unverified navigation hint.
    await vscode.window.tabGroups.close(await awaitTab(moved, 2));
    await fs.unlink(path.join(root, moved));
    await vscode.commands.executeCommand('notifications.clearAll');
    await vscode.commands.executeCommand('vscode.open', hostLink);
    await new Promise(resolve => setTimeout(resolve, 1000));
    assert.equal(pdfTabs().length, 0, 'Deleted source must never open as original evidence');
    await fs.writeFile(path.join(root, '.editorlm/tmp/native-citation-proof.json'), JSON.stringify({
      testedAt: new Date().toISOString(), vscodeVersion: vscode.version,
      identityLinkOpened: true, originalPageRequested: 2, sameLinkAfterRenameOpenedMovedSource: true,
      staleLinkWaitedForChoice: true, acceptedCurrentDocumentOpenedAtCitedPage: true, deletedSourceDidNotOpen: true,
      uriScheme: hostLink.scheme,
      limitations: ['Verifies URI dispatch, notification action and custom-editor target/page; does not inspect notification wording or rendered page pixels.'],
    }, null, 2));
    return;
  }
  if (untrusted) {
    const source = 'sources/host-trust.csv';
    const registryBefore = await fs.readFile(registryFile, 'utf8');
    assert.equal(JSON.parse(registryBefore).sources[source], undefined);
    await fs.writeFile(path.join(root, source), 'label,value\ntrust,0077\n', { flag: 'wx' });
    // Both initial discovery and the file watcher wait for native trust.
    // Trust grant or the next trusted launch must then discover this file.
    const until = Date.now() + 2500;
    do {
      assert.equal(vscode.workspace.isTrusted, false);
      assert.equal(await fs.readFile(registryFile, 'utf8'), registryBefore);
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < until);
    await fs.writeFile(path.join(root, '.editorlm/tmp/native-untrusted-proof.json'), JSON.stringify({
      testedAt: new Date().toISOString(), vscodeVersion: vscode.version, isTrusted: false,
      sourceRegistered: false, registryUnchanged: true, observationMs: 2500,
    }, null, 2));
    if (grantTrust) {
      // Trust is a user's UI action. Do not toggle security settings or fake the
      // event: this phase succeeds only after VS Code grants the workspace trust.
      let resolveTrust;
      const granted = new Promise(resolve => { resolveTrust = resolve; });
      const subscription = vscode.workspace.onDidGrantWorkspaceTrust(() => resolveTrust());
      let timeout;
      try {
        await vscode.commands.executeCommand('workbench.trust.manage');
        console.log(JSON.stringify({ awaitingUserTrust: true, syntheticProject: root, timeoutSeconds: 120 }));
        await Promise.race([granted, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Synthetic project was not granted trust within 120 seconds; no trust proof recorded.')), 120000);
        })]);
        assert.equal(vscode.workspace.isTrusted, true);
        const converted = await awaitRecord(source, finished);
        assert.match(await fs.readFile(path.join(root, converted.lastProcessed.parsedTextPath), 'utf8'), /0077/);
        await fs.writeFile(path.join(root, '.editorlm/tmp/native-trust-grant-proof.json'), JSON.stringify({
          checkedAt: new Date().toISOString(), vscodeVersion: vscode.version,
          registeredWhileUntrusted: false, actualGrantEventObserved: true, convertedAfterGrantWithoutRestart: true,
        }, null, 2));
      } finally { clearTimeout(timeout); subscription.dispose(); }
    }
    return;
  }
  if (process.env.EDITORLM_AP_HOST_TEST_PHASE === 'restart') {
    const baseline = JSON.parse(await fs.readFile(path.join(root, '.editorlm/tmp/restart-baseline.json'), 'utf8'));
    const offline = await awaitRecord('sources/host-offline.csv', finished);
    assert.match(await fs.readFile(path.join(root, offline.lastProcessed.parsedTextPath), 'utf8'), /0099/);
    const oldOwner = JSON.parse(await fs.readFile(path.join(root, '.editorlm/tmp/interrupted-owner.json'), 'utf8'));
    assert.throws(() => process.kill(oldOwner.ownerPid, 0), error => error.code === 'ESRCH');
    const resumed = await awaitRecord('sources/host-interrupted.csv', finished);
    assert.equal(resumed.sourceId, oldOwner.sourceId);
    assert.equal(resumed.currentVersion, oldOwner.versionId);
    assert.match(await fs.readFile(path.join(root, resumed.lastProcessed.parsedTextPath), 'utf8'), /0088/);
    for (const [sourcePath, before] of Object.entries(baseline)) {
      const after = await awaitRecord(sourcePath, finished);
      assert.equal(after.sourceId, before.sourceId);
      assert.equal(after.currentVersion, before.currentVersion);
      assert.deepEqual(after.lastProcessed, before.lastProcessed, 'Restart must preserve committed extraction');
      assert.deepEqual(after.versions, before.versions, 'Restart must not advance canonical revision');
    }
    await fs.writeFile(path.join(root, '.editorlm/tmp/native-restart-proof.json'), JSON.stringify({
      testedAt: new Date().toISOString(), vscodeVersion: vscode.version,
      offlineSourceConverted: true, unchangedSourcesPreserved: true, interruptedClaimResumed: true,
      limitations: ['Interruption is injected after a real claim and before converter launch; does not cover mid-conversion termination, trust transitions, citations or paid embedding.'],
    }, null, 2));
    return;
  }
  const source = 'sources/host-created.txt', csv = 'sources/host-table.csv';
  const trustedRecord = await awaitRecord('sources/host-trust.csv', finished);
  assert.match(await fs.readFile(path.join(root, trustedRecord.lastProcessed.parsedTextPath), 'utf8'), /0077/);
  await fs.writeFile(path.join(root, source), 'Original local host evidence.', { flag: 'wx' });
  const first = await awaitRecord(source, finished);
  await fs.writeFile(path.join(root, csv), 'label,value\nlocal,0012\n', { flag: 'wx' });
  const converted = await awaitRecord(csv, finished);
  assert.match(await fs.readFile(path.join(root, converted.lastProcessed.parsedTextPath), 'utf8'), /0012/);
  await fs.writeFile(path.join(root, source), 'Updated local host evidence.');
  const updated = await awaitRecord(source, record => record.currentVersion !== first.currentVersion && finished(record));
  assert.equal(updated.sourceId, first.sourceId);
  const moved = 'sources/host-moved.txt';
  await fs.rename(path.join(root, source), path.join(root, moved));
  const renamed = await awaitRecord(moved, finished);
  assert.equal(renamed.sourceId, first.sourceId);
  assert.equal(renamed.currentVersion, updated.currentVersion);
  assert.equal(await fs.readFile(path.join(root, csv), 'utf8'), 'label,value\nlocal,0012\n');
  const proof = { testedAt: new Date().toISOString(), vscodeVersion: vscode.version,
    extensionPath: extension.extensionPath, directTextCreated: true, csvConverted: true,
    previouslyUntrustedSourceConverted: true,
    sourceUpdatePreservedIdentity: true, renamePreservedVersion: true,
    limitations: ['Does not cover restart, trust transitions, native citation opening, or paid embedding.'] };
  await fs.writeFile(path.join(root, '.editorlm/tmp/native-host-proof.json'), JSON.stringify(proof, null, 2));
};
