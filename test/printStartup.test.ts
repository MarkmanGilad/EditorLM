import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { runInNewContext } from "node:vm";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
const { guardSettingsWrite, preparePrint, locateProfilePrint, findReusablePrint } = createRequire(__filename)(resolve("installer/prepare-print.cjs"));

test("Print discovers shared registered copies before download, preserving profile isolation", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-reuse-"));
  const user = join(root, "User"), extensions = join(root, "extensions");
  const profileFile = join(user, "profiles", "editorlm", "extensions.json");
  const registry = join(user, "globalStorage", "storage.json");
  const sharedFile = join(extensions, "extensions.json");
  const directory = join(extensions, "pdconsec.vscode-print-1.7.0");
  const entry = { identifier: { id: "pdconsec.vscode-print" }, version: "1.7.0", relativeLocation: "pdconsec.vscode-print-1.7.0" };
  const invoke = () => spawnSync(process.execPath, ["installer/prepare-print.cjs", "--reuse-profile", user, "EditorLM", extensions], { encoding: "utf8", windowsHide: true });
  try {
    await mkdir(join(user, "profiles", "editorlm"), { recursive: true });
    await mkdir(join(user, "globalStorage"), { recursive: true });
    await mkdir(join(directory, "dist"), { recursive: true });
    await writeFile(registry, JSON.stringify({ userDataProfiles: [{ name: "Agents", location: "builtin/agents", useDefaultFlags: { extensions: true } }, { name: "EditorLM", location: "editorlm" }] }));
    await writeFile(join(directory, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.7.0", main: "./dist/extension.js" }));
    await writeFile(join(directory, "dist/extension.js"), "future fixture code");
    await writeFile(sharedFile, "[]");
    // A directory alone is not evidence of an installed, registered extension.
    assert.equal(findReusablePrint(user, "EditorLM", extensions), undefined);
    assert.equal(invoke().status, 3);
    await writeFile(sharedFile, JSON.stringify([entry]));
    assert.deepEqual(findReusablePrint(user, "EditorLM", extensions), { directory, registered: false, version: "1.7.0" });
    assert.equal(JSON.parse(invoke().stdout).registered, false);
    await assert.rejects(readFile(profileFile), { code: "ENOENT" });
    await writeFile(profileFile, JSON.stringify([entry]));
    assert.equal(findReusablePrint(user, "EditorLM", extensions).registered, true);
    const before = await readFile(profileFile, "utf8");
    assert.equal(invoke().status, 0);
    assert.equal(await readFile(profileFile, "utf8"), before);
    // A broken target registration cannot silently fall back to another profile.
    await writeFile(profileFile, JSON.stringify([{ ...entry, version: "1.8.0" }]));
    assert.throws(() => findReusablePrint(user, "EditorLM", extensions), /manifest_mismatch/);
    assert.equal(invoke().status, 1);
    await writeFile(profileFile, "[]");
    await writeFile(sharedFile, JSON.stringify([entry, entry]));
    assert.throws(() => findReusablePrint(user, "EditorLM", extensions), /extension_missing_or_ambiguous/);
    // A registered 1.6.0 with unknown bytes is a failure, never a reinstall hint.
    await writeFile(sharedFile, JSON.stringify([{ ...entry, version: "1.6.0" }]));
    await writeFile(join(directory, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0", main: "./dist/extension.js" }));
    const corrupt = invoke();
    assert.equal(corrupt.status, 1);
    assert.match(corrupt.stderr, /integrity_mismatch/);
    assert.equal(await readFile(join(directory, "dist/extension.js"), "utf8"), "future fixture code");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Print reuse short-circuits staging and validation failures never start a download", { skip: process.platform !== "win32" }, () => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", String.raw`
$ErrorActionPreference='Stop'
$source=Get-Content -Raw -LiteralPath 'installer/Install-EditorLM.ps1'
$start=$source.IndexOf('function Install-PreparedPrint(')
$end=$source.IndexOf('function Use-ExistingProfilePrint(', $start)
Invoke-Expression $source.Substring($start,$end-$start)
function Use-ExistingProfilePrint { return $true }
function New-Item { throw 'staging created' }
function Start-VsCodeCliProcess { throw 'download started' }
Install-PreparedPrint code
function Use-ExistingProfilePrint { throw 'invalid existing payload' }
try { Install-PreparedPrint code;throw 'unexpected success' }
catch { if($_.Exception.Message -ne 'invalid existing payload'){throw} }
function Use-ExistingProfilePrint { return $false }
try { Install-PreparedPrint code;throw 'unexpected success' }
catch { if($_.Exception.Message -ne 'staging created'){throw} }
Write-Output 'early-reuse-passed'
`], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /early-reuse-passed/);
});

test("macOS Print reuse registers the exact existing version and propagates failures", async () => {
  const source = (await readFile("installer/macos/Install-EditorLM.command", "utf8")).replace(/\r\n/g, "\n");
  const start = source.indexOf("use_existing_profile_print() {");
  const end = source.indexOf("verify_profile_extension_version() {", start);
  assert.ok(start >= 0 && end > start);
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-shell-"));
  try {
    await mkdir(join(root, "runtime/node"), { recursive: true });
    await writeFile(join(root, "runtime/node/node"), String.raw`#!/usr/bin/env bash
if [[ "$2" == "--profile" ]]; then exit 0; fi
printf '{"registered":%s,"version":"1.6.0"}\n' "$PRINT_REGISTERED"
exit "$PRINT_RESULT"
`, { mode: 0o700 });
    const program = `set -e
APP_SUPPORT_ROOT="$(cd "$(dirname "$0")" && pwd)"
SCRIPT_DIR=fixture; PRINT_USER_ROOT=fixture; PRINT_EXTENSIONS_ROOT=fixture; EDITORLM_PROFILE=EditorLM
RUNTIME_PYTHON=python
export PRINT_REGISTERED=false PRINT_RESULT=0
${source.slice(start, end)}
install_profile_extension() {
 [[ "$2" == pdconsec.vscode-print@1.6.0 && "$4" == reuse ]] || return 1
 echo attached >> "$APP_SUPPORT_ROOT/calls"
}
verify_profile_extension_version() { return 0; }
use_existing_profile_print code
[[ $(wc -l < "$APP_SUPPORT_ROOT/calls") -eq 1 ]]
export PRINT_REGISTERED=true
use_existing_profile_print code
[[ $(wc -l < "$APP_SUPPORT_ROOT/calls") -eq 1 ]]
export PRINT_RESULT=3
if use_existing_profile_print code; then exit 1; else [[ $? -eq 3 ]]; fi
export PRINT_RESULT=1
if use_existing_profile_print code; then exit 1; else [[ $? -eq 1 ]]; fi
export PRINT_RESULT=0 PRINT_REGISTERED=false
install_profile_extension() { return 1; }
if use_existing_profile_print code; then exit 1; else [[ $? -eq 1 ]]; fi
echo shell-reuse-passed
`;
    const script = join(root, "test.sh");
    await writeFile(script, program);
    const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
    const result = spawnSync(bash, [script.replace(/\\/g, "/")], { encoding: "utf8", timeout: 20_000, windowsHide: true });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /shell-reuse-passed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Print archive preparation preserves the downloaded payload and refuses a different original", () => {
  const result = spawnSync(process.platform === "win32" ? "python" : "python3", ["-X", "utf8", "-c", String.raw`
import importlib.util, pathlib, tempfile
from zipfile import ZipFile
spec=importlib.util.spec_from_file_location('print_archive','installer/prepare-print-vsix.py')
helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)
with tempfile.TemporaryDirectory(prefix='print-archive-') as directory:
    root=pathlib.Path(directory); source=root/'download.vsix'; output=root/'prepared.vsix'
    with ZipFile(source,'w') as archive:
        archive.writestr('extension/dist/extension.js',b'original')
        archive.writestr('extension/package.json',b'{"publisher":"pdconsec","name":"vscode-print","version":"1.6.0"}')
        archive.writestr('extension/LICENSE',b'license unchanged')
        archive.writestr('extension.vsixmanifest',b'manifest unchanged')
    helper.repack(source,output,b'original',b'prepared')
    with ZipFile(source) as before, ZipFile(output) as after:
        assert after.testzip() is None
        assert after.read('extension/dist/extension.js')==b'prepared'
        assert after.read('extension/dist/extension.js.editorlm-original')==b'original'
        for name in before.namelist():
            if name!='extension/dist/extension.js': assert before.read(name)==after.read(name)
    assert source.read_bytes()!=output.read_bytes()
    rejected=root/'rejected.vsix'
    try: helper.repack(source,rejected,b'different original',b'prepared')
    except ValueError as error: assert str(error)=='print_vsix_original_mismatch'
    else: raise AssertionError('Different original accepted')
    assert not rejected.exists()
    try: helper.repack(output,rejected,b'prepared',b'other')
    except ValueError as error: assert str(error)=='print_vsix_original_mismatch'
    else: raise AssertionError('Existing backup accepted')
    assert not rejected.exists()
print('Print archive preservation and rejection checks passed.')
`], { encoding: "utf8", windowsHide: true, timeout: 20000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("Print startup skips the unregistered destination of its namespace object", async () => {
  // The current Print namespace is returned even when a profile has no saved settings.
  const original = 'async function run(){for(const [s,r] of Object.entries(c)){const a=e.get(s);void 0===a?l.logger.debug(`Settings migration: ${s} was not set`):await e.update(r,a)}};run()';
  const writes: unknown[] = [];
  const context = { c: { "print.alternateBrowser": "print.browser.useAlternate", "print.folder.fileNames": "print.folder.fileNames" },
    e: { get: (key: string) => key === "print.alternateBrowser" ? { path: "", enable: false } : true,
      inspect: (key: string) => key === "print.folder.fileNames" ? { defaultValue: true } : { key },
      update: async (key: string, value: unknown) => { if (key === "print.browser.useAlternate") throw Error("unregistered"); writes.push([key, value]); } },
    l: { logger: { debug() {} } } };
  await assert.rejects(runInNewContext(original, context), /unregistered/);
  await runInNewContext(guardSettingsWrite(original), context);
  assert.deepEqual(writes, [["print.folder.fileNames", true]]);
});

test("Print preparation refuses modified code and unrelated extensions without writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-"));
  try {
    await mkdir(join(root, "dist"));
    const target = join(root, "dist/extension.js");
    await writeFile(target, "user changes");
    await writeFile(join(root, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0", main: "./dist/extension.js" }));
    assert.throws(() => preparePrint(root), /integrity_mismatch/);
    await writeFile(join(root, "package.json"), JSON.stringify({ publisher: "other", name: "vscode-print" }));
    assert.throws(() => preparePrint(root), /identity_mismatch/);
    assert.equal(await readFile(target, "utf8"), "user changes");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Print resolves the named profile with an empty default profile and ignores other installed versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-profile-"));
  const userRoot = join(root, "user data", "User"), extensions = join(root, "extensions בעברית");
  const selected = join(extensions, "pdconsec.vscode-print-1.6.0");
  const profileRoot = join(userRoot, "profiles", "editorlm-id");
  const registry = join(userRoot, "globalStorage", "storage.json");
  const inventory = join(profileRoot, "extensions.json");
  const entry = { identifier: { id: "pdconsec.vscode-print" }, version: "1.6.0",
    relativeLocation: "pdconsec.vscode-print-1.6.0",
    location: { scheme: "file", path: "/old-portable-drive/print" } };
  try {
    await mkdir(profileRoot, { recursive: true });
    await mkdir(join(userRoot, "globalStorage"), { recursive: true });
    await mkdir(selected, { recursive: true });
    await writeFile(registry, JSON.stringify({ userDataProfiles: [{ name: "EditorLM", location: "editorlm-id" }] }));
    await writeFile(join(extensions, "extensions.json"), "[]");
    await writeFile(inventory, JSON.stringify([entry]));
    await writeFile(join(selected, "package.json"), JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0" }));
    await mkdir(join(extensions, "pdconsec.vscode-print-9.0.0"));
    assert.equal(locateProfilePrint(userRoot, "EditorLM", extensions), selected);
    // Removing the selected registration must not fall back to another profile.
    await writeFile(join(extensions, "extensions.json"), JSON.stringify([entry]));
    await writeFile(inventory, "[]");
    assert.throws(() => locateProfilePrint(userRoot, "EditorLM", extensions), /extension_missing_or_ambiguous/);
    // An explicitly shared extensions profile does use the default inventory.
    await writeFile(registry, JSON.stringify({ userDataProfiles: [{ name: "EditorLM", location: "editorlm-id", useDefaultFlags: { extensions: true } }] }));
    assert.equal(locateProfilePrint(userRoot, "EditorLM", extensions), selected);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Print profile lookup refuses ambiguous registrations, unsafe paths and mismatched versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-print-invalid-"));
  const userRoot = join(root, "User"), extensions = join(root, "extensions");
  const selected = join(extensions, "pdconsec.vscode-print-1.6.0");
  const registry = join(userRoot, "globalStorage", "storage.json");
  const inventory = join(userRoot, "profiles", "editorlm-id", "extensions.json");
  const profile = { name: "EditorLM", location: "editorlm-id" };
  const entry = { identifier: { id: "pdconsec.vscode-print" }, version: "1.6.0", relativeLocation: "pdconsec.vscode-print-1.6.0" };
  try {
    await mkdir(join(userRoot, "profiles", "editorlm-id"), { recursive: true });
    await mkdir(join(userRoot, "globalStorage"), { recursive: true });
    await mkdir(selected, { recursive: true });
    const manifest = JSON.stringify({ publisher: "pdconsec", name: "vscode-print", version: "1.6.0" });
    await writeFile(join(selected, "package.json"), manifest);
    for (const profiles of [[], [profile, profile], [{ ...profile, location: "../outside" }]]) {
      await writeFile(registry, JSON.stringify({ userDataProfiles: profiles }));
      assert.throws(() => locateProfilePrint(userRoot, "EditorLM", extensions), /identity_ambiguous/);
    }
    await writeFile(registry, JSON.stringify({ userDataProfiles: [profile] }));
    for (const [entries, expected] of [
      [[entry, entry], /extension_missing_or_ambiguous/],
      [[{ ...entry, relativeLocation: "../outside" }], /unsafe_location/],
      [[{ ...entry, version: "9.0.0" }], /manifest_mismatch/],
      [[{ ...entry, relativeLocation: undefined, location: { scheme: "https", path: "/remote" } }], /unsafe_location/]
    ] as const) {
      await writeFile(inventory, JSON.stringify(entries));
      assert.throws(() => locateProfilePrint(userRoot, "EditorLM", extensions), expected);
    }
    const locationPath = process.platform === "win32" ? "/" + selected.replace(/\\/g, "/") : selected;
    await writeFile(inventory, JSON.stringify([{ ...entry, relativeLocation: undefined, location: { scheme: "file", path: locationPath } }]));
    assert.equal(locateProfilePrint(userRoot, "EditorLM", extensions), selected);
    assert.equal(await readFile(join(selected, "package.json"), "utf8"), manifest);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test("Print repeat installation reuses only the matching validated profile version", { skip: process.platform !== "win32" }, () => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", String.raw`
$ErrorActionPreference='Stop'
$source=Get-Content -Raw -LiteralPath 'installer/Install-EditorLM.ps1'
$start=$source.IndexOf('function Install-PreparedProfilePrint(')
$end=$source.IndexOf('function Install-PreparedPrint(', $start)
Invoke-Expression $source.Substring($start,$end-$start)
$editorLmProfile='EditorLM'
$script:versions=@('pdconsec.vscode-print@1.6.0');$script:exitCode=0;$script:invalid=$false
$script:prepared=0;$script:installed=0
function Invoke-VsCodeCliCapture { return @{ExitCode=$script:exitCode;Output=$script:versions} }
function Prepare-ProfilePrint { if($script:invalid){throw 'integrity mismatch'};$script:prepared++ }
function Install-ProfileExtension { $script:installed++ }
Install-PreparedProfilePrint code candidate.vsix '1.6.0'
Install-PreparedProfilePrint code candidate.vsix '1.6.0'
if($script:prepared -ne 2 -or $script:installed -ne 0){throw 'Matching installation was replaced'}
$script:versions=@()
Install-PreparedProfilePrint code candidate.vsix '1.6.0'
$script:versions=@('pdconsec.vscode-print@1.5.0')
Install-PreparedProfilePrint code candidate.vsix '1.6.0'
if($script:installed -ne 2){throw 'Fresh or older version was not installed'}
$script:versions=@('pdconsec.vscode-print@1.6.0');$script:invalid=$true
try { Install-PreparedProfilePrint code candidate.vsix '1.6.0';throw 'unexpected success' }
catch { if($_.Exception.Message -ne 'integrity mismatch'){throw} }
$script:exitCode=1
try { Install-PreparedProfilePrint code candidate.vsix '1.6.0';throw 'unexpected success' }
catch { if($_.Exception.Message -notmatch 'Could not inspect'){throw} }
if($script:installed -ne 2){throw 'Validation failure incorrectly fell back to replacement'}
Write-Output 'reuse-boundaries-passed'
`], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /reuse-boundaries-passed/);
});

test("extension installation retains the child CLI restart diagnostic", { skip: process.platform !== "win32" }, () => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", String.raw`
$ErrorActionPreference='Stop'
$source=Get-Content -Raw -LiteralPath 'installer/Install-EditorLM.ps1'
$start=$source.IndexOf('function Install-ProfileExtension(')
$end=$source.IndexOf('function Repair-ProfileAgentDependencies(', $start)
Invoke-Expression $source.Substring($start,$end-$start)
$editorLmProfile='EditorLM'
function Publish-InstallerStatus {}
function Start-VsCodeCliProcess($command,$arguments,[switch]$RedirectOutput) {
 if(-not $RedirectOutput){throw 'Output is not redirected'}
 $process=New-Object System.Diagnostics.Process
 $process.StartInfo.FileName=Join-Path $PSHOME 'powershell.exe'
 $process.StartInfo.Arguments='-NoProfile -NonInteractive -Command "Write-Output ''Print CLI output'';[Console]::Error.WriteLine(''Please restart VS Code before reinstalling Print.'');exit 1"'
 $process.StartInfo.UseShellExecute=$false
 $process.StartInfo.CreateNoWindow=$true
 $process.StartInfo.RedirectStandardOutput=$true
 $process.StartInfo.RedirectStandardError=$true
 if(-not $process.Start()){throw 'Fixture did not start'}
 return $process
}
try { Install-ProfileExtension code candidate.vsix Print -Force;throw 'unexpected success' }
catch { if($_.Exception.Message -ne 'Print installation ended with exit code 1.'){throw} }
Write-Output 'diagnostic-preserved'
`], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Print CLI output/);
  assert.match(result.stdout, /Please restart VS Code before reinstalling Print/);
});
