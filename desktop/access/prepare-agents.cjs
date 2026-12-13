'use strict';
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const {setTimeout:delay} = require('node:timers/promises');
const path = require('node:path');
const os = require('node:os');
const execute = promisify(execFile);
const installTimeout = 15 * 60000;
const providers = {'openai.chatgpt':'Codex', 'anthropic.claude-code':'Claude Code'};

function storageFailure(error) {
  if (['ENOSPC','EDQUOT'].includes(error?.code)) return 'agent_disk_full';
  if (['EACCES','EPERM','EROFS'].includes(error?.code)) return 'agent_write_denied';
}

function preparationMessage(error) {
  const reason = error?.preparation?.reason || storageFailure(error) || error?.message;
  switch (reason) {
    case 'agent_disk_full': return 'אין מספיק מקום בכונן. יש לפנות מקום וללחוץ על ״נסה שוב״.';
    case 'agent_write_denied': return 'אין הרשאה לשמור את קובצי ההתקנה. יש לבדוק את הרשאות הכתיבה ולנסות שוב.';
    case 'agent_size': case 'agent_checksum': return 'אימות קובץ ההתקנה נכשל. לחיצה על ״נסה שוב״ תוריד אותו מחדש.';
    case 'agent_store': return 'חנות ההרחבות לא סיפקה את הקובץ. אפשר לנסות שוב בעוד כמה דקות.';
    case 'agent_download_network': case 'agent_download_timeout': case 'agent_incomplete':
      return 'ההורדה נקטעה. יש לבדוק את החיבור לאינטרנט וללחוץ על ״נסה שוב״.';
    case 'agent_install_timeout': return 'התקנת הסוכן לא הסתיימה בזמן. אפשר לנסות שוב.';
    case 'agent_install_exit': case 'agent_registration': return 'ההתקנה לא הושלמה. אם ניסיון נוסף נכשל, אפשר לשלוח דוח אבחון.';
    default: return 'הכנת הסוכנים לא הושלמה. אם התקלה חוזרת, אפשר לשלוח דוח אבחון.';
  }
}

async function readExtensions(extensions) {
  try {
    const records = JSON.parse(await fs.readFile(path.join(extensions, 'extensions.json'), 'utf8'));
    return Array.isArray(records) ? records : [];
  } catch { return []; }
}

async function registered(extensions, records, id, version) {
  try {
    const row = records.find(item => item.identifier?.id === id && (!version || item.version === version));
    if (!row || typeof row.relativeLocation !== 'string' || path.basename(row.relativeLocation) !== row.relativeLocation) return false;
    const manifest = JSON.parse(await fs.readFile(path.join(extensions, row.relativeLocation, 'package.json'), 'utf8'));
    if ((manifest.publisher + '.' + manifest.name).toLowerCase() !== id || manifest.version !== row.version) return false;
    if (manifest.main) await fs.access(path.join(extensions, row.relativeLocation, manifest.main));
    return true;
  } catch { return false; }
}

// Provider VSIXs are hundreds of MB. Resume a known-length interrupted file
// only within this attempt, and always verify the complete catalog digest.
async function downloadAgent({id,agent,file,target,platform,report}) {
  const url = 'https://open-vsx.org/api/' + id.replace('.', '/') + '/' + target + '/' + agent.version + '/file/' + id + '-' + agent.version + '@' + target + '.vsix';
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
          signal:AbortSignal.any([idle.signal,AbortSignal.timeout(30*60000)])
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
        if (attempt || ['agent_checksum','agent_size'].includes(error.message) ||
            storageFailure(error) ||
            error.message === 'agent_store' && !error.retryable) throw error;
        report(providers[id], 'retrying', bytes, total);
      } finally {clearTimeout(timer);idle.abort();}
      await delay(750);
    }
  } finally { await output.close(); }
}

async function prepareAgents({appRoot, executable, extensions, userData, catalog, platform, report}) {
  const rows = JSON.parse(await fs.readFile(catalog, 'utf8'));
  const ids = Object.keys(providers);
  if (!['windows','macos'].includes(platform) || !Array.isArray(rows) || rows.length !== ids.length) throw Error('agent_catalog');
  const target = platform === 'windows' ? 'win32-x64' : 'darwin-arm64';
  for (const id of ids) {
    const agent = rows.find(row => row.id === id);
    if (!agent || !/^\d+\.\d+\.\d+$/.test(agent.version) || !/^[0-9a-f]{64}$/.test(agent[platform])) throw Error('agent_catalog');
  }
  // The downloads are independent, but the installation CLI shares a single
  // extensions.json. Allow at most one writer, even when both finish together.
  const initial = await readExtensions(extensions);
  let installing = Promise.resolve();
  const results = await Promise.allSettled(ids.map(async id => {
    const agent = rows.find(row => row.id === id);
    const complete = async records => (await Promise.all([registered(extensions, records, id, agent.version),
      id !== 'openai.chatgpt' || registered(extensions, records, 'openai.codex-audio')])).every(Boolean);
    if (await complete(initial)) { report(providers[id], 'ready'); return; }
    let folder, stage = 'download', started = Date.now();
    try {
      folder = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-agent-'));
      const file = path.join(folder, id + '.vsix');
      await downloadAgent({id,agent,file,target,platform,report});
      const install = installing.then(async () => {
        stage = 'install'; started = Date.now();
        report(providers[id], 'installing');
        const env = {...process.env, ELECTRON_RUN_AS_NODE:'1'};
        delete env.VSCODE_IPC_HOOK_CLI;
        await execute(executable, [path.join(appRoot, 'out', 'cli.js'), '--user-data-dir', userData, '--extensions-dir', extensions,
          '--install-extension', file, '--force'], {env, timeout:installTimeout, windowsHide:true});
        stage = 'registration';
        if (!await complete(await readExtensions(extensions))) throw Error('agent_registration');
        report(providers[id], 'ready');
      });
      installing = install.catch(() => {});
      await install;
    } catch (error) {
      // Never persist provider output, request URLs, local paths or credentials.
      const known = new Set(['agent_store','agent_size','agent_checksum','agent_registration','agent_incomplete']);
      const reason = storageFailure(error) || (known.has(error.message) ? error.message : stage === 'install'
        ? (error.killed ? 'agent_install_timeout' : 'agent_install_exit')
        : (error.name === 'TimeoutError' ? 'agent_download_timeout' : 'agent_download_network'));
      const failure = {schema:1, agent:id, stage, reason, elapsedMs:Date.now()-started, time:Math.floor(Date.now()/1000)};
      throw Object.assign(Error(reason), {preparation:failure});
    } finally { if (folder) await fs.rm(folder, {recursive:true, force:true, maxRetries:5, retryDelay:250}).catch(() => {}); }
  }));
  const failed = results.find(result => result.status === 'rejected');
  const evidence = path.join(userData, 'agent-preparation-failure.json');
  if (failed) {
    if (failed.reason?.preparation) {
      try {
        await fs.mkdir(userData, {recursive:true, mode:0o700});
        await fs.writeFile(evidence, JSON.stringify(failed.reason.preparation)+'\n', {mode:0o600});
      } catch { /* A full or read-only disk should not hide the original failure. */ }
    }
    throw failed.reason;
  }
  await fs.rm(evidence, {force:true}).catch(()=>{});
}
module.exports = {prepareAgents,downloadAgent,preparationMessage};
