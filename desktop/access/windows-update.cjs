'use strict';
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');

// The user has confirmed "Save, quit and install". Keep the Windows shell and
// downloaded-file checks. The regular Inno progress and error UI stays visible.
// No project, user name or path is interpolated in the PowerShell program.
const launch = [
  "$ErrorActionPreference = 'Stop'",
  '$file = $env:EDITORLM_APPROVED_INSTALLER',
  '$expected = $env:EDITORLM_APPROVED_DIGEST',
  '$env:EDITORLM_APPROVED_INSTALLER = $null',
  '$env:EDITORLM_APPROVED_DIGEST = $null',
  // Windows PowerShell can inherit an incompatible module path from pwsh.
  // Use only .NET, keeping the same file read-locked through shell launch.
  '$stream = [System.IO.File]::OpenRead($file)',
  'try {',
  '$sha = [System.Security.Cryptography.SHA256]::Create()',
  "try { $actual = [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $sha.Dispose() }",
  "if ($actual -ne $expected) { throw 'Installer changed after confirmation' }",
  '$info = [System.Diagnostics.ProcessStartInfo]::new()',
  '$info.FileName = $file',
  "$info.Arguments = '/SILENT /NORESTART /SP- /EDITORLMUPDATE=1'",
  '$info.UseShellExecute = $true',
  "if (-not [System.Diagnostics.Process]::Start($info)) { throw 'Installer did not start' }",
  '} finally { $stream.Dispose() }',
].join('\n');

async function openWindowsUpdate(file, sha256, execute = promisify(execFile)) {
  if (!path.win32.isAbsolute(file) || !/^EditorLM-Setup-\d+\.\d+\.\d+\.exe$/.test(path.win32.basename(file)) ||
      !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Unexpected update file');
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', launch], {
    windowsHide:true, env:{...process.env, EDITORLM_APPROVED_INSTALLER:file, EDITORLM_APPROVED_DIGEST:sha256}
  });
}
module.exports = {openWindowsUpdate};
