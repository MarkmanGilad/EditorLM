import json
import os
import unittest
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient
from app import app, store
from managed_usage import credit_usage_enabled

ENV = {'EDITORLM_SKILL_ACCOUNTING': 'credits-new-azure', 'EDITORLM_SKILL_PROJECT_REF': 'abcdefghijklmnopqrst',
       'SUPABASE_URL': 'https://abcdefghijklmnopqrst.supabase.co', 'SUPABASE_PUBLISHABLE_KEY': 'synthetic-publishable'}


class ManagedUsageTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.headers = {'Authorization': 'Bearer synthetic', 'X-EditorLM-Client-Version': store.manifest['minimumClientVersion'],
                        'X-Client-Request-Id': str(uuid4())}

    def test_target_configuration_cannot_silently_skip_new_ledger(self):
        with patch.dict(os.environ, {}, clear=True): self.assertFalse(credit_usage_enabled())
        for changes in [{'EDITORLM_SKILL_ACCOUNTING': 'legacy'}, {'EDITORLM_SKILL_PROJECT_REF': 'zzzzzzzzzzzzzzzzzzzz'},
                        {'SUPABASE_URL': 'https://kggaqypblwbpttlovtns.supabase.co'}]:
            with patch.dict(os.environ, ENV | changes, clear=True), self.assertRaises(HTTPException): credit_usage_enabled()

    def transport(self, handler):
        factory = httpx.AsyncClient
        return patch('managed_usage.httpx.AsyncClient', side_effect=lambda **kwargs: factory(transport=httpx.MockTransport(handler), **kwargs))

    def test_all_eight_routes_record_only_closed_metadata_before_content_or_package_authorization(self):
        calls = []
        def provider(request):
            self.assertEqual(request.url.host, 'abcdefghijklmnopqrst.supabase.co')
            self.assertEqual(request.url.path, '/rest/v1/rpc/authorize_editorlm_managed_call')
            body = json.loads(request.content)
            self.assertEqual(set(body), {'p_call_id', 'p_operation', 'p_client_version'})
            UUID(body['p_call_id']); self.assertEqual(body['p_client_version'], self.headers['X-EditorLM-Client-Version'])
            calls.append(body)
            return httpx.Response(200, json={'contract': 'managed-calls-v1', 'call_id': body['p_call_id'], 'decision': 'allowed', 'recorded': True})
        routes = [('/v1/skills/get', {'name': 'private-unknown-skill'}, 'skill'),
                  ('/v1/project-workflow/get', {}, 'workflow'),
                  ('/v1/skills/references/get', {'name': 'private-unknown', 'version': '1.0.0', 'reference_ids': ['private-reference']}, 'reference'),
                  ('/v1/impairment-schedule/lookup', {'query': 'private medical query'}, 'schedule'),
                  ('/v1/capabilities/catalog', None, 'capability_catalog'),
                  ('/v1/capabilities/resolve', {'releases': [{'id': 'editorlm.core'}], 'os': 'linux', 'arch': 'x64'}, 'capability_resolve'),
                  ('/v1/capabilities/authorize', {'releases': [{'id': 'editorlm.core', 'version': '1.0.0'}]}, 'capability_authorize'),
                  ('/v1/capabilities/assets/editorlm.core/1.0.0/private.zip', None, 'capability_asset')]
        with patch.dict(os.environ, ENV, clear=True), self.transport(provider), patch('capability_routes.rpc', new=AsyncMock(return_value=[])):
            for path, body, operation in routes:
                reply = self.client.get(path, headers=self.headers) if body is None else self.client.post(path, headers=self.headers, json=body)
                self.assertNotEqual(reply.status_code, 500, reply.text)
                self.assertEqual(calls[-1]['p_operation'], operation)
        self.assertEqual(len(calls), 8)
        self.assertEqual(len({c['p_call_id'] for c in calls}), 8)
        self.assertNotIn('private', json.dumps(calls))

    def test_no_delivery_if_record_missing_wrong_receipt_or_lost_reply_and_no_automatic_retry(self):
        for failure in ['missing', 'wrong_id', 'timeout', 'old_contract', 'bad_json', 'bad_decision']:
            calls = []
            def provider(request):
                body = json.loads(request.content); calls.append(body)
                if failure == 'timeout': raise httpx.ReadTimeout('synthetic private error')
                if failure == 'bad_json': return httpx.Response(200, text='private')
                return httpx.Response(200, json={'contract': 'old' if failure == 'old_contract' else 'managed-calls-v1',
                    'call_id': str(uuid4()) if failure == 'wrong_id' else body['p_call_id'],
                    'decision': [] if failure == 'bad_decision' else 'allowed', 'recorded': failure != 'missing'})
            with patch.dict(os.environ, ENV, clear=True), self.transport(provider), patch('app.store.load') as load:
                reply = self.client.post('/v1/skills/get', headers=self.headers, json={'name': 'editorlm-draft'})
                self.assertEqual(reply.status_code, 503, (failure, reply.text))
                self.assertEqual(reply.json(), {'error': 'managed_usage_unavailable'})
                load.assert_not_called(); self.assertEqual(len(calls), 1)

    def test_admission_denials_and_invalid_metadata_never_deliver(self):
        for decision, status in [('unauthenticated', 401), ('entitlement_required', 403), ('rate_limited', 429)]:
            def provider(request):
                body = json.loads(request.content)
                return httpx.Response(200, json={'contract': 'managed-calls-v1', 'call_id': body['p_call_id'], 'decision': decision, 'recorded': decision != 'unauthenticated'})
            with patch.dict(os.environ, ENV, clear=True), self.transport(provider), patch('app.store.load') as load:
                self.assertEqual(self.client.post('/v1/skills/get', headers=self.headers, json={'name': 'editorlm-draft'}).status_code, status)
                load.assert_not_called()
        with patch.dict(os.environ, ENV, clear=True), patch('app.authorize_recorded_request', new=AsyncMock()) as record:
            reply = self.client.post('/v1/skills/get', headers=self.headers | {'X-EditorLM-Client-Version': '1.0.0-' + 'a' * 70}, json={'name': 'editorlm-draft'})
            self.assertEqual(reply.status_code, 400); record.assert_not_called()


if __name__ == '__main__': unittest.main()
