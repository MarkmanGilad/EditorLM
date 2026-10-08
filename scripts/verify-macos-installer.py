"""Verify archive integrity and the exact shared VSIX, without native Mac claims."""
import json
import hashlib
import re
import sys
from pathlib import Path
from zipfile import ZipFile

vsix_path, zip_path = map(Path, sys.argv[1:])
with ZipFile(vsix_path) as vsix:
    version = json.loads(vsix.read('extension/package.json'))['version']
assert re.fullmatch(r'\d+\.\d+\.\d+', version)
assert zip_path.name == f'EditorLM-Setup-{version}-macOS.zip'
prefix = f'EditorLM-Setup-{version}-macOS/'
with ZipFile(zip_path) as archive:
    assert archive.testzip() is None, 'Corrupt macOS archive'
    names = archive.namelist()
    assert len(names) == len(set(names)), 'Duplicate archive entry'
    assert all(name.startswith(prefix) and '..' not in Path(name).parts for name in names)
    assert archive.read(prefix + vsix_path.name) == vsix_path.read_bytes(), 'Mac VSIX differs'
    repository = Path(__file__).resolve().parent.parent
    manifest_name = prefix + 'third-party-manifest.json'
    expected_manifest = vsix_path.resolve().parents[2] / 'installer/third-party-manifest.json'
    manifest = json.loads(archive.read(manifest_name))
    assert manifest == json.loads(expected_manifest.read_text(encoding='utf-8')), 'Bundled package manifest differs'
    for package in manifest['packages']:
        if 'macos' in package['platforms']:
            with archive.open(prefix + 'third-party/' + package['name']) as stream:
                assert hashlib.file_digest(stream, 'sha256').hexdigest() == package['sha256'], f"Bundled package differs: {package['name']}"
    assert archive.read(prefix + 'THIRD_PARTY_INSTALLERS.txt'), 'Missing third-party notices'
    for relative in ['patch.cjs', 'rtl-fix.js', 'LICENSE.txt', 'fonts/OFL.txt']:
        assert archive.read(prefix + 'copilot-rtl/' + relative) == (repository / 'vendor/copilot-rtl' / relative).read_bytes(), f'RTL helper differs: {relative}'
    assert archive.read(prefix + 'editorlm-copilot-rtl-2.3.9.vsix'), 'Missing RTL VSIX'
    assert archive.read(prefix + 'prepare-print.cjs') == (repository / 'installer/prepare-print.cjs').read_text(encoding='utf-8').replace('\r\n', '\n').encode('utf-8'), 'Print helper differs'
    assert archive.read(prefix + 'prepare-print-vsix.py') == (repository / 'installer/prepare-print-vsix.py').read_text(encoding='utf-8').replace('\r\n', '\n').encode('utf-8'), 'Print archive helper differs'
    assert archive.read(prefix + 'verify-installed-vsix.py') == (repository / 'installer/verify-installed-vsix.py').read_text(encoding='utf-8').replace('\r\n', '\n').encode('utf-8'), 'Installed payload verifier differs'
    command_name = prefix + 'Install EditorLM.command'
    command = archive.read(command_name)
    assert b'\r' not in command and b'__EDITORLM_VERSION__' not in command
    assert version.encode() in command
    assert (archive.getinfo(command_name).external_attr >> 16) & 0o111, 'Command is not executable'
    for name in ['EditorLM-Consent.js', 'EditorLM-Admin.applescript', 'native/EditorLMSetup.swift', 'native/postinstall', 'native/approve-macos-installer.py', 'native/build-native-macos-installer.py', 'README.txt', 'install-node-runtime.py',
                 'node-runtime-manifest.json', 'python-requirements-runtime.txt']:
        assert archive.read(prefix + name), f'Missing {name}'
print('macOS archive integrity, executable mode and shared VSIX identity passed; native execution not tested.')
