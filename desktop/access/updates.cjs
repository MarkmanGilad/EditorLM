'use strict';
const { createHash, createPublicKey, randomUUID, verify } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const gunzip = require('node:util').promisify(require('node:zlib').gunzip);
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
        // Some transports finish a truncated body without a socket error.
        // Resume using the same bounded range and fresh-grant checks.
        if (count < bytes) throw Object.assign(Error('Download incomplete'), {code:'EDOWNLOADRETRY'});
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

async function verifiedDownload(file, {bytes, sha256, signal, report = () => {}}) {
  signal.throwIfAborted();
  const existing = await fs.lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!existing?.isFile() || existing.size !== bytes) return false;
  report({phase:'verifying', bytes, total:bytes});
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, {signal})) hash.update(chunk);
  signal.throwIfAborted();
  return hash.digest('hex') === sha256;
}

async function prepareDownload(file, options, fetchPackage, markOrigin) {
  const {bytes, signal, report = () => {}} = options;
  const ready = () => {
    signal.throwIfAborted();
    report({phase:'verified', bytes, total:bytes});
  };
  signal.throwIfAborted();
  if (await verifiedDownload(file, options)) {
    if (markOrigin) await markOrigin(file);
    return ready();
  }
  await fs.mkdir(path.dirname(file), {recursive:true, mode:0o700});
  const partial = file + '.' + randomUUID() + '.part';
  try {
    // The download checks the partial bytes. Only report installation
    // readiness after the origin marker and final filename are in place.
    await fetchPackage({...options, file:partial, report:event => {
      if (event.phase !== 'verified') report(event);
    }});
    if (markOrigin) await markOrigin(partial);
    signal.throwIfAborted();
    await fs.rename(partial, file);
  } finally {
    await fs.rm(partial, {force:true});
  }
  ready();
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

// During a confirmed Windows handoff, cache only the signed follow-up
// archive that needs the *new* base. Never write activation state here.
// Startup rechecks eligibility, signature, size and digest before any use.
function prefetchForInstaller({base, target, userData, platform, origin, access, envelope, keys, signal, remaining}) {
  if (platform !== 'windows' || !envelope || !access || signal.aborted ||
      !Number.isFinite(remaining) || remaining < 1000) return;
  const manifest = validateEnvelope(envelope, keys, platform);
  if (compare(base,manifest.minBase) >= 0 || compare(target,manifest.minBase) < 0 ||
      compare(target,manifest.version) >= 0) return;
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal,stop.signal,AbortSignal.timeout(Math.min(180000,Math.floor(remaining)))]);
  const task = (async () => {
    const root = componentRoot(userData,target);
    // A reinstall may already have a current or rejected snapshot. Let
    // the next owner reconcile it using that profile's own state.
    try { await fs.lstat(path.join(root,'active.json')); return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    lifetime.throwIfAborted();
    await prepareComponent({base:target,userData,platform,origin,access,manifest,signal:lifetime});
  })().catch(() => { /* Startup will use its normal download path. */ });
  return {
    done:task,
    async cancel() {
      stop.abort();
      // Allow the stream to close and unlink its partial file. A stalled
      // server or filesystem cannot hold the installer open.
      await Promise.race([task,delay(150,undefined,{ref:false})]);
    }
  };
}

async function atomicJson(file, value) {
  const temp = file + '.' + randomUUID();
  const output = await fs.open(temp, 'wx', 0o600);
  try {
    try { await output.writeFile(JSON.stringify(value)); }
    finally { await output.close(); }
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, {force:true}).catch(() => {});
    throw error;
  }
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
    rows.some(row => row?.id === id && versionPattern.test(row.version) && hex.test(row.windows) && hex.test(row.macos) &&
      (row.windowsEngineSha256 === undefined ||
        (id === 'openai.chatgpt' && typeof row.windowsEngineSha256 === 'string' && hex.test(row.windowsEngineSha256))))))
    throw Error('Invalid approved agent versions');
}

async function installSnapshot(packageFile, folder, builtin, manifest, report = () => {}) {
  const bytes = await fs.readFile(packageFile);
  if (manifest && (bytes.length !== manifest.bytes || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256))
    throw Error('Component archive differs from its signed manifest');
  const contents = JSON.parse(await gunzip(bytes, { maxOutputLength: 384 * 1024 ** 2 }));
  if (contents.format !== 1 || !Array.isArray(contents.files) || contents.files.length > 25000) throw Error('Invalid component archive');
  const replaced = new Set(), seen = new Set();
  for (const row of contents.files) {
    if (!validComponentPath(row.path) || seen.has(row.path.toLowerCase()) || typeof row.data !== 'string')
      throw Error('Invalid component entry');
    seen.add(row.path.toLowerCase());
    replaced.add(row.path.split('/',1)[0]);
  }
  // Each install owns a new staging directory. Validate all paths before
  // writing anything, create each parent once, and drain all writers before
  // an exception can trigger cleanup. Keep memory bounded for large viewers.
  const parents = new Map();
  const total = contents.files.length;
  let next = 0, done = 0, failure;
  const step = Math.max(1, Math.ceil(total / 20));
  report({phase:'applying', done, total});
  async function writeEntries() {
    try {
      while (!failure && next < total) {
        const row = contents.files[next++];
        const file = path.join(folder,...row.path.split('/'));
        const parent = path.dirname(file);
        if (!parents.has(parent)) parents.set(parent,fs.mkdir(parent,{recursive:true}));
        await parents.get(parent);
        await fs.writeFile(file, Buffer.from(row.data,'base64'), {flag:'wx',mode:row.executable === true ? 0o755 : 0o644});
        done++;
        if (done % step === 0 || done === total) report({phase:'applying', done, total});
      }
    } catch (error) { failure ??= error; }
  }
  const parallel = process.platform === 'win32' ? 4 : 1;
  await Promise.all(Array.from({length:Math.min(total,parallel)},writeEntries));
  if (failure) throw failure;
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
  if (!await hasEditorEntry(folder)) throw Error('Incomplete EditorLM extension');
}

// The core is either supplied by this update or linked to the signed base.
// Checking only the enclosing directory misses interrupted file cleanups.
async function hasEditorEntry(folder) {
  for (const name of ['editorlm.editorlm', 'editorlm']) {
    const root = path.join(folder, name);
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
      if (pkg.publisher !== 'editorlm' || pkg.name !== 'editorlm' || typeof pkg.main !== 'string') return false;
      const main = pkg.main.replace(/^\.\//, '');
      if (!validComponentPath('editorlm.editorlm/' + main)) return false;
      const entry = await fs.stat(path.join(root, main));
      return entry.isFile() && entry.size > 0;
    } catch (error) {
      if (error instanceof SyntaxError) return false;
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  }
  return false;
}

async function presentSnapshot(root, candidate) {
  if (typeof candidate?.hash !== 'string' || !hex.test(candidate.hash) ||
      typeof candidate.version !== 'string' || !versionPattern.test(candidate.version)) return false;
  const folder = path.join(root, candidate.hash);
  try { return (await fs.lstat(folder)).isDirectory() && await hasEditorEntry(folder); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

// A new version can republish the bytes of an earlier, now inactive release.
// Refresh that directory from verified files instead of trusting a stale copy.
// Keep the active tree untouched, and restore the displaced one if placement fails.
async function placeSnapshot(folder, snapshot) {
  const displaced = path.join(path.dirname(snapshot), 'replaced-' + randomUUID());
  let saved = false;
  try {
    await fs.rename(snapshot, displaced);
    saved = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try { await fs.rename(folder, snapshot); }
  catch (error) {
    if (saved) await fs.rename(displaced, snapshot);
    throw error;
  }
  if (saved) await fs.rm(displaced, { recursive: true, force: true }).catch(() => {});
}

async function components({ base, userData, builtin, origin, access, envelope, keys, platform, readOnly = false, report = () => {} }) {
  const root = componentRoot(userData, base), pointer = path.join(root, 'active.json');
  await fs.mkdir(root, { recursive: true });
  const initial = { current: null, previous: null, pending: false, rejected: null };
  let state = await fs.readFile(pointer, 'utf8').then(JSON.parse).catch(() => initial);
  if (!state || typeof state !== 'object' || Array.isArray(state)) state = initial;
  // Only the owner may roll back a failed activation or commit a new one.
  if (!readOnly && state.pending) {
    state = { current: state.previous, previous: null, pending: false, rejected: state.current?.hash || null };
    await atomicJson(pointer, state);
  }
  // A cleaned-up profile can retain the pointer but lose the extension tree.
  // Use a confirmed fallback and allow a signed offer of the same version to repair it.
  if (state.current && !await presentSnapshot(root, state.current)) {
    const current = await presentSnapshot(root, state.previous) ? state.previous : null;
    state = {...initial, current, rejected:state.rejected};
  }
  // A second file-open process must use the same catalog, including the
  // confirmed fallback when a downloaded directory disappeared while offline.
  if (readOnly) {
    const selected = state.current || undefined;
    return {folder: selected && path.join(root, selected.hash), version:selected?.version,
      rejected:state.rejected, needsBase:false, async confirm() {}};
  }
  let needsBase = false;
  if (envelope) {
    try {
      const m = validateEnvelope(envelope, keys, platform);
      needsBase = compare(base, m.minBase) < 0;
      if (!needsBase && m.sha256 === state.current?.hash && compare(m.version, state.current.version) > 0) {
        const next = { ...state, current: { ...state.current, version: m.version } };
        await atomicJson(pointer, next);
        state = next;
      } else if (!needsBase && m.sha256 !== state.rejected && compare(m.version, state.current?.version || base) > 0) {
        const staging = await fs.mkdtemp(path.join(root, 'stage-'));
        const snapshot = path.join(root, m.sha256);
        try {
          const folder = path.join(staging, 'extensions');
          const file = await prepareComponent({base, userData, platform, origin, access, manifest:m, report});
          await fs.mkdir(folder); await installSnapshot(file, folder, builtin, m, report);
          // The active hash is handled above as a metadata-only change.
          await placeSnapshot(folder, snapshot);
          const next = { previous: state.current, current: { hash: m.sha256, version: m.version }, pending: true, rejected: null };
          await atomicJson(pointer, next);
          state = next;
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

module.exports = { atomicJson, prefetchForInstaller, managed, validComponentPath, validateAgents, compare, validateEnvelope, download, verifiedDownload, prepareInstaller, prepareComponent, componentRoot, installSnapshot, components };
