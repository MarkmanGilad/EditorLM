from copy import deepcopy
from datetime import date
import json
import unittest
from uuid import uuid4

import httpx
from account_gateway import AccountFault
from cost_catalog import CostCatalog, definition
from cost_catalog_routes import PATH
from test_admin_web import hidden_fields
from test_browser import USER
import test_sales_admin as sales


def quote(kind='machine', **changes):
    value = dict(kind=kind, resource='synthetic-'+kind, region='israelcentral' if kind in {'machine', 'disk'} else 'global',
        provider_sku='Synthetic_SKU', measure={'embedding': 'tokens', 'ocr': 'pages', 'paddle': 'transaction'}.get(kind, 'microseconds'),
        cost_microusd='150000', basis_quantity='3600000000' if kind in {'machine', 'disk'} else '1',
        capacity_gib=16 if kind == 'disk' else None, fee_basis_points=500 if kind == 'paddle' else None,
        fee_base='gross' if kind == 'paddle' else None, source_reference='Synthetic test quote', source_date='2026-01-01', enabled=True)
    return value | changes


class CostCatalogTests(unittest.TestCase):
    def setUp(self):
        sales.SalesAdminTests.setUp(self)
        self.history = {}; self.receipts = {}; self.lose = False
        self.catalog = CostCatalog(self.gateway)

    def rpc(self, request):
        self.assertEqual(request.url.host, '127.0.0.1')
        name = request.url.path.rsplit('/', 1)[-1]; args = json.loads(request.content); self.calls.append((name, args))
        if name == 'get_editorlm_admin_context': return httpx.Response(200, json={'mfa_required': self.mfa})
        if name == 'admin_get_editorlm_cost_quotes':
            rows = self.history.get(args['p_id'], []) if args['p_id'] else sorted([v[0] for v in self.history.values()], key=lambda v: v['quote_id'])
            return httpx.Response(200, json={'total': len(rows), 'offset': args['p_offset'], 'limit': args['p_limit'],
                'rows': rows[args['p_offset']:args['p_offset'] + args['p_limit']]})
        self.assertEqual(name, 'admin_put_editorlm_cost_quote')
        action = args['p_action_id']
        if action not in self.receipts:
            history = self.history.setdefault(args['p_id'], [])
            if args['p_expected_revision'] != len(history): return httpx.Response(400, json={'message': 'cost_quote_conflict'})
            value = dict(quote_id=args['p_id'], revision=len(history) + 1, definition=args['p_definition'], changed_by=USER,
                         effective_at=f'2026-10-11T10:00:{len(history):02d}Z', reason=args['p_reason'])
            history.insert(0, value); self.receipts[action] = deepcopy(value)
        if self.lose:
            self.lose = False
            raise httpx.ReadError('Synthetic lost cost receipt')
        return httpx.Response(200, json=self.receipts[action])

    def fields(self, kind='machine', **changes):
        value = quote(kind)
        return dict(csrf=self.csrf, quote_id=str(uuid4()), expected_revision='0', action_id=str(uuid4()), reason='Synthetic reviewed <source>',
            kind=kind, resource=value['resource'], region=value['region'], provider_sku=value['provider_sku'], price_usd='0.15', quantity='1',
            capacity_gib='16' if kind == 'disk' else '', fee_percent='5' if kind == 'paddle' else '', fee_base='gross' if kind == 'paddle' else '',
            source_reference=value['source_reference'], source_date=value['source_date'], enabled='true') | changes

    def post(self, suffix, fields, origin=None):
        return self.client.post(PATH + suffix, data=fields, headers={'origin': origin or self.origin})

    def test_all_cost_types_preview_without_writes_and_have_readable_fields(self):
        for kind in ('machine', 'disk', 'embedding', 'ocr', 'paddle'):
            page = self.client.get(PATH + '?kind=' + kind)
            self.assertEqual(page.status_code, 200, page.text)
            self.assertIn('name="source_reference"', page.text)
            self.assertIn('name="source_date"', page.text)
            response = self.post('/preview', self.fields(kind))
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIn('Synthetic reviewed &lt;source&gt;', response.text)
            self.assertEqual(self.history, {})

    def test_lost_commit_recovers_one_version_and_preserves_reviewed_price(self):
        fields = self.fields()
        response = self.post('/preview', fields)
        reviewed = hidden_fields(response)
        # Browser decodes escaped attribute values when submitting the form.
        import html
        reviewed = {k: html.unescape(v) for k, v in reviewed.items() if k in fields}
        self.lose = True
        lost = self.post('/commit', reviewed)
        self.assertEqual(lost.status_code, 503)
        self.assertEqual(self.post('/commit', reviewed).status_code, 303)
        self.assertEqual(len(self.history[fields['quote_id']]), 1)
        page = self.client.get(PATH + '?id=' + fields['quote_id'])
        self.assertEqual(page.status_code, 200, page.text)
        self.assertIn('value="0.15"', page.text)
        self.assertIn('Synthetic reviewed &lt;source&gt;', page.text)
        result = self.catalog.get('browser-access', fields['quote_id'])
        self.assertEqual(result['rows'][0]['definition']['cost_microusd'], '150000')

    def test_mfa_csrf_origin_and_malformed_source_prevent_changes(self):
        fields = self.fields()
        self.mfa = True
        self.assertEqual(self.post('/commit', fields).headers['location'], '/admin/mfa')
        self.mfa = False
        self.assertEqual(self.post('/commit', fields, 'https://foreign.invalid').status_code, 403)
        self.assertEqual(self.post('/commit', fields | {'csrf': 'bad'}).status_code, 403)
        for change in [{'price_usd': 'NaN'}, {'quantity': '0'}, {'source_date': '2026-02-31'},
                       {'source_date': '9999-01-01'}, {'fee_base': 'gross'}, {'price_usd': '-1'}]:
            self.assertGreaterEqual(self.post('/commit', fields | change).status_code, 400)
        self.assertEqual(self.history, {})

    def test_closed_definition_requires_price_provenance_and_consistent_units(self):
        for change in [{'cost_microusd': 0}, {'cost_microusd': None}, {'source_reference': ''}, {'source_reference': 'private\nline'},
                       {'resource': 123}, {'region': 'global'}, {'capacity_gib': 1}, {'fee_basis_points': 10},
                       {'measure': 'pages'}, {'source_date': '2026-02-31'}, {'basis_quantity': '1'}]:
            with self.subTest(change=change), self.assertRaises(AccountFault): definition(quote() | change)
        self.assertEqual(definition(quote(cost_microusd='0'))['cost_microusd'], '0')
        for kind in ('machine', 'disk', 'embedding', 'ocr', 'paddle'): self.assertEqual(definition(quote(kind)), quote(kind))

    def test_ocr_quotes_keep_explicit_provider_region(self):
        for region in ('global', 'israelcentral'):
            fields = self.fields('ocr', region=region)
            self.assertEqual(self.post('/preview', fields).status_code, 200)
            self.assertEqual(self.post('/commit', fields).status_code, 303)
            self.assertEqual(self.history[fields['quote_id']][0]['definition']['region'], region)
        page = self.client.get(PATH + '?kind=ocr')
        self.assertIn('required name="region"', page.text)
        for kind in ('embedding', 'paddle'):
            with self.assertRaises(AccountFault): definition(quote(kind, region='israelcentral'))


if __name__ == '__main__': unittest.main()
