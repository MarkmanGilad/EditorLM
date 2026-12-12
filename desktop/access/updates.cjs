'use strict';
const { createHash, createPublicKey, randomUUID, verify } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createReadStream } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const versionPattern = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/;
const hex = /^[a-f0-9]{64}$/;
const store = 'https://editorlmpilotfilesilc.blob.core.windows.net';
const managed = new Set(['editorlm.editorlm', 'editorlm.office-open-xml-viewer', 'editorlm.email-reader', 'editorlm.rtf-markdown-editor']);

function compare(a, b) {
  if (![a, b].every(v => typeof v === 'string' && versionPattern.test(v))) throw Error('Invalid release version');
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function validateEnvelope(envelope, keys, platform) {
  if (!envelope || typeof envelope.payload !== 'string' || !/^[A-Za-z0-9_-]{1,8192}$/.test(envelope.payload)
    || typeof envelope.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)) throw Error('Invalid release envelope');
  const key = keys.find(k => k.id === envelope.keyId);
  const bytes = Buffer.from(envelope.payload, 'base64url');
  if (!key || createPublicKey(key.publicKey).asymmetricKeyType !== 'ed25519' ||
      !verify(null, bytes, key.publicKey, Buffer.from(envelope.signature, 'base64url'))) throw Error('Invalid component signature');
  const manifest = JSON.parse(bytes);
  if (manifest.kind !== 'editorlm.desktop-components.v1' || manifest.platform !== platform ||
      !versionPattern.test(manifest.version) || !versionPattern.test(manifest.minBase) ||
      !hex.test(manifest.sha256) || !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 1 || manifest.bytes > 128 * 1024 ** 2)
    throw Error('Invalid component manifest');
  return manifest;
}

const transientTransport = new Set(['ECONNRESET','ECONNREFUSED','EAI_AGAIN','ETIMEDOUT','ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET']);
function checkAvailability(response) {
  if ([408, 429, 500, 502, 503, 504].includes(response.status))
    throw Object.assign(Error('Download temporarily unavailable'), {code:'EDOWNLOADRETRY'});
}

// Keep a single private file descriptor and digest across a short interruption.
// Re-authorize each request. Never append an ignored, shifted or partial range.
async function download({ origin, access, route, blobPath, bytes, sha256, file, signal, report = () => {} }) {
  const hash = createHash('sha256');
  let count = 0, last = 0;
  signal?.throwIfAborted();
  const target = await fs.open(file, 'wx', 0o600);
  try {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      const idle = new AbortController();
      const resetIdle = () => {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(new DOMException('Download stalled','TimeoutError')), 45000);
        timer.unref?.();
      };
      let timer;
      try {
        report({phase:'connecting', bytes:count, total:bytes});
        const grant = await fetch(origin + route, {headers:{Authorization:'Bearer ' + access}, redirect:'manual',
          signal:AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])])});
        await grant.body?.cancel().catch(() => {});
        checkAvailability(grant);
        if (grant.status !== 303) throw Error('Download unavailable');
        const url = new URL(grant.headers.get('location'));
        if (url.origin !== store || url.username || url.password || url.hash || url.pathname !== '/desktop-installers/' + blobPath
            || url.searchParams.get('sp') !== 'r' || url.searchParams.get('sr') !== 'b' || url.searchParams.get('spr') !== 'https') throw Error('Unexpected storage link');
        resetIdle();
        const res = await fetch(url, {redirect:'error', ...(count && {headers:{Range:'bytes=' + count + '-'}}),
          signal:AbortSignal.any([idle.signal, AbortSignal.timeout(30 * 60000), ...(signal ? [signal] : [])])});
        checkAvailability(res);
        if (!res.body || res.status !== (count ? 206 : 200) || Number(res.headers.get('content-length')) !== bytes - count
            || (count && res.headers.get('content-range') !== 'bytes ' + count + '-' + (bytes-1) + '/' + bytes))
          throw Error('Package size mismatch');
        report({phase:'downloading', bytes:count, total:bytes});
        for await (const chunk of res.body) {
          signal?.throwIfAborted();
          resetIdle();
          if (count + chunk.length > bytes) throw Error('Package size mismatch');
          let offset = 0;
          while (offset < chunk.length) {
            const {bytesWritten} = await target.write(chunk, offset, chunk.length - offset, count + offset);
            if (!bytesWritten) throw Error('Package write failed');
            offset += bytesWritten;
          }
          hash.update(chunk);
          count += chunk.length;
          if (Date.now()-last >= 200 || count === bytes) {
            report({phase:'downloading', bytes:count, total:bytes});
            last = Date.now();
          }
        }
        break;
      } catch (error) {
        signal?.throwIfAborted();
        const transient = error.code === 'EDOWNLOADRETRY' || error.name === 'TimeoutError' ||
          transientTransport.has(error.cause?.code ?? error.code);
        if (!transient || attempt >= 2 || count >= bytes) throw error;
        report({phase:'retrying', bytes:count, total:bytes});
        await delay(1000 * (attempt + 1), undefined, {signal});
      } finally {
        clearTimeout(timer);
        idle.abort();
      }
    }
  } finally {
    await target.close();
  }
  signal?.throwIfAborted();
  report({phase:'verifying', bytes:count, total:bytes});
  if (count !== bytes || hash.digest('hex') !== sha256) throw Error('Package integrity mismatch');
  report({phase:'verified', bytes:count, total:bytes});
}

// The caller has already validated the filename and the current account's release.
// Publish only a complete download; a cancelled retry cannot destroy a good copy.
async function markInstallerOrigin(file) {
  if (process.platform !== 'win32') return;
  const stream = file + ':Zone.Identifier';
  const mark = await fs.readFile(stream, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  if (!/^ZoneId=[34]\s*$/mi.test(mark)) await fs.writeFile(stream, '[ZoneTransfer]\r\nZoneId=3\r\n');
}

async function prepareInstaller(file, options, fetchPackage = download) {
  return prepareDownload(file, options, fetchPackage, markInstallerOrigin);
}

async function prepareDownload(file, options, fetchPackage, markOrigin) {
  const {bytes, sha256, signal, report} = options;
  signal.throwIfAborted();
  const existing = await fs.lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing?.isFile() && existing.size === bytes) {
    report({phase:'verifying', bytes, total:bytes});
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file, {signal})) hash.update(chunk);
    if (hash.digest('hex') === sha256) {
      if (markOrigin) await markOrigin(file);
      return;
    }
  }
  await fs.mkdir(path.dirname(file), {recursive:true, mode:0o700});
  const partial = file + '.' + randomUUID() + '.part';
  try {
    await fetchPackage({...options, file:partial});
    if (markOrigin) await markOrigin(partial);
    signal.throwIfAborted();
    await fs.rename(partial, file);
  } finally {
    await fs.rm(partial, {force:true});
  }
}

// The workbench serves extension resources (including icon fonts) from its default
// profile's global storage. Keep component files inside that existing resource root.
function componentRoot(userData, base) {
  return path.join(userData, 'User', 'globalStorage', 'editorlm.editorlm', 'desktop-components', base);
}

async function prepareComponent({base, userData, platform, origin, access, manifest, signal = new AbortController().signal, report = () => {}}) {
  const {version, bytes, sha256} = manifest;
  const file = path.join(componentRoot(userData, base), sha256 + '.gz');
  await prepareDownload(file, {origin, access, route:'/download/components?platform=' + platform,
    blobPath:version + '/' + platform + '/EditorLM-Components-' + version + '.json.gz', bytes, sha256, signal, report}, download);
  return file;
}

async function atomicJson(file, value) {
  const temp = file + '.' + randomUUID();
  await fs.writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await fs.rename(temp, file);
}

function validComponentPath(name) {
  const parts = typeof name === 'string' ? name.split('/') : [];
  return parts.length >= 2 && managed.has(parts[0]) && parts.slice(1).every(part =>
    part && !/[<>:"\\|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part)
    && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part));
}

function validateAgents(rows) {
  const ids = ['openai.chatgpt','anthropic.claude-code'];
  if (!Array.isArray(rows) || rows.length !== ids.length || !ids.every(id =>
    rows.some(row => row?.id === id && versionPattern.test(row.version) && hex.test(row.windows) && hex.test(row.macos))))
    throw Error('Invalid approved agent versions');
}

async function installSnapshot(packageFile, folder, builtin, manifest) {
  const bytes = await fs.readFile(packageFile);
  if (manifest && (bytes.length !== manifest.bytes || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256))
    throw Error('Component archive differs from its signed manifest');
  const contents = JSON.parse(gunzipSync(bytes, { maxOutputLength: 384 * 1024 ** 2 }));
  if (contents.format !== 1 || !Array.isArray(contents.files) || contents.files.length > 25000) throw Error('Invalid component archive');
  const replaced = new Set(), seen = new Set();
  for (const row of contents.files) {
    if (!validComponentPath(row.path) || seen.has(row.path.toLowerCase()) || typeof row.data !== 'string')
      throw Error('Invalid component entry');
    const parts = row.path.split('/');
    seen.add(row.path.toLowerCase());
    replaced.add(parts[0]);
    const file = path.join(folder, ...parts);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, Buffer.from(row.data, 'base64'), { flag: 'wx', mode: row.executable === true ? 0o755 : 0o644 });
  }
  for (const id of replaced) {
    const manifest = JSON.parse(await fs.readFile(path.join(folder, id, 'package.json'), 'utf8'));
    if (manifest.publisher + '.' + manifest.name !== id || !versionPattern.test(manifest.version)) throw Error('Invalid extension identity');
  }
  // Each snapshot describes all differences from the base release, so updates
  // can skip versions. Stock built-ins stay in the signed application bundle.
  for (const entry of await fs.readdir(builtin, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const source = path.join(builtin, entry.name);
    const pkg = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8').catch(e => { if (e.code === 'ENOENT') return '{}'; throw e; }));
    if (replaced.has(pkg.publisher + '.' + pkg.name)) continue;
    await fs.symlink(source, path.join(folder, entry.name), process.platform === 'win32' ? 'junction' : 'dir');
  }
  if (contents.agents !== undefined) {
    validateAgents(contents.agents);
    await atomicJson(path.join(folder, '.agent-versions.json'), contents.agents);
  }
}

async function components({ base, userData, builtin, origin, access, envelope, keys, platform, readOnly = false }) {
  const root = componentRoot(userData, base), pointer = path.join(root, 'active.json');
  await fs.mkdir(root, { recursive: true });
  const initial = { current: null, previous: null, pending: false, rejected: null };
  let state = await fs.readFile(pointer, 'utf8').then(JSON.parse).catch(() => initial);
  // A later file-open process must follow the running editor's selected
  // catalog, even before it signals ready. Only its owner may commit or roll back.
  if (readOnly) {
    const selected = hex.test(state?.current?.hash) && versionPattern.test(state?.current?.version)
      ? state.current : undefined;
    return {folder: selected && path.join(root, selected.hash), version:selected?.version,
      rejected:state?.rejected, needsBase:false, async confirm() {}};
  }
  if (state.pending) {
    state = { current: state.previous, previous: null, pending: false, rejected: state.current?.hash || null };
    await atomicJson(pointer, state);
  }
  let needsBase = false;
  if (envelope) {
    try {
      const m = validateEnvelope(envelope, keys, platform);
      needsBase = compare(base, m.minBase) < 0;
      if (!needsBase && m.sha256 === state.current?.hash && compare(m.version, state.current.version) > 0) {
        state = { ...state, current: { ...state.current, version: m.version } };
        await atomicJson(pointer, state);
      } else if (!needsBase && m.sha256 !== state.rejected && compare(m.version, state.current?.version || base) > 0) {
        const staging = await fs.mkdtemp(path.join(root, 'stage-'));
        const snapshot = path.join(root, m.sha256);
        try {
          const folder = path.join(staging, 'extensions');
          const file = await prepareComponent({base, userData, platform, origin, access, manifest:m});
          await fs.mkdir(folder); await installSnapshot(file, folder, builtin, m);
          // The pointer is committed last. An orphaned directory from a prior
          // interruption has never been activated and can be replaced.
          if (state.previous?.hash !== m.sha256 && state.current?.hash !== m.sha256)
            await fs.rm(snapshot, { recursive: true, force: true });
          await fs.rename(folder, snapshot);
          state = { previous: state.current, current: { hash: m.sha256, version: m.version }, pending: true, rejected: null };
          await atomicJson(pointer, state);
          await fs.rm(file, {force:true});
        } finally { await fs.rm(staging, { recursive: true, force: true }); }
      }
    } catch { /* A failed update leaves the last confirmed release available. */ }
  }
  const selected = state.current && hex.test(state.current.hash) ? path.join(root, state.current.hash) : undefined;
  return { folder: selected, version: state.current?.version, rejected: state.rejected, needsBase, async confirm() {
    if (selected && state.pending) await atomicJson(pointer, { ...state, pending: false });
  } };
}

module.exports = { managed, validComponentPath, validateAgents, compare, validateEnvelope, download, prepareInstaller, prepareComponent, componentRoot, installSnapshot, components };
