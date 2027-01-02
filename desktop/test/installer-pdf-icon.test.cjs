'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const folder = 'resources/pdf-viewer/assets/pdf.js/web/images';
const installed = 'resources/app/extensions/editorlm/' + folder;
const oldName = 'toolbarButton-sidebarToggle.svg', newName = 'toolbarButton-viewsManagerToggle.svg';
const digest = '88098d3e47fd921122c5263dce50ee67c662c9cb65908be0481891dfe521a6c5';
const desktop = join(__dirname, '..');
const script = fs.readFileSync(join(desktop, 'windows-entry-point.iss'), 'utf8');
const code = script.slice(script.indexOf('// One PDF.js glyph'), script.indexOf('procedure CurStepChanged('));
// Checkout conversion can affect just the test input. The installer checks raw bytes only.
const fixture = Buffer.from(fs.readFileSync(join(desktop, '..', folder, newName), 'utf8').replaceAll('\r\n', '\n'));

test('the installer retires only the exact prior icon by verified handle after an upgrade', () => {
  assert.equal(fixture.length, 1560);
  assert.equal(createHash('sha256').update(fixture).digest('hex'), digest);
  assert.ok(code.includes("'\\" + installed.replaceAll('/', '\\') + "\\'"));
  for (const pin of [digest, oldName, newName]) assert.equal(code.split(pin).length, 2);
  assert.match(script, /ssInstall then begin\s+ViewerUpgrade := [\s\S]*?EditorLM Desktop[\s\S]*?EditorLM\.exe/);
  assert.match(script, /ssPostInstall then begin\s+if ViewerUpgrade then begin\s+try RetireViewerIcon\(ExpandConstant\('\{app\}'\)\)/);
  assert.match(code, /CheckedViewerIcon\(Previous, OldHandle\)[\s\S]*CheckedViewerIcon\(Current, NewHandle\)[\s\S]*MarkViewerFile\(OldHandle, 4, DeletePending, 1\)/);
  assert.doesNotMatch(code, /DeleteFile|DelTree|FindFirst|Exec\(|ShellExec|RegQuery|RegWrite/i);
  assert.doesNotMatch(fs.readFileSync(join(desktop, 'installer.iss'), 'utf8'), /\[InstallDelete\]/i);
});

const compiler = process.env.EDITORLM_TEST_ISCC;
// Exercise the actual Pascal routine, never the product installer. Explicit
// opt-in requires an isolated scripts/test-report.cjs scratch directory.
test('an isolated Inno probe preserves changed, linked, locked and unpaired files', {
  skip: process.platform !== 'win32' || !compiler || !process.env.EDITORLM_TEST_REPORT,
}, () => {
  const scratch = fs.realpathSync.native(tmpdir());
  assert.equal(scratch, resolve(tmpdir()));
  assert.match(scratch, /\\Temp\\elm-[a-z0-9]{6}$/i);
  assert.doesNotMatch(scratch, /dropbox|['{}\r\n]/i);
  const root = fs.mkdtempSync(join(scratch, 'icon-'));
  assert.equal(fs.realpathSync.native(root), root);
  const env = { SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR,
    PATH: join(process.env.SYSTEMROOT, 'System32'), TEMP: root, TMP: root, USERPROFILE: root,
    LOCALAPPDATA: root, APPDATA: root, ProgramData: root };
  const different = Buffer.from(fixture);
  different[0] ^= 1;
  const cases = ['ok', 'changed', 'wrong-size', 'missing-current', 'changed-current', 'missing-old', 'hardlink', 'junction', 'locked'];
  const file = (name, leaf) => join(root, name, installed, leaf);
  const redirected = join(root, 'redirected');
  const junction = join(root, 'junction', installed);
  fs.mkdirSync(redirected);
  fs.mkdirSync(join(junction, '..'), { recursive: true });
  fs.symlinkSync(redirected, junction, 'junction');
  try {
    for (const name of cases) {
      if (name !== 'junction') fs.mkdirSync(join(root, name, installed), { recursive: true });
      if (name !== 'missing-old') fs.writeFileSync(file(name, oldName),
        name === 'changed' ? different : name === 'wrong-size' ? fixture.subarray(1) : fixture);
      if (name !== 'missing-current') fs.writeFileSync(file(name, newName), name === 'changed-current' ? different : fixture);
      fs.writeFileSync(file(name, 'unchanged.svg'), fixture);
    }
    const alias = join(root, 'other.svg');
    fs.linkSync(file('hardlink', oldName), alias);
    const spec = join(root, 'probe.iss'), exe = join(root, 'probe.exe'), receipt = join(root, 'receipt.txt');
    const program = `[Setup]
AppName=IconCheck
AppId=IconCheck-${process.pid}
AppVersion=1
CreateAppDir=no
PrivilegesRequired=lowest
Uninstallable=no
CreateUninstallRegKey=no
UsePreviousLanguage=no
UsePreviousPrivileges=no
UsePreviousAppDir=no
UsePreviousGroup=no
UsePreviousTasks=no
UsePreviousSetupType=no
UsePreviousUserInfo=no
CloseApplications=no
RestartApplications=no
ShowLanguageDialog=no
DisableStartupPrompt=yes
OutputBaseFilename=probe
OutputDir=.
[Code]
${code}
function InitializeSetup: Boolean;
var Lock: THandle;
begin
  Result := False;
  if CompareText(ExpandConstant('{srcexe}'), '${exe}') <> 0 then Exit;
  Lock := OpenViewerFile('${file('locked', oldName)}', $81, 0, 0, 3, $00200000, 0);
  if Lock = THandle(-1) then Exit;
  try
    ${cases.map(name => "RetireViewerIcon('" + join(root, name) + "');").join('\n    ')}
  finally CloseViewerFile(Lock); end;
  SaveStringToFile('${receipt}', 'checked', False);
end;
`;
    fs.writeFileSync(spec, '\ufeff' + program);
    const invoke = (file, args) => spawnSync(file, args, { cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 30000 });
    const compiled = invoke(compiler, [spec]);
    assert.ifError(compiled.error);
    assert.equal(compiled.status, 0, compiled.stderr);
    const observed = invoke(exe, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-']);
    assert.ifError(observed.error);
    assert.equal(observed.status, 1, 'InitializeSetup must stop before installing anything');
    assert.equal(fs.readFileSync(receipt, 'ascii'), 'checked');
    for (const name of cases) {
      if (name === 'ok' || name === 'missing-old') assert.equal(fs.existsSync(file(name, oldName)), false, name);
      else assert.deepEqual(fs.readFileSync(file(name, oldName)), name === 'changed' ? different :
        name === 'wrong-size' ? fixture.subarray(1) : fixture, name);
      if (name !== 'missing-current') assert.deepEqual(fs.readFileSync(file(name, newName)),
        name === 'changed-current' ? different : fixture, name);
      assert.deepEqual(fs.readFileSync(file(name, 'unchanged.svg')), fixture);
    }
    assert.deepEqual(fs.readFileSync(alias), fixture);
    console.log('Verified isolated icon cases', cases.join(', '));
  } finally {
    assert.ok(fs.lstatSync(junction).isSymbolicLink());
    assert.equal(fs.realpathSync.native(junction), redirected);
    fs.unlinkSync(junction);
    // scripts/test-report.cjs removes the verified scratch tree after recording the run.
  }
});
