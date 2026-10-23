"""Root process inventory with synthetic /proc and systemd metadata."""
from pathlib import Path, PurePosixPath
import tempfile
import unittest
from unittest.mock import Mock, patch

import idle_guard
from workspace_billing_editor import EditorClient, EditorEvidenceError


class EditorProcessInventoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.proc = Path(self.temp.name)
        self.group = '/system.slice/editorlm-editor.service'
        self.state = {'MainPID': '10', 'ActiveState': 'active', 'FreezerState': 'running', 'ControlGroup': self.group}
        self.executables = {}
        self.host(10, host=False)
        self.host(20)
        original = Path.resolve
        def resolve(path, *args, **kwargs):
            if path.name == 'exe' and path.parent.parent == self.proc:
                return PurePosixPath(self.executables[int(path.parent.name)])
            return original(path, *args, **kwargs)
        self.resolve = patch.object(Path, 'resolve', resolve)
        self.resolve.start(); self.addCleanup(self.resolve.stop)
        self.unit = patch.object(idle_guard, 'unit', return_value=self.state)
        self.unit_mock = self.unit.start(); self.addCleanup(self.unit.stop)
        self.trust = patch.object(idle_guard, 'trusted', return_value=True)
        self.trust_mock = self.trust.start(); self.addCleanup(self.trust.stop)

    def host(self, pid, *, host=True, uid=1000, start='101', group=None, args=None):
        folder = self.proc / str(pid)
        folder.mkdir(exist_ok=True)
        (folder / 'status').write_text('Name:\tnode\nUid:\t' + '\t'.join([str(uid)] * 4) + '\nPPid:\t10\n')
        (folder / 'stat').write_text(str(pid) + ' (synthetic node) ' + ' '.join(['S'] + ['0'] * 18 + [start]))
        self.executables[pid] = idle_guard.NODE
        values = args or [idle_guard.NODE, '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork',
                          '--type=extensionHost' if host else '--type=server']
        (folder / 'cmdline').write_bytes(('\0'.join(values) + '\0').encode())
        (folder / 'cgroup').write_text('0::' + (group or self.group) + '\n')

    def inventory(self):
        return idle_guard.editor_hosts(proc=self.proc, uid=1000)

    def workload(self, *, connected=False, check_connections=True):
        with patch.object(idle_guard, 'editor_connected', return_value=connected):
            return idle_guard.workload_state(proc=self.proc, uid=1000, prepared_hosts={20: '101'},
                                             check_connections=check_connections)

    def test_only_prepared_matching_hosts_can_pass_the_credit_process_check(self):
        self.assertEqual(self.workload(), 'idle')
        self.assertEqual(self.workload(connected=True), 'busy')
        self.assertEqual(self.workload(connected=True, check_connections=False), 'idle')
        self.state['FreezerState'] = 'frozen'
        self.assertEqual(self.workload(), 'idle', 'The same identities can be rechecked after freeze')
        self.host(21)
        self.assertEqual(self.workload(), 'busy', 'A new unprepared extension host is still work')

    def test_prepared_host_process_reuse_privilege_change_or_wrong_group_stays_unknown(self):
        for changes in ({'start': '102'}, {'uid': 0}, {'uid': 1001}, {'group': '/user.slice/other.service'}):
            self.host(20, **changes)
            self.assertEqual(self.workload(), 'unknown', changes)
        self.host(20)
        self.executables[20] = '/tmp/untrusted-node'
        self.assertEqual(self.workload(), 'unknown')

    def test_credit_editor_receipts_do_not_exempt_a_terminal_or_unobserved_agent_process(self):
        self.host(30, args=['/usr/bin/python3', 'ongoing-work.py'])
        self.executables[30] = '/usr/bin/python3'
        self.assertEqual(self.workload(), 'busy')
        self.executables[30] = '/opt/editorlm/extensions/openai.chatgpt/codex'
        self.assertEqual(self.workload(), 'busy', 'No CPU-idle inference for an unobserved agent')

    def test_childless_terminal_host_is_idle_but_its_shell_or_wrong_group_blocks_shutdown(self):
        self.host(30, args=[idle_guard.NODE, '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork',
                            '--type=ptyHost'])
        (self.proc / '30/fd').mkdir()
        self.assertEqual(self.workload(), 'idle')
        (self.proc / '30/fd/4').touch()
        with patch.object(Path, 'readlink', return_value=PurePosixPath('/dev/pts/4')):
            self.assertEqual(self.workload(), 'busy', 'An open terminal remains active evidence')
        (self.proc / '30/fd/4').unlink()
        self.host(31, args=['/usr/bin/bash'])
        (self.proc / '31/status').write_text('Name:\tbash\nUid:\t1000\t1000\t1000\t1000\nPPid:\t30\n')
        self.executables[31] = '/usr/bin/bash'
        self.assertEqual(self.workload(), 'busy')
        (self.proc / '31/status').unlink()
        (self.proc / '31/cmdline').unlink()
        (self.proc / '31/stat').unlink()
        (self.proc / '31/cgroup').unlink()
        (self.proc / '31').rmdir()
        self.host(30, group='/user.slice/untracked.service',
                  args=[idle_guard.NODE, '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork', '--type=ptyHost'])
        self.assertEqual(self.workload(), 'unknown')

    def test_all_extension_hosts_are_counted_without_reading_bridge_descriptors(self):
        self.host(21, start='102')
        self.host(22, uid=1001)
        self.host(23, host=False)
        self.assertEqual(self.inventory(), {20: '101', 21: '102'})
        self.assertEqual(self.unit_mock.call_count, 2)
        self.trust_mock.assert_any_call(idle_guard.NODE)
        self.trust_mock.assert_any_call('/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork')

    def test_host_outside_the_freezable_editor_unit_is_not_silently_ignored(self):
        self.host(21, group='/user.slice/untracked.service')
        with self.assertRaises(EditorEvidenceError): self.inventory()

    def test_node_extensionless_bootstrap_uses_only_root_trusted_js_when_exact_file_is_absent(self):
        bare = '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork'
        def trust(path):
            if path == bare: raise FileNotFoundError()
            return path in (idle_guard.NODE, bare + '.js')
        self.trust_mock.side_effect = trust
        self.assertEqual(self.inventory(), {20: '101'})
        self.assertEqual(idle_guard.role(idle_guard.NODE, [idle_guard.NODE,bare,'--type=ptyHost'],10,11,30), 'terminal-host')
        self.trust_mock.assert_any_call(bare + '.js')
        self.trust_mock.side_effect = lambda path: path == idle_guard.NODE
        with self.assertRaises(EditorEvidenceError): self.inventory()
        self.assertFalse(idle_guard.trusted_bootstrap('/tmp/bootstrap-fork'))

    def test_missing_js_or_permission_failure_never_supplies_trusted_bootstrap(self):
        bare = '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork'
        self.trust_mock.side_effect = FileNotFoundError()
        self.assertFalse(idle_guard.trusted_bootstrap(bare))
        self.assertFalse(idle_guard.trusted_bootstrap(bare + '.js'))
        self.trust_mock.side_effect = PermissionError()
        with self.assertRaises(PermissionError): idle_guard.trusted_bootstrap(bare)

    def test_untrusted_executable_or_unrecognized_bootstrap_cannot_supply_a_host(self):
        self.executables[20] = '/tmp/user-node'
        with self.assertRaises(EditorEvidenceError): self.inventory()
        self.executables[20] = idle_guard.NODE
        self.trust_mock.return_value = False
        with self.assertRaises(EditorEvidenceError): self.inventory()
        self.trust_mock.return_value = True
        self.host(20, args=[idle_guard.NODE, '/tmp/user-bootstrap', '--type=extensionHost'])
        with self.assertRaises(EditorEvidenceError): self.inventory()

    def test_changed_uid_unsupported_host_flag_and_frozen_service_are_unknown(self):
        (self.proc / '20/status').write_text('Uid:\t1000\t0\t0\t0\n')
        with self.assertRaises(EditorEvidenceError): self.inventory()
        self.host(20, args=[idle_guard.NODE, '/opt/editorlm/code-server/lib/vscode/out/bootstrap-fork', '--type', 'extensionHost'])
        with self.assertRaises(EditorEvidenceError): self.inventory()
        self.host(20)
        self.state['FreezerState'] = 'frozen'
        with self.assertRaises(EditorEvidenceError): self.inventory()

    def test_process_reuse_or_service_restart_during_inventory_cancels_collection(self):
        def replace_process(path):
            if path.endswith('bootstrap-fork'): self.host(20, start='999')
            return True
        self.trust_mock.side_effect = replace_process
        with self.assertRaises(EditorEvidenceError): self.inventory()
        self.trust_mock.side_effect = None
        self.host(20)
        self.unit_mock.side_effect = [self.state, dict(self.state, MainPID='99')]
        with self.assertRaises(EditorEvidenceError): self.inventory()

    def test_real_client_collection_uses_inventory_and_cancels_if_another_host_appears(self):
        client = EditorClient('credits-new-azure:fixture', 1000, proc=self.proc, clock=lambda: 10)
        policy = {'revision': 1, 'warningMs': 1800000, 'disconnectMs': 2700000}
        hold = 'a' * 64
        def request(pid, action, selected, *, hold_id=None):
            if action == 'prepare': self.host(21, start='103')
            return {'prepared': True, 'holdId': hold_id, 'holdRemainingMs': 15000}
        client.request = Mock(side_effect=request)
        with self.assertRaises(EditorEvidenceError): client.sample(policy, 'prepare', hold_id=hold)
        self.assertEqual([call.args[1] for call in client.request.call_args_list], ['prepare', 'cancel'])
        self.assertEqual(self.inventory(), {20: '101', 21: '103'})


if __name__ == '__main__':
    unittest.main()
