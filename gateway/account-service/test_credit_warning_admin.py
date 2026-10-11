"""Credit warning administration through the real browser routes and gateway."""
from copy import deepcopy
import json
import unittest

import httpx
import test_sales_admin as sales
from account_gateway import AccountFault
from credit_warning_admin_routes import PATH
from credit_warning_policy import CreditWarningPolicy
from test_browser import USER


def initial():
    return dict(revision=1, definition=dict(monthly_percent=80, remaining_minutes=120, inactive_minutes=60),
                effective_at='2026-10-10T00:00:00Z', changed_by=None, reason='Initial approved policy')


class CreditWarningAdminTests(unittest.TestCase):
    def setUp(self):
        sales.SalesAdminTests.setUp(self)
        self.history = [initial()]
        self.receipts = {}
        self.lose = False
        self.policy = CreditWarningPolicy(self.gateway)

    def rpc(self, request):
        self.assertEqual(request.url.host, '127.0.0.1')
        self.assertEqual(request.headers['authorization'], 'Bearer browser-access')
        name = request.url.path.rsplit('/', 1)[-1]; args = json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_editorlm_admin_context':
            return httpx.Response(200, json={'mfa_required': self.mfa})
        if name == 'admin_get_editorlm_credit_warning_policy':
            return httpx.Response(200, json=self.list_override or {'current': self.history[0], 'history': self.history})
        self.assertEqual(name, 'admin_put_editorlm_credit_warning_policy')
        action = args['p_action_id']
        if action not in self.receipts:
            if args['p_expected_revision'] != self.history[0]['revision']:
                return httpx.Response(400, json={'message': 'credit_warning_conflict'})
            row = dict(revision=args['p_expected_revision'] + 1, definition=args['p_definition'], changed_by=USER,
                       effective_at='2026-10-11T00:00:00Z', reason=args['p_reason'])
            self.history.insert(0, row); self.receipts[action] = deepcopy(row)
        if self.lose:
            self.lose = False
            raise httpx.ReadError('synthetic lost policy response')
        return httpx.Response(200, json=self.result_override or self.receipts[action])

    def fields(self, **changes):
        return {k: str(v) for k, v in initial()['definition'].items()} | dict(csrf=self.csrf,
            expected_revision='1', action_id=USER, reason='Approved prospective change') | changes

    def post(self, suffix, fields):
        return self.client.post(PATH + suffix, data=fields, headers={'origin': self.origin})

    def test_read_and_preview_do_not_write(self):
        response = self.client.get(PATH)
        self.assertEqual(response.status_code, 200)
        for value in initial()['definition'].values(): self.assertIn('value="'+str(value)+'"', response.text)
        response = self.post('/preview', self.fields(monthly_percent='75', remaining_minutes='90', inactive_minutes='45'))
        self.assertEqual(response.status_code, 200)
        self.assertIn('Confirm policy change', response.text)
        self.assertEqual(self.history, [initial()])
        self.assertFalse(any('admin_put' in name for name, _ in self.calls))

    def test_lost_reply_reuses_action_and_saves_all_thresholds(self):
        fields = self.fields(monthly_percent='75', remaining_minutes='90', inactive_minutes='45')
        self.assertEqual(self.post('/preview', fields).status_code, 200)
        self.lose = True
        response = self.post('/commit', fields)
        self.assertEqual(response.status_code, 503)
        self.assertIn('result is not confirmed', response.text)
        self.assertIn('value="'+fields['action_id']+'"', response.text)
        self.assertEqual(self.post('/commit', fields).status_code, 303)
        self.assertEqual(len(self.history), 2)
        self.assertEqual(self.policy.get('browser-access')['current']['definition'],
                         dict(monthly_percent=75, remaining_minutes=90, inactive_minutes=45))

    def test_mfa_csrf_origin_and_extra_fields_block_writes(self):
        self.mfa = True
        self.assertEqual(self.client.get(PATH).headers.get('location'), '/admin/mfa')
        for suffix in ('/preview', '/commit'):
            self.assertEqual(self.post(suffix, self.fields()).headers.get('location'), '/admin/mfa')
        self.mfa = False
        self.assertGreaterEqual(self.post('/commit', self.fields(csrf='wrong')).status_code, 400)
        self.assertGreaterEqual(self.client.post(PATH+'/commit', data=self.fields(),
            headers={'origin':'https://other.invalid'}).status_code, 400)
        self.assertGreaterEqual(self.post('/commit', self.fields(account_id=USER)).status_code, 400)
        self.assertEqual(self.receipts, {})

    def test_invalid_thresholds_and_stale_revision_cannot_write(self):
        for key, value in [('monthly_percent','101'), ('monthly_percent','0'), ('remaining_minutes','35791395'),
                           ('inactive_minutes','0'), ('inactive_minutes','1.5'), ('expected_revision','2')]:
            with self.subTest(key=key, value=value):
                self.assertGreaterEqual(self.post('/preview', self.fields(**{key:value})).status_code, 400)
        self.assertEqual(self.receipts, {})

    def test_escaped_history_and_untrusted_receipts(self):
        self.history[0]['reason'] = '<script>unsafe</script>'
        response = self.client.get(PATH)
        self.assertIn('&lt;script&gt;unsafe&lt;/script&gt;', response.text)
        self.assertNotIn('<script>unsafe', response.text)
        self.list_override = {'current':initial(), 'history':[initial() | {'revision':2}]}
        with self.assertRaises(AccountFault): self.policy.get('browser-access')
        self.list_override = None
        self.result_override = initial()
        self.assertEqual(self.post('/commit', self.fields()).status_code, 503)


if __name__ == '__main__': unittest.main()
