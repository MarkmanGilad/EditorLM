from copy import deepcopy
import hashlib
from pathlib import Path
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_workspace_billing_provisioning as provisioning_tests
from test_workspace_billing_provisioning import USER, EMAIL, AGENT
from test_workspace_billing import HOUR_US, CONTROLLER
from test_workspace_bootstrap_journal import JournalGuest, PUBLIC
from workspace_billing import BillingStateError
from workspace_control import Fault


class BootstrapTests(unittest.TestCase):
    record_compute = provisioning_tests.ProvisioningTests.record_compute
    publish_vm = provisioning_tests.ProvisioningTests.publish_vm
    restart = provisioning_tests.ProvisioningTests.restart
    service = provisioning_tests.ProvisioningTests.service
    launch = provisioning_tests.ProvisioningTests.launch

    def setUp(self):
        provisioning_tests.ProvisioningTests.setUp(self)
        self.assertEqual(self.launch().decision['action'], 'bootstrap')
        record = self.store.read(USER); record['key'] = 'b' * 43; self.store._write_record(record)
        assets = Path(self.folder) / 'assets'; assets.mkdir()
        data = b'synthetic overlay'
        (assets / 'workspace-overlay.tar.gz').write_bytes(data)
        (assets / 'install-workspace-overlay.sh').write_text('python3 - "$ARCHIVE" <<\'PY\'\nprint("fixture")\nPY\n'
            '/opt/editorlm/code-server/lib/node /opt/editorlm/provision/cloud-folder-picker.cjs /opt/editorlm/code-server/lib/vscode /opt/editorlm\n'
            '# Coder is fixed\n')
        self.store.configuration.update(assets=str(assets), overlayHash=hashlib.sha256(data).hexdigest(),
                                        skillsOrigin='https://test-skills.editorlm.com')
        self.store.issue_download = Mock(return_value='a' * 43)
        self.guest = JournalGuest(); self.lost = False; self.before_guest = lambda: None
        def run(args, **kw):
            self.guest.commands.append(kw['input'])
            if 'openssl genpkey' in kw['input']: return SimpleNamespace(returncode=0, stdout=PUBLIC)
            self.assertNotIn('systemctl enable --now', kw['input'])
            self.assertNotIn("Path('/root/editorlm-controller-transfer.pem').unlink()", kw['input'])
            self.assertIn('EDITORLM_WORKSPACE_CONFIGURED', kw['input'])
            return SimpleNamespace(returncode=0, stdout='EDITORLM_WORKSPACE_CONFIGURED\n')
        self.guest.run = run
        def command(name, script):
            self.assertEqual(self.store.read(USER)['operation']['kind'], 'billing-bootstrap')
            self.before_guest()
            result = self.guest.execute_script(script)
            if self.lost:
                self.lost = False; raise Fault('provider_unavailable')
            return result
        self.store.azure.command = Mock(side_effect=command)
        self.encrypt = self.enterContext(patch('workspace_billing_bootstrap.encrypted_credentials', return_value='A' * 512))

    def configure(self): return self.provisioner.configure(USER, EMAIL, AGENT)

    def test_older_pinned_assets_use_current_browser_delivery_without_overlay_replacement(self):
        assets = Path(self.store.configuration['assets'])
        before = {p.name: p.read_bytes() for p in assets.iterdir()}
        self.assertFalse((assets / 'install-cloud-idle-browser.cjs').exists())
        self.assertEqual(self.configure(), {'action': 'bootstrap'})
        command = self.guest.commands[0]
        self.assertIn('EDITORLM_BOOTSTRAP_BROWSER', command)
        self.assertNotIn('/opt/editorlm/provision/install-cloud-idle-browser.cjs', command)
        self.assertEqual({p.name: p.read_bytes() for p in assets.iterdir()}, before)

    def test_provisioning_connects_both_steps_and_keeps_editor_pending_software_verification(self):
        self.assertEqual(self.configure(), {'action': 'bootstrap'})
        self.assertEqual(self.store.read(USER)['operation']['step'], 'configure')
        self.assertEqual(self.configure(), {'action': 'verify-software'})
        record = self.store.read(USER)
        self.assertIsNone(record['operation']); self.assertEqual(record['billingBootstrap']['state'], 'configured')
        self.assertFalse(record['bootstrapped']); self.assertEqual(record['status'], 'pending')
        self.assertEqual(self.configure(), {'action': 'verify-software'})
        self.assertEqual(len(self.guest.commands), 2)
        initial = self.guest.commands[0]
        self.assertIn('ConditionPathExists=/run/editorlm-admission/permit', initial)
        self.assertNotIn('python3 /opt/editorlm/provision/profile.py', initial)
        self.assertNotIn('python3 /opt/editorlm/provision/install-cloud-codex-update.py', initial)
        self.assertNotIn('signed_release_restore_required', initial)
        self.assertNotIn(AGENT, (self.store.root / (USER + '.json')).read_text())
        self.encrypt.assert_called_once_with(PUBLIC, USER, AGENT, 'b' * 43)

    def test_lost_initial_and_configure_replies_resume_without_reexecuting_guest_steps(self):
        for step in ('initial', 'configure'):
            self.lost = True
            with self.assertRaises(Fault): self.configure()
            self.assertEqual(self.store.read(USER)['operation']['step'], step)
            self.provisioner = self.service()
            result = self.configure()
            self.assertEqual(result['action'], 'bootstrap' if step == 'initial' else 'verify-software')
        self.assertEqual(len(self.guest.commands), 2)

    def test_financial_renewal_continues_while_the_guest_command_is_waiting(self):
        failures = []
        def during():
            self.now += HOUR_US + 1
            def renew():
                try: self.provisioner.power.tick(USER)
                except Exception as error: failures.append(error)
            worker = threading.Thread(target=renew)
            worker.start(); worker.join(2)
            self.assertFalse(worker.is_alive(), 'guest wait must release the shared financial lock')
        self.before_guest = during
        self.assertEqual(self.configure(), {'action': 'bootstrap'})
        self.assertEqual(failures, [])
        self.assertGreaterEqual(len(self.accounts.reserve_calls), 2)

    def test_changed_target_or_credentials_cannot_adopt_an_existing_bootstrap(self):
        self.configure(); calls = self.store.azure.command.call_count
        self.store.configuration['skillsOrigin'] = 'https://other-test-skills.editorlm.com'
        with self.assertRaises(BillingStateError): self.configure()
        self.store.configuration['skillsOrigin'] = 'https://test-skills.editorlm.com'
        with self.assertRaises(BillingStateError): self.provisioner.configure(USER, EMAIL, AGENT + 'x')
        self.assertEqual(self.store.azure.command.call_count, calls)

    def test_bootstrap_account_target_must_match_authenticated_identity_and_meter(self):
        self.store.configuration['accountDeployment']['origin'] = 'https://another-account.editorlm.com'
        with self.assertRaises(BillingStateError): self.configure()
        self.store.azure.command.assert_not_called()
        self.assertIsNone(self.store.read(USER)['operation'])

    def test_replaced_physical_vm_cannot_commit_a_guest_receipt(self):
        self.before_guest = lambda: self.vm['properties'].update(vmId=CONTROLLER)
        with self.assertRaises(BillingStateError): self.configure()
        self.assertEqual(self.store.read(USER)['operation']['step'], 'initial')
        self.assertNotIn('billingBootstrap', self.store.read(USER))

    def test_rotated_owner_bridge_key_during_guest_work_cannot_commit_old_credentials(self):
        def rotate():
            record = self.store.read(USER); record['key'] = 'd' * 43; self.store._write_record(record)
        self.before_guest = rotate
        with self.assertRaises(BillingStateError): self.configure()
        self.assertEqual(self.store.read(USER)['operation']['step'], 'initial')
        self.assertNotIn('billingBootstrap', self.store.read(USER))

    def test_stale_ordinary_save_cannot_clear_journal_or_claim_editor_ready(self):
        stale = self.store.read(USER)
        self.configure(); operation = deepcopy(self.store.read(USER)['operation'])
        stale.update(operation=None, bootstrapped=True, status='ready')
        self.store.save(stale)
        self.assertEqual(self.store.read(USER)['operation'], operation)
        self.assertFalse(self.store.read(USER)['bootstrapped'])
        self.configure(); receipt = deepcopy(self.store.read(USER)['billingBootstrap'])
        self.store.save(stale)
        current = self.store.read(USER)
        self.assertEqual(current['billingBootstrap'], receipt)
        self.assertEqual(current['status'], 'pending'); self.assertFalse(current['bootstrapped'])


if __name__ == '__main__': unittest.main()
