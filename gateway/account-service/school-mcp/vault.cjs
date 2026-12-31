'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { execFile } = require('node:child_process');

// Secrets travel through anonymous pipes, never argv, environment, or logs.
// Do not surface child errors: they can include sensitive diagnostic output.
function run(file, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      windowsHide: true, timeout: 20000, maxBuffer: 65536, encoding: 'utf8'
    }, (error, stdout) => {
      if (error) {
        const failure = Error('native storage unavailable');
        failure.code = error.code;
        reject(failure);
      } else resolve(stdout.trim());
    });
    child.stdin.on('error', () => reject(Error('native storage unavailable')));
    child.stdin.end(input);
  });
}

function validate(site) {
  if (!['mashov','webtop'].includes(site)) throw Error('invalid portal');
}
function encode(site, credentials) {
  validate(site);
  const {username, password, semel} = credentials;
  return Buffer.from(JSON.stringify({ site, username, password, semel }), 'utf8').toString('base64');
}
function decode(site, data) {
  const entry = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
  if (entry.site !== site || typeof entry.username !== 'string' || typeof entry.password !== 'string')
    throw Error('invalid credentials');
  delete entry.site;
  return entry;
}

function windowsVault(folder, execute, scope = '') {
  const root = folder ?? path.join(process.env.LOCALAPPDATA, 'EditorLM', 'School');
  if (!path.isAbsolute(root) || root.startsWith('\\\\')) throw Error('local');
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  function filename(site) {
    validate(site);
    return path.join(root, site + scope + '.dpapi');
  }
  async function transform(site, operation, input) {
    validate(site);
    const script = [
      "$ErrorActionPreference='Stop'",
      'Add-Type -AssemblyName System.Security',
      '$data=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
      "$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser",
      "$entropy=[Text.Encoding]::UTF8.GetBytes('EditorLM.School." + site + scope + "')",
      '$result=[Security.Cryptography.ProtectedData]::' + operation + '($data,$entropy,$scope)',
      '[Console]::Out.Write([Convert]::ToBase64String($result))'
    ].join(';');
    const value = await execute(exe, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], input);
    if (!value || Buffer.from(value, 'base64').toString('base64') !== value) throw Error('invalid DPAPI result');
    return value;
  }
  return {
    exists(site) { return fs.existsSync(filename(site)); },
    async store(site, credentials) {
      const file = filename(site);
      const value = await transform(site, 'Protect', encode(site, credentials));
      fs.mkdirSync(root, {recursive:true,mode:0o700});
      fs.writeFileSync(file, Buffer.from(value,'base64'), {flag:'wx',mode:0o600});
    },
    async read(site) {
      const file = filename(site);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || !stat.size || stat.size > 16384) throw Error('invalid file');
      return decode(site, await transform(site, 'Unprotect', fs.readFileSync(file).toString('base64')));
    },
    remove(site) { fs.unlinkSync(filename(site)); }
  };
}

// Use a local generic password item. Only fixed identifiers and base64 enter
// the security command parser. Do not use -A, -U or a password on the command line.
function macVault(execute, service) {
  if (!/^[a-zA-Z0-9.-]{1,100}$/.test(service)) throw Error('invalid service');
  const exe = '/usr/bin/security';
  function args(site) {
    validate(site);
    return ['-s',service,'-a',site];
  }
  return {
    async exists(site) {
      try {
        await execute(exe, ['find-generic-password', ...args(site)]);
        return true;
      } catch (error) {
        if (error.code === 44) return false; // errSecItemNotFound
        throw error;
      }
    },
    async store(site, credentials) {
      const data = encode(site, credentials);
      const command = ['add-generic-password', ...args(site), '-w', data].join(' ') + '\n';
      if (command.length >= 4096) throw Error('credentials too long');
      await execute(exe, ['-i'], command);
      if (!await this.exists(site)) throw Error('Keychain save failed');
    },
    async read(site) {
      return decode(site, await execute(exe, ['find-generic-password', ...args(site), '-w']));
    },
    async remove(site) {
      await execute(exe, ['delete-generic-password', ...args(site)]);
    }
  };
}

function vault(folder, { platform = process.platform, execute = run, service = 'com.editorlm.school-mcp' } = {}) {
  if (platform === 'win32') return windowsVault(folder, execute);
  if (platform === 'darwin') return macVault(execute, service);
  throw Error('unsupported platform');
}
// A Desktop login can change within the same OS profile. Never read, modify or
// delete another account's entry, including unscoped standalone credentials.
// The host supplies a non-secret account ID. No session or bearer token is read.
function schoolVault({env = process.env, folder, platform = process.platform, execute = run} = {}) {
  const owner = env.EDITORLM_DESKTOP_OWNER;
  if (typeof owner !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(owner)) {
    // No unscoped fallback, including in a copied directory.
    const unavailable = async () => { throw Error('account unavailable'); };
    return {exists:unavailable, read:unavailable, store:unavailable, remove:unavailable};
  }
  const scope = '.' + createHash('sha256').update('EditorLM.School.Desktop\0' + owner).digest('hex');
  if (platform === 'win32') return windowsVault(folder, execute, scope);
  return vault(folder, {platform, execute, service:'com.editorlm.school-mcp' + scope});
}
module.exports = { vault, schoolVault };
