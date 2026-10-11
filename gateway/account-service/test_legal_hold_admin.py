"""Local browser authorization, confirmation and lost-response boundaries."""
import json
import unittest
from copy import deepcopy

import httpx
import test_sales_admin as sales
from legal_hold_admin_routes import PATH
from test_browser import USER, OTHER


class LegalHoldAdminTests(unittest.TestCase):
    def setUp(self):
        sales.SalesAdminTests.setUp(self)
        self.value = {'account_id': OTHER, 'hold': None}
        self.receipts = {}; self.lose = False

    def rpc(self, request):
        self.assertEqual(request.url.host, '127.0.0.1')
        self.assertEqual(request.headers['authorization'], 'Bearer browser-access')
        name = request.url.path.rsplit('/', 1)[-1]; args = json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_editorlm_admin_context': return httpx.Response(200, json={'mfa_required': self.mfa})
        if name == 'admin_get_editorlm_legal_hold': return httpx.Response(200, json=self.value)
        self.assertEqual(name, 'admin_put_editorlm_legal_hold')
        action = args['p_action_id']
        if action not in self.receipts:
            if args['p_expected'] != self.value: return httpx.Response(400, json={'message': 'legal_hold_conflict'})
            if args['p_release']:
                self.value['hold']['released_at'] = '2026-10-12T00:00:00Z'
            else:
                self.value['hold'] = {'reason': args['p_reason'], 'actor_id': USER,
                    'created_at': '2026-10-11T00:00:00Z', 'review_at': args['p_review_at'], 'released_at': None}
            self.receipts[action] = deepcopy(self.value)
        if self.lose:
            self.lose = False
            raise httpx.ReadError('synthetic lost receipt')
        return httpx.Response(200, json=self.result_override or self.receipts[action])

    def fields(self, **changes):
        return dict(csrf=self.csrf, account_id=OTHER, action_id=USER, expected=json.dumps(self.value),
                    reason='CASE-123', review_at='2026-12-01T00:00:00Z', release='no') | changes

    def post(self, suffix, data):
        return self.client.post(PATH + suffix, data=data, headers={'origin': self.origin})

    def test_read_and_preview_are_metadata_only_and_do_not_write(self):
        self.assertEqual(self.client.get(PATH).status_code, 200)
        self.assertEqual(self.client.get(PATH + '?account_id=' + OTHER).status_code, 200)
        result = self.post('/preview', self.fields(reason='<script>case</script>'))
        self.assertEqual(result.status_code, 200)
        self.assertIn('&lt;script&gt;', result.text)
        self.assertFalse(self.receipts)
        self.assertFalse(any('put_' in name for name, _ in self.calls))

    def test_lost_commit_preserves_exact_request_and_receipt(self):
        fields = self.fields(); self.lose = True
        response = self.post('/commit', fields)
        self.assertEqual(response.status_code, 503)
        self.assertIn('Result unknown', response.text)
        self.assertIn(USER, response.text)
        self.assertEqual(self.post('/commit', fields).status_code, 303)
        self.assertEqual(len(self.receipts), 1)

    def test_mfa_csrf_origin_and_malformed_scope_prevent_write(self):
        self.mfa = True
        self.assertEqual(self.client.get(PATH).headers['location'], '/admin/mfa')
        self.assertEqual(self.post('/commit', self.fields()).headers['location'], '/admin/mfa')
        self.mfa = False
        for changes in ({'csrf': 'wrong'}, {'account_id': 'no'}, {'expected': '{}'},
                        {'release': 'yes'}, {'review_at': '2026-12-01'}, {'reason': ''}):
            self.assertGreaterEqual(self.post('/commit', self.fields(**changes)).status_code, 400)
        self.assertGreaterEqual(self.client.post(PATH + '/commit', data=self.fields(),
            headers={'origin': 'https://different.invalid'}).status_code, 400)
        self.assertFalse(self.receipts)

    def test_stale_confirmation_and_wrong_account_receipt_are_not_success(self):
        fields = self.fields()
        self.assertEqual(self.post('/commit', fields).status_code, 303)
        self.assertGreaterEqual(self.post('/preview', fields).status_code, 400)
        self.result_override = deepcopy(self.value) | {'account_id': USER}
        self.assertEqual(self.post('/commit', fields).status_code, 503)
        self.result_override = deepcopy(self.value)
        self.result_override['hold']['reason'] = 'another case'
        self.assertEqual(self.post('/commit', fields).status_code, 503)

    def test_release_requires_its_own_explicit_confirmation(self):
        self.assertEqual(self.post('/commit', self.fields()).status_code, 303)
        fields = self.fields(action_id=OTHER, release='yes', review_at='')
        result = self.post('/preview', fields)
        self.assertIn('Release permits scheduled deletion', result.text)
        self.assertIsNone(self.value['hold']['released_at'])
        self.assertEqual(self.post('/commit', fields).status_code, 303)
        self.assertIsNotNone(self.value['hold']['released_at'])


if __name__ == '__main__': unittest.main()
