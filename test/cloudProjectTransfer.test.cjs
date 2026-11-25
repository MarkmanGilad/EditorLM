'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { initializeTestProject } = require('../out/test/projectFixture.js');
const setup = require('../out/src/project/setupFolder.js');
const transferClient = require('../out/src/project/transfer/transferClient.js');
const { readTransferManifest, packProject } = require('../out/src/project/transfer/package.js');

async function sha256(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-transfer-ui-'));
  const home = path.join(root, 'home'), documents = path.join(home, 'Documents'), project = path.join(documents, 'Case');
  await fs.mkdir(project, { recursive: true });
  await initializeTestProject(project);
  await fs.mkdir(path.join(project, 'sources'), { recursive: true });
  await fs.writeFile(path.join(project, 'sources', 'a.txt'), 'evidence');
  await fs.writeFile(path.join(project, 'work', 'draft.md'), '# draft');
  return { root, home, documents, project, scratch: path.join(root, 'scratch'), remove: () => fs.rm(root, { recursive: true, force: true }) };
}

class FakeClient {
  constructor(options = {}) {
    this.calls = []; this.options = options; this.inboxItems = options.inbox ?? [];
    this.limitsValue = options.limits ?? { expiryDays: 14, maxBytes: 2 * 1024 ** 3, maxOpenPerSender: 5, maxTotalBytesPerAccount: 10 * 1024 ** 3 };
  }
  async limits() { this.calls.push(['limits']); return this.limitsValue; }
  async inbox() { this.calls.push(['inbox']); if (this.options.inboxError) throw this.options.inboxError; return this.inboxItems; }
  async create(input) { this.calls.push(['create', input]); return { transfer: { id: 'a'.repeat(32), projectName: input.projectName, status: 'awaiting_upload', bytes: input.bytes, createdAt: 'now' }, upload: { url: 'https://editorlmtransfers.blob.core.windows.net/transfers/x/project.zip?sig=1', blockSizeBytes: 1024 } }; }
  async uploadLink(id) { this.calls.push(['upload-link', id]); return { url: 'https://editorlmtransfers.blob.core.windows.net/transfers/x/project.zip?sig=2' }; }
  async complete(id, bytes, contentSha256) { this.calls.push(['complete', id, bytes, contentSha256]); return { id, projectName: 'Case', status: 'ready', bytes, createdAt: 'now' }; }
  async download(id) { this.calls.push(['download', id]); return { transfer: this.options.downloadTransfer, download: { url: 'https://editorlmtransfers.blob.core.windows.net/transfers/x/project.zip?sig=3' } }; }
  async accept(id) { this.calls.push(['accept', id]); this.inboxItems = []; }
  async cancel(id) { this.calls.push(['cancel', id]); }
}

async function harness(f, options = {}) {
  const file = path.resolve('out/src/ui/cloudProjectTransfer.js'), realRequire = createRequire(file);
  const source = await fs.readFile(file, 'utf8');
  const exports = {}, calls = [], errors = [], infos = [], subscriptions = [], commands = new Map(), contexts = [];
  const inputs = [...(options.inputs ?? [])];
  const blobs = { uploads: [], downloads: [] };
  const vscode = {
    ProgressLocation: { Notification: 15 },
    EventEmitter: class { constructor() { this.listeners = []; } get event() { return listener => { this.listeners.push(listener); return { dispose() {} }; }; } fire(value) { for (const listener of this.listeners) listener(value); } dispose() {} },
    Uri: { file: fsPath => ({ fsPath, scheme: 'file' }) },
    commands: { executeCommand: async (...args) => { calls.push(args); if (args[0] === 'setContext') contexts.push(args.slice(1)); }, registerCommand: (id, fn) => { commands.set(id, fn); return { dispose() {} }; } },
    workspace: { workspaceFolders: options.roots ?? [] },
    window: {
      withProgress: async (_options, action) => action({ report() {} }, { onCancellationRequested() {} }),
      showQuickPick: async items => { calls.push(['pick', items.map(item => item.label)]); const answer = inputs.shift(); return items.find(item => item.label === answer); },
      showInputBox: async input => { const value = inputs.shift(); if (value !== undefined && input.validateInput) { const problem = await input.validateInput(value); if (problem) { errors.push('validation: ' + problem); return undefined; } } return value; },
      showSaveDialog: async () => options.saveTo ? { fsPath: options.saveTo, scheme: 'file' } : undefined,
      showOpenDialog: async dialog => {
        const selected = dialog.canSelectFolders ? options.localParent : options.openFile;
        return selected ? [{ fsPath: selected, scheme: 'file' }] : undefined;
      },
      showWarningMessage: async (message, _opts, confirm) => { calls.push(['confirm', message]); return options.confirm === false ? undefined : confirm; },
      showInformationMessage: async (message, ...choices) => { infos.push(message); return options.informationMessage ? options.informationMessage(message, ...choices) : options.open ? choices[0] : undefined; },
      showErrorMessage: message => errors.push(message),
    },
  };
  const fakeTransferModule = { ...transferClient,
    uploadBlob: async (url, file, size, opts) => { blobs.uploads.push({ url, size, sha: await sha256(file), blockBytes: opts.blockBytes }); opts.progress?.(size); },
    downloadBlob: async (url, destination, expected) => { blobs.downloads.push({ url, expected }); await fs.copyFile(options.downloadSource, destination); },
  };
  vm.runInNewContext(source, { exports, process: { platform: options.desktop ? 'win32' : 'linux', env: options.desktop ? { EDITORLM_DESKTOP_SESSION_FILE: 'test-session' } : {} }, console, Date, Buffer, URL, setTimeout: fn => ({ unref() {} }), setInterval: () => 1, clearInterval() {}, AbortController, Math, Number, String, Object, Array, JSON, Error, Promise,
    require: id => id === 'vscode' ? vscode : id === 'node:os' ? { homedir: () => f.home, tmpdir: () => f.scratch }
      : id === '../project/setupFolder.js' ? { ...setup, cloudDocumentsRoot: () => options.desktop ? undefined : f.documents }
      : id === '../project/transfer/transferClient.js' ? fakeTransferModule
      : id === './interfaceLocale.js' ? { getInterfaceLocale: () => options.locale ?? 'en' } : realRequire(id) });
  const client = options.client ?? new FakeClient();
  const refreshes = [];
  const registration = exports.registerCloudProjectTransfer({ subscriptions }, { getActiveAccessToken: async () => 't', getSignedInEmail: async () => 'me@example.invalid' },
    { client, editorlmVersion: '2.6.48', refreshProjects: () => refreshes.push(1), scratchRoot: f.scratch });
  return { registration, client, calls, errors, infos, refreshes, blobs, contexts, command: (id, argument) => commands.get(id)(argument) };
}

test('export writes a verified package and import restores it as a new project', async () => {
  const f = await fixture();
  try {
    const saveTo = path.join(f.root, 'case.editorlm-project.zip');
    const h = await harness(f, { saveTo });
    assert.ok(h.contexts.some(([key, value]) => key === 'editorlm.projectTransfer' && value === true));
    await h.command('editorlm.project.export', 'Case');
    assert.deepEqual(h.errors, []);
    const manifest = await readTransferManifest(saveTo);
    assert.equal(manifest.projectName, 'Case');
    assert.ok(h.infos[0].includes(saveTo));
    const importer = await harness(f, { openFile: saveTo, inputs: ['Case (2)'], open: true });
    await importer.command('editorlm.project.importHe');
    assert.deepEqual(importer.errors, []);
    assert.equal(await fs.readFile(path.join(f.documents, 'Case (2)', 'sources', 'a.txt'), 'utf8'), 'evidence');
    assert.match(await fs.readFile(path.join(f.documents, 'Case (2)', '.editorlm', 'WORK_LOG.md'), 'utf8'), /Project received/);
    assert.equal(importer.refreshes.length, 1);
    assert.deepEqual(importer.calls.at(-1), ['editorlm.project.open', 'Case (2)']);
    const duplicate = await harness(f, { openFile: saveTo, inputs: ['Case'] });
    await duplicate.command('editorlm.project.import');
    assert.ok(duplicate.errors[0].startsWith('validation:'));
    const foreign = await harness(f, { openFile: path.join(f.project, 'work', 'draft.md'), inputs: ['X'] });
    await foreign.command('editorlm.project.import');
    assert.equal(foreign.errors.length, 1);
    assert.ok(!(await fs.readdir(f.documents)).includes('X'));
  } finally { await f.remove(); }
});

test('a completed import releases the transfer lock while its open-project notification is unanswered', { timeout: 10000 }, async () => {
  const f = await fixture();
  let answer, shown, importing;
  const choice = new Promise(resolve => { answer = resolve; });
  const notification = new Promise(resolve => { shown = resolve; });
  try {
    const archive = path.join(f.root, 'incoming.zip'), exported = path.join(f.root, 'exported.zip');
    await packProject(f.project, archive, { projectName: 'Case', editorlmVersion: '2.6.61' });
    const h = await harness(f, { openFile: archive, saveTo: exported, inputs: ['Received'],
      informationMessage: (_message, ...choices) => { if (choices.includes('Open project')) { shown(); return choice; } },
    });
    importing = h.command('editorlm.project.import');
    await notification;
    await new Promise(resolve => setImmediate(resolve));
    await h.command('editorlm.project.export', 'Received');
    assert.equal((await readTransferManifest(exported)).projectName, 'Received');
    assert.deepEqual(h.errors, []);
    assert.ok(!h.infos.some(message => message.includes('Another project transfer')));
    answer('Open project'); await importing;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.calls.at(-1), ['editorlm.project.open', 'Received']);
  } finally { answer(); await importing; await f.remove(); }
});

test('send packs, uploads through the issued link and completes with the package hash; cancellation and failures release the transfer', async () => {
  const f = await fixture();
  try {
    const h = await harness(f, { inputs: ['Case', 'friend@example.invalid', 'please review'] });
    await h.command('editorlm.project.share');
    assert.deepEqual(h.errors, []);
    const create = h.client.calls.find(call => call[0] === 'create')[1];
    assert.equal(create.recipientEmail, 'friend@example.invalid');
    assert.equal(create.message, 'please review');
    assert.equal(h.blobs.uploads.length, 1);
    assert.equal(h.blobs.uploads[0].size, create.bytes);
    assert.equal(h.blobs.uploads[0].blockBytes, 1024);
    const complete = h.client.calls.find(call => call[0] === 'complete');
    assert.deepEqual(complete, ['complete', 'a'.repeat(32), create.bytes, h.blobs.uploads[0].sha]);
    assert.ok(!h.client.calls.some(call => call[0] === 'cancel'));
    assert.ok(h.infos[0].includes('friend@example.invalid'));
    assert.deepEqual(await fs.readdir(f.scratch), [], 'scratch package is removed');
    const self = await harness(f, { inputs: ['Case', 'ME@example.invalid'] });
    await self.command('editorlm.project.share');
    assert.ok(self.errors[0].includes('another account'));
    assert.ok(!self.client.calls.some(call => call[0] === 'create'));
    const declined = await harness(f, { inputs: ['Case', 'friend@example.invalid', ''], confirm: false });
    await declined.command('editorlm.project.share');
    assert.ok(!declined.client.calls.some(call => call[0] === 'create'));
    const failing = new FakeClient();
    failing.complete = async () => { throw new transferClient.TransferRequestError('transfer_service_unavailable'); };
    const failed = await harness(f, { inputs: ['Case', 'friend@example.invalid', ''], client: failing });
    await failed.command('editorlm.project.share');
    assert.ok(failed.client.calls.some(call => call[0] === 'cancel'));
    assert.equal(failed.errors.length, 1);
    const small = new FakeClient({ limits: { expiryDays: 14, maxBytes: 10, maxOpenPerSender: 5, maxTotalBytesPerAccount: 100 } });
    const tooLarge = await harness(f, { inputs: ['Case'], client: small });
    await tooLarge.command('editorlm.project.share');
    assert.ok(tooLarge.errors[0].includes('size limit'));
    assert.ok(!small.calls.some(call => call[0] === 'create'));
  } finally { await f.remove(); }
});

test('receive lists waiting transfers, verifies the downloaded package, imports it and accepts', async () => {
  const f = await fixture();
  try {
    const packageFile = path.join(f.root, 'incoming.zip');
    const manifest = await packProject(f.project, packageFile, { projectName: 'Case', editorlmVersion: '2.6.48' });
    const bytes = (await fs.stat(packageFile)).size, contentSha256 = await sha256(packageFile);
    const transfer = { id: 'b'.repeat(32), projectName: 'Case', status: 'ready', bytes, createdAt: 'now', senderEmail: 'friend@example.invalid', contentSha256, expiresAt: '2026-10-22T00:00:00Z', message: 'hi' };
    const client = new FakeClient({ inbox: [transfer], downloadTransfer: transfer });
    const h = await harness(f, { client, inputs: ['Case', 'From friend'], downloadSource: packageFile, open: true });
    await h.registration.refreshInbox();
    assert.equal(h.registration.pendingCount(), 1);
    await h.command('editorlm.project.receive');
    assert.deepEqual(h.errors, []);
    assert.deepEqual(JSON.parse(JSON.stringify(h.blobs.downloads[0].expected)), { bytes, sha256: contentSha256 });
    assert.equal(await fs.readFile(path.join(f.documents, 'From friend', 'work', 'draft.md'), 'utf8'), '# draft');
    assert.ok(client.calls.some(call => call[0] === 'accept' && call[1] === transfer.id));
    assert.equal(h.registration.pendingCount(), 0);
    assert.deepEqual(h.calls.at(-1), ['editorlm.project.open', 'From friend']);
    assert.equal(manifest.files > 0, true);
    const empty = await harness(f, { client: new FakeClient({ inbox: [] }) });
    await empty.command('editorlm.project.receive');
    assert.ok(empty.infos[0].includes('No project transfers'));
  } finally { await f.remove(); }
});

test('running source processing blocks export and send with a clear message', async () => {
  const f = await fixture();
  try {
    const registryPath = path.join(f.project, '.editorlm', 'state', 'source-registry.json');
    const registry = JSON.parse(await fs.readFile(registryPath, 'utf8'));
    registry.sources['sources/a.txt'] = { sourceId: 's', extractionRequest: { id: 'r' } };
    await fs.writeFile(registryPath, JSON.stringify(registry));
    const h = await harness(f, { saveTo: path.join(f.root, 'x.zip'), inputs: ['Case'] });
    await h.command('editorlm.project.export');
    assert.equal(h.errors.length, 1);
    await assert.rejects(fs.stat(path.join(f.root, 'x.zip')));
    const he = await harness(f, { locale: 'he', inputs: ['Case'] });
    await he.command('editorlm.project.shareHe');
    assert.match(he.errors[0], /עיבוד המקורות/);
    assert.ok(!he.client.calls.some(call => call[0] === 'create'));
  } finally { await f.remove(); }
});

test('native import command accepts an ordinary wrapped project ZIP from the old environment', async () => {
  const f = await fixture();
  try {
    const { ZipWriter } = require('../out/src/project/transfer/zip.js');
    const archive = path.join(f.root, 'old-project.zip'), writer = await ZipWriter.create(archive);
    for (const relative of await fs.readdir(f.project, { recursive: true })) {
      const source = path.join(f.project, relative), stat = await fs.stat(source);
      const name = 'Old Project/' + relative.replace(/\\/g, '/');
      if (stat.isDirectory()) await writer.addDirectory(name + '/', stat.mtime);
      else await writer.addFile(name, source, stat.size, stat.mtime);
    }
    await writer.finish();
    const h = await harness(f, { openFile: archive, inputs: ['Imported project'] });
    await h.command('editorlm.project.import');
    assert.deepEqual(h.errors, []);
    assert.equal(await fs.readFile(path.join(f.documents, 'Imported project', 'sources/a.txt'), 'utf8'), 'evidence');
    assert.match(await fs.readFile(path.join(f.documents, 'Imported project', '.editorlm/WORK_LOG.md'), 'utf8'), /no sender manifest was present/);
    assert.equal(h.refreshes.length, 1);
  } finally { await f.remove(); }
});


test('cloud ZIP imported from desktop keeps its SQLite index in the chosen parent', async () => {
  const f = await fixture();
  const {DatabaseSync} = require('node:sqlite');
  try {
    const {EmbeddingIndexStore} = require('../out/src/embedding/indexStore.js');
    new EmbeddingIndexStore(f.project).close();
    const db = new DatabaseSync(path.join(f.project, '.editorlm', 'index.sqlite'));
    try { db.exec("CREATE TABLE pilot_check(label TEXT); INSERT INTO pilot_check VALUES ('preserved')"); }
    finally { db.close(); }
    const saveTo = path.join(f.root, 'case.zip'), localParent = path.join(f.root, 'local');
    await fs.mkdir(localParent);
    const cloud = await harness(f, {saveTo});
    await cloud.command('editorlm.project.export', 'Case');
    assert.deepEqual(cloud.errors, []);
    const desktop = await harness(f, {desktop:true, openFile:saveTo, localParent});
    await desktop.command('editorlm.project.import');
    assert.deepEqual(desktop.errors, []);
    const restored = path.join(localParent, 'Case');
    const copy = new DatabaseSync(path.join(restored, '.editorlm', 'index.sqlite'), {readOnly:true});
    try { assert.equal(copy.prepare('SELECT label FROM pilot_check').get().label, 'preserved'); }
    finally { copy.close(); }
    assert.equal(await fs.readFile(path.join(restored,'work','draft.md'),'utf8'),'# draft');
    assert.ok(desktop.calls.some(call => call[0] === 'vscode.openFolder'));
  } finally { await f.remove(); }
});
