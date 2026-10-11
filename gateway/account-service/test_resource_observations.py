from copy import deepcopy
import hashlib
import json
import unittest
from uuid import uuid4

import test_machine_billing as boundary
from resource_observations import ROLES, RESOURCE_FIELDS, arguments, checked


def sample(**changes):
    resources = [dict.fromkeys(RESOURCE_FIELDS) | dict(role=role, state='unknown') for role in ROLES]
    resources[0].update(state='present', physical_id=str(uuid4()), provider_sku='Synthetic_SKU', region='israelcentral', resource='test-vm', power='running')
    resources[1].update(state='present', physical_id=str(uuid4()), provider_sku='Synthetic_SKU', region='israelcentral', capacity_gib=64)
    resources[2].update(state='present', physical_id=str(uuid4()), provider_sku='Synthetic_SKU', region='israelcentral', capacity_gib=16, used_bytes='1073741824')
    return {k: boundary.intent()[k] for k in ('account_id', 'workspace_id', 'instance_id')} | dict(
        id=str(uuid4()), previous_id=None, binding_revision=1, sampled_at='2026-10-11T01:00:00.000001Z', resources=resources) | changes


class ResourceBoundaryTests(unittest.TestCase):
    setUp = boundary.MachineBoundaryTests.setUp

    def test_authenticated_sample_round_trip_does_not_use_financial_sql(self):
        payload = sample()
        receipt = {k: payload[k] for k in ('id', 'account_id', 'sampled_at')} | dict(controller_id=boundary.CONTROLLER, recorded_at='2026-10-11T01:00:01Z')
        self.connection.execute.return_value.fetchone.return_value = (receipt,)
        response = self.client.post('/internal/cloud-billing/observe-resources', json=payload, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), receipt)
        sql, params = self.connection.execute.call_args.args
        self.assertEqual(sql, 'select editorlm_web.record_resource_cost_sample(%s,%s)')
        self.assertEqual(params[0], boundary.CONTROLLER)
        self.assertEqual(json.loads(params[1]), payload)
        for changes in ({'controller_id': boundary.USER}, {'sampled_at': '2026-10-11T01:00:02.000001Z'}, {'extra': 'secret'}):
            self.connection.execute.return_value.fetchone.return_value = (receipt | changes,)
            self.assertEqual(self.client.post('/internal/cloud-billing/observe-resources', json=payload, headers=self.headers).status_code, 503)

    def test_browser_foreign_or_malformed_samples_never_reach_storage(self):
        payload = sample()
        for headers in ({}, self.headers | {'Origin': boundary.TARGET.web_origin}, self.headers | {'Cookie': 'session=ignored'}):
            self.assertEqual(self.client.post('/internal/cloud-billing/observe-resources', json=payload, headers=headers).status_code, 403)
        malformed = [payload | {'binding_revision': True}, payload | {'sampled_at': '2026-02-31T00:00:00.000000Z'},
                     payload | {'id': 'bad'}, payload | {'resources': payload['resources'][:2]}, payload | {'content': 'forbidden'}]
        for bad in malformed:
            self.assertEqual(self.client.post('/internal/cloud-billing/observe-resources', json=bad, headers=self.headers).status_code, 400)
        self.connection.execute.assert_not_called()

    def test_metadata_has_a_separate_rate_budget_from_financial_renewals(self):
        metadata_key = hashlib.sha256(('resource-cost-observations:' + boundary.CONTROLLER).encode()).hexdigest()
        financial_key = hashlib.sha256(('machine-billing:' + boundary.CONTROLLER).encode()).hexdigest()
        self.allow.side_effect = lambda key, *_: key != metadata_key
        response = self.client.post('/internal/cloud-billing/observe-resources', json=sample(), headers=self.headers)
        self.assertEqual(response.status_code, 429)
        self.connection.execute.assert_not_called()
        self.allow.assert_called_once_with(metadata_key, 600, 60)
        # A financial request still reaches its database function despite the
        # saturated metadata budget (the synthetic reply may be rejected).
        self.client.post('/internal/cloud-billing/reserve', json=boundary.intent(), headers=self.headers)
        self.assertEqual(self.allow.call_args.args[0], financial_key)
        self.connection.execute.assert_called_once()

    def test_unknown_and_absent_do_not_carry_invented_zero_usage_or_old_identity(self):
        value = sample()
        for state in ('unknown', 'absent'):
            value['resources'][2] = dict.fromkeys(RESOURCE_FIELDS) | dict(role='documents_disk', state=state)
            self.assertEqual(checked(value), value)
            for key, bad in [('used_bytes', '0'), ('capacity_gib', 16), ('physical_id', str(uuid4()))]:
                changed = deepcopy(value); changed['resources'][2][key] = bad
                with self.assertRaises(ValueError): arguments(changed)

    def test_closed_resource_schema_rejects_content_and_inconsistent_units(self):
        value = sample()
        invalid = [('used_bytes', '17179869185'), ('used_bytes', 1), ('used_bytes', '-1'), ('capacity_gib', True),
                   ('power', 'running'), ('region', 'global'), ('filename', 'private.pdf'), ('role', None)]
        for key, bad in invalid:
            changed = deepcopy(value); changed['resources'][2][key] = bad
            with self.subTest(key=key, bad=bad), self.assertRaises(ValueError): arguments(changed)
        value['resources'][2]['physical_id'] = value['resources'][0]['physical_id']
        with self.assertRaises(ValueError): arguments(value)


if __name__ == '__main__': unittest.main()
