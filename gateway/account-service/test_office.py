import copy
import secrets
import threading
import unittest
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.testclient import TestClient

from browser_sessions import BrowserFault
from office_provider import OfficeProvider, OfficeFault, microsoft_url
from office_routes import register_office_routes
from office_service import OfficeService, office_configuration
from office_store import OfficeTransaction
from secret_records import RecordCipher, RecordFault, record_id
from web_app import SafeRequests

USER = '77000000-0000-4000-8000-000000000001'
OTHER = '77000000-0000-4000-8000-000000000002'
SOURCE, OP = 'a' * 64, 'b' * 64


class MemoryOfficeStore:
    def __init__(self):
        self.records, self.mutex = {}, threading.RLock()
        self.now = 1000

    @contextmanager
    def transaction(self):
        with self.mutex:
            before = copy.deepcopy(self.records)
            try:
                yield self
            except Exception:
                self.records = before
                raise

    def lock(self, user):
        pass  # transaction-wide fixture mutex, PostgreSQL uses per-user advisory locks.

    def get(self, purpose, key):
        row = self.records.get((purpose, key))
        return copy.deepcopy(row[0]) if row and (row[1] is None or row[1] > self.now) else None

    def put(self, purpose, key, value, expires_at=None, *, account_id=None):
        self.records[purpose, key] = (copy.deepcopy(value), expires_at, account_id)

    def delete(self, purpose, key):
        self.records.pop((purpose, key), None)

    def delete_user(self, user):
        self.records = {key: value for key, value in self.records.items() if value[2] != user}


class FakeOffice:
    def __init__(self):
        self.uploads, self.exchanges, self.refreshes = 0, 0, 0
        self.fail_upload, self.fail_token = False, False
        self.item_value = None
        self.on_complete = None

    def begin(self):
        return {'state': secrets.token_hex(24), 'auth_uri': 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'}

    def complete(self, flow, response):
        self.exchanges += 1
        if self.on_complete:
            self.on_complete()
        return {'cache': 'secret-cache', 'identity': 'stable-object-id', 'label': 'alias@example.test'}

    def token(self, connection):
        self.refreshes += 1
        connection['cache'] = 'refreshed-' + str(self.refreshes)
        if self.fail_token:
            raise OfficeFault('office_reconnect_required', 409)
        return 'secret-graph-token'

    def folder(self, token):
        return 'folder-id'

    def upload(self, token, folder, name):
        self.uploads += 1
        if self.fail_upload:
            raise OfficeFault()
        return 'https://sn3302.up.1drv.com/upload?secret=capability'

    def item(self, *args):
        return self.item_value

    item_id = item


class OfficeTests(unittest.TestCase):
    def setUp(self):
        self.store, self.provider = MemoryOfficeStore(), FakeOffice()
        self.service = OfficeService(self.store, self.provider, [USER, OTHER], clock=lambda: self.store.now)

    def connect(self, user=USER):
        self.service.begin(user, 'browser')
        state = next(value[0]['flow']['state'] for key, value in self.store.records.items() if key[0] == 'office_flow' and value[2] == user)
        self.service.complete(user, 'browser', {'state': state, 'code': 'code'})
        return state

    def prepare(self):
        return self.service.prepare(USER, SOURCE, OP, '.docx', 123, 'd' * 64, self.service.status(USER)['connectionId'])

    def ready_item(self):
        self.provider.item_value = {'id': 'remote-id', 'file': {}, 'size': 123, 'webUrl': 'https://onedrive.live.com/edit'}

    def test_identity_callback_replay_browser_and_owner_binding(self):
        self.service.begin(USER, 'browser')
        state = next(v[0]['flow']['state'] for k, v in self.store.records.items() if k[0] == 'office_flow')
        for user, browser in [(OTHER, 'browser'), (USER, 'different')]:
            with self.assertRaises(OfficeFault):
                self.service.complete(user, browser, {'state': state, 'code': 'code'})
        self.assertEqual(self.provider.exchanges, 0)
        self.service.complete(USER, 'browser', {'state': state, 'code': 'code'})
        with self.assertRaises(OfficeFault):
            self.service.complete(USER, 'browser', {'state': state, 'code': 'code'})
        self.assertEqual(self.provider.exchanges, 1)
        self.assertNotIn('cache', self.service.status(USER))

    def test_disconnect_during_exchange_cannot_resurrect(self):
        self.provider.on_complete = lambda: self.service.disconnect(USER)
        with self.assertRaises(OfficeFault):
            self.connect()
        self.assertEqual(self.store.records, {})

    def test_expired_flow_and_allowlist(self):
        self.service.begin(USER, 'browser')
        state = next(v[0]['flow']['state'] for k, v in self.store.records.items() if k[0] == 'office_flow')
        self.store.now += 601
        with self.assertRaises(OfficeFault):
            self.service.complete(USER, 'browser', {'state': state})
        with self.assertRaises(OfficeFault):
            self.service.status('not-allowed')
        self.assertIsNone(office_configuration({}, None, 'https://app.editorlm.com'))

    def test_refresh_persists_on_graph_failure_and_uncertain_copy_is_not_replayed(self):
        self.connect()
        self.provider.fail_upload = True
        with self.assertRaises(OfficeFault):
            self.prepare()
        saved = self.store.get('office_connection', self.service.key(USER))
        self.assertEqual(saved['cache'], 'refreshed-2')
        self.assertEqual(self.service.lookup(USER, SOURCE), {'copyId': OP, 'revision': 'd' * 64})
        with self.assertRaises(OfficeFault):
            self.prepare()
        self.assertEqual(self.provider.uploads, 1)
        self.assertEqual(self.store.get('office_connection', self.service.key(USER))['cache'], 'refreshed-3')

    def test_invalid_grant_cache_is_saved(self):
        self.connect()
        self.provider.fail_token = True
        with self.assertRaisesRegex(OfficeFault, 'office_reconnect_required'):
            self.prepare()
        self.assertEqual(self.store.get('office_connection', self.service.key(USER))['cache'], 'refreshed-1')

    def test_copy_ownership_size_and_generation(self):
        self.connect()
        self.connect(OTHER)
        result = self.prepare()
        self.assertEqual(set(result), {'copyId', 'uploadUrl', 'name'})
        self.assertEqual(self.service.lookup(OTHER, SOURCE), {'copyId': None})
        with self.assertRaises(OfficeFault):
            self.service.open(OTHER, OP)
        self.ready_item()
        self.provider.item_value['size'] = 122
        with self.assertRaises(OfficeFault):
            self.service.open(USER, OP)
        self.provider.item_value['size'] = 123
        self.assertEqual(self.service.open(USER, OP), {'webUrl': 'https://onedrive.live.com/edit'})
        self.provider.item_value['size'] = 999  # Subsequent Office edits change size; reopen by item ID.
        self.assertIn('webUrl', self.service.open(USER, OP))
        self.connect()  # Same Microsoft alias, new explicit connection generation.
        self.assertEqual(self.service.lookup(USER, SOURCE), {'copyId': None})
        with self.assertRaises(OfficeFault):
            self.service.open(USER, OP)

    def test_disconnect_does_not_delete_other_account_or_remote_files(self):
        self.connect(); self.connect(OTHER)
        self.prepare()
        self.service.disconnect(USER)
        self.assertFalse(self.service.status(USER)['connected'])
        self.assertTrue(self.service.status(OTHER)['connected'])
        self.assertTrue(all(v[2] == OTHER for v in self.store.records.values()))

    def test_closure_blocks_racing_new_connection(self):
        self.connect()
        self.service.close_account(USER)
        with self.assertRaisesRegex(OfficeFault, 'office_account_inactive'):
            self.service.begin(USER, 'browser')
        self.assertNotIn('secret-cache', str(self.store.records))
        self.service.disconnect(USER)
        with self.assertRaisesRegex(OfficeFault, 'office_account_inactive'):
            self.service.begin(USER, 'browser')

    def test_all_accounts_mode_and_changed_microsoft_connection(self):
        general = OfficeService(self.store, self.provider, None)
        self.assertTrue(general.enabled('77000000-0000-4000-8000-000000000003'))
        self.connect()
        previous = self.service.status(USER)['connectionId']
        self.connect()
        with self.assertRaisesRegex(OfficeFault, 'office_connection_changed'):
            self.service.prepare(USER, SOURCE, OP, '.docx', 123, 'd' * 64, previous)
        self.assertEqual(self.provider.uploads, 0)

    def test_http_security_and_metadata_only_contract(self):
        app = FastAPI()
        app.add_middleware(SafeRequests, origin='https://app.editorlm.com')
        @app.exception_handler(BrowserFault)
        async def fault(request, error):
            return JSONResponse({'error': error.code}, 403)
        context = SimpleNamespace(user_id=USER, csrf='csrf', locale='en', access_token='token')
        sessions = SimpleNamespace(read=lambda cookie: context, csrf_matches=lambda ctx, value: value == 'csrf')
        auth = SimpleNamespace(verified_user=lambda token: {'id': OTHER if token == 'other' else USER})
        gateway = SimpleNamespace(overview=lambda token: {'status': 'active'})
        register_office_routes(app, self.service, sessions, auth, 'https://app.editorlm.com',
                              lambda *args, **kw: HTMLResponse(kw.get('form', ''), status_code=kw.get('status', 200)), gateway)
        with TestClient(app, base_url='https://app.editorlm.com') as client:
            self.assertEqual(client.get('/api/office/status').status_code, 403)
            headers = {'Authorization': 'Bearer owner'}
            self.assertEqual(client.get('/api/office/status', headers=headers).json(), {'connected': False, 'label': '', 'connectionId': None})
            self.assertEqual(client.post('/account/office/connect', data={'csrf': 'bad'}, headers={'Origin': 'https://app.editorlm.com'}).status_code, 403)
            self.assertEqual(client.post('/account/office/connect', data={'csrf': 'csrf'}, headers={'Origin': 'https://evil.test'}).status_code, 403)
            landing = client.get('/account/office/connect')
            self.assertEqual(landing.status_code, 200)
            self.assertIn('data-office-connect', landing.text)
            self.assertIn('name="csrf"', landing.text)
            connected = client.post('/account/office/connect', data={'csrf': 'csrf'}, headers={'Origin': 'https://app.editorlm.com'}, follow_redirects=False)
            self.assertEqual(connected.status_code, 200)
            self.assertNotIn('location', connected.headers)
            self.assertIn('data-office-authorize', connected.text)
            self.assertIn('https://login.microsoftonline.com/', connected.text)
            self.assertIn("form-action 'self' vscode:;", connected.headers['content-security-policy'])
            self.assertIn('window.location.replace', client.get('/assets/office-connect.js').text)
            state = next(value[0]['flow']['state'] for key, value in self.store.records.items() if key[0] == 'office_flow')
            # MSAL requests client_info=1 and Microsoft may return that parameter.
            params = {'state': state, 'code': 'fixture-code', 'client_info': 'eyJ1aWQiOiJmaXh0dXJlIiwidXRpZCI6InRlbmFudCJ9'}
            duplicate = client.get('/office/callback', params=[*params.items(), ('client_info', 'duplicate')], follow_redirects=False)
            self.assertEqual(duplicate.status_code, 400)
            self.assertEqual(self.provider.exchanges, 0)
            unknown = client.get('/office/callback', params={**params, 'unexpected': 'value'}, follow_redirects=False)
            self.assertEqual(unknown.status_code, 400)
            with patch.object(self.provider, 'complete', wraps=self.provider.complete) as exchange:
                completed = client.get('/office/callback', params=params, follow_redirects=False)
                self.assertEqual(completed.status_code, 303)
                self.assertEqual(completed.headers['location'], '/account/office')
                self.assertEqual(exchange.call_args.args[1]['client_info'], params['client_info'])
            self.assertEqual(client.get('/office/callback', params=params, follow_redirects=False).status_code, 400)
            body = {'source': SOURCE, 'operation': OP, 'extension': '.docx', 'size': 123, 'revision': 'd' * 64, 'connectionId': self.service.status(USER)['connectionId']}
            for extra in [{'bytes': 'contents'}, {'size': 20 * 1024 * 1024 + 1}, {'extension': '.docm'}, {'source': '../source.docx'}]:
                self.assertGreaterEqual(client.post('/api/office/copies', json={**body, **extra}, headers=headers).status_code, 400)
            self.assertEqual(self.provider.uploads, 0)
            result = client.post('/api/office/copies', json=body, headers=headers)
            self.assertEqual(result.status_code, 200)
            self.assertNotIn('secret-graph-token', result.text)
            self.assertNotIn('secret-cache', result.text)
            self.assertEqual(client.post('/api/office/copies', content=b'x' * 8193, headers=headers).status_code, 413)
            gateway.overview = lambda token: {'status': 'suspended'}
            self.assertEqual(client.get('/api/office/status', headers=headers).status_code, 403)


class ProviderTests(unittest.TestCase):
    def test_msal_flow_uses_library_checks_and_exact_stable_account(self):
        provider = OfficeProvider('id', 'secret', 'https://app.editorlm.com/office/callback')
        cache = SimpleNamespace(serialize=lambda: 'serialized')
        observed = {}
        def begin(scopes, **options):
            observed.update(scopes=scopes, options=options)
            return {'state': 'state', 'auth_uri': 'https://login.microsoftonline.com/common/authorize', 'nonce': 'nonce', 'code_verifier': 'verifier'}
        def complete(flow, response):
            self.assertEqual(flow['code_verifier'], 'verifier')
            if response.get('state') != flow['state']:
                raise ValueError('state mismatch')
            return {'access_token': 'graph-secret'}
        app = SimpleNamespace(initiate_auth_code_flow=begin, acquire_token_by_auth_code_flow=complete,
                              get_accounts=lambda: [{'home_account_id': 'stable-id', 'username': 'alias'}],
                              acquire_token_silent_with_error=lambda scopes, account: {'access_token': 'new-token'})
        with patch.object(provider, 'application', return_value=(app, cache)):
            flow = provider.begin()
            self.assertEqual(observed['options']['prompt'], 'select_account')
            self.assertEqual(observed['options']['response_mode'], 'query')
            with self.assertRaisesRegex(OfficeFault, 'office_connection_rejected'):
                provider.complete(flow, {'state': 'wrong'})
            connection = provider.complete(flow, {'state': 'state'})
            self.assertEqual(connection['identity'], 'stable-id')
            self.assertEqual(provider.token(connection), 'new-token')
            connection['identity'] = 'different-identity'
            with self.assertRaisesRegex(OfficeFault, 'office_reconnect_required'):
                provider.token(connection)
        provider.close()

    def test_graph_and_upload_domains_and_conflict_behavior(self):
        requests = []
        def send(request):
            requests.append(request)
            return httpx.Response(200, json={'uploadUrl': 'https://sn3302.up.1drv.com/upload?token=capability'})
        provider = OfficeProvider('id', 'secret', 'https://app.editorlm.com/office/callback', transport=httpx.MockTransport(send))
        try:
            provider.upload('graph-token', 'folder/id', 'copy.docx')
            self.assertEqual(requests[0].url.host, 'graph.microsoft.com')
            self.assertEqual(requests[0].headers['authorization'], 'Bearer graph-token')
            self.assertIn(b'"fail"', requests[0].content)
            self.assertIn('folder%2Fid', str(requests[0].url))
            self.assertEqual(provider.scopes, ['Files.ReadWrite.AppFolder'])
        finally:
            provider.close()
        for value in ['https://evil.test/a', 'http://tenant.sharepoint.com/a', 'https://tenant.sharepoint.com.evil.test/a',
                      'https://token@tenant.sharepoint.com/a', 'https://tenant.sharepoint.com/a#secret', 'https://onedrive.live.com/a']:
            with self.assertRaises(OfficeFault):
                microsoft_url(value, upload=True)

    def test_encrypted_records_are_bound_to_purpose_and_user(self):
        cipher = RecordCipher('key', {'key': b'k' * 32})
        captured = []
        db = SimpleNamespace(execute=lambda query, params: captured.append((query, params)))
        tx = OfficeTransaction(db, cipher)
        tx.put('office_connection', SOURCE, {'cache': 'refresh-token'}, None, account_id=USER)
        sealed = captured[0][1][2]
        self.assertNotIn('refresh-token', sealed)
        self.assertEqual(cipher.open('office_connection', SOURCE, sealed)['cache'], 'refresh-token')
        for purpose, key in [('office_copy', SOURCE), ('office_connection', OP)]:
            with self.assertRaises(RecordFault):
                cipher.open(purpose, key, sealed)


if __name__ == '__main__':
    unittest.main()
