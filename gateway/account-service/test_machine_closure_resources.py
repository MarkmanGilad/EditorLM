from copy import deepcopy
from types import SimpleNamespace
import unittest
from uuid import uuid4

from machine_closure_resources import validate_resources,resources_proof_request,validate_resources_receipt


class ClosureResourcesTests(unittest.TestCase):
    def setUp(self):
        self.payload=dict(action_id=str(uuid4()),inventory_id=str(uuid4()),manifest_sha256='a'*64,
            evidence_sha256='b'*64,observed_at='2026-10-11T00:00:00.000000Z',
            results=[dict(id='/subscriptions/test/disks/documents',kind='documents_disk',state='preserved')])

    def test_complete_bounded_receipt_is_bound_to_transport_bytes(self):
        proof,body=resources_proof_request(self.payload)
        self.assertNotIn('results',proof)
        self.assertLess(len(str(proof)),4096)
        changed=deepcopy(self.payload);changed['results'][0]['state']='deleted'
        other,other_body=resources_proof_request(changed)
        self.assertNotEqual(body,other_body)
        self.assertNotEqual(proof['results_transport_sha256'],other['results_transport_sha256'])
        validate_resources(self.payload|dict(results=[]))

    def test_malformed_or_partial_results_are_not_completion_receipts(self):
        for patch in (dict(account_id=str(uuid4())),dict(action_id=True),dict(inventory_id=None),
                      dict(evidence_sha256='secret'),dict(observed_at='2026-10-11T00:00:00Z'),
                      dict(results={}),dict(results=[{}]),dict(results=[self.payload['results'][0]]*33)):
            with self.subTest(patch=patch),self.assertRaises((ValueError,TypeError)):
                validate_resources(self.payload|patch)
        for patch in (dict(state='pending'),dict(kind=[]),dict(state=True),dict(id='a\nb'),
                      dict(kind='vm',state='preserved'),dict(secret='not-allowed')):
            value=self.payload|dict(results=[self.payload['results'][0]|patch])
            with self.subTest(patch=patch),self.assertRaises(ValueError):validate_resources(value)
        item=self.payload['results'][0]
        with self.assertRaises(ValueError):validate_resources(self.payload|dict(results=[item,item|dict(id=item['id'].upper())]))

    def test_response_requires_exact_owner_controller_and_boolean_receipt(self):
        identity=SimpleNamespace(account_id=str(uuid4()),controller_id=str(uuid4()))
        response=dict(account_id=identity.account_id,controller_id=identity.controller_id,recorded=True,
                      action_id=self.payload['action_id'],inventory_id=self.payload['inventory_id'])
        self.assertEqual(validate_resources_receipt(response,identity,self.payload),response)
        for patch in (dict(recorded=1),dict(account_id=str(uuid4())),dict(controller_id=str(uuid4())),
                      dict(inventory_id=str(uuid4())),dict(extra=True)):
            with self.subTest(patch=patch),self.assertRaises(ValueError):
                validate_resources_receipt(response|patch,identity,self.payload)


if __name__=='__main__':unittest.main()
