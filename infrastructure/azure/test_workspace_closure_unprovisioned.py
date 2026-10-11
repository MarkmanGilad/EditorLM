"""Real empty collector/journal; synthetic Coder/ARM and no provider calls."""
from concurrent.futures import Future
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

from test_workspace_billing import Store, USER, WORKSPACE, CONTROLLER
from test_workspace_billing_observer import AzureEvidence
from workspace_billing import BillingStateError, BillingUnavailable, BillingConflict
from workspace_billing_observer import MachineObserver
from workspace_closure_inventory import ClosureInventoryObserver
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_control import Fault


EMAIL = 'fresh@example.invalid'


def coder_user(uid, name, email=None):
    return {'id': uid, 'username': name, 'email': email or name + '@example.invalid',
            'login_type': 'oidc', 'status': 'active'}


class UnprovisionedTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.c = Store(folder)
        self.c.configuration.update(templateId=WORKSPACE, billingMachineSizes={'standard': 'Standard_D2as_v5'})
        self.c.azure = AzureEvidence(self.c.configuration)
        self.c.coder = Mock()
        self.c.coder.call.side_effect = self.coder
        self.me = coder_user(CONTROLLER, 'operator') | {'roles': [{'name': 'owner'}]}
        self.permissions = {'user': True, 'workspace': True, 'template': True}
        self.users = [deepcopy(self.me)]
        self.workspaces, self.items, self.calls = [], [], []
        self.page_hook = lambda kind, offset, page: page
        self.arm_hook = lambda: None
        self.c.azure.list_billing_resources = self.azure
        self.collector = ClosureInventoryObserver(self.c, MachineObserver(self.c))
        self.enterContext(patch('requests.sessions.Session.request', side_effect=AssertionError('network forbidden')))

    def coder(self, method, route, body=None):
        self.calls.append((method, route, deepcopy(body)))
        if route == '/users/me':
            self.assertEqual(method, 'GET'); return deepcopy(self.me)
        if route == '/authcheck':
            self.assertEqual(method, 'POST')
            self.assertEqual(body, {'checks': {key: {'action': 'read', 'object': {'resource_type': key}}
                                             for key in self.permissions}})
            return deepcopy(self.permissions)
        self.assertEqual(method, 'GET')
        parsed = urlsplit(route)
        self.assertIn(parsed.path, ('/users', '/workspaces'))
        query = parse_qs(parsed.query)
        self.assertEqual(set(query), {'limit', 'offset'})
        self.assertEqual(query['limit'], ['100'])
        offset = int(query['offset'][0]); kind = parsed.path[1:]
        rows = self.users if kind == 'users' else self.workspaces
        return self.page_hook(kind, offset, {'count': len(rows), kind: deepcopy(rows[offset:offset + 100])})

    def azure(self, continuation):
        self.assertIsNone(continuation)
        self.arm_hook()
        return 200, {}, {'value': deepcopy(self.items)}

    def collect(self):
        return self.collector.collect(USER, email=EMAIL)

    def owner(self):
        owner = coder_user(str(uuid4()), 'u-' + USER.replace('-', '')[:16], EMAIL)
        self.users.append(owner)
        return owner

    def workspace(self, owner, uid=None):
        return {'id': uid or str(uuid4()), 'owner_id': owner['id'], 'owner_name': owner['username'],
                'name': 'integration-workspace', 'template_id': WORKSPACE}

    def resource(self, name, tags=None, kind='Microsoft.Compute/disks'):
        return {'id': self.c.azure.scope + '/providers/' + kind + '/' + name,
                'name': name, 'type': kind, 'location': 'israelcentral', 'tags': tags or {}}

    def test_no_local_record_requires_provider_absence_and_saves_only_compact_evidence(self):
        result = self.collect()
        self.assertEqual((result['workspace_id'], result['binding_revision'], result['resources']), (None, 0, []))
        self.assertIsNone(self.c.read(USER))
        self.assertTrue(result['evidence']['context']['recordAbsent'])
        self.assertNotIn('operator@example.invalid', json.dumps(result))
        self.assertEqual(result['evidence']['absence']['coderUsers'], 1)
        self.assertEqual(len([call for call in self.calls if call[1].startswith('/users?')]), 2)

    def test_existing_oidc_member_without_workspaces_can_have_an_empty_inventory(self):
        owner = self.owner()
        self.assertEqual(self.collect()['evidence']['absence']['coderOwnerId'], owner['id'])

    def test_pages_are_exhausted_and_an_owned_workspace_on_later_page_is_not_absence(self):
        for i in range(102): self.users.append(coder_user(str(UUID(int=i + 1)), 'other-' + str(i)))
        owner = self.owner()
        self.workspaces = [self.workspace(self.me, str(UUID(int=i + 200))) for i in range(100)]
        self.workspaces.append(self.workspace(owner))
        with self.assertRaises(BillingStateError): self.collect()
        self.assertTrue(any('/users?limit=100&offset=100' == call[1] for call in self.calls))
        self.assertTrue(any('/workspaces?limit=100&offset=100' == call[1] for call in self.calls))

    def test_multiple_complete_pages_without_owner_workspace_are_accepted(self):
        for i in range(101): self.users.append(coder_user(str(UUID(int=i + 1)), 'other-' + str(i)))
        self.workspaces = [self.workspace(self.me, str(UUID(int=i + 200))) for i in range(101)]
        self.assertEqual(self.collect()['evidence']['absence']['coderWorkspaces'], 101)

    def test_truncation_count_drift_duplicate_rows_and_invalid_counts_cannot_prove_absence(self):
        for mutation in (lambda p: p | {'count': True}, lambda p: p | {'count': 4097},
                         lambda p: p | {'count': 2}, lambda p: p | {'users': []},
                         lambda p: p | {'users': p['users'] * 2, 'count': 2}):
            self.page_hook = lambda kind, offset, page: mutation(page) if kind == 'users' else page
            with self.subTest(mutation=mutation), self.assertRaises(BillingStateError): self.collect()
        self.users += [coder_user(str(UUID(int=i + 1)), 'other-' + str(i)) for i in range(101)]
        self.page_hook = lambda kind, offset, page: page | {'count': page['count'] + 1} if offset else page
        with self.assertRaises(BillingStateError): self.collect()

    def test_site_authority_and_full_read_permissions_are_required(self):
        for roles in ([], [{'name': 'member'}], [{'name': 'owner', 'organization_id': WORKSPACE}]):
            self.me['roles'] = roles
            with self.subTest(roles=roles), self.assertRaises(BillingStateError): self.collect()
        self.me['roles'] = [{'name': 'owner'}]
        for key in self.permissions:
            self.permissions[key] = False
            with self.subTest(key=key), self.assertRaises(BillingStateError): self.collect()
            self.permissions[key] = True

    def test_coder_identity_collision_and_missing_workspace_owner_are_rejected(self):
        owner = self.owner()
        for key, value in (('username', 'renamed'), ('email', 'other@example.invalid'), ('login_type', 'password')):
            saved = owner[key]; owner[key] = value
            with self.subTest(key=key), self.assertRaises(BillingStateError): self.collect()
            owner[key] = saved
        self.workspaces = [self.workspace(coder_user(str(uuid4()), 'missing'))]
        with self.assertRaises(BillingStateError): self.collect()

    def test_owner_tag_and_unexplained_customer_orphans_cannot_be_ignored(self):
        for item in (self.resource('unexpected', {'ownerId': USER}),
                     self.resource('unexpected', {'OWNERID': USER.upper()}),
                     self.resource('editorlm-ws-12345678-os'),
                     self.resource('editorlm-ws-12345678-extra'),
                     self.resource('other', {'workspaceId': WORKSPACE})):
            self.items = [item]
            with self.subTest(item=item['name']), self.assertRaises(BillingStateError): self.collect()

    def test_other_owners_tagged_resources_and_implicit_siblings_are_excluded(self):
        name = 'editorlm-ws-' + WORKSPACE[:8]
        tags = {'product': 'EditorLM', 'ownerId': CONTROLLER, 'workspaceId': WORKSPACE}
        self.items = [self.resource(name, tags, 'Microsoft.Compute/virtualMachines'),
                      self.resource(name + '-data', tags), self.resource(name + '-os'),
                      self.resource(name + '-nic', kind='Microsoft.Network/networkInterfaces'),
                      self.resource('editorlm-vnet', kind='Microsoft.Network/virtualNetworks')]
        self.assertEqual(self.collect()['evidence']['absence']['azureResources'], 5)
        self.items[-2]['tags'] = {'ownerId': str(uuid4())}
        with self.assertRaises(BillingStateError): self.collect()

    def test_provider_failure_or_changed_observation_does_not_become_empty(self):
        self.c.coder.call.side_effect = RuntimeError('synthetic private error')
        with self.assertRaisesRegex(BillingUnavailable, '^closure_inventory_unavailable$'): self.collect()
        self.c.coder.call.side_effect = self.coder
        scans = []
        def changed():
            scans.append(1)
            if len(scans) == 2: self.items.append(self.resource('new-shared'))
        self.arm_hook = changed
        with self.assertRaises(BillingStateError): self.collect()

    def test_new_local_record_or_background_job_blocks_absence(self):
        self.c.jobs = {USER: Future()}
        with self.assertRaises(BillingStateError): self.collect()
        self.assertEqual(self.calls, [])
        self.c.jobs = {}
        self.arm_hook = lambda: self.c.save({'userId': USER, 'email': EMAIL})
        with self.assertRaises(BillingStateError): self.collect()
        self.assertIsNotNone(self.c.read(USER))

    def test_null_record_on_disk_is_corruption_not_verified_absence(self):
        path = self.c.root / (USER + '.json')
        path.write_text('null')
        with self.assertRaises(BillingStateError): self.collect()
        self.assertEqual(self.calls, [])

    def test_coder_collection_change_between_scans_is_not_absence(self):
        count = []
        def mutate(kind, offset, page):
            if kind == 'users':
                count.append(1)
                if len(count) == 2:
                    page['users'].append(coder_user(str(uuid4()), 'new-other'))
                    page['count'] += 1
            return page
        self.page_hook = mutate
        with self.assertRaises(BillingStateError): self.collect()

    def test_corrupted_absence_journal_is_not_replayed(self):
        self.c.verify = Mock()
        self.c.verify.identity.return_value = self.c.verify.closure_identity.return_value = (USER, EMAIL)
        client = Mock()
        client.record_closure_inventory.side_effect = BillingUnavailable()
        delivery = ClosureInventoryDelivery(self.c, self.collector, client)
        inventory = str(uuid4())
        with self.assertRaises(BillingUnavailable): delivery.prepare('owner-token', inventory)
        path = delivery.root / (USER + '-' + inventory + '.json')
        state = json.loads(path.read_text())
        state['evidence']['absence']['coderUsers'] = 0
        # Even internally consistent hashes cannot turn an invalid proof into
        # permission to replay. This only changes a disposable test journal.
        from workspace_closure_inventory import digest
        state['payload']['evidence_sha256'] = digest(state['evidence'])
        path.write_text(json.dumps(state))
        with self.assertRaises(BillingStateError): delivery.prepare('owner-token', inventory)
        self.assertEqual(client.record_closure_inventory.call_count, 1)

    def test_durable_empty_inventory_replays_after_closing_without_reobservation(self):
        self.c.verify = Mock()
        self.c.verify.identity.return_value = self.c.verify.closure_identity.return_value = (USER, EMAIL)
        client = Mock()
        sent = []
        def send(token, payload):
            sent.append(deepcopy(payload))
            if len(sent) == 1: raise BillingUnavailable()
            return {'account_id': USER, 'controller_id': CONTROLLER, 'workspace_id': None, 'binding_revision': 0,
                    'id': payload['inventory_id'], 'manifest_sha256': 'a' * 64,
                    'expires_at': (datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00')) + timedelta(minutes=10)).isoformat()}
        client.record_closure_inventory.side_effect = send
        delivery = ClosureInventoryDelivery(self.c, self.collector, client)
        inventory = str(uuid4())
        with self.assertRaises(BillingUnavailable): delivery.prepare('owner-token', inventory)
        self.c.verify.identity.side_effect = Fault('cloud_access_unavailable', 403)
        self.c.coder.call.reset_mock()
        delivery = ClosureInventoryDelivery(self.c, self.collector, client)
        receipt = delivery.prepare('owner-token', inventory)
        self.assertEqual(sent[0], sent[1]); self.c.coder.call.assert_not_called()
        self.assertEqual(delivery.prepare('owner-token', inventory), receipt)
        self.assertIsNone(self.c.read(USER))
        self.c.save({'userId': USER, 'email': EMAIL})
        with self.assertRaises(BillingConflict): delivery.prepare('owner-token', inventory)
        self.assertEqual(len(sent), 2)


if __name__ == '__main__': unittest.main()
