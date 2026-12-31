'use strict';
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {createHash, randomBytes} = require('node:crypto');
const fs = require('node:fs/promises');
const {setTimeout:delay} = require('node:timers/promises');
const path = require('node:path');
const audio = require('./codex-audio.json');
const {wantsPackage} = require('./agent-selection.cjs');
const {isolatedEnvironment, ENGINE_TIMEOUT_EXIT} = require('./codex-engine.cjs');
const {createReadStream} = require('node:fs');
const primaryIds = ['openai.chatgpt','anthropic.claude-code'];
const bundledId = 'github.copilot-chat';
const execute = promisify(execFile);
const installTimeout = 15 * 60000;
const providers = {'openai.chatgpt':'Codex', 'anthropic.claude-code':'Claude Code', 'openai.codex-audio':'Codex Audio'};

function storageFailure(error) {
  if (['EBUSY','ETXTBSY'].includes(error?.code)) return 'agent_file_busy';
  if (['ENOSPC','EDQUOT'].includes(error?.code)) return 'agent_disk_full';
  if (['EACCES','EPERM','EROFS'].includes(error?.code)) return 'agent_write_denied';
}

function preparationMessage(error) {
  const reason = error?.preparation?.reason || storageFailure(error) || error?.message;
  switch (reason) {
    case 'agent_manifest_invalid': return 'קובץ התיאור של הסוכן פגום. יש ללחוץ על ״נסה שוב״. אם הבעיה חוזרת, יש לשלוח דוח אבחון.';
    case 'agent_registry_invalid': return 'רשימת הסוכנים המותקנים אינה תקינה. יש ללחוץ על ״נסה שוב״ לאחר סיום העדכון.';
    case 'bundled_copilot_missing': return 'הקבצים של Copilot המובנה חסרים או פגומים. אם ניסיון נוסף נכשל, יש לתקן את התקנת EditorLM.';
    case 'agent_file_busy': return 'קובץ התקנה נמצא בשימוש. יש להמתין רגע וללחוץ על ״נסה שוב״.';
    case 'agent_disk_full': return 'אין מספיק מקום בכונן. יש לפנות מקום וללחוץ על ״נסה שוב״.';
    case 'agent_write_denied': return 'אין הרשאה לשמור את קובצי ההתקנה. יש לבדוק את הרשאות הכתיבה ולנסות שוב.';
    case 'agent_size': case 'agent_checksum': return 'אימות קובץ ההתקנה נכשל. לחיצה על ״נסה שוב״ תוריד אותו מחדש.';
    case 'agent_store': return 'חנות ההרחבות לא סיפקה את הקובץ. אפשר לנסות שוב בעוד כמה דקות.';
    case 'agent_download_network': case 'agent_download_timeout': case 'agent_incomplete':
      return 'ההורדה נקטעה. יש לבדוק את החיבור לאינטרנט וללחוץ על ״נסה שוב״.';
    case 'agent_engine_timeout': return 'בדיקת ההפעלה של Codex ארכה יותר מהצפוי. לחיצה על ״נסה שוב״ תבדוק את הקבצים שכבר הותקנו.';
    case 'agent_install_timeout': return 'התקנת הסוכן לא הסתיימה בזמן. אפשר לנסות שוב.';
    case 'agent_install_exit': case 'agent_registration': return 'ההתקנה לא הושלמה. אם ניסיון נוסף נכשל, אפשר לשלוח דוח אבחון.';
    default: return 'הכנת הסוכנים לא הושלמה. אם התקלה חוזרת, אפשר לשלוח דוח אבחון.';
  }
}

// The registry can be changing while another window starts. A sharing
// violation is not an absent package and must never trigger a download.
async function inspectRegistration(read, invalid = 'agent_manifest_invalid') {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); }
    catch (error) {
      if (!attempt && (['EBUSY','ETXTBSY','EACCES','EPERM'].includes(error.code) || error instanceof SyntaxError)) {
        await delay(125);
        continue;
      }
      if (error instanceof SyntaxError) throw Error(invalid);
      throw error;
    }
  }
}

// Follow only ordinary directories and files inside the installed package.
// Never read through a replacement junction, including one below bin/ or out/.
async function registrationFile(root, relative) {
  let file = root;
  for (const part of relative.split(/[\\/]/)) {
    if (!part || /[:\0]|[. ]$/.test(part) || !(await fs.lstat(file)).isDirectory()) throw Error('agent_registration');
    file = path.join(file,part);
  }
  if (!(await fs.lstat(file)).isFile()) throw Error('agent_registration');
  return file;
}

// A launch reads at most three providers and three entry files per provider.
// Drain every read before retrying or starting a writer. A sharing violation
// must never be masked by another file being absent.
async function settleLaunchChecks(reads) {
  const results = await Promise.allSettled(reads);
  const failed = results.filter(item => item.status === 'rejected');
  if (failed.length) throw (failed.find(item => item.reason?.code !== 'ENOENT') ?? failed[0]).reason;
  return results.map(item => item.value);
}

async function readableLaunchFile(root, relative) {
  const handle = await fs.open(await registrationFile(root,relative),'r');
  try { return (await handle.read(Buffer.alloc(1),0,1,0)).bytesRead > 0; }
  finally { await handle.close(); }
}

// A component snapshot links the stock built-in back to the application.
// Never advertise a replacement folder or fetch a missing built-in.
async function bundledCopilotVersion(appRoot, access, snapshot, required = true) {
  const extensions = path.join(appRoot,'extensions');
  try {
    return await inspectRegistration(async () => {
      const pin = JSON.parse(await fs.readFile(await registrationFile(access,'bundled-copilot.json'),'utf8'));
      const manifest = JSON.parse(await fs.readFile(await registrationFile(extensions,'copilot/package.json'),'utf8'));
      if (typeof pin?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.version) ||
          manifest?.publisher?.toLowerCase() !== 'github' || manifest.name !== 'copilot-chat' ||
          manifest.version !== pin.version || !['./dist/extension','./dist/extension.js'].includes(manifest.main) ||
          !await readableLaunchFile(extensions,'copilot/dist/extension.js')) throw Error('bundled_copilot_missing');
      // Extensionless main resolves the exact file before trying its .js suffix.
      if (manifest.main === './dist/extension') {
        const shadow = await fs.lstat(path.join(extensions,'copilot','dist','extension')).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (shadow) throw Error('bundled_copilot_missing');
      }
      if (snapshot && path.relative(await fs.realpath(path.join(extensions,'copilot')),await fs.realpath(path.join(snapshot,'copilot'))))
        throw Error('bundled_copilot_missing');
      return pin.version;
    });
  } catch (error) {
    if (!required) return;
    if (storageFailure(error)) throw error;
    throw Error('bundled_copilot_missing');
  }
}

async function readExtensions(extensions) {
  return inspectRegistration(async () => {
    try {
      const file = await registrationFile(extensions,'extensions.json');
      const records = JSON.parse(await fs.readFile(file,'utf8'));
      if (!Array.isArray(records)) throw Error('agent_registry_invalid');
      return records;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  },'agent_registry_invalid');
}

// Check just the launch files on repeat starts. A pending Codex ticket still
// requires the separate full digest and isolated version probe.
async function registered(extensions, records, id, version, platform, codexDependencies) {
  const row = records.find(item => item?.identifier?.id === id && (!version || item.version === version));
  if (!row || typeof row.relativeLocation !== 'string' || !row.relativeLocation || /[\\/:]|[. ]$/.test(row.relativeLocation)) return false;
  const folder = path.join(extensions,row.relativeLocation);
  return inspectRegistration(async () => {
    try {
      const file = await registrationFile(folder,'package.json');
      const manifest = JSON.parse(await fs.readFile(file,'utf8'));
      if (typeof manifest?.publisher !== 'string' || typeof manifest.name !== 'string' || typeof manifest.version !== 'string')
        throw Error('agent_manifest_invalid');
      if ((manifest.publisher + '.' + manifest.name).toLowerCase() !== id || manifest.version !== row.version ||
          typeof manifest.main !== 'string' || !manifest.main) return false;
      const main = manifest.main.replace(/^\.[\\/]/,'');
      const required = [main];
      if (id === 'openai.chatgpt') {
        required.push(platform === 'windows' ? 'bin/windows-x86_64/codex.exe' : 'bin/macos-aarch64/codex');
      } else if (id === 'anthropic.claude-code' && main === 'start.js') {
        // The bootstrap always loads extension.js, including its uncached path.
        required.push('extension.js', platform === 'windows' ? 'resources/native-binary/claude.exe' : 'resources/native-binary/claude');
      }
      const readable = await settleLaunchChecks(required.map(relative => readableLaunchFile(folder,relative)));
      if (!readable.every(Boolean)) return false;
      if (id === 'openai.chatgpt' && codexDependencies) {
        const dependencies = manifest.extensionDependencies ?? [];
        if (!Array.isArray(dependencies) || dependencies.some(value => typeof value !== 'string'))
          throw Error('agent_manifest_invalid');
        codexDependencies(dependencies.some(value => value.toLowerCase() === audio.id));
      }
      return row.relativeLocation;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  });
}

function checksEngine(agent, platform) {
  return platform === 'windows' && agent.id === 'openai.chatgpt' && !!agent.windowsEngineSha256;
}

// A process exit after the CLI registered the extension must not bypass the
// one-time check. Reuse the installed bytes and the original extraction ticket.
async function pendingEngine(agent, platform, userData) {
  if (!checksEngine(agent, platform)) return false;
  try {
    const folder = await cacheFolder(userData,agent.id,false);
    const entries = await fs.readdir(folder, {withFileTypes:true});
    return entries.some(item => item.isFile() && /^stage-[a-f0-9]{24}\.pending$/.test(item.name));
  } catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

async function checkEngine({agent, location, executable, extensions, report, signal}) {
  report(providers[agent.id], 'verifying');
  const temp = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'elm-engine-'));
  try {
    const env = isolatedEnvironment(temp,process.env.SystemRoot || 'C:\\Windows');
    await execute(executable, [path.join(__dirname, 'codex-engine.cjs'),extensions,location,agent.version,agent.windowsEngineSha256],
      {cwd:temp, windowsHide:true, env:{...env,ELECTRON_RUN_AS_NODE:'1'}, timeout:75000, signal, maxBuffer:16384});
  } catch (error) {
    if (!signal?.aborted && (error.code === ENGINE_TIMEOUT_EXIT || (error.killed && error.signal === 'SIGTERM')))
      throw Error('agent_engine_timeout');
    throw Error('agent_registration');
  }
  finally { await fs.rm(temp,{recursive:true,force:true,maxRetries:3}).catch(()=>{}); }
}

// Provider VSIXs are hundreds of MB. Resume a known-length interrupted file
// only within this attempt, and always verify the complete catalog digest.
async function downloadAgent({id,agent,file,target,platform,report,signal}) {
  const universal = id === audio.id;
  const url = 'https://open-vsx.org/api/' + id.replace('.', '/') + '/' + (universal ? '' : target + '/') +
    agent.version + '/file/' + id + '-' + agent.version + (universal ? '' : '@' + target) + '.vsix';
  const output = await fs.open(file,'wx',0o600);
  const limit = 1024 ** 3;
  let hash = createHash('sha256'), bytes = 0, total = 0, last = 0;
  try {
    for (let attempt = 0; ; attempt++) {
      const idle = new AbortController();
      let timer;
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(() => idle.abort(new DOMException('Agent download stalled','TimeoutError')), 45000);
        timer.unref?.();
      };
      try {
        const resume = bytes > 0 && total > bytes;
        report(providers[id], 'connecting', bytes, total);
        reset();
        const response = await fetch(url, {
          headers:{'Accept-Encoding':'identity', ...(resume && {Range:'bytes=' + bytes + '-'})},
          signal:AbortSignal.any([idle.signal,AbortSignal.timeout(30*60000),...(signal ? [signal] : [])])
        });
        if (!response.ok || !response.body) throw Object.assign(Error('agent_store'),
          {retryable:response.status === 408 || response.status === 429 || response.status >= 500});
        const length = Number(response.headers.get('content-length'));
        if (!Number.isSafeInteger(length) || length < 0 || length > limit) throw Error('agent_size');
        if (response.status === 206) {
          if (!resume || length !== total - bytes ||
              response.headers.get('content-range') !== 'bytes ' + bytes + '-' + (total-1) + '/' + total)
            throw Error('agent_size');
        } else if (response.status === 200) {
          // A server without range support sent a fresh full response.
          if (bytes) {
            await output.truncate(0);
            hash = createHash('sha256');
            bytes = last = 0;
          }
          total = response.headers.get('content-encoding') && response.headers.get('content-encoding') !== 'identity' ? 0 : length;
        } else throw Error('agent_size');
        for await (const chunk of response.body) {
          reset();
          if (bytes + chunk.length > (total || limit)) throw Error('agent_size');
          let offset = 0;
          while (offset < chunk.length) {
            const {bytesWritten} = await output.write(chunk, offset, chunk.length - offset, bytes + offset);
            if (!bytesWritten) throw Error('agent_size');
            offset += bytesWritten;
          }
          hash.update(chunk);
          bytes += chunk.length;
          if (bytes - last >= 4*1024**2 || bytes === total) {
            report(providers[id], 'downloading', bytes, total);
            last = bytes;
          }
        }
        if (total && bytes !== total) throw Error('agent_incomplete');
        if (hash.digest('hex') !== agent[platform]) throw Error('agent_checksum');
        return;
      } catch (error) {
        if (signal?.aborted || attempt || ['agent_checksum','agent_size'].includes(error.message) ||
            storageFailure(error) ||
            error.message === 'agent_store' && !error.retryable) throw error;
        report(providers[id], 'retrying', bytes, total);
      } finally {clearTimeout(timer);idle.abort();}
      await delay(750, undefined, {signal});
    }
  } finally { await output.close(); }
}

// VSCodium normally discards its extraction directory on error. A killed
// process cannot do that. Only collect directories tied to our private
// per-package ticket and a finished CLI. Never sweep unrelated dot folders.
async function recoverExtractions(folder, extensions) {
  for (const ticket of await fs.readdir(folder, {withFileTypes:true})) {
    const match = /^stage-([a-f0-9]{24})\.pending$/.exec(ticket.name);
    if (!ticket.isFile() || !match) continue;
    const receipt = path.join(folder, ticket.name);
    if (await fs.readFile(receipt,'utf8') !== 'EditorLM VSIX 1') continue;
    const prefix = '.elm-' + match[1] + '-';
    const root = await fs.lstat(extensions).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (root) {
      if (!root.isDirectory() || root.isSymbolicLink()) throw Error('agent_write_denied');
      const resolved = await fs.realpath(extensions);
      for (const entry of await fs.readdir(extensions, {withFileTypes:true})) {
        if (!entry.name.startsWith(prefix)) continue;
        const pid = entry.name.slice(prefix.length);
        if (!/^[1-9]\d{0,9}$/.test(pid) || Number(pid) > 0x7fffffff ||
            !entry.isDirectory() || entry.isSymbolicLink()) throw Error('agent_write_denied');
        try { process.kill(Number(pid), 0); throw Error('agent_install_exit'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
        const target = path.join(resolved, entry.name);
        if (path.dirname(target) !== resolved || await fs.realpath(target) !== target) throw Error('agent_write_denied');
        await fs.rm(target, {recursive:true, maxRetries:3});
      }
    }
    await fs.unlink(receipt);
  }
}

async function cacheFolder(userData, id, create) {
  let folder = userData;
  for (const segment of ['agent-cache', id]) {
    folder = path.join(folder, segment);
    if (create) await fs.mkdir(folder, {recursive:true, mode:0o700});
    const stat = await fs.lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Object.assign(Error('cache'),{code:'EACCES'});
  }
  return folder;
}

// Single application instance. Each verified file survives a failed extraction
// or a closed window. Never infer integrity from the name or the file length.
async function verifiedPackage({userData, id, agent, platform, report, signal, ...options}) {
  const folder = await cacheFolder(userData,id,true);
  const file = path.join(folder, id + '.vsix');
  const partial = file + '.download';
  await fs.rm(partial, {force:true});
  const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (stat) {
    if (stat.isFile() && stat.size > 0 && stat.size <= 1024 ** 3) {
      report(providers[id], 'verifying');
      const hash = createHash('sha256');
      for await (const bytes of createReadStream(file,{signal,highWaterMark:1048576})) hash.update(bytes);
      if (hash.digest('hex') === agent[platform]) return file;
    }
    await fs.unlink(file);
  }
  try {
    await downloadAgent({...options, id, agent, platform, report, signal, file:partial});
    await fs.rename(partial, file);
    return file;
  } finally { await fs.rm(partial, {force:true}).catch(()=>{}); }
}

function extractionReporter(report) {
  let tail = '', previous = 0;
  return chunk => {
    const lines = (tail + chunk).split(/\r?\n/);
    tail = lines.pop().slice(-128);
    for (const line of lines) {
      const match = /^EDITORLM_EXTRACT (\d{1,7}) (\d{1,7}) (\d{1,7})$/.exec(line);
      if (!match) continue;
      const [files, processed, total] = match.slice(1).map(Number);
      if (processed <= previous || files > processed || processed > total) continue;
      previous = processed;
      report(files, Math.min(99, Math.floor(processed * 100 / total)));
    }
  };
}

async function readCatalog(catalog, platform) {
  const rows = JSON.parse(await fs.readFile(catalog, 'utf8'));
  if (!['windows','macos'].includes(platform) || !Array.isArray(rows) || rows.length !== primaryIds.length) throw Error('agent_catalog');
  for (const id of primaryIds) {
    const agent = rows.find(row => row.id === id);
    if (!agent || !/^\d+\.\d+\.\d+$/.test(agent.version) || !/^[0-9a-f]{64}$/.test(agent[platform]) ||
        (agent.windowsEngineSha256 !== undefined && (id !== 'openai.chatgpt' || typeof agent.windowsEngineSha256 !== 'string' ||
            !/^[0-9a-f]{64}$/.test(agent.windowsEngineSha256)))) throw Error('agent_catalog');
  }
  if (audio.id !== 'openai.codex-audio' || !/^\d+\.\d+\.\d+$/.test(audio.version) || !/^[0-9a-f]{64}$/.test(audio.sha256)) throw Error('agent_catalog');
  return [...rows, {...audio, [platform]:audio.sha256}];
}

async function prepareAgents(options) {
  const {appRoot, executable, extensions, userData, catalog, platform, report, signal, selected} = options;
  let {ids = primaryIds} = options;
  const rows = await readCatalog(catalog, platform);
  // Settings can request the pair used by Windows. On a selected Mac
  // profile the verified Codex manifest decides whether audio is required.
  let needsAudio = false;
  const inspectCodex = platform === 'macos' && selected && ids.includes('openai.chatgpt')
    ? required => { needsAudio = required; } : undefined;
  if (inspectCodex) ids = ids.filter(id => id !== audio.id);
  if (Array.isArray(ids) && !ids.length) return;
  const target = platform === 'windows' ? 'win32-x64' : 'darwin-arm64';
  // The CLI shares a single extensions.json. Never use two writers.
  const initial = await readExtensions(extensions);
  let installing = Promise.resolve();
  const results = await Promise.allSettled(ids.map(async id => {
    const agent = rows.find(row => row.id === id);
    if (!agent) throw Error('agent_catalog');
    const complete = records => registered(extensions, records, id, id === audio.id ? undefined : agent.version, platform, inspectCodex);
    const ready = () => {
      if (id === 'openai.chatgpt' && needsAudio) report('Codex Audio', 'required');
      report(providers[id], 'ready');
    };
    let stage = 'registration', started = Date.now();
    try {
      const installed = await complete(initial);
      if (installed) {
        if (await pendingEngine(agent, platform, userData)) {
          await checkEngine({agent,location:installed,executable,extensions,report,signal});
          const folder = await cacheFolder(userData,id,false);
          await recoverExtractions(folder,extensions);
          await fs.unlink(path.join(folder,id+'.vsix')).catch(()=>{});
        }
        ready();
        return;
      }
      stage = 'download'; started = Date.now();
      const file = await verifiedPackage({userData,id,agent,target,platform,report,signal});
      const install = installing.then(async () => {
        signal?.throwIfAborted();
        stage = 'install'; started = Date.now();
        const folder = path.dirname(file);
        await recoverExtractions(folder, extensions);
        signal?.throwIfAborted();
        const ticket = randomBytes(12).toString('hex');
        const receipt = path.join(folder, 'stage-' + ticket + '.pending');
        await fs.writeFile(receipt, 'EditorLM VSIX 1', {flag:'wx',mode:0o600});
        report(providers[id], 'installing');
        const env = {...process.env, ELECTRON_RUN_AS_NODE:'1', EDITORLM_INSTALL_PROGRESS:'1',
          EDITORLM_INSTALL_TICKET:ticket,
          EDITORLM_VERIFIED_CODEX:id === 'openai.chatgpt' && platform === 'windows' ? '1' : '0'};
        delete env.VSCODE_IPC_HOOK_CLI;
        const job = execute(executable, [path.join(appRoot, 'out', 'cli.js'), '--user-data-dir', userData, '--extensions-dir', extensions,
          '--install-extension', file, '--do-not-include-pack-dependencies', '--force'], {env, timeout:installTimeout, windowsHide:true, signal});
        job.child.stdout.on('data', extractionReporter((files, percent) => report(providers[id], 'extracting', files, percent)));
        try { await job; }
        catch (error) {
          // On shutdown the OS may end us too. The ticket survives for retry.
          await recoverExtractions(folder, extensions).catch(()=>{});
          throw error;
        }
        stage = 'registration';
        const location = await complete(await readExtensions(extensions));
        if (!location) throw Error('agent_registration');
        if (checksEngine(agent, platform)) await checkEngine({agent,location,executable,extensions,report,signal});
        await fs.unlink(receipt).catch(()=>{});
        await fs.unlink(file).catch(()=>{});
        ready();
      });
      installing = install.catch(() => {});
      await install;
    } catch (error) {
      // Never persist provider output, request URLs, local paths or credentials.
      const known = new Set(['agent_store','agent_size','agent_checksum','agent_registration','agent_engine_timeout','agent_manifest_invalid','agent_registry_invalid','agent_incomplete','agent_write_denied']);
      const reason = storageFailure(error) || (known.has(error.message) ? error.message : stage === 'install'
        ? (error.killed ? 'agent_install_timeout' : 'agent_install_exit')
        : stage === 'registration' ? 'agent_registration'
        : (error.name === 'TimeoutError' ? 'agent_download_timeout' : 'agent_download_network'));
      const failure = {schema:1, agent:id, stage, reason, elapsedMs:Date.now()-started, time:Math.floor(Date.now()/1000)};
      throw Object.assign(Error(reason), {preparation:failure});
    }
  }));
  const failed = results.find(result => result.status === 'rejected');
  const evidence = path.join(userData, 'agent-preparation-failure.json');
  if (failed) {
    if (failed.reason?.preparation && !signal?.aborted) {
      try {
        await fs.mkdir(userData, {recursive:true, mode:0o700});
        await fs.writeFile(evidence, JSON.stringify(failed.reason.preparation)+'\n', {mode:0o600});
      } catch { /* A full or read-only disk should not hide the original failure. */ }
    }
    throw failed.reason;
  }
  // Wait for every writer of extensions.json to close before adding a dependency.
  if (needsAudio) await prepareAgents({...options, ids:[audio.id]});
  if (ids === primaryIds) await fs.rm(evidence, {force:true}).catch(()=>{});
}

// A mismatched installed provider must be repaired before the extension host
// can see it. Only genuinely absent extensions can be added to a live window.
async function planAgents(options, selection, selected) {
  const {extensions, catalog, platform} = options;
  const rows = await readCatalog(catalog,platform);
  // The bundled provider does not use the downloaded extension registry.
  if (selected?.length === 1 && selected[0] === bundledId) return {first:bundledId,foreground:[],deferred:[]};
  const records = await readExtensions(extensions);
  const existing = primaryIds.filter(id => records.some(row => row?.identifier?.id === id));
  const first = selected?.[0] ?? ([...primaryIds, bundledId].includes(selection) ? selection : existing[0]);
  if (!first) return undefined;
  const foreground = [], deferred = [];
  let needsAudio = false;
  const inspectCodex = platform === 'macos' && selected ? required => { needsAudio = required; } : undefined;
  const ids = (inspectCodex ? primaryIds : [...primaryIds, audio.id]).filter(id => wantsPackage(selected, id));
  const ready = await settleLaunchChecks(ids.map(async id => {
    const agent = rows.find(row => row.id === id);
    return await registered(extensions, records, id, id === audio.id ? undefined : agent.version, platform, inspectCodex) &&
      !await pendingEngine(agent, platform, options.userData);
  }));
  if (needsAudio) {
    ids.push(audio.id);
    ready.push(await registered(extensions, records, audio.id, undefined, platform));
  }
  for (const [index, id] of ids.entries()) {
    if (ready[index]) options.report(providers[id], 'ready');
    else if (selected || id === first || existing.includes(id)) foreground.push(id);
    else deferred.push(id);
  }
  return {first,foreground,deferred};
}

function backgroundAgents(options, deferred, onFailure) {
  const state = new Map(deferred.map(id => [id, {id,phase:'queued'}]));
  const status = () => [...state.values()];
  let running, controller, paused = false;
  async function work(signal) {
    for (const id of deferred) {
      if (signal.aborted) return;
      if (state.get(id).phase === 'ready') continue;
      try {
        await prepareAgents({...options,signal,ids:[id],report(_name,phase,received,total) {
          if (!signal.aborted) state.set(id, {id,phase,received,total});
        }});
      } catch (error) {
        if (signal.aborted) return;
        state.set(id,{id,phase:'failed',reason:error.preparation?.reason});
        onFailure(error?.preparation?.reason);
      }
    }
    if (status().every(item => item.phase === 'ready')) {
      await fs.rm(path.join(options.userData, 'agent-preparation-failure.json'), {force:true}).catch(()=>{});
    }
  }
  function start() {
    paused = false;
    // A renewed lease must wait for the interrupted writer to release the
    // registry and partial file before starting another verified install.
    if (running && controller.signal.aborted) return running.then(() => paused ? undefined : start());
    if (!running) {
      controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
      for (const id of deferred) if (state.get(id).phase === 'failed') state.set(id,{id,phase:'queued'});
      running = work(signal).finally(()=>{running=undefined;});
    }
    return running;
  }
  return {status, start, pause() {
    paused = true;
    controller?.abort();
    for (const id of deferred) if (!['ready','failed'].includes(state.get(id).phase)) state.set(id, {id,phase:'queued'});
  }};
}
module.exports = {prepareAgents,settleLaunchChecks,bundledCopilotVersion,downloadAgent,preparationMessage,extractionReporter,planAgents,backgroundAgents};
