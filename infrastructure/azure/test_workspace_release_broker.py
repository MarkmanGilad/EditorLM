import hashlib
import base64
import json
import unittest
from unittest.mock import Mock
from urllib.parse import parse_qs,urlsplit

import test_cloud_release as fixtures
import test_workspace_updates as lease_tests
from test_workspace_control import USER,OTHER,TOKEN,EMAIL
from workspace_http import Fault
from workspace_release_broker import ReleaseBroker,ReleaseStorage
from cloud_release_contract import ReleaseError


class BrokerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): fixtures.SignedReleaseTests.setUpClass()

    def setUp(self):
        self.fixture=fixtures.SignedReleaseTests();self.fixture.setUp()
        self.lease=lease_tests.UpdateLeaseTests();self.lease.setUp();self.c=self.lease.c
        r=self.c.read(USER);r['operation']=None;self.c.save(r)
        self.raw=self.fixture.sign(self.fixture.manifest);self.ring=self.fixture.keyring
        rawsha=hashlib.sha256(self.raw).hexdigest();ringsha=hashlib.sha256(self.ring).hexdigest()
        self.pointer={'releaseId':'local-test-1','highestSequence':1,
            'manifestSha256':hashlib.sha256(__import__('base64').b64decode(json.loads(self.raw)['payload'])).hexdigest(),
            'manifestBlob':'manifests/'+rawsha+'.json','keyringBlobSha256':ringsha}
        self.objects={'channels/sandbox.json':json.dumps(self.pointer).encode(),self.pointer['manifestBlob']:self.raw,
            'keyrings/'+ringsha+'.json':self.ring}
        self.storage=Mock();self.storage.read.side_effect=lambda name:self.objects[name]
        self.storage.read_link.side_effect=lambda name,seconds:'https://steditorlmtestc05ec920.blob.core.windows.net/releases/'+name+'?sig=fixture'
        self.broker=ReleaseBroker(self.c,{'trustAnchor':self.fixture.anchor['public'],'base':fixtures.BASE,'node':fixtures.NODE},storage=self.storage)

    def tearDown(self):self.lease.tearDown();self.fixture.tearDown()

    def test_machine_credential_is_scoped_and_only_verifier_is_saved(self):
        identity = self.c.updates.enroll(USER)
        record = self.c.read(USER)
        self.assertNotIn(identity, json.dumps(record))
        self.assertEqual(record['maintenanceIdentity']['tokenHash'], hashlib.sha256(identity.encode()).hexdigest())
        assigned = self.broker.poll(identity, {})
        self.assertEqual(assigned['releaseId'], self.pointer['releaseId'])
        self.assertNotEqual(assigned['ticket'], identity)
        self.assertNotIn(assigned['ticket'], json.dumps(self.c.read(USER)))
        self.storage.read_link.assert_not_called()
        with self.assertRaises(Fault): self.c.updates.authorize(identity)
        with self.assertRaises(Fault): self.broker.poll(assigned['ticket'], {})
        for body in [{'userId': OTHER}, {'releaseId': 'other'}, {'url': 'https://example.com'}, []]:
            with self.assertRaises(Fault): self.broker.poll(identity, body)

    def test_rotation_revocation_expiry_and_replaced_vm_reject_old_machine_identity(self):
        old = self.c.updates.enroll(USER)
        identity = self.c.updates.enroll(USER)
        with self.assertRaises(Fault): self.broker.poll(old, {})
        self.lease.vm['properties']['vmId'] = USER
        with self.assertRaises(Fault): self.broker.poll(identity, {})
        self.lease.vm['properties']['vmId'] = OTHER
        r = self.c.read(USER); r['maintenanceIdentity']['expiresAt'] = 0; self.c.save(r)
        with self.assertRaises(Fault): self.broker.poll(identity, {})
        identity = self.c.updates.enroll(USER)
        assigned = self.broker.poll(identity, {})
        self.c.configuration['updateTestUsers'] = []
        with self.assertRaises(Fault): self.c.updates.authorize(assigned['ticket'])
        self.c.configuration['updateTestUsers'] = [USER]
        self.c.updates.revoke(USER)
        with self.assertRaises(Fault): self.broker.poll(identity, {})
        with self.assertRaises(Fault): self.c.updates.authorize(assigned['ticket'])
        self.assertIsNotNone(self.c.read(USER)['operation'])

    def test_generation_owner_and_allowlist_changes_cancel_machine_authorization(self):
        import copy
        identity = self.c.updates.enroll(USER); original = self.c.read(USER)
        for field, value in [('generation', 2), ('workspaceId', USER), ('lifecycle', 'archived'), ('bootstrapped', False)]:
            r = copy.deepcopy(original); r[field] = value; self.c.save(r)
            with self.assertRaises(Fault): self.broker.poll(identity, {})
        self.c.save(original); self.c.configuration['updateTestUsers'] = []
        with self.assertRaises(Fault): self.broker.poll(identity, {})
        with self.assertRaises(Fault): self.c.updates.enroll(USER)

    def test_lost_initial_reply_and_expired_known_ticket_renew_without_reassigning_release(self):
        identity = self.c.updates.enroll(USER)
        first = self.broker.poll(identity, {})
        recovered = self.broker.poll(identity, {})
        self.assertNotEqual(first['ticket'], recovered['ticket'])
        with self.assertRaises(Fault): self.c.updates.authorize(first['ticket'])
        self.c.updates.report(recovered['ticket'], {'reportNumber': 1, 'phase': 'downloading',
                                                  'manifestSha256': self.pointer['manifestSha256']})
        self.assertEqual(self.broker.poll(identity, {})['status'], 'recovery_required')
        r = self.c.read(USER); r['operation']['expiresAt'] = 0; self.c.save(r)
        self.objects['channels/sandbox.json'] = b'{"newer":"unassigned"}'
        with self.assertRaises(Fault): self.broker.poll(identity, {'ticket': first['ticket']})
        renewed = self.broker.poll(identity, {'ticket': recovered['ticket']})
        self.assertEqual(renewed['ticket'], recovered['ticket'])
        self.assertEqual(renewed['releaseId'], first['releaseId'])
        self.assertEqual(renewed['reportNumber'], 1)
        self.assertEqual(self.broker.delivery(renewed['ticket'])['releaseId'], first['releaseId'])

    def test_reported_completion_cannot_make_poll_claim_current_before_inspection(self):
        identity = self.c.updates.enroll(USER)
        self.complete_report()
        result = self.broker.poll(identity, {})
        self.assertEqual(result, {'schemaVersion': 1, 'status': 'verification_pending', 'phase': 'complete'})
        self.c.azure.command = Mock(side_effect=self.inspection_response)
        self.broker.reconcile(USER)
        self.assertEqual(self.broker.poll(identity, {})['status'], 'current')
        self.assertIsNone(self.c.read(USER)['operation'])
        self.lease.vm['properties']['vmId'] = USER
        replacement_identity = self.c.updates.enroll(USER)
        self.assertEqual(self.broker.poll(replacement_identity, {})['status'], 'assigned')
        self.assertEqual(self.c.read(USER)['operation']['vmId'], USER)

    def test_reconciled_ticket_ack_is_bound_and_independent_of_new_channel(self):
        identity = self.c.updates.enroll(USER)
        ticket = self.complete_report()
        self.c.azure.command = Mock(side_effect=self.inspection_response)
        self.broker.reconcile(USER)
        self.objects['channels/sandbox.json'] = b'{"newer":"unassigned"}'
        result = self.broker.poll(identity, {'ticket': ticket})
        self.assertEqual(result['status'], 'reconciled')
        self.assertEqual(result['vmId'], OTHER)
        self.assertEqual(result['reportNumber'], 4)
        self.assertNotIn('tokenHash', result); self.assertNotIn('ticket', result)
        self.assertEqual(self.broker.poll(identity, {'ticket': ticket}), result)
        self.assertIsNone(self.c.read(USER)['operation'])
        with self.assertRaises(Fault): self.broker.poll(identity, {'ticket': 'x' * 43})
        original = self.c.read(USER)
        for key, value in [('generation', 2), ('vmId', USER), ('independentlyVerifiedAt', None), ('tokenHash', None)]:
            r = self.c.read(USER); r['lastUpdate'][key] = value; self.c.save(r)
            with self.subTest(key=key), self.assertRaises(Fault): self.broker.poll(identity, {'ticket': ticket})
            self.c.save(original)

    def test_ticket_delivers_only_its_signed_release_even_after_channel_changes(self):
        ticket=self.broker.issue(USER)
        self.objects['channels/sandbox.json']=b'{"newer":"pointer"}'
        value=self.broker.delivery(ticket)
        self.assertEqual(value['generation'],1);self.assertEqual(value['manifestSha256'],self.pointer['manifestSha256'])
        self.assertEqual(set(value['artifacts']),{'office-viewer','python-runtime'})
        self.assertTrue(all(0<c.args[1]<=300 for c in self.storage.read_link.call_args_list))
        self.assertNotIn('trustAnchor',value)

    def test_unknown_expired_and_replaced_machine_tickets_issue_no_links(self):
        ticket=self.broker.issue(USER)
        for wrong in ['bad','z'*43]:
            with self.assertRaises(Fault):self.broker.delivery(wrong)
        self.lease.vm['properties']['vmId']=USER
        with self.assertRaises(Fault):self.broker.delivery(ticket)
        self.lease.vm['properties']['vmId']=OTHER
        r=self.c.read(USER);r['operation']['expiresAt']=0;self.c.save(r)
        with self.assertRaises(Fault):self.broker.delivery(ticket)
        self.storage.read_link.assert_not_called()

    def test_tampered_object_and_pointer_never_create_update_operation(self):
        self.objects[self.pointer['manifestBlob']]+=b' '
        with self.assertRaisesRegex(ReleaseError,'release_object_hash_mismatch'):self.broker.issue(USER)
        self.assertIsNone(self.c.read(USER)['operation'])
        self.objects[self.pointer['manifestBlob']]=self.raw
        self.objects['channels/sandbox.json']=json.dumps({**self.pointer,'releaseId':'forged'}).encode()
        with self.assertRaisesRegex(ReleaseError,'release_pointer_mismatch'):self.broker.issue(USER)
        self.assertIsNone(self.c.read(USER)['operation'])

    def test_applying_persists_trust_and_new_logins_cannot_launch_provisioning(self):
        ticket=self.broker.issue(USER);r=self.c.read(USER)
        self.c.verify.identity.return_value=(USER,EMAIL)
        self.c.executor.shutdown();self.c.executor=Mock()
        self.assertEqual(self.c.prepare(TOKEN)['status'],'pending')
        self.c.executor.submit.assert_not_called()
        for n,phase in enumerate(['downloading','prepared','applying'],1):
            self.c.updates.report(ticket,{'reportNumber':n,'phase':phase,'manifestSha256':self.pointer['manifestSha256']})
        self.assertEqual(self.c.read(USER)['releaseTrust']['highestSequence'],1)
        self.assertFalse(self.c.ready(self.c.read(USER)))
        with self.assertRaises(Fault):self.broker.delivery(ticket)

    def complete_report(self):
        ticket = self.broker.issue(USER)
        for n, phase in enumerate(['downloading', 'prepared', 'applying', 'complete'], 1):
            self.c.updates.report(ticket, {'reportNumber': n, 'phase': phase,
                                          'manifestSha256': self.pointer['manifestSha256']})
        return ticket

    def inspection_response(self, name, script):
        import re
        self.assertEqual(name, 'editorlm-ws-12345678')
        self.assertNotIn('import cloud_release_inspection', script)
        self.assertIn("HTTPConnection('169.254.169.254'", script)
        self.assertNotIn(self.lease.ticket, script)
        encoded = re.search(r"base64.b64decode\('([A-Za-z0-9+/=]+)'\)", script)[1]
        expected = json.loads(base64.b64decode(encoded))
        value = {k: expected[k] for k in ('nonce', 'generation', 'vmId', 'releaseId')}
        value.update(manifestSha256=expected['trust']['manifestSha256'],
                     componentsVerified=len(expected['components']),
                     filesVerified=sum(c['inventory']['files'] for c in expected['components']))
        return 'EDITORLM_RELEASE_INSPECTION=' + json.dumps(value)

    def test_arm_inspection_and_external_receipt_required_before_reopening(self):
        self.complete_report()
        self.c.azure.command = Mock(side_effect=self.inspection_response)
        evidence = self.broker.reconcile(USER)
        self.assertEqual(evidence['filesVerified'], 3)
        self.assertIsNone(self.c.read(USER)['operation'])
        receipts = list((self.c.root / 'update-receipts').glob('*.json'))
        self.assertEqual(len(receipts), 1)
        self.assertEqual(json.loads(receipts[0].read_bytes()), evidence)
        self.assertIn('independentlyVerifiedAt', self.c.read(USER)['lastUpdate'])

    def test_missing_failed_stale_or_duplicate_arm_response_keeps_access_fenced(self):
        self.complete_report()
        for response in ['', 'EDITORLM_RELEASE_INSPECTION_FAILED', 'EDITORLM_RELEASE_INSPECTION={}',
                         'EDITORLM_RELEASE_INSPECTION={}\nEDITORLM_RELEASE_INSPECTION={}']:
            self.c.azure.command = Mock(return_value=response)
            with self.assertRaises(ReleaseError): self.broker.reconcile(USER)
            self.assertIsNotNone(self.c.read(USER)['operation'])
        self.assertFalse((self.c.root / 'update-receipts').exists())

    def test_actual_vm_replaced_during_inspection_keeps_operation(self):
        self.complete_report()
        def replaced(name, script):
            output = self.inspection_response(name, script)
            self.lease.vm['properties']['vmId'] = USER
            return output
        self.c.azure.command = Mock(side_effect=replaced)
        with self.assertRaisesRegex(ReleaseError, 'release_machine_changed'): self.broker.reconcile(USER)
        self.assertIsNotNone(self.c.read(USER)['operation'])

    def test_detached_disk_blocks_inspection_before_guest_command(self):
        self.complete_report()
        self.lease.disk['managedBy'] = None
        self.c.azure.command = Mock()
        with self.assertRaisesRegex(ReleaseError, 'release_disk_changed'): self.broker.reconcile(USER)
        self.c.azure.command.assert_not_called()

    def test_signature_rechecked_before_inspecting_a_reported_success(self):
        self.complete_report()
        self.objects[self.pointer['manifestBlob']] += b' '
        self.c.azure.command = Mock()
        with self.assertRaisesRegex(ReleaseError, 'release_object_hash_mismatch'): self.broker.reconcile(USER)
        self.c.azure.command.assert_not_called()


class ReleaseStorageTests(unittest.TestCase):
    def test_only_release_transport_uses_larger_bounded_response(self):
        from workspace_http import Http
        ordinary=Http();release=ReleaseStorage()
        self.assertEqual(ordinary.max_bytes,2*1024*1024)
        self.assertEqual(release.http.max_bytes,12*1024*1024)
        for client in [ordinary,release.http]:
            response=Mock();response.status_code=200;response.headers={}
            response.iter_content.return_value=[b'x'*(3*1024*1024)]
            context=Mock();context.__enter__=Mock(return_value=response);context.__exit__=Mock(return_value=False)
            client.session.request=Mock(return_value=context)
            if client is ordinary:
                with self.assertRaises(Fault):client.call('GET','https://example.invalid',raw=True)
            else:self.assertEqual(len(client.call('GET','https://example.invalid',raw=True)[2]),3*1024*1024)
            response.iter_content.return_value=[b'x'*(12*1024*1024+1)]
            with self.assertRaises(Fault):client.call('GET','https://example.invalid',raw=True)
        for value in [True,0,12*1024*1024+1]:
            with self.assertRaises(ValueError):Http(max_bytes=value)

    def test_links_are_read_only_container_scoped_and_short_lived(self):
        import base64
        s=ReleaseStorage(clock=lambda:100000)
        s.current_key=lambda:{'SignedOid':USER,'SignedTid':OTHER,'SignedStart':'1970-01-02T00:00:00Z',
            'SignedExpiry':'1970-01-03T00:00:00Z','SignedService':'b','SignedVersion':'2021-12-02','Value':base64.b64encode(b'x'*32).decode()}
        url=s.read_link('artifacts/'+'a'*64,300);parts=urlsplit(url);query=parse_qs(parts.query)
        self.assertEqual(parts.hostname,'steditorlmtestc05ec920.blob.core.windows.net')
        self.assertEqual(parts.path,'/releases/artifacts/'+'a'*64)
        self.assertEqual(query['sp'],['r']);self.assertEqual(query['spr'],['https'])
        for name in ['../transfers/a','channels/sandbox.json','artifacts/a?sig=other']:
            with self.assertRaises(ReleaseError):s.read_link(name,300)
        with self.assertRaises(ReleaseError):s.read_link('artifacts/'+'a'*64,301)

if __name__=='__main__':unittest.main()
