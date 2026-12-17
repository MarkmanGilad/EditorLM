// Run the child with its own temporary directory. Keep the log even if it exits early.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const reportKey = 'EDITORLM_TEST_REPORT';
const repo = path.resolve(__dirname, '..');
const dropbox = /[\\/][^\\/]*\bdropbox\b[^\\/]*(?:[\\/]|$)/i;

function reportDay(date) {
  // CI collects reports from the checkout. Only relocate Windows Dropbox runs.
  if (process.platform !== 'win32' || !dropbox.test(fs.realpathSync.native(repo))) {
    const day = path.join(repo, 'test-reports', date);
    fs.mkdirSync(day, { recursive: true });
    return day;
  }
  const local = process.env.LOCALAPPDATA;
  if (!local || !path.isAbsolute(local)) throw Error('Expected an absolute LOCALAPPDATA path');
  let dir = fs.realpathSync.native(local);
  // Check each existing parent before creating children, including junction targets.
  for (const part of ['EditorLM', 'Development', 'test-reports', date]) {
    if (dropbox.test(dir)) throw Error('Choose a local report folder outside Dropbox');
    const next = path.join(dir, part);
    fs.mkdirSync(next, { recursive: true });
    dir = fs.realpathSync.native(next);
  }
  if (dropbox.test(dir)) throw Error('Choose a local report folder outside Dropbox');
  return dir;
}

async function run(label, executable, args) {
  if (!executable || !/^[a-z0-9][a-z0-9-]*$/i.test(label)) throw Error('Expected a test name and a command');
  const now = new Date();
  const stamp = now.toISOString();
  const day = reportDay(stamp.slice(0, 10));
  const report = fs.mkdtempSync(path.join(day, stamp.slice(11, 19).replaceAll(':', '') + '-' + label + '-'));
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).stdout?.trim();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'elm-'));
  const logPath = path.join(scratch, 'run.log');
  console.error('Test report:', report);
  let code = 1;
  let finished = false;
  let fd;
  try {
    fd = fs.openSync(logPath, 'wx');
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (['TEMP', 'TMP', 'TMPDIR'].includes(key.toUpperCase())) delete env[key];
    }
    Object.assign(env, { TEMP: scratch, TMP: scratch, TMPDIR: scratch, [reportKey]: report });
    if (executable === 'npm-script') {
      if (!process.env.npm_execpath) throw Error('Invoke this test through npm');
      args = [process.env.npm_execpath, 'run', ...args.slice(0, 1), '--', ...args.slice(1)];
      executable = process.execPath;
    }
    const child = spawn(executable === 'node' ? process.execPath : executable, args, {
      env, stdio: ['inherit', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    let writeError;
    let interrupted;
    function stop(signal) {
      interrupted = signal;
      if (!child.pid || child.exitCode !== null) return;
      if (process.platform === 'win32') {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
    const onInt = () => stop('SIGINT');
    const onTerm = () => stop('SIGTERM');
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    try {
      for (const [stream, terminal] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        stream.on('data', chunk => {
          terminal.write(chunk);
          if (!writeError) {
            try { fs.writeFileSync(fd, chunk); } catch (error) { writeError = error; }
          }
        });
      }
      child.on('error', error => {
        console.error(error.message);
        try { fs.writeFileSync(fd, error.message + '\n'); } catch (err) { writeError = err; }
      });
      const [status, signal] = await new Promise(resolve => child.once('close', (...result) => resolve(result)));
      code = interrupted === 'SIGINT' ? 130 : interrupted === 'SIGTERM' ? 143 : status ?? (128 + (os.constants.signals[signal] || 0));
      if (code < 0) code = 1;
      if (writeError) throw writeError;
    } finally {
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
    }
    fs.closeSync(fd);
    fd = undefined;
    fs.copyFileSync(logPath, path.join(report, 'run.log'));
    fs.writeFileSync(path.join(report, 'result.json'), JSON.stringify({
      test: label, revision: revision || null, started: stamp, ended: new Date().toISOString(),
      exitCode: code, outcome: code === 0 ? 'passed' : 'failed', signal: interrupted || null,
    }, null, 2) + '\n');
    finished = true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    // A headless browser can release its profile handles after the process
    // exits on Windows. Retry individual entries, including hidden files.
    if (finished) await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    else console.error('Could not finish saving the report. Retained:', scratch);
  }
  return code;
}

// Direct invocation of a test script goes through the same supervisor as package scripts.
function superviseEntry(label) {
  if (process.env[reportKey]) return;
  const result = spawnSync(process.execPath, [__filename, label, process.execPath, ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

module.exports = { superviseEntry };
if (require.main === module) {
  run(...process.argv.slice(2, 4), process.argv.slice(4)).then(code => { process.exitCode = code; })
    .catch(error => { console.error(error); process.exitCode = 1; });
}
