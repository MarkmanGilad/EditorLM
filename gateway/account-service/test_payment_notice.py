"""Synthetic email transport only: no real recipient, credential or delivery."""
from copy import deepcopy
import json
import unittest

import httpx

from payment_notice import NoticeConfiguration, NoticeSender, notice_body
from test_account_deployment import TARGET


NOTICE = {'id': 'eb000000-0000-4000-8000-000000000001', 'environment': 'sandbox', 'kind': 'incident',
          'code': 'payment_worker_stale', 'account_id': None, 'occurred_at': '2026-10-10T00:00:00.000000Z'}
MAIL_ID = 'eb000000-0000-4000-8000-000000000002'


def configuration(**changes):
    return NoticeConfiguration(**({'deployment': TARGET, 'environment': 'sandbox', 'api_key': 're_synthetic_only_key',
        'sender': 'alerts@example.invalid', 'recipient': 'operator@example.invalid', 'reply_to': 'reply@example.invalid'} | changes))


class NoticeTests(unittest.TestCase):
    def sender(self, handler, config=None):
        sender = NoticeSender(config or configuration(), transport=httpx.MockTransport(handler))
        self.addCleanup(sender.close)
        return sender

    def test_stable_payload_and_idempotency_key_on_repeated_attempts(self):
        requests = []
        def respond(request):
            requests.append(request)
            return httpx.Response(200, json={'id': MAIL_ID})
        sender = self.sender(respond)
        for _ in range(2):
            self.assertEqual(sender.send(deepcopy(NOTICE)), {'outcome': 'accepted', 'provider_id': MAIL_ID})
        self.assertEqual(requests[0].content, requests[1].content)
        self.assertEqual(requests[0].headers['Idempotency-Key'], 'editorlm-payment/' + NOTICE['id'])
        self.assertEqual(str(requests[0].url), 'https://api.resend.com/emails')
        self.assertEqual(json.loads(requests[0].content)['to'], ['operator@example.invalid'])
        self.assertNotIn('delivered', repr(sender.send(NOTICE)))

    def test_invalid_routing_and_notice_fields_never_reach_network(self):
        for changes in ({'recipient': 'one@example.invalid,two@example.invalid'}, {'sender': 'bad\r\nBcc: private@example.invalid'},
                        {'api_key': 'bad'}, {'environment': 'test'}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                configuration(**changes)
        sender = self.sender(lambda _: self.fail('unexpected network'))
        for changes in ({'environment': 'live'}, {'recipient': 'foreign@example.invalid'}, {'code': 'arbitrary body\n'},
                        {'id': 'not-a-uuid'}, {'account_id': 'private@example.invalid'}, {'occurred_at': 'now'}):
            with self.subTest(changes=changes), self.assertRaises(Exception):
                sender.send(NOTICE | changes)

    def test_route_fingerprint_pins_key_addresses_and_template_without_exposing_them(self):
        first = configuration()
        self.assertEqual(first.route_hash, configuration().route_hash)
        self.assertNotEqual(first.route_hash, configuration(recipient='changed@example.invalid').route_hash)
        self.assertNotEqual(first.route_hash, configuration(api_key='re_rotated_synthetic_key').route_hash)
        self.assertNotIn(first.api_key, repr(first))
        self.assertNotIn(first.recipient, repr(first))
        self.assertEqual(len(first.route_hash), 64)

    def test_lost_reply_redirect_and_malformed_acceptance_are_unknown_without_retry(self):
        for response in (httpx.Response(302, headers={'Location': 'https://outside.invalid'}),
                         httpx.Response(200, json={'id': 'not-a-receipt'}),
                         httpx.Response(200, content=b'{"id":"' + MAIL_ID.encode() + b'","id":"other"}', headers={'Content-Type': 'application/json'}),
                         httpx.Response(200, content=b'x' * 65537, headers={'Content-Type': 'application/json'}),
                         httpx.Response(503, json={'error': 'private response'})):
            calls = []
            def respond(request):
                calls.append(request)
                return response
            self.assertEqual(self.sender(respond).send(NOTICE), {'outcome': 'unknown', 'provider_id': None})
            self.assertEqual(len(calls), 1)
        def timeout(_):
            raise httpx.ReadTimeout('private detail')
        self.assertEqual(self.sender(timeout).send(NOTICE)['outcome'], 'unknown')

    def test_explicit_rejection_and_separate_recovery_template(self):
        self.assertEqual(self.sender(lambda _: httpx.Response(429)).send(NOTICE)['outcome'], 'rejected')
        body = notice_body(configuration(), NOTICE | {'kind': 'recovery'})
        self.assertIn('condition recovered', body['subject'])


if __name__ == '__main__':
    unittest.main()
