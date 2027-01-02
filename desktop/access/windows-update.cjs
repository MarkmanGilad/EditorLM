'use strict';
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {waitForUpdateStep} = require('./manual-update.cjs');

// Keep the time spent re-reading a large download separate from the time
// Windows needs to display its prompt and the user needs to answer it.
const verificationMs = 180000;
const waitingMs = 10000;
// Windows can keep Process.Start pending for a large file even after
// the user answers the shell prompt. Return immediately on success or cancel.
const handoffMs = 180000;

// This is a command-line boundary. Only literal switches for the languages
// built into Setup may enter the command. Older callers leave it unchanged.
const setupLanguage = new Map([
  ['en', ' /LANG=en'], ['fr', ' /LANG=fr'], ['es', ' /LANG=es'],
  ['ar', ' /LANG=ar'], ['he', ' /LANG=he']
]);

// The user has confirmed "Save, quit and install". Keep the Windows shell and
// downloaded-file checks. The regular Inno progress and error UI stays visible.
// No project, user name or path is interpolated in the PowerShell program.
const launch = locale => [
  "$ErrorActionPreference = 'Stop'",
  '$file = $env:EDITORLM_APPROVED_INSTALLER',
  '$expected = $env:EDITORLM_APPROVED_DIGEST',
  '$owner = $env:EDITORLM_UPDATE_OWNER',
  '$env:EDITORLM_APPROVED_INSTALLER = $null',
  '$env:EDITORLM_APPROVED_DIGEST = $null',
  '$env:EDITORLM_UPDATE_OWNER = $null',
  // Windows PowerShell can inherit an incompatible module path from pwsh.
  // Use only .NET, keeping the same file read-locked through shell launch.
  '$stream = [System.IO.FileStream]::new($file, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read, 1048576, [System.IO.FileOptions]::SequentialScan)',
  'try {',
  '$sha = [System.Security.Cryptography.SHA256]::Create()',
  "try { $actual = [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $sha.Dispose() }",
  "if ($actual -ne $expected) { throw 'Installer changed after confirmation' }",
  '$info = [System.Diagnostics.ProcessStartInfo]::new()',
  '$info.FileName = $file',
  `$info.Arguments = '/SILENT /NORESTART /SP- /EDITORLMUPDATE=1${setupLanguage.get(locale) || ''}'`,
  '$info.UseShellExecute = $true',
  // The helper has no console window. Give Windows the visible update
  // window as the owner for shell dialogs, leaving all OS checks intact.
  'if ($owner) {',
  '  $info.ErrorDialogParentHandle = [IntPtr]::new([long]$owner)',
  '  $info.ErrorDialog = $true',
  '}',
  // Only fixed status messages cross stdout. In particular, do not send
  // the path, arguments or exception details to the renderer.
  "[Console]::Out.WriteLine('verified')",
  'try {',
  "  if (-not [System.Diagnostics.Process]::Start($info)) { throw 'Installer did not start' }",
  '} catch {',
  '  $cause = $_.Exception.GetBaseException()',
  '  if ($cause -is [System.ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) { exit 1223 }',
  '  throw',
  '}',
  "[Console]::Out.WriteLine('started')",
  '} finally { $stream.Dispose() }',
].join('\n');

async function runLauncher(exe, args, options, verified) {
  const child = promisify(execFile)(exe, args, options);
  // stdout can be split at any byte. Wait for the complete marker.
  let status = '';
  child.child.stdout?.on('data', part => {
    status += part;
    if (/^verified\r?\n/.test(status)) verified();
  });
  const {stdout} = await child;
  if (!/^verified\r?\nstarted\r?\n$/.test(stdout)) throw Error('Windows did not confirm installer launch');
}

async function openWindowsUpdate(file, sha256, {signal, owner, locale, onOpening, onWaiting} = {}, execute = runLauncher) {
  if (!path.win32.isAbsolute(file) || !/^EditorLM-Setup-\d+\.\d+\.\d+\.exe$/.test(path.win32.basename(file)) ||
      !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Unexpected update file');
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  signal?.throwIfAborted();
  const deadline = new AbortController();
  const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const handle = owner?.length === 8 ? owner.readBigInt64LE() : owner?.length === 4 ? owner.readInt32LE() : 0;
  let opening = false, hint;
  let timer = setTimeout(() => deadline.abort(Error('Installer verification timed out')), verificationMs);
  function verified() {
    if (opening || stop.aborted) return;
    opening = true;
    clearTimeout(timer);
    const waitUntil = Date.now() + handoffMs;
    timer = setTimeout(() => deadline.abort(new DOMException('No Windows response', 'TimeoutError')), handoffMs);
    if (onWaiting) hint = setTimeout(() => { if (!stop.aborted) onWaiting(waitUntil); }, waitingMs);
    onOpening?.(waitUntil);
  }
  try {
    // Only this short-lived helper belongs to us. Never stop Setup, the
    // editor, or any Windows process, and never retry a launch automatically.
    await waitForUpdateStep(stop, execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', launch(locale)], {
      windowsHide:true, signal:stop,
      env:{...process.env, EDITORLM_APPROVED_INSTALLER:file, EDITORLM_APPROVED_DIGEST:sha256,
        EDITORLM_UPDATE_OWNER:handle ? String(handle) : ''}
    }, verified));
    stop.throwIfAborted();
    return true;
  } catch (error) {
    if (stop.aborted) throw stop.reason;
    if (opening && error.code === 1223) return false; // ERROR_CANCELLED
    throw error;
  } finally {
    clearTimeout(timer);
    clearTimeout(hint);
  }
}
module.exports = {openWindowsUpdate};
