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
  'Remove-Item Env:EDITORLM_APPROVED_INSTALLER, Env:EDITORLM_APPROVED_DIGEST',
  "if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw 'Installer changed after confirmation' }",
  '$info = New-Object System.Diagnostics.ProcessStartInfo',
  '$info.FileName = $file',
  "$info.Arguments = '/SILENT /NORESTART /SP- /EDITORLMUPDATE=1'",
  '$info.UseShellExecute = $true',
  "if (-not [System.Diagnostics.Process]::Start($info)) { throw 'Installer did not start' }",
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
