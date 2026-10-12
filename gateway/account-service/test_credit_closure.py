"""Local owner-consent and retry boundaries; no real cloud or payment requests."""
import copy
import json
import re
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timezone
from unittest.mock import patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from account_gateway import AccountFault, AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions, BrowserFault
from cloud_workspace_client import prepare_closure_inventory,execute_closure_step
from credit_closure_flow import CreditClosureFlow, PURPOSE
from credit_closure_gateway import checked_snapshot
from email_signin import EmailSignIn
from test_account_deployment import TARGET
from test_admin_web import hidden_fields
from test_auth import MemoryStore
from test_browser import BrowserProvider, USER, OTHER
from web_app import create_app


def preview():
    return {'balance_unit': 'microcredits', 'units_per_credit': '1000000', 'state': 'confirmation_required',
            'notice_version': 'credit-cloud-closure-v1', 'inventory_id': str(uuid4()),
            'manifest': {'controller_id': str(uuid4()), 'workspace_id': str(uuid4()),
                         'resources': [{'id': 'private-resource-identity', 'kind': 'documents_disk'}]},
            'manifest_sha256': 'a' * 64, 'expires_at': '2026-10-10T00:10:00+00:00',
            'remaining_credit_units': '400000001', 'reserved_credit_units': '1'}


def closing(command):
    return {'balance_unit': 'microcredits', 'units_per_credit': '1000000', 'state': 'closing',
            'action_id': command['p_action_id'], 'scope': command['p_scope'],
            'confirmed_credit_units': command['p_confirmed_credit_units'], 'inventory_id': command['p_inventory_id'],
            'confirmed_at': '2026-10-10T00:00:01Z', 'blockers': ['unsettled_work', 'resource_confirmation_pending']}


class CreditClosureTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 10, 10, tzinfo=timezone.utc).timestamp()
        self.origin = TARGET.web_origin
        self.provider = BrowserProvider()
        self.store = MemoryStore(lambda: self.now, ledger_unit="microcredits")
        self.sessions = BrowserSessions(self.store, self.provider, clock=lambda: self.now)
        with self.store.transaction() as tx:
            self.cookie = self.sessions.issue(tx, AuthSession('browser-access', 'browser-refresh', 3600, USER), 'en')
        self.context = self.sessions.read(self.cookie)
        self.snapshot, self.calls, self.request_fault = preview(), [], None
        self.preview_fault = None
        self.gateway = AccountGateway('http://127.0.0.1', 'sb_publishable_fixture', local_test=True,
                                      ledger_unit='microcredits', transport=httpx.MockTransport(self.rpc))
        self.flow = CreditClosureFlow(self.sessions, self.gateway)
        email = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.client = TestClient(create_app(email, self.origin, self.gateway), base_url=self.origin, follow_redirects=False)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.client.cookies.set(SESSION_COOKIE, self.cookie)

    def rpc(self, request):
        name = request.url.path.rsplit('/', 1)[-1]
        args = json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_current_editorlm_credit_closure':
            return httpx.Response(400, json={'message': self.preview_fault}) if self.preview_fault else httpx.Response(200, json=self.snapshot)
        if name=='finish_editorlm_credit_account_closure':
            self.assertEqual(args,{'p_action_id':self.snapshot['action_id']})
            self.snapshot={key:value for key,value in self.snapshot.items() if key not in {'inventory_id','confirmed_at'}}
            self.snapshot.update(state='closed_auth_cleanup_pending',blockers=[],cancelled_credit_units='400000001',
                closed_at='2026-10-10T00:01:00Z',retention_until='2027-10-10T00:01:00Z')
            return httpx.Response(200,json=self.snapshot)
        self.assertEqual(name, 'request_editorlm_credit_account_closure')
        # Durability must precede the request, including its first attempt.
        with self.store.transaction() as tx:
            saved = tx.get(PURPOSE, self.flow.key(self.context))
            self.assertEqual(saved['phase'], 'sending')
            self.assertEqual(saved['command'], args)
            self.assertNotIn('browser-access', json.dumps(saved))
        if self.request_fault:
            return httpx.Response(400, json={'message': self.request_fault})
        self.snapshot = closing(args)
        return httpx.Response(200, json=self.snapshot)

    def post(self, path, fields):
        return self.client.post(path, data=fields, headers={'origin': self.origin})

    def consent(self):
        response = self.client.get('/account/close')
        self.assertEqual(response.status_code, 200)
        return hidden_fields(response) | {'scope': 'retain_documents', 'reason': 'Owner request', 'confirm': 'yes'}

    def test_credit_review_is_exact_and_does_not_disclose_resource_ids(self):
        response = self.client.get('/account/close')
        self.assertIn('400.000001', response.text)
        self.assertIn('0.000001', response.text)
        self.assertIn('Documents disk: 1', response.text)
        for value in ('tokens', 'private-resource-identity', 'browser-access', self.snapshot['manifest_sha256']):
            self.assertNotIn(value, response.text)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(hidden_fields(response), hidden_fields(self.client.get('/account/close')))

    def continue_fields(self):
        self.post('/account/close',self.consent())
        self.snapshot['blockers']=['resource_confirmation_pending']
        page=self.client.get('/account/close')
        self.assertIn('/account/close/continue',page.text)
        self.assertNotIn('credit-closure.js',page.text)
        return hidden_fields(page)

    def test_manual_continuation_checks_owner_and_csrf_before_controller_and_finishes_only_after_receipt(self):
        fields=self.continue_fields();action=self.snapshot['action_id'];inventory=self.snapshot['inventory_id']
        with patch('credit_closure_flow.execute_closure_step',return_value={'state':'pending','action_id':action}) as step:
            self.client.get('/account/close');step.assert_not_called()
            for extra in ({'csrf':'bad'},{'action_id':str(uuid4())},{'inventory_id':str(uuid4())},{'scope':'delete_documents'}):
                self.assertEqual(self.post('/account/close/continue',fields|extra).status_code,403)
            step.assert_not_called()
            page=self.post('/account/close/continue',fields)
            self.assertEqual(page.status_code,200);self.assertNotIn('Account closed.',page.text)
            self.assertFalse(any(name.startswith('finish_') for name,_ in self.calls))
            step.assert_called_once_with('browser-access',USER,inventory,action,deployment=self.gateway.deployment)
            step.return_value={'recorded':True,'action_id':action}
            page=self.post('/account/close/continue',fields)
            self.assertEqual(page.status_code,200);self.assertIn('Account closed.',page.text)
            self.assertNotIn('/account/close/continue',page.text)
            count=step.call_count
            self.assertEqual(self.post('/account/close/continue',fields).status_code,200)
            self.assertEqual(step.call_count,count)

    def test_new_blocker_prevents_controller_and_finalization(self):
        fields=self.continue_fields()
        with patch('credit_closure_flow.execute_closure_step') as step:
            for blocker in ('unsettled_work','legal_hold','subscription_cancellation_pending'):
                self.snapshot['blockers']=['resource_confirmation_pending',blocker]
                page=self.post('/account/close/continue',fields)
                self.assertEqual(page.status_code,200)
                self.assertNotIn('/account/close/continue',page.text)
            step.assert_not_called()
            self.assertFalse(any(name.startswith('finish_') for name,_ in self.calls))

    def test_resource_failure_shows_attention_and_cannot_claim_closed(self):
        fields=self.continue_fields()
        with patch('credit_closure_flow.execute_closure_step',return_value={'state':'requires_attention'}):
            page=self.post('/account/close/continue',fields)
        self.assertIn('operator attention',page.text)
        self.assertNotIn('/account/close/continue',page.text)
        self.assertFalse(any(name.startswith('finish_') for name,_ in self.calls))

    def test_recorded_resources_still_reconcile_controller_acknowledgement_before_finishing(self):
        fields=self.continue_fields();self.snapshot['blockers']=[]
        with patch('credit_closure_flow.execute_closure_step',return_value={'recorded':True}) as step:
            page=self.post('/account/close/continue',fields)
        self.assertIn('Account closed.',page.text);step.assert_called_once()

    def test_explicit_scope_and_separate_deletion_consent_are_required(self):
        fields = self.consent()
        for change in ({'scope': 'delete_documents'}, {'scope': ''}, {'confirm': ''}, {'delete_documents': 'yes'},
                       {'reason': ''}, {'reason': 'x' * 301}, {'reason': 'x\ny'}, {'csrf': 'bad'}, {'p_confirmed_credit_units': '0'}):
            self.assertEqual(self.post('/account/close', fields | change).status_code, 403)
        self.assertFalse(any(name.startswith('request_') for name, _ in self.calls))
        response = self.post('/account/close', fields | {'scope': 'delete_documents', 'delete_documents': 'yes'})
        self.assertEqual(response.status_code, 200)
        self.assertIn('Closure is still in progress', response.text)
        self.assertNotIn('Account closed.', response.text)

    def test_uncertain_command_survives_balance_change_new_session_and_expiry(self):
        fields = self.consent()
        self.request_fault = 'unknown-provider-error'
        response = self.post('/account/close', fields)
        self.assertEqual(response.status_code, 503)
        first = [args for name, args in self.calls if name.startswith('request_')][-1]
        self.snapshot['remaining_credit_units'] = '900000000'
        self.now += 601
        # Recreate the flow and a browser session with a different CSRF.
        self.flow = CreditClosureFlow(self.sessions, self.gateway)
        with self.store.transaction() as tx:
            cookie = self.sessions.issue(tx, AuthSession('browser-access', 'browser-refresh', 3600, USER), 'en')
        self.client.cookies.set(SESSION_COOKIE, cookie)
        pending = self.client.get('/account/close')
        # Random hidden request IDs may contain 900; inspect the displayed amount.
        self.assertEqual(re.findall(r'<p>Approved credits: ([^<]+)</p>', pending.text), ['400.000001'])
        retry = hidden_fields(pending)
        self.assertEqual(retry['action_id'], first['p_action_id'])
        self.assertEqual(self.post('/account/close/retry', retry | {'scope': 'delete_documents'}).status_code, 403)
        self.request_fault = None
        self.assertEqual(self.post('/account/close/retry', retry).status_code, 200)
        self.assertEqual([args for name, args in self.calls if name.startswith('request_')], [first, first])

    def test_definite_balance_rejection_requires_fresh_review(self):
        fields = self.consent()
        self.request_fault = 'closure_balance_changed'
        self.snapshot['remaining_credit_units'] = '399000000'
        response = self.post('/account/close', fields)
        self.assertEqual(response.status_code, 409)
        fresh = hidden_fields(response)
        self.assertNotEqual(fresh['review_id'], fields['review_id'])
        self.assertEqual(self.post('/account/close', fields).status_code, 403)
        self.request_fault = None
        self.assertEqual(self.post('/account/close', fresh | {'scope': 'retain_documents', 'reason': 'Rechecked', 'confirm': 'yes'}).status_code, 200)

    def test_owner_isolation_and_concurrent_scope_change(self):
        reviewed = self.flow.view(self.context)
        self.request_fault = 'account_service_unavailable'
        def accept(scope):
            try:
                self.flow.accept(self.context, reviewed['review_id'], scope, 'Same reason', 'yes', 'yes' if scope == 'delete_documents' else '')
            except (AccountFault, BrowserFault) as error:
                return error.code
        with ThreadPoolExecutor(max_workers=2) as executor:
            outcomes = list(executor.map(accept, ['retain_documents', 'delete_documents']))
        self.assertCountEqual(outcomes, ['account_service_unavailable', 'request_not_allowed'])
        with self.assertRaises(BrowserFault):
            self.flow.retry(replace(self.context, user_id=OTHER), reviewed['review_id'])
        self.assertEqual(len([1 for name, _ in self.calls if name.startswith('request_')]), 1)

    def test_preparation_is_post_only_and_reuses_id_after_lost_reply(self):
        self.preview_fault = 'closure_inventory_required'
        with patch('credit_closure_flow.prepare_closure_inventory') as prepare:
            page = self.client.get('/account/close')
            fields = hidden_fields(page)
            prepare.assert_not_called()
            prepare.side_effect = AccountFault()
            self.assertEqual(self.post('/account/close/prepare', fields).status_code, 503)
            self.assertEqual(hidden_fields(self.client.get('/account/close')), fields)
            self.snapshot['inventory_id'] = fields['inventory_id']
            def receipt(*args, **kwargs):
                self.preview_fault = None
                return {'id': fields['inventory_id'], 'manifest_sha256': self.snapshot['manifest_sha256'],
                        'controller_id': self.snapshot['manifest']['controller_id'], 'workspace_id': self.snapshot['manifest']['workspace_id'],
                        'expires_at': self.snapshot['expires_at']}
            prepare.side_effect = receipt
            response = self.post('/account/close/prepare', fields)
            self.assertEqual(response.status_code, 200)
            self.assertIn('review_id', hidden_fields(response))
            self.assertEqual(prepare.call_args_list[0].args, prepare.call_args_list[1].args)

    def test_expired_preparation_gets_new_id_without_consent(self):
        self.preview_fault = 'closure_inventory_required'
        fields = hidden_fields(self.client.get('/account/close'))
        with patch('credit_closure_flow.prepare_closure_inventory', side_effect=AccountFault('closure_inventory_changed')):
            response = self.post('/account/close/prepare', fields)
        self.assertEqual(response.status_code, 409)
        self.assertNotEqual(hidden_fields(response)['inventory_id'], fields['inventory_id'])
        self.assertFalse(any(name.startswith('request_') for name, _ in self.calls))

    def test_failure_to_persist_consent_never_sends_a_closure_command(self):
        reviewed = self.flow.view(self.context)
        original = self.store.put
        def fail(purpose, *args, **kwargs):
            if purpose == PURPOSE:
                raise RuntimeError('Synthetic durable store unavailable')
            return original(purpose, *args, **kwargs)
        with patch.object(self.store, 'put', side_effect=fail), self.assertRaises(RuntimeError):
            self.flow.accept(self.context, reviewed['review_id'], 'retain_documents', 'Close', 'yes', '')
        self.assertFalse(any(name.startswith('request_') for name, _ in self.calls))
        with self.store.transaction() as tx:
            self.assertEqual(tx.get(PURPOSE, self.flow.key(self.context))['phase'], 'review')

    def test_mismatched_closure_receipt_preserves_the_original_uncertain_command(self):
        reviewed = self.flow.view(self.context)
        original = self.gateway._rpc
        def mismatch(name, token, arguments):
            result = original(name, token, arguments)
            if name == 'request_editorlm_credit_account_closure':
                result['action_id'] = str(uuid4())
            return result
        with patch.object(self.gateway, '_rpc', side_effect=mismatch), self.assertRaises(AccountFault) as error:
            self.flow.accept(self.context, reviewed['review_id'], 'retain_documents', 'Close', 'yes', '')
        self.assertEqual(error.exception.code, 'account_response_invalid')
        with self.store.transaction() as tx:
            self.assertEqual(tx.get(PURPOSE, self.flow.key(self.context))['command']['p_action_id'], reviewed['review_id'])

    def test_closed_state_is_authoritative_even_without_local_consent_record(self):
        self.snapshot = {'balance_unit': 'microcredits', 'units_per_credit': '1000000', 'state': 'closed_auth_cleanup_pending',
                         'action_id': str(uuid4()), 'scope': 'retain_documents', 'confirmed_credit_units': '400000001',
                         'cancelled_credit_units': '399000001', 'closed_at': '2026-10-10T00:00:00Z',
                         'retention_until': '2027-10-10T00:00:00Z', 'blockers': []}
        response = self.client.get('/account/close')
        self.assertEqual(response.status_code, 200)
        self.assertIn('Account closed. Cancelled credits: 399.000001', response.text)
        self.assertIn('sign-in identity is still pending', response.text)
        self.assertEqual(set(hidden_fields(response)), {'csrf'})  # Navigation sign-out form only.


class ClosureContracts(unittest.TestCase):
    def test_execution_transport_binds_owner_action_inventory_and_fixed_target(self):
        inventory,action,controller=str(uuid4()),str(uuid4()),str(uuid4())
        result={'recorded':True,'action_id':action,'inventory_id':inventory,'account_id':USER,'controller_id':controller}
        def transport(request):
            self.assertEqual(str(request.url),'https://test-cloud.editorlm.com/api/editorlm/workspace/closure-execute')
            self.assertEqual(json.loads(request.content),{'inventory_id':inventory})
            self.assertEqual(request.headers['authorization'],'Bearer synthetic-owner')
            self.assertNotIn('cookie',request.headers)
            return httpx.Response(200,json=result)
        args=dict(deployment=TARGET,transport=httpx.MockTransport(transport))
        self.assertEqual(execute_closure_step('synthetic-owner',USER,inventory,action,**args),result)
        for change in ({'account_id':OTHER},{'action_id':str(uuid4())},{'inventory_id':str(uuid4())},{'recorded':1},{'extra':True}):
            original=result.copy();result.update(change)
            with self.subTest(change=change),self.assertRaises(AccountFault):execute_closure_step('synthetic-owner',USER,inventory,action,**args)
            result=original
        for state in ('pending','working','requires_attention'):
            result={'state':state,'action_id':action}
            self.assertEqual(execute_closure_step('synthetic-owner',USER,inventory,action,**args),result)
        with self.assertRaises(AccountFault):execute_closure_step('synthetic-owner',USER,inventory,action,deployment=None)

    def test_strict_snapshot_rejects_unknown_units_rounding_and_fields(self):
        valid = preview()
        self.assertEqual(checked_snapshot(valid), valid)
        for change in ({'balance_unit': 'tokens'}, {'remaining_credit_units': 400000001}, {'remaining_credit_units': '1.0'},
                       {'reserved_credit_units': '400000002'}, {'manifest_sha256': 'bad'}, {'expires_at': '2026-10-10'},
                       {'unexpected': True}, {'state': 'deleted'}, {'inventory_id': None}, {'manifest': []}):
            with self.subTest(change=change), self.assertRaises(AccountFault):
                checked_snapshot(valid | change)

    def test_transport_uses_only_new_fixed_target_and_owner_bound_receipts(self):
        inventory = str(uuid4())
        result = {'account_id': USER, 'controller_id': str(uuid4()), 'workspace_id': str(uuid4()),
                  'binding_revision': 1, 'id': inventory, 'manifest_sha256': 'a' * 64, 'expires_at': '2026-10-10T00:10:00Z'}
        calls = []
        def transport(request):
            calls.append(request)
            self.assertEqual(str(request.url), 'https://test-cloud.editorlm.com/api/editorlm/workspace/closure-inventory')
            self.assertEqual(json.loads(request.content), {'inventory_id': inventory})
            self.assertEqual(request.headers['authorization'], 'Bearer synthetic-owner')
            self.assertNotIn('cookie', request.headers)
            return httpx.Response(200, json=result)
        arguments = dict(deployment=TARGET, transport=httpx.MockTransport(transport))
        self.assertEqual(prepare_closure_inventory('synthetic-owner', USER, inventory, **arguments), result)
        for change in ({'account_id': OTHER}, {'id': str(uuid4())}, {'controller_id': None}, {'binding_revision': True}, {'unexpected': True}):
            original = copy.deepcopy(result)
            result.update(change)
            with self.subTest(change=change), self.assertRaises(AccountFault):
                prepare_closure_inventory('synthetic-owner', USER, inventory, **arguments)
            result = original
        count = len(calls)
        with self.assertRaises(AccountFault):
            prepare_closure_inventory('synthetic-owner', USER, inventory, deployment=None, transport=arguments['transport'])
        self.assertEqual(len(calls), count)
