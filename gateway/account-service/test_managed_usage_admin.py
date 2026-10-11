from copy import deepcopy
import json
import unittest

import httpx
from account_gateway import AccountFault
from managed_usage_admin import PATH, snapshot
from test_browser import USER
import test_sales_admin as sales


class ManagedUsageAdminTests(unittest.TestCase):
    def setUp(self):
        sales.SalesAdminTests.setUp(self)
        self.value = {'contract': 'managed-calls-v1', 'account_id': None, 'days': 30, 'as_of': '2026-10-11T10:00:00Z',
                      'total_calls': '7', 'truncated': False, 'rows': [
                          {'operation': 'schedule', 'client_version': '2.6.50', 'decision': 'allowed', 'calls': '7',
                           'last_call_at': '2026-10-11T09:00:00Z'}]}

    def rpc(self, request):
        self.assertEqual(request.url.host, '127.0.0.1')
        name = request.url.path.rsplit('/', 1)[-1]; args = json.loads(request.content); self.calls.append((name, args))
        if name == 'get_editorlm_admin_context': return httpx.Response(200, json={'mfa_required': self.mfa})
        self.assertEqual(name, 'admin_get_editorlm_managed_usage')
        value = self.value | {'account_id': args['p_account_id'], 'days': args['p_days']}
        return httpx.Response(200, json=value)

    def test_counts_account_filter_and_labels_are_read_only(self):
        for path in [PATH, PATH + '?account=' + USER + '&days=7']:
            result = self.client.get(path)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertIn('Regulations lookup', result.text)
            self.assertIn('no per-call charge', result.text)
            self.assertNotIn('method="post"', result.text.split('<main', 1)[1])
        self.assertEqual(self.calls[-1][1], {'p_account_id': USER, 'p_days': 7})

    def test_mfa_and_invalid_queries_stop_before_usage_read(self):
        self.mfa = True
        self.assertEqual(self.client.get(PATH).headers['location'], '/admin/mfa')
        self.assertEqual([n for n, _ in self.calls], ['get_editorlm_admin_context'])
        self.mfa = False
        for suffix, status in [('?days=91', 403), ('?days=0', 403), ('?days=7&days=30', 403), ('?account=private', 403), ('?body=private', 403)]:
            self.calls.clear()
            self.assertEqual(self.client.get(PATH + suffix).status_code, status, suffix)
            self.assertFalse(any(n == 'admin_get_editorlm_managed_usage' for n, _ in self.calls))

    def test_malformed_counts_and_untrusted_fields_cannot_render_as_valid_usage(self):
        original = deepcopy(self.value)
        for change in [{'total_calls': '8'}, {'rows': original['rows'] * 2}, {'total_calls': 7},
                       {'rows': [original['rows'][0] | {'client_version': '<script>private</script>'}]},
                       {'rows': [original['rows'][0] | {'operation': 'private-request'}]}]:
            self.value = original | change
            with self.assertRaises(AccountFault): snapshot(self.gateway, 'browser-access', None, 30)
        self.value = original | {'truncated': True, 'total_calls': '8'}
        response = self.client.get(PATH)
        self.assertEqual(response.status_code, 200)
        self.assertIn('200 largest groups', response.text)


if __name__ == '__main__': unittest.main()
