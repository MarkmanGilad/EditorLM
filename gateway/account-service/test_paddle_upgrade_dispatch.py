"""Synthetic HTTP and store callbacks: never a real provider operation."""
from copy import deepcopy
import hashlib
import json
import unittest
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI, PaddleConfiguration
from paddle_payment import tags
from paddle_upgrade_dispatch import dispatch_upgrade
from paddle_upgrade_items import upgrade_item_contract
from payment_store import PaymentStoreFault
from test_account_deployment import TARGET
from test_paddle_api import KEY
from test_paddle_upgrade import fixture
from test_paddle_upgrade_items_preview import preview_fixture


class UpgradeDispatchTests(unittest.TestCase):
    def setup_flow(self, *, lost_permission=False, lost_record=False, failure=None, alter=None, full_items=False):
        context, original, preview = fixture()
        if full_items:
            context, preview = preview_fixture()
            original['items'].extend(deepcopy(preview['items'][1:]))
        context.update(id=str(uuid4()), state='accepted')
        state = {'permission': None, 'record': None, 'calls': [], 'authorizations': 0, 'writes': 0}
        def authorize(projection, evidence):
            state['authorizations'] += 1
            if state['permission']:
                return {'should_send': False}
            dispatch = str(uuid4())
            custom = tags(context['target'], context['intent']) | {
                'editorlm_upgrade_id': context['id'], 'editorlm_upgrade_dispatch_id': dispatch,
                'editorlm_upgrade_quote_sha256': 'a'*64}
            permission = {'preparation_id': context['id'], 'dispatch_id': dispatch, 'quote_sha256': 'a'*64,
                          'context': deepcopy(context), 'should_send': True, 'valid_for_seconds': 30,
                          'request': {'items': (upgrade_item_contract(context)['items'] if full_items else
                                               [{'price_id': context['offer']['provider_price_id'], 'quantity': 1}]),
                                      'next_billed_at': context['next_billed_at'], 'custom_data': custom,
                                      'proration_billing_mode': 'prorated_immediately', 'on_payment_failure': 'prevent_change'}}
            state['permission'] = deepcopy(permission)
            if alter:
                alter(permission)
            if lost_permission:
                raise PaymentStoreFault()
            return permission
        def record(outcome, evidence):
            self.assertRegex(evidence, r'^[a-f0-9]{64}$')
            state['record'] = {'outcome': outcome, 'evidence_sha256': evidence}
            if lost_record:
                raise PaymentStoreFault()
            return state['record']
        def provider(request):
            state['calls'].append((request.method, request.url.path))
            self.assertEqual(request.url.host, 'sandbox-api.paddle.com')
            if request.method == 'GET':
                return httpx.Response(200, json={'data': deepcopy(original)})
            if request.url.path.endswith('/preview'):
                return httpx.Response(200, json={'data': deepcopy(preview)})
            state['writes'] += 1
            self.assertEqual(request.method, 'PATCH')
            self.assertEqual(request.url.path, '/subscriptions/' + context['intent']['subscription_id'])
            self.assertIsNotNone(state['permission'], 'provider write preceded durable permission')
            body = json.loads(request.content)
            self.assertEqual(body, state['permission']['request'])
            if failure == 'timeout':
                raise httpx.ReadTimeout('synthetic lost mutation reply')
            if failure == 'rejected':
                response = httpx.Response(400, json={'error': {'code': 'synthetic_rejection'}})
                state['rejection_hash'] = hashlib.sha256(response.content).hexdigest()
                return response
            if failure == 'malformed':
                return httpx.Response(400, text='untrusted non-JSON error')
            changed = deepcopy(preview) | {'id': context['intent']['subscription_id'], 'custom_data': body['custom_data']}
            if failure == 'foreign':
                changed['customer_id'] = 'ctm_'+'z'*26
            return httpx.Response(200, json={'data': changed})
        api = PaddleAPI(PaddleConfiguration(TARGET, 'sandbox', KEY), transport=httpx.MockTransport(provider))
        self.addCleanup(api.close)
        return api, context, authorize, record, state

    def test_one_authorized_fixed_patch_records_observation_not_payment(self):
        api, context, authorize, record, state = self.setup_flow()
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'observed')
        self.assertEqual(state['writes'], 1)
        self.assertEqual(set(state['record']), {'outcome', 'evidence_sha256'})
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'reconciliation_pending')
        self.assertEqual(state['writes'], 1)

    def test_full_item_consent_sends_every_retained_addon_once(self):
        api, context, authorize, record, state = self.setup_flow(full_items=True)
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'observed')
        self.assertEqual(len(state['permission']['request']['items']), 4)
        self.assertEqual(set(state['record']), {'outcome', 'evidence_sha256'})
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'reconciliation_pending')
        self.assertEqual(state['writes'], 1)

    def test_partial_or_changed_addon_permission_never_enters_mutation(self):
        for mutation in ('missing', 'quantity', 'duplicate', 'source'):
            def alter(permission):
                if mutation == 'missing': permission['request']['items'].pop()
                elif mutation == 'quantity': permission['request']['items'][1]['quantity'] = 2
                elif mutation == 'duplicate': permission['request']['items'].append(deepcopy(permission['request']['items'][1]))
                else: permission['context']['paid_items'][1]['transaction_id'] = 'txn_'+'z'*26
            with self.subTest(mutation=mutation):
                api, context, authorize, record, state = self.setup_flow(full_items=True, alter=alter)
                self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'not_sent')
                self.assertEqual(state['writes'], 0)

    def test_uncertain_full_item_write_is_not_repeated(self):
        for failure in ('timeout', 'foreign'):
            with self.subTest(failure=failure):
                api, context, authorize, record, state = self.setup_flow(full_items=True, failure=failure)
                self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'unknown')
                calls = list(state['calls'])
                self.assertEqual(dispatch_upgrade(api, context | {'state':'uncertain'}, authorize, record), 'reconciliation_pending')
                self.assertEqual(state['calls'], calls)
                self.assertEqual(state['writes'], 1)
    def test_lost_authorization_commit_reply_never_sends(self):
        api, context, authorize, record, state = self.setup_flow(lost_permission=True)
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'not_sent')
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'reconciliation_pending')
        self.assertEqual(state['writes'], 0)
        self.assertEqual(state['record']['outcome'], 'not_sent')

    def test_lost_permission_and_lost_abort_receipt_remain_uncertain_without_http(self):
        api, context, authorize, record, state = self.setup_flow(lost_permission=True, lost_record=True)
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'uncertain')
        self.assertEqual(state['writes'], 0)
        self.assertEqual(state['record']['outcome'], 'not_sent')

    def test_timeout_retains_unknown_and_never_automatically_resends(self):
        api, context, authorize, record, state = self.setup_flow(failure='timeout')
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'unknown')
        self.assertEqual(state['record']['outcome'], 'unknown')
        calls = list(state['calls'])
        self.assertEqual(dispatch_upgrade(api, context | {'state': 'uncertain'}, authorize, record), 'reconciliation_pending')
        self.assertEqual(state['calls'], calls)
        self.assertEqual(state['writes'], 1)

    def test_lost_result_commit_does_not_repeat_provider_write(self):
        api, context, authorize, record, state = self.setup_flow(lost_record=True)
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'uncertain')
        self.assertEqual(state['record']['outcome'], 'observed')
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'reconciliation_pending')
        self.assertEqual(state['writes'], 1)

    def test_expired_reply_or_changed_body_aborts_before_http(self):
        for changed in (False, True):
            def alter(permission):
                permission['request']['items'][0]['price_id'] = 'pri_'+'z'*26
            api, context, authorize, record, state = self.setup_flow(alter=alter if changed else None)
            clock = iter([0, 31])
            self.assertEqual(dispatch_upgrade(api, context, authorize, record, monotonic=lambda: next(clock)), 'not_sent')
            self.assertEqual(state['writes'], 0)

    def test_structured_rejection_differs_from_malformed_or_foreign_response(self):
        for failure, outcome in [('rejected','rejected'), ('malformed','unknown'), ('foreign','unknown')]:
            with self.subTest(failure=failure):
                api, context, authorize, record, state = self.setup_flow(failure=failure)
                self.assertEqual(dispatch_upgrade(api, context, authorize, record), outcome)
                self.assertEqual(state['writes'], 1)
                if outcome == 'rejected':
                    self.assertEqual(state['record']['evidence_sha256'], state['rejection_hash'])

    def test_nonaccepted_state_and_foreign_target_do_not_authorize(self):
        api, context, authorize, record, state = self.setup_flow()
        self.assertEqual(dispatch_upgrade(api, context | {'state': 'quoted'}, authorize, record), 'not_ready')
        self.assertEqual(state['calls'], [])
        context['target'] = context['target'] | {'environment': 'live'}
        self.assertEqual(dispatch_upgrade(api, context, authorize, record), 'preview_unavailable')
        self.assertEqual(state['authorizations'], 0)
        self.assertEqual(state['calls'], [])


if __name__ == '__main__':
    unittest.main()
