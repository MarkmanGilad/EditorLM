import base64
from copy import deepcopy
import io
import json
from pathlib import Path
import re
import stat
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from workspace_billing_guest import configuration_source, service_manifest
from workspace_bootstrap import finish_script

ROOT = '/etc/editorlm'
USER = 'bf000000-0000-4000-8000-000000000001'


def configuration():
    return {'deploymentTarget': 'dedicated-test', 'publishableKey': 'sb_publishable_fixture',
            'accountDeployment': {'name': 'credits-new-azure', 'projectRef': 'a' * 20,
                                  'origin': 'https://test-account.editorlm.com', 'ledgerUnit': 'microcredits'},
            'skillsOrigin': 'https://test-skills.editorlm.com'}


class Guest:
    """Generated installer execution against synthetic files and syscalls only."""
    def __init__(self):
        self.files = {}; self.folders = {ROOT, '/etc'}; self.links = set(); self.metadata = {}
        self.handles = {}; self.serial = 0; self.events = []; self.fail_sync = False
        guest = self

        class GuestPath:
            def __init__(self, value): self.value = str(value)
            def __str__(self): return self.value
            def __truediv__(self, value): return GuestPath(self.value + '/' + str(value))
            def exists(self): return self.value in guest.files or self.value in guest.folders
            def is_symlink(self): return self.value in guest.links
            def stat(self): return guest.info(self.value)
            def mkdir(self, **kw):
                guest.folders.add(self.value)
                guest.metadata[self.value] = {'st_mode': stat.S_IFDIR | kw.get('mode', 0o777)}
            def chmod(self, mode): guest.metadata.setdefault(self.value, {})['st_mode'] = (stat.S_IFDIR if self.value in guest.folders else stat.S_IFREG) | mode
            def read_text(self): return guest.files[self.value]

        class Temporary(io.StringIO):
            def __init__(self, **kw):
                super().__init__(); guest.serial += 1
                self.name = str(kw['dir']) + '/.bootstrap-' + str(guest.serial)
                self.number = guest.open(self.name, 2, 0o600)
            def fileno(self): return self.number
            def flush(self): guest.files[self.name] = self.getvalue()
            def __exit__(self, *args): self.flush(); guest.close(self.number); self.close()

        self.Path = GuestPath
        self.os = SimpleNamespace(O_RDWR=1, O_CREAT=2, O_NOFOLLOW=4, O_RDONLY=8, O_DIRECTORY=16,
            open=self.open, close=self.close, fstat=lambda fd: self.info(self.handles[fd]), fsync=self.sync,
            fchown=lambda fd, uid, gid: self.chown(self.handles[fd], uid, gid),
            fchmod=lambda fd, mode: GuestPath(self.handles[fd]).chmod(mode),
            chown=self.chown, replace=self.replace, unlink=self.unlink)
        self.pwd = SimpleNamespace(getpwnam=lambda _: SimpleNamespace(pw_gid=1000))
        self.modules = {'fcntl': SimpleNamespace(LOCK_EX=1, flock=lambda fd, mode: self.events.append(('lock', fd))),
                        'tempfile': SimpleNamespace(NamedTemporaryFile=Temporary)}

    def info(self, name):
        values = {'st_uid': 0, 'st_gid': 1000, 'st_nlink': 1,
                  'st_mode': (stat.S_IFDIR | 0o750) if name in self.folders else (stat.S_IFREG | 0o640),
                  'st_size': len(self.files.get(name, '').encode())}
        values.update(self.metadata.get(name, {}))
        return SimpleNamespace(**values)

    def open(self, name, flags, mode=None):
        name = str(name)
        if name in self.links: raise OSError('synthetic symlink rejection')
        if flags & 2 and name not in self.files:
            self.files[name] = ''; self.metadata[name] = {'st_mode': stat.S_IFREG | mode}
        if name not in self.files and name not in self.folders: raise FileNotFoundError(name)
        self.serial += 1; self.handles[self.serial] = name
        return self.serial

    def close(self, fd): self.handles.pop(fd)
    def chown(self, name, uid, gid): self.metadata.setdefault(str(name), {}).update(st_uid=uid, st_gid=gid)
    def sync(self, fd):
        name = self.handles[fd]; self.events.append(('sync', name))
        if self.fail_sync and name == ROOT: raise OSError('synthetic fsync failure')
    def replace(self, old, new):
        old, new = str(old), str(new)
        self.files[new] = self.files.pop(old); self.metadata[new] = self.metadata.pop(old)
        self.events.append(('replace', new))
    def unlink(self, name): self.files.pop(str(name)); self.metadata.pop(str(name), None)
    def execute(self, config=None, payload=None):
        values = {'base64': base64, 'json': json, 'os': self.os, 'pwd': self.pwd, 'Path': self.Path,
                  'v': payload or {'userId': USER, 'key': 'b' * 43, 'agentToken': 'c' * 32}}
        with patch.dict('sys.modules', self.modules):
            exec(compile(configuration_source(config or configuration()), '<guest-configuration>', 'exec'), values)


class BillingGuestTests(unittest.TestCase):
    def test_ocr_destination_is_protected_replayable_and_bound_to_bootstrap(self):
        from workspace_billing_guest import ocr_manifest, bootstrap_manifest
        from workspace_billing_bootstrap import digest
        config = configuration() | {'ocrOrigin':'https://test-ocr.editorlm.com'}
        guest = Guest(); guest.execute(config)
        self.assertEqual(json.loads(guest.files[ROOT+'/ocr-deployment.json']),ocr_manifest(config))
        self.assertNotEqual(digest(bootstrap_manifest(config)),digest(service_manifest(config)))
        before = deepcopy(guest.files); guest.execute(config)
        self.assertEqual(guest.files,before)
        with self.assertRaisesRegex(AssertionError,'binding_conflict'):
            guest.execute(config | {'ocrOrigin':'https://another-ocr.editorlm.com'})
        self.assertEqual(guest.files,before)
        for origin in ('https://cloud.editorlm.com','https://ocr.editorlm.com',config['skillsOrigin'],
                       config['accountDeployment']['origin'],'https://outside.invalid'):
            with self.subTest(origin=origin),self.assertRaises(ValueError):
                ocr_manifest(config | {'ocrOrigin':origin})

    def test_manifest_contract_matches_client_and_rejects_shared_or_mixed_targets(self):
        config = configuration(); manifest = service_manifest(config)
        self.assertEqual(set(manifest), {'schemaVersion', 'target', 'accountDeployment', 'publishableKey', 'skillsOrigin'})
        config['accountDeployment']['projectRef'] = 'z' * 20
        self.assertEqual(manifest['accountDeployment']['projectRef'], 'a' * 20)
        for origin in [None, 'https://skills.editorlm.com', 'https://app.editorlm.com',
                       'https://test-account.editorlm.com', 'https://test-workspaces.editorlm.com',
                       'https://test-skills.editorlm.com/', 'https://outside.example']:
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                service_manifest({**configuration(), 'skillsOrigin': origin})
        config = configuration(); config['accountDeployment']['origin'] = 'https://skills.editorlm.com'
        with self.assertRaises(ValueError): service_manifest(config)
        with self.assertRaises(ValueError): service_manifest({**configuration(), 'publishableKey': 'sb_publishable_' + 'a' * 4096})

    def test_configuration_is_durable_target_bound_and_idempotent(self):
        guest = Guest(); guest.execute()
        bridge = json.loads(guest.files[ROOT + '/account-bridge.json'])
        self.assertEqual(bridge, {'userId': USER, 'key': 'b' * 43,
            'deploymentId': 'credits-new-azure:' + 'a' * 20 + ':https://test-account.editorlm.com'})
        self.assertEqual(json.loads(guest.files[ROOT + '/service-deployment.json']), service_manifest(configuration()))
        first = deepcopy(guest.files); guest.execute()
        self.assertEqual(first, guest.files)
        self.assertEqual([path for action, path in guest.events if action == 'replace'], [ROOT + '/' + name for name in
            ['deployment.json', 'service-deployment.json', 'account-bridge.json', 'agent.env']])
        self.assertIn(('sync', '/etc'), guest.events)
        self.assertEqual(guest.handles, {})

    def test_interrupted_write_keeps_new_target_marker_and_retry_finishes(self):
        guest = Guest(); guest.fail_sync = True
        with self.assertRaises(OSError): guest.execute()
        self.assertEqual(json.loads(guest.files[ROOT + '/deployment.json']), {'target': 'dedicated-test'})
        self.assertNotIn(ROOT + '/account-bridge.json', guest.files)
        self.assertEqual(guest.handles, {})
        guest.fail_sync = False; guest.execute()
        self.assertIn(ROOT + '/account-bridge.json', guest.files)
        self.assertEqual(guest.events.count(('replace', ROOT + '/deployment.json')), 1)
        self.assertEqual(guest.handles, {})

    def test_foreign_target_owner_key_or_agent_cannot_be_overwritten(self):
        for change in ['target', 'owner', 'key', 'agent']:
            guest = Guest(); guest.execute(); before = deepcopy(guest.files)
            config = configuration(); payload = {'userId': USER, 'key': 'b' * 43, 'agentToken': 'c' * 32}
            if change == 'target': config['accountDeployment']['projectRef'] = 'z' * 20
            if change == 'owner': payload['userId'] = 'bf000000-0000-4000-8000-000000000002'
            if change == 'key': payload['key'] = 'd' * 43
            if change == 'agent': payload['agentToken'] = 'd' * 32
            with self.subTest(change=change), self.assertRaisesRegex(AssertionError, 'binding_conflict'):
                guest.execute(config, payload)
            self.assertEqual(guest.files, before); self.assertEqual(guest.handles, {})

    def test_legacy_bridge_and_unsafe_files_fail_before_configuration_writes(self):
        for name, metadata in [('account-bridge.json', None), ('service-deployment.json', {'st_uid': 1000}),
                               ('agent.env', {'st_nlink': 2}), ('deployment.json', {'st_mode': stat.S_IFREG | 0o666}),
                               ('bootstrap.lock', {'st_uid': 1000}), ('account-bridge.json', {'st_gid': 2000})]:
            guest = Guest(); guest.execute(); guest.events.clear()
            if metadata is None: guest.files[ROOT + '/' + name] = json.dumps({'userId': USER, 'key': 'b' * 43})
            else: guest.metadata[ROOT + '/' + name].update(metadata)
            before = deepcopy(guest.files)
            with self.subTest(name=name, metadata=metadata), self.assertRaises(AssertionError): guest.execute()
            self.assertEqual(guest.files, before)
            self.assertFalse(any(event[0] == 'replace' for event in guest.events)); self.assertEqual(guest.handles, {})
        for name in [ROOT, ROOT + '/account-bridge.json', ROOT + '/service-deployment.json', ROOT + '/bootstrap.lock']:
            guest = Guest(); guest.links.add(name)
            with self.subTest(name=name), self.assertRaises((AssertionError, OSError)): guest.execute()
            self.assertNotIn(ROOT + '/deployment.json', guest.files)
        for metadata in [{'st_uid': 1000}, {'st_mode': stat.S_IFDIR | 0o777}, {'st_mode': stat.S_IFREG | 0o750}]:
            guest = Guest(); guest.metadata[ROOT] = metadata
            with self.subTest(folder=metadata), self.assertRaises(AssertionError): guest.execute()
            self.assertEqual(guest.files, {})

    def test_finish_requires_explicit_target_and_stops_editor_before_installation(self):
        script = finish_script('A' * 512, control_origin='https://test-cloud.editorlm.com', service_configuration=configuration())
        self.assertLess(script.index('systemctl stop editorlm-editor editorlm-agent'), script.index('manifest=json.loads'))
        self.assertLess(script.index("os.open('/etc',"), script.index('systemctl enable --now'))
        self.assertNotIn('https://cloud.editorlm.com', script)
        for kwargs in [{}, {'account_bridge': False, 'control_origin': 'https://test-cloud.editorlm.com'}]:
            with self.assertRaises(ValueError): finish_script('A' * 512, service_configuration=configuration(), **kwargs)
        for delimiter, source in re.findall(r"python3 - <<'([A-Z_]+)'\n(.*?)\n\1", script, re.S):
            compile(source, '<generated-finish>', 'exec')
        bash = Path('C:/Program Files/Git/bin/bash.exe')
        if not bash.is_file(): self.skipTest('Existing Git Bash unavailable')
        result = subprocess.run([str(bash), '--noprofile', '--norc', '-n'], input=script, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__': unittest.main()
