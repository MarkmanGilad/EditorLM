"""Project transfers: delegation links, record state, quotas, settings and infrastructure facts."""
import base64
import hashlib
import hmac
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit

import requests
from workspace_control import Control, Fault, Server, checked_configuration
from workspace_transfers import ADMIN, RECIPIENT as RECIPIENT_RPC, DEFAULTS, GIB, IDENTITY, MIB, STORAGE_VERSION, Storage, Transfers, stamp
from test_workspace_control import configuration
import foundation
from test_automation import load

SENDER, RECIPIENT, STRANGER, ADMIN_ID = ('77000000-0000-4000-8000-00000000001' + digit for digit in '1234')
SENDER_EMAIL, RECIPIENT_EMAIL, STRANGER_EMAIL, ADMIN_EMAIL = 'sender@example.invalid', 'recipient@example.invalid', 'stranger@example.invalid', 'admin@example.invalid'
SENDER_TOKEN, RECIPIENT_TOKEN, STRANGER_TOKEN, ADMIN_TOKEN, NO_MFA_TOKEN = ('s' * 43, 'r' * 43, 'x' * 43, 'm' * 43, 'n' * 43)
NOW = 1_800_000_000
DAY = 86400
KEY_VALUE = base64.b64encode(b'fixture-delegation-key-material-32').decode()


def delegation_xml(expiry):
    return ('<?xml version="1.0" encoding="utf-8"?><UserDelegationKey><SignedOid>oid-fixture</SignedOid><SignedTid>tid-fixture</SignedTid>'
            '<SignedStart>' + stamp(NOW - 300) + '</SignedStart><SignedExpiry>' + stamp(expiry) + '</SignedExpiry>'
            '<SignedService>b</SignedService><SignedVersion>' + STORAGE_VERSION + '</SignedVersion><Value>' + KEY_VALUE + '</Value></UserDelegationKey>').encode()


class FakeVerify:
    key = 'sb_publishable_fixture'

    def __init__(self):
        self.identities = {SENDER_TOKEN: (SENDER, SENDER_EMAIL), RECIPIENT_TOKEN: (RECIPIENT, RECIPIENT_EMAIL),
                           STRANGER_TOKEN: (STRANGER, STRANGER_EMAIL), ADMIN_TOKEN: (ADMIN_ID, ADMIN_EMAIL), NO_MFA_TOKEN: (ADMIN_ID, ADMIN_EMAIL)}
        self.admins = {ADMIN_TOKEN: False, NO_MFA_TOKEN: True}
        self.http = Mock(); self.http.call.side_effect = self.rpc

    def identity(self, token):
        if token not in self.identities:
            raise Fault('authentication_required', 401)
        return self.identities[token]

    def rpc(self, method, url, *, headers=None, body=None, **_):
        if url == RECIPIENT_RPC:
            self.identity(headers['Authorization'][7:])
            return 200, {}, next((identity for identity, email in self.identities.values() if email == body['p_email']), None)
        assert (method, url, body) == ('POST', ADMIN, {}) and headers['apikey'] == self.key
        token = headers['Authorization'][7:]
        if token in self.admins:
            return 200, {}, {'mfa_required': self.admins[token]}
        return 400, {}, {'message': 'admin_required'}


class FakeStorage:
    def __init__(self):
        self.blobs, self.calls = {}, []

    def sas(self, blob_path, permissions, minutes=60):
        self.calls.append(('sas', blob_path, permissions, minutes))
        return 'https://editorlmtransfers.blob.core.windows.net/transfers/' + blob_path + '?sp=' + permissions + '&sig=fixture'

    def head(self, blob_path):
        self.calls.append(('head', blob_path))
        return self.blobs.get(blob_path)

    def delete(self, blob_path):
        self.calls.append(('delete', blob_path))
        self.blobs.pop(blob_path, None)


class StorageTests(unittest.TestCase):
    def storage(self, responses):
        http = Mock(); http.call.side_effect = responses
        self.clock = NOW
        return Storage('editorlmtransfers', http=http, clock=lambda: self.clock), http

    def test_user_delegation_sas_signs_the_documented_string_and_exposes_only_one_path(self):
        storage, http = self.storage([(200, {}, {'access_token': 'identity-fixture'}), (200, {}, delegation_xml(NOW + 6 * 3600))])
        url = storage.sas('a' * 32 + '/project.zip', 'cw', 60)
        key_request = http.call.call_args_list[1]
        self.assertEqual(key_request.args, ('POST', 'https://editorlmtransfers.blob.core.windows.net/?restype=service&comp=userdelegationkey'))
        self.assertEqual(key_request.kwargs['headers']['x-ms-version'], STORAGE_VERSION)
        self.assertEqual(key_request.kwargs['headers']['Authorization'], 'Bearer identity-fixture')
        self.assertIn(b'<KeyInfo><Start>' + stamp(NOW - 300).encode(), key_request.kwargs['data'])
        self.assertTrue(key_request.kwargs['raw'])
        self.assertEqual(http.call.call_args_list[0].args, ('GET', IDENTITY))
        parts = urlsplit(url)
        self.assertEqual((parts.scheme, parts.netloc, parts.path), ('https', 'editorlmtransfers.blob.core.windows.net', '/transfers/' + 'a' * 32 + '/project.zip'))
        query = {key: value[0] for key, value in parse_qs(parts.query, strict_parsing=True).items()}
        start, expiry = stamp(NOW - 300), stamp(NOW + 3600)
        self.assertEqual({key: query[key] for key in query if key != 'sig'}, {
            'sp': 'cw', 'st': start, 'se': expiry, 'skoid': 'oid-fixture', 'sktid': 'tid-fixture', 'skt': stamp(NOW - 300),
            'ske': stamp(NOW + 6 * 3600), 'sks': 'b', 'skv': STORAGE_VERSION, 'spr': 'https', 'sv': STORAGE_VERSION, 'sr': 'b'})
        # Independent computation of the 2021-12-02 user delegation string-to-sign.
        string_to_sign = '\n'.join(['cw', start, expiry, '/blob/editorlmtransfers/transfers/' + 'a' * 32 + '/project.zip',
                                    'oid-fixture', 'tid-fixture', stamp(NOW - 300), stamp(NOW + 6 * 3600), 'b', STORAGE_VERSION,
                                    '', '', '', '', 'https', STORAGE_VERSION, 'b', '', '', '', '', '', '', ''])
        expected = base64.b64encode(hmac.new(base64.b64decode(KEY_VALUE), string_to_sign.encode('utf-8'), hashlib.sha256).digest()).decode()
        self.assertEqual(query['sig'], expected)
        for path, permissions in [('../other/project.zip', 'r'), ('a' * 32 + '/other.zip', 'r'), ('a' * 32 + '/project.zip', 'd'), ('a' * 32 + '/project.zip', 'rw')]:
            with self.subTest(path=path, permissions=permissions), self.assertRaises(Fault):
                storage.sas(path, permissions)

    def test_delegation_key_is_reused_until_seventy_minutes_remain(self):
        storage, http = self.storage([(200, {}, {'access_token': 'first'}), (200, {}, delegation_xml(NOW + 6 * 3600)),
                                      (200, {}, {'access_token': 'second'}), (200, {}, delegation_xml(NOW + 12 * 3600))])
        first = storage.sas('b' * 32 + '/project.zip', 'r')
        second = storage.sas('b' * 32 + '/project.zip', 'r')
        self.assertEqual(first, second)
        self.assertEqual(http.call.call_count, 2)
        self.clock = NOW + 6 * 3600 - 69 * 60
        storage.sas('b' * 32 + '/project.zip', 'r')
        self.assertEqual(http.call.call_count, 4)
        self.assertEqual(parse_qs(urlsplit(storage.sas('b' * 32 + '/project.zip', 'r')).query)['ske'], [stamp(NOW + 12 * 3600)])
        self.assertEqual(http.call.call_count, 4)

    def test_head_and_delete_use_the_identity_token_and_tolerate_a_missing_blob(self):
        storage, http = self.storage([(200, {}, {'access_token': 'a'}), (200, {'Content-Length': '1234'}, b''),
                                      (200, {}, {'access_token': 'a'}), (404, {}, b''),
                                      (200, {}, {'access_token': 'a'}), (404, {}, b''),
                                      (200, {}, {'access_token': 'a'}), (500, {}, b'')])
        self.assertEqual(storage.head('c' * 32 + '/project.zip'), 1234)
        self.assertEqual(http.call.call_args_list[1].args, ('HEAD', 'https://editorlmtransfers.blob.core.windows.net/transfers/' + 'c' * 32 + '/project.zip'))
        self.assertIsNone(storage.head('c' * 32 + '/project.zip'))
        storage.delete('c' * 32 + '/project.zip')
        self.assertEqual(http.call.call_args_list[5].args[0], 'DELETE')
        with self.assertRaises(Fault):
            storage.delete('c' * 32 + '/project.zip')
        with self.assertRaises(ValueError):
            Storage('Editorlm-Transfers')
        with self.assertRaises(ValueError):
            checked_configuration({**configuration(), 'transferStorageAccount': 'bad-name'})


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.now = NOW
        self.verify, self.storage = FakeVerify(), FakeStorage()
        self.control = Control({**configuration(), 'transferStorageAccount': 'editorlmtransfers'}, self.directory.name,
                               verifier=self.verify, azure=Mock(), coder=Mock(), storage=self.storage, clock=lambda: self.now)
        self.addCleanup(self.control.executor.shutdown)
        self.server = Server(('127.0.0.1', 0), self.control)
        worker = threading.Thread(target=self.server.serve_forever, daemon=True); worker.start()
        self.client = requests.Session(); self.client.trust_env = False
        self.addCleanup(lambda: (self.server.shutdown(), self.server.server_close(), self.client.close(), worker.join()))
        self.base = 'http://127.0.0.1:' + str(self.server.server_port) + '/api/editorlm/transfers/'

    def call(self, action, token, body, headers=None):
        response = self.client.post(self.base + action, headers={'Authorization': 'Bearer ' + token, **(headers or {})}, json=body, timeout=5)
        return response.status_code, response.json()

    def create(self, size=50 * MIB, recipient=RECIPIENT_EMAIL, token=SENDER_TOKEN, **extra):
        status, value = self.call('create', token, {'projectName': 'Golan file', 'bytes': size, 'recipientEmail': recipient, **extra})
        self.assertEqual(status, 200, value)
        return value

    def upload_and_complete(self, size=50 * MIB, **extra):
        created = self.create(size, **extra)
        transfer_id = created['transfer']['id']
        self.storage.blobs[transfer_id + '/project.zip'] = size
        status, value = self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': size, 'contentSha256': 'f' * 64})
        self.assertEqual(status, 200, value)
        return value['transfer']

    def test_full_transfer_round_trip_exposes_metadata_only_and_deletes_the_blob_on_accept(self):
        created = self.create(message='Please review chapter two.')
        transfer, transfer_id = created['transfer'], created['transfer']['id']
        self.assertRegex(transfer_id, r'[a-f0-9]{32}')
        self.assertEqual(set(created), {'transfer', 'uploadUrl', 'uploadUrlExpiresAt'})
        self.assertEqual(created['uploadUrlExpiresAt'], stamp(NOW + 3600))
        self.assertEqual(self.storage.calls[-1], ('sas', transfer_id + '/project.zip', 'cw', 60))
        self.assertEqual(transfer['status'], 'awaiting_upload')
        self.assertEqual(transfer['recipientEmail'], RECIPIENT_EMAIL)
        self.assertEqual(set(transfer), {'id', 'projectName', 'bytes', 'contentSha256', 'status', 'createdAt', 'uploadedAt', 'expiresAt', 'message', 'recipientEmail'})
        record = json.loads((Path(self.directory.name) / 'transfers' / (transfer_id + '.json')).read_text())
        self.assertEqual(record['senderUserId'], SENDER)
        self.assertEqual(record['blobPath'], transfer_id + '/project.zip')
        self.assertEqual([event['event'] for event in record['events']], ['created'])
        # Complete only after the blob really exists with the reported size.
        self.now += 600
        self.storage.blobs[transfer_id + '/project.zip'] = 50 * MIB
        status, value = self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 50 * MIB, 'contentSha256': 'f' * 64})
        self.assertEqual(status, 200)
        self.assertEqual(value['transfer']['status'], 'ready')
        self.assertEqual(value['transfer']['uploadedAt'], stamp(NOW + 600))
        self.assertEqual(value['transfer']['expiresAt'], stamp(NOW + 600 + 14 * DAY))
        status, inbox = self.call('inbox', RECIPIENT_TOKEN, {})
        self.assertEqual(status, 200)
        self.assertEqual([(row['id'], row['senderEmail'], row['message']) for row in inbox['transfers']], [(transfer_id, SENDER_EMAIL, 'Please review chapter two.')])
        self.assertNotIn('recipientEmail', inbox['transfers'][0])
        self.assertEqual(self.call('inbox', STRANGER_TOKEN, {})[1], {'transfers': []})
        self.assertEqual([row['status'] for row in self.call('outbox', SENDER_TOKEN, {})[1]['transfers']], ['ready'])
        self.assertEqual(self.call('outbox', RECIPIENT_TOKEN, {})[1], {'transfers': []})
        status, download = self.call('download', RECIPIENT_TOKEN, {'id': transfer_id})
        self.assertEqual(status, 200)
        self.assertEqual(set(download), {'transfer', 'downloadUrl', 'downloadUrlExpiresAt'})
        self.assertEqual(self.storage.calls[-1], ('sas', transfer_id + '/project.zip', 'r', 60))
        status, accepted = self.call('accept', RECIPIENT_TOKEN, {'id': transfer_id})
        self.assertEqual(status, 200)
        self.assertEqual(accepted['transfer']['status'], 'accepted')
        self.assertNotIn(transfer_id + '/project.zip', self.storage.blobs)
        self.assertEqual(self.call('inbox', RECIPIENT_TOKEN, {})[1], {'transfers': []})
        self.assertEqual(self.call('accept', RECIPIENT_TOKEN, {'id': transfer_id})[0], 409)
        record = json.loads((Path(self.directory.name) / 'transfers' / (transfer_id + '.json')).read_text())
        self.assertEqual([event['event'] for event in record['events']], ['created', 'completed', 'accepted'])

    def test_only_the_verified_recipient_can_download_or_accept(self):
        transfer_id = self.upload_and_complete()['id']
        for token in (SENDER_TOKEN, STRANGER_TOKEN):
            for action in ('download', 'accept'):
                status, value = self.call(action, token, {'id': transfer_id})
                self.assertEqual((status, value), (403, {'error': 'transfer_forbidden'}), (token, action))
        self.assertEqual(self.call('download', RECIPIENT_TOKEN, {'id': 'b' * 32})[0], 404)
        self.assertEqual(self.call('upload-link', RECIPIENT_TOKEN, {'id': transfer_id})[0], 403)
        self.assertEqual(self.call('upload-link', SENDER_TOKEN, {'id': transfer_id})[0], 409)
        self.assertEqual(self.call('create', 'z' * 43, {'projectName': 'x', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL})[0], 401)
        self.assertIn(self.storage.blobs, [{transfer_id + '/project.zip': 50 * MIB}])

    def test_upload_link_renews_only_an_awaiting_upload_transfer(self):
        transfer_id = self.create()['transfer']['id']
        status, value = self.call('upload-link', SENDER_TOKEN, {'id': transfer_id})
        self.assertEqual(status, 200)
        self.assertEqual(set(value), {'transfer', 'uploadUrl', 'uploadUrlExpiresAt'})
        self.assertEqual(self.storage.calls.count(('sas', transfer_id + '/project.zip', 'cw', 60)), 2)

    def test_complete_requires_the_stored_blob_size_and_a_sha256(self):
        transfer_id = self.create(size=10 * MIB)['transfer']['id']
        blob = transfer_id + '/project.zip'
        self.assertEqual(self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 10 * MIB, 'contentSha256': 'f' * 64}), (409, {'error': 'transfer_upload_missing'}))
        self.storage.blobs[blob] = 11 * MIB
        self.assertEqual(self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 10 * MIB, 'contentSha256': 'f' * 64}), (409, {'error': 'transfer_size_mismatch'}))
        self.assertEqual(self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 11 * MIB, 'contentSha256': 'F' * 64})[0], 400)
        self.assertEqual(self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 3 * GIB, 'contentSha256': 'f' * 64})[0], 413)
        self.assertEqual(self.call('complete', RECIPIENT_TOKEN, {'id': transfer_id, 'bytes': 11 * MIB, 'contentSha256': 'f' * 64})[0], 403)
        self.assertEqual(self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 11 * MIB, 'contentSha256': 'f' * 64})[0], 409)
        self.storage.blobs[blob] = 10 * MIB
        status, value = self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 10 * MIB, 'contentSha256': 'f' * 64})
        self.assertEqual(status, 200)
        self.assertEqual((value['transfer']['bytes'], value['transfer']['contentSha256']), (10 * MIB, 'f' * 64))
        self.assertEqual(self.call('complete', SENDER_TOKEN, {'id': transfer_id, 'bytes': 11 * MIB, 'contentSha256': 'f' * 64})[0], 409)

    def test_quotas_and_size_limits_apply_at_creation(self):
        self.assertEqual(self.call('create', SENDER_TOKEN, {'projectName': 'big', 'bytes': 2 * GIB + 1, 'recipientEmail': RECIPIENT_EMAIL}), (413, {'error': 'transfer_too_large'}))
        for _ in range(5):
            self.create(size=GIB)
        self.assertEqual(self.call('create', SENDER_TOKEN, {'projectName': 'sixth', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL}), (409, {'error': 'transfer_open_limit'}))
        self.assertEqual(self.call('settings', ADMIN_TOKEN, {**DEFAULTS, 'maxOpenPerSender': 50, 'reason': 'volume test'})[0], 200)
        for _ in range(5):
            self.create(size=GIB)
        self.assertEqual(self.call('create', SENDER_TOKEN, {'projectName': 'eleventh', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL}), (409, {'error': 'transfer_volume_limit'}))
        # Another sender's quota is separate; cancelled transfers free the sender's quota.
        self.create(size=GIB, token=RECIPIENT_TOKEN, recipient=SENDER_EMAIL)
        first = self.call('outbox', SENDER_TOKEN, {})[1]['transfers'][0]['id']
        self.assertEqual(self.call('cancel', SENDER_TOKEN, {'id': first})[0], 200)
        self.create(size=1)
        for body in [{'projectName': '', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL}, {'projectName': 'x' * 201, 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL},
                     {'projectName': 'tab\there', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL}, {'projectName': 'x', 'bytes': 0, 'recipientEmail': RECIPIENT_EMAIL},
                     {'projectName': 'x', 'bytes': True, 'recipientEmail': RECIPIENT_EMAIL}, {'projectName': 'x', 'bytes': '5', 'recipientEmail': RECIPIENT_EMAIL},
                     {'projectName': 'x', 'bytes': 1, 'recipientEmail': 'not-an-email'}, {'projectName': 'x', 'bytes': 1, 'recipientEmail': SENDER_EMAIL.upper()},
                     {'projectName': 'x', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL, 'message': 'm' * 501}]:
            with self.subTest(body=body):
                self.assertEqual(self.call('create', SENDER_TOKEN, body)[0], 400)

    def test_sender_and_recipient_can_cancel_open_transfers_only(self):
        awaiting = self.create()['transfer']['id']
        ready = self.upload_and_complete()['id']
        self.assertEqual(self.call('cancel', STRANGER_TOKEN, {'id': ready}), (403, {'error': 'transfer_forbidden'}))
        self.assertEqual(self.call('cancel', RECIPIENT_TOKEN, {'id': awaiting})[1]['transfer']['status'], 'cancelled')
        self.assertEqual(self.call('cancel', SENDER_TOKEN, {'id': ready})[1]['transfer']['status'], 'cancelled')
        self.assertEqual(self.storage.blobs, {})
        self.assertEqual(self.call('cancel', SENDER_TOKEN, {'id': ready})[0], 409)
        self.assertEqual(self.call('download', RECIPIENT_TOKEN, {'id': ready})[0], 409)
        events = [json.loads((Path(self.directory.name) / 'transfers' / (name + '.json')).read_text())['events'][-1]['event'] for name in (awaiting, ready)]
        self.assertEqual(events, ['cancelled_by_recipient', 'cancelled_by_sender'])

    def test_sweep_expires_stale_uploads_and_old_ready_transfers(self):
        awaiting = self.create()['transfer']['id']
        ready = self.upload_and_complete()['id']
        self.storage.blobs[awaiting + '/project.zip'] = 5
        self.assertEqual(self.control.transfers.sweep(), 0)
        self.now = NOW + DAY
        self.assertEqual(self.control.transfers.sweep(), 1)
        statuses = {row['id']: row['status'] for row in self.call('outbox', SENDER_TOKEN, {})[1]['transfers']}
        self.assertEqual(statuses, {awaiting: 'expired', ready: 'ready'})
        self.assertNotIn(awaiting + '/project.zip', self.storage.blobs)
        self.now = NOW + 14 * DAY - 1
        self.assertEqual(self.control.transfers.sweep(), 0)
        self.assertEqual(len(self.call('inbox', RECIPIENT_TOKEN, {})[1]['transfers']), 1)
        self.now = NOW + 14 * DAY
        self.assertEqual(self.call('inbox', RECIPIENT_TOKEN, {})[1]['transfers'], [])
        self.assertEqual(self.call('download', RECIPIENT_TOKEN, {'id': ready})[0], 409)
        self.assertEqual(self.control.transfers.sweep(), 1)
        self.assertEqual(self.storage.blobs, {})
        counters = self.call('settings', ADMIN_TOKEN, {})[1]['counters']
        self.assertEqual(counters, {'openTransfers': 0, 'bytesInContainer': 0, 'expiredLast30Days': 2})
        self.now = NOW + 45 * DAY
        self.assertEqual(self.call('settings', ADMIN_TOKEN, {})[1]['counters']['expiredLast30Days'], 0)

    def test_settings_require_an_administrator_with_mfa_and_apply_to_new_transfers_only(self):
        status, value = self.call('settings', ADMIN_TOKEN, {})
        self.assertEqual(status, 200)
        self.assertEqual(value['settings'], DEFAULTS)
        self.assertEqual(value['ranges']['expiryDays'], [1, 60])
        self.assertEqual(value['history'], [])
        self.assertEqual(self.call('settings', SENDER_TOKEN, {}), (403, {'error': 'admin_required'}))
        self.assertEqual(self.call('settings', NO_MFA_TOKEN, {}), (403, {'error': 'admin_mfa_required'}))
        update = {**DEFAULTS, 'expiryDays': 3, 'maxBytes': 200 * MIB, 'reason': 'Pilot tightening'}
        self.assertEqual(self.call('settings', SENDER_TOKEN, update)[0], 403)
        self.assertEqual(self.call('settings', NO_MFA_TOKEN, update)[0], 403)
        existing = self.upload_and_complete(size=150 * MIB)
        for change in [{'expiryDays': 0}, {'expiryDays': 61}, {'maxBytes': 100 * MIB - 1}, {'maxBytes': 10 * GIB + 1}, {'maxOpenPerSender': 51},
                       {'maxTotalBytesPerAccount': 101 * GIB}, {'expiryDays': '3'}, {'expiryDays': 3.0}, {'reason': ''}]:
            with self.subTest(change=change):
                self.assertEqual(self.call('settings', ADMIN_TOKEN, {**update, **change}), (400, {'error': 'transfer_settings_invalid'}))
        self.assertEqual(self.call('settings', ADMIN_TOKEN, {'expiryDays': 3, 'reason': 'partial'})[0], 400)
        self.now += 60
        status, value = self.call('settings', ADMIN_TOKEN, update)
        self.assertEqual(status, 200)
        self.assertEqual(value['settings'], {**DEFAULTS, 'expiryDays': 3, 'maxBytes': 200 * MIB})
        self.assertEqual(value['previous'], DEFAULTS)
        self.assertEqual(value['history'][-1], {'adminUserId': ADMIN_ID, 'time': stamp(NOW + 60), 'reason': 'Pilot tightening', 'previous': DEFAULTS, 'next': value['settings']})
        self.assertEqual(json.loads((Path(self.directory.name) / 'transfers' / 'settings.json').read_text()), value['settings'])
        self.assertEqual(self.call('limits', RECIPIENT_TOKEN, {})[1], value['settings'])
        self.assertEqual(self.call('limits', 'z' * 43, {})[0], 401)
        # Existing transfer keeps its expiry and size ceiling; new ones use the new settings.
        self.assertEqual(self.call('outbox', SENDER_TOKEN, {})[1]['transfers'][0]['expiresAt'], existing['expiresAt'])
        self.assertEqual(self.call('create', SENDER_TOKEN, {'projectName': 'x', 'bytes': 201 * MIB, 'recipientEmail': RECIPIENT_EMAIL})[0], 413)
        self.assertEqual(self.upload_and_complete(size=150 * MIB)['expiresAt'], stamp(NOW + 60 + 3 * DAY))

    def test_unknown_actions_extra_keys_and_browser_origins_are_rejected_before_any_work(self):
        self.assertEqual(self.call('delete', SENDER_TOKEN, {'id': 'a' * 32})[0], 400)
        self.assertEqual(self.call('settings_read', ADMIN_TOKEN, {})[0], 400)
        self.assertEqual(self.call('inbox', RECIPIENT_TOKEN, {'owner': SENDER})[0], 400)
        self.assertEqual(self.call('create', SENDER_TOKEN, {'projectName': 'x', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL, 'senderUserId': RECIPIENT})[0], 400)
        self.assertEqual(self.call('create', SENDER_TOKEN, {'projectName': 'x', 'bytes': 1})[0], 400)
        self.assertEqual(self.call('inbox', RECIPIENT_TOKEN, [])[0], 400)
        self.assertEqual(self.call('inbox', RECIPIENT_TOKEN, {}, headers={'Origin': 'https://app.editorlm.com'})[0], 403)
        self.assertEqual(self.client.post(self.base + 'inbox', json={}, timeout=5).status_code, 400)
        self.assertEqual(self.storage.calls, [])
        self.assertEqual(list((Path(self.directory.name) / 'transfers').iterdir()), [])

    def test_transfers_are_unavailable_without_a_configured_storage_account(self):
        with tempfile.TemporaryDirectory() as directory:
            control = Control(configuration(), directory, verifier=self.verify, azure=Mock(), coder=Mock(), clock=lambda: self.now)
            control.executor.shutdown()
            self.assertIsNone(control.transfers.storage)
            for action, body in [('create', {'projectName': 'x', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL}), ('inbox', {}), ('limits', {}), ('settings', {})]:
                with self.subTest(action=action), self.assertRaises(Fault) as error:
                    control.transfers.dispatch(action, SENDER_TOKEN, body)
                self.assertEqual((error.exception.code, error.exception.status), ('transfers_unavailable', 503))
            self.assertEqual(control.transfers.sweep(), 0)
            with self.assertRaises(Fault):
                control.transfers.dispatch('nothing', SENDER_TOKEN, {})

    def test_control_builds_storage_from_configuration_and_records_live_in_a_private_folder(self):
        with tempfile.TemporaryDirectory() as directory:
            control = Control({**configuration(), 'transferStorageAccount': 'editorlmtransfers'}, directory, verifier=self.verify, azure=Mock(), coder=Mock())
            control.executor.shutdown()
            self.assertIsInstance(control.transfers.storage, Storage)
            self.assertEqual(control.transfers.storage.account, 'editorlmtransfers')
            self.assertTrue((Path(directory) / 'transfers').is_dir())
            self.assertIsInstance(control.transfers, Transfers)


class InfrastructureTests(unittest.TestCase):
    def test_script_entrypoint_and_transfer_module_share_the_same_fault_type(self):
        import importlib.util
        import workspace_transfers
        spec = importlib.util.spec_from_file_location('control_script_fixture', Path(__file__).with_name('workspace_control.py'))
        script = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(script)
        self.assertIs(script.Fault, workspace_transfers.Fault)

    def test_identity_quota_expiry_and_terminal_cleanup_regressions(self):
        with tempfile.TemporaryDirectory() as root:
            verify, storage = FakeVerify(), FakeStorage()
            now = [NOW]
            service = Transfers(root, verify, storage, clock=lambda: now[0])
            service.write('settings', {**DEFAULTS, 'maxTotalBytesPerAccount': GIB})
            def create(email=RECIPIENT_EMAIL, token=SENDER_TOKEN):
                return service.create(token, {'projectName': 'Case', 'bytes': 1, 'recipientEmail': email})['transfer']['id']
            with self.assertRaises(Fault) as error:
                create('unknown@example.invalid')
            self.assertEqual(error.exception.code, 'transfer_recipient_unknown')
            verify.http.reset_mock()
            with self.assertRaises(Fault):
                create(token='invalid')
            verify.http.call.assert_not_called()
            first, second = create(), create()
            for transfer_id in (first, second):
                storage.blobs[transfer_id + '/project.zip'] = GIB
                with self.assertRaises(Fault) as error:
                    service.complete(SENDER_TOKEN, {'id': transfer_id, 'bytes': GIB, 'contentSha256': 'f' * 64})
                self.assertEqual(error.exception.code, 'transfer_size_mismatch')
            storage.blobs[first + '/project.zip'] = 1
            service.write('settings', {**DEFAULTS, 'expiryDays': 1})
            completed = service.complete(SENDER_TOKEN, {'id': first, 'bytes': 1, 'contentSha256': 'f' * 64})
            self.assertEqual(completed['transfer']['expiresAt'], stamp(NOW + 14 * DAY))
            # Moving the original email to another account never moves the transfer.
            verify.identities[RECIPIENT_TOKEN] = (RECIPIENT, 'new@example.invalid')
            verify.identities[STRANGER_TOKEN] = (STRANGER, RECIPIENT_EMAIL)
            self.assertEqual(len(service.inbox(RECIPIENT_TOKEN, {})['transfers']), 1)
            self.assertEqual(service.inbox(STRANGER_TOKEN, {})['transfers'], [])
            for method in (service.download, service.accept, service.cancel):
                with self.assertRaises(Fault) as error:
                    method(STRANGER_TOKEN, {'id': first})
                self.assertEqual(error.exception.code, 'transfer_forbidden')
            service.accept(RECIPIENT_TOKEN, {'id': first})
            # An already issued write capability can outlive cancellation/acceptance.
            storage.blobs[first + '/project.zip'] = GIB
            restarted = Transfers(root, verify, storage, clock=lambda: now[0])
            restarted.sweep()
            self.assertNotIn(first + '/project.zip', storage.blobs)
            self.assertNotIn(second + '/project.zip', storage.blobs)  # oversized awaiting upload
            self.assertEqual(restarted.read(second)['status'], 'expired')

    def test_upload_renewal_and_completion_reject_elapsed_upload_window(self):
        with tempfile.TemporaryDirectory() as root:
            now = [NOW]
            service = Transfers(root, FakeVerify(), FakeStorage(), clock=lambda: now[0])
            transfer_id = service.create(SENDER_TOKEN, {'projectName': 'Case', 'bytes': 1, 'recipientEmail': RECIPIENT_EMAIL})['transfer']['id']
            service.storage.blobs[transfer_id + '/project.zip'] = 1
            now[0] += DAY
            for method, body in ((service.upload_link, {'id': transfer_id}), (service.complete, {'id': transfer_id, 'bytes': 1, 'contentSha256': 'f' * 64})):
                with self.assertRaises(Fault) as error:
                    method(SENDER_TOKEN, body)
                self.assertEqual(error.exception.code, 'transfer_state_invalid')

    def test_transfer_storage_is_private_identity_only_and_fenced_by_lifecycle(self):
        template = foundation.template()
        resources = {resource['type'] + '/' + resource['name']: resource for resource in template['resources']}
        account = resources['Microsoft.Storage/storageAccounts/editorlmtransfers']
        self.assertEqual((account['apiVersion'], account['sku'], account['kind']), ('2023-05-01', {'name': 'Standard_LRS'}, 'StorageV2'))
        properties = account['properties']
        self.assertEqual({key: properties[key] for key in ('minimumTlsVersion', 'allowBlobPublicAccess', 'supportsHttpsTrafficOnly', 'allowSharedKeyAccess', 'publicNetworkAccess')},
                         {'minimumTlsVersion': 'TLS1_2', 'allowBlobPublicAccess': False, 'supportsHttpsTrafficOnly': True, 'allowSharedKeyAccess': False, 'publicNetworkAccess': 'Enabled'})
        acls = properties['networkAcls']
        self.assertEqual((acls['defaultAction'], acls['bypass'], acls['ipRules']), ('Deny', 'AzureServices', []))
        self.assertEqual(sorted(rule['id'].rsplit('/subnets/', 1)[1].rstrip("')]") for rule in acls['virtualNetworkRules']), ['control', 'workspaces'])
        container = resources['Microsoft.Storage/storageAccounts/blobServices/containers/editorlmtransfers/default/transfers']
        self.assertEqual((container['apiVersion'], container['properties']), ('2023-05-01', {'publicAccess': 'None'}))
        policy = resources['Microsoft.Storage/storageAccounts/managementPolicies/editorlmtransfers/default']
        rules = policy['properties']['policy']['rules']
        self.assertEqual(len(rules), 1)
        self.assertEqual(rules[0]['definition']['actions'], {'baseBlob': {'delete': {'daysAfterCreationGreaterThan': 62}}})
        self.assertEqual(rules[0]['definition']['filters']['prefixMatch'], ['transfers/'])
        vnet = resources['Microsoft.Network/virtualNetworks/editorlm-vnet']
        for subnet in vnet['properties']['subnets']:
            self.assertEqual(subnet['properties']['serviceEndpoints'], [{'service': 'Microsoft.Storage'}])
        self.assertNotIn('accessKey', json.dumps(template))
        json.dumps(template)

    def test_provisioner_role_has_no_transfer_storage_access(self):
        definition = load('automation-role').definition()
        self.assertFalse(any(action.startswith('Microsoft.Storage/') for action in definition['Actions']))
        self.assertEqual(definition['DataActions'], [])
        self.assertNotIn('Microsoft.Storage/storageAccounts/listKeys/action', definition['Actions'])
        self.assertNotIn('Microsoft.Storage/storageAccounts/write', definition['Actions'])


if __name__ == '__main__':
    unittest.main()
