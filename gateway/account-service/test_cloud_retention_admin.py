"""Administrator HTTP policy editing with synthetic authenticated RPC transport."""
from copy import deepcopy
import json
import unittest

import httpx
import test_sales_admin as sales
from account_gateway import AccountFault
from cloud_retention_admin_routes import PATH
from cloud_retention_policy import CloudRetentionPolicy, definition
from test_browser import USER


def initial():
    return {'revision': 1, 'definition': {'archive_after_hours': 48, 'trial_retention_days': 90,
        'trial_first_notice_days': 30, 'trial_final_notice_days': 7, 'empty_trial_retention_days': 7,
        'empty_trial_notice_days': 1}, 'effective_at': '2026-10-10T00:00:00Z', 'changed_by': None,
        'reason': 'Initial approved policy'}


class RetentionAdminTests(unittest.TestCase):
    def setUp(self):
        sales.SalesAdminTests.setUp(self)
        self.history = [initial()]
        self.receipts = {}
        self.lose = False
        self.policy = CloudRetentionPolicy(self.gateway)

    def rpc(self, request):
        self.assertEqual(request.url.host, '127.0.0.1')
        self.assertEqual(request.headers['authorization'], 'Bearer browser-access')
        name = request.url.path.rsplit('/', 1)[-1]; args = json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_editorlm_admin_context': return httpx.Response(200, json={'mfa_required': self.mfa})
        if name == 'admin_get_editorlm_cloud_retention_policy':
            return httpx.Response(200, json=self.list_override or {'current': self.history[0], 'history': self.history})
        self.assertEqual(name, 'admin_put_editorlm_cloud_retention_policy')
        action = args['p_action_id']
        if action not in self.receipts:
            if args['p_expected_revision'] != self.history[0]['revision']:
                return httpx.Response(400, json={'message': 'cloud_retention_conflict'})
            row = {'revision': args['p_expected_revision'] + 1, 'definition': args['p_definition'],
                   'changed_by': USER, 'effective_at': '2026-10-11T00:00:00Z', 'reason': args['p_reason']}
            self.history.insert(0, row); self.receipts[action] = deepcopy(row)
        if self.lose:
            self.lose = False
            raise httpx.ReadError('synthetic lost policy response')
        return httpx.Response(200, json=self.result_override or self.receipts[action])

    def fields(self, **changes):
        return {k: str(v) for k, v in initial()['definition'].items()} | {'csrf': self.csrf,
            'expected_revision': '1', 'action_id': USER, 'reason': 'Approved prospective change'} | changes

    def post(self, suffix, data):
        return self.client.post(PATH + suffix, data=data, headers={'origin': self.origin})

    def test_read_and_preview_never_write_policy(self):
        response = self.client.get(PATH)
        self.assertEqual(response.status_code, 200)
        self.assertIn('value="48"', response.text)
        preview = self.post('/preview', self.fields(archive_after_hours='72'))
        self.assertEqual(preview.status_code, 200)
        self.assertIn('Confirm policy change', preview.text)
        self.assertEqual(self.history, [initial()])
        self.assertFalse(any('admin_put' in name for name, _ in self.calls))

    def test_confirmed_change_and_lost_reply_reuse_original_operation(self):
        fields = self.fields(archive_after_hours='72')
        self.assertEqual(self.post('/preview', fields).status_code, 200)
        self.lose = True
        response = self.post('/commit', fields)
        self.assertEqual(response.status_code, 503)
        self.assertIn('result is not confirmed', response.text)
        self.assertEqual(self.post('/commit', fields).status_code, 303)
        self.assertEqual(len(self.history), 2)
        self.assertEqual(self.policy.get('browser-access')['current']['definition']['archive_after_hours'], 72)

    def test_mfa_csrf_origin_and_extra_fields_cannot_write(self):
        self.mfa = True
        self.assertEqual(self.client.get(PATH).headers.get('location'), '/admin/mfa')
        self.assertEqual(self.post('/commit', self.fields()).headers.get('location'), '/admin/mfa')
        self.mfa = False
        self.assertGreaterEqual(self.post('/commit', self.fields(csrf='wrong')).status_code, 400)
        self.assertGreaterEqual(self.client.post(PATH + '/commit', data=self.fields(), headers={'origin': 'https://other.invalid'}).status_code, 400)
        self.assertGreaterEqual(self.post('/commit', self.fields(account_id=USER)).status_code, 400)
        self.assertEqual(self.receipts, {})

    def test_invalid_notice_order_and_stale_preview_cannot_write(self):
        self.assertGreaterEqual(self.post('/preview', self.fields(trial_first_notice_days='90')).status_code, 400)
        self.assertGreaterEqual(self.post('/preview', self.fields(expected_revision='2')).status_code, 400)
        self.assertEqual(self.receipts, {})
        for key, value in [('archive_after_hours', True), ('trial_final_notice_days', 30), ('empty_trial_notice_days', 7)]:
            with self.assertRaises(AccountFault): definition(initial()['definition'] | {key: value})

    def test_history_and_confirmation_are_checked_and_html_is_escaped(self):
        self.history[0]['reason'] = '<script>unsafe</script>'
        response = self.client.get(PATH)
        self.assertIn('&lt;script&gt;unsafe&lt;/script&gt;', response.text)
        self.assertNotIn('<script>unsafe', response.text)
        self.list_override = {'current': initial(), 'history': [initial() | {'revision': 2}]}
        with self.assertRaises(AccountFault): self.policy.get('browser-access')
        self.list_override = None
        self.result_override = initial()
        self.assertEqual(self.post('/commit', self.fields()).status_code, 503)


if __name__ == '__main__': unittest.main()
