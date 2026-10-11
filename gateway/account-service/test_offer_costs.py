"""Synthetic prospective prices; no claim of current supplier rates."""
from copy import deepcopy
from datetime import date
from fractions import Fraction
import json
import unittest
from uuid import uuid4

import httpx
from account_gateway import AccountFault
from offer_costs import EstimateUnavailable, estimate, estimate_addon, addon_snapshot, periods, snapshot
from offer_cost_routes import PATH
from test_cost_catalog import quote
from test_sales_admin import price
import test_sales_admin as sales
from test_browser import USER, OTHER


def fixture(cycle='month', deployment='cloud'):
    sale = price(kind='base', billing_cycle=cycle, plan_id=USER, plan_revision=1, credits='100', credit_units='100000000',
                 amount_minor='12000' if cycle == 'year' else '1000')
    definitions = [quote('machine', resource='test-vm', cost_microusd='150000'),
                   quote('embedding', resource='test-embedding', cost_microusd='2000000', basis_quantity='1000000'),
                   quote('disk', resource='test-os', cost_microusd='2000000', basis_quantity=str(730 * 3600_000000), capacity_gib=64),
                   quote('disk', resource='test-data', cost_microusd='8500000', basis_quantity=str(730 * 3600_000000), capacity_gib=16),
                   quote('paddle', resource='test-fee', cost_microusd='500000', fee_basis_points=500)]
    quotes = [dict(quote_id=str(uuid4()), revision=1, definition=v, changed_by=USER, effective_at='2026-10-10T00:00:00Z', reason='Synthetic') for v in definitions]
    return dict(as_of='2026-10-11T00:00:00Z', sale=sale, complete=True,
        plan=dict(id=USER, revision=1, deployment=deployment, machine_resource='test-vm' if deployment == 'cloud' else '', disk_gib=16 if deployment == 'cloud' else 0),
        credit_rates=[dict(kind='machine', resource='test-vm', revision=1, credits='10', enabled=True, per='hour'),
                      dict(kind='embedding', resource='test-embedding', revision=2, credits='100', enabled=True, per='million_tokens')], cost_quotes=quotes)


def assumptions(**changes):
    return dict(start=date(2027, 1, 31), tax_basis_points=2000, azure_region='israelcentral', ocr_region='',
                os_disk='test-os', data_disk='test-data', payment_fee='test-fee') | changes


def addon_fixture(kind='storage', cycle='month', deployment='cloud'):
    base = fixture(cycle, deployment)
    addon = deepcopy(base)
    addon['plan'] = None
    addon['sale'] = price(id=str(uuid4()), kind=kind, billing_cycle=cycle, credits='0', credit_units='0', name='Synthetic addon',
        amount_minor='3600' if cycle == 'year' else '300', storage_gib=32 if kind == 'storage' else None,
        machine_resource='test-large' if kind == 'compute' else None, capability_id='test-expertise' if kind == 'capability' else None)
    return dict(addon=addon, base=base)


class AddonCostTests(unittest.TestCase):
    def test_storage_adds_capacity_to_base_but_never_adds_or_repeats_credits(self):
        data = addon_fixture()
        with self.assertRaises(EstimateUnavailable): estimate_addon(data, **assumptions())
        for inputs in data.values():
            inputs['cost_quotes'][3]['definition'].update(capacity_gib=64, cost_microusd='12000000')
        before = deepcopy(data)
        result = estimate_addon(data, **assumptions())
        self.assertEqual(result['disk_gib'], 48)
        self.assertEqual(result['usage_microusd'], 2000000)
        self.assertEqual(result['disks'][1][1], Fraction(12000000 * 672, 730))
        self.assertEqual(result['gross_microusd'], 13000000)
        self.assertEqual(result['fee_microusd'], 1150000)  # one invoice, not two fixed fees
        self.assertEqual(result['source_offers'][1]['credit_units'], '0')
        self.assertEqual(data, before)

    def test_compute_replaces_machine_tier_and_uses_its_customer_and_supplier_rates(self):
        data = addon_fixture('compute')
        with self.assertRaises(EstimateUnavailable): estimate_addon(data, **assumptions())
        q = deepcopy(data['base']['cost_quotes'][0]); q['quote_id'] = str(uuid4())
        q['definition'].update(resource='test-large', cost_microusd='5000000', provider_sku='Synthetic_Large')
        for inputs in data.values():
            inputs['credit_rates'].append(dict(kind='machine', resource='test-large', revision=7, credits='4', enabled=True, per='hour'))
            inputs['cost_quotes'].append(deepcopy(q))
        result = estimate_addon(data, **assumptions())
        self.assertEqual(result['usage_microusd'], 125000000)
        self.assertEqual(result['machine_resource'], 'test-large')
        self.assertEqual(result['allocations'][0].components[0][0].credit_revision, 7)
        self.assertNotIn('test-vm', [q['definition']['resource'] for q in result['evidence']])

    def test_capability_customer_base_needs_no_azure_and_annual_fee_is_once(self):
        data = addon_fixture('capability', 'year', 'customer')
        result = estimate_addon(data, **assumptions(os_disk='', data_disk='', azure_region=''))
        self.assertEqual(result['disks'], ())
        self.assertEqual(result['usage_microusd'], 24000000)
        self.assertEqual(result['gross_microusd'], 156000000)
        self.assertEqual(result['fee_microusd'], 8300000)
        self.assertEqual(len(result['allocations']), 12)

    def test_mixed_cycles_cloud_addon_on_customer_and_incoherent_catalog_are_rejected(self):
        data = addon_fixture()
        data['addon']['sale']['billing_cycle'] = 'year'
        with self.assertRaisesRegex(EstimateUnavailable, 'cost_estimate_unavailable'): estimate_addon(data, **assumptions())
        for kind in ('storage', 'compute'):
            with self.assertRaises(EstimateUnavailable): estimate_addon(addon_fixture(kind, deployment='customer'), **assumptions(os_disk='', data_disk=''))
        for key in ('as_of', 'credit_rates', 'cost_quotes', 'complete'):
            data = addon_fixture()
            data['addon'][key] = {'as_of': '2026-10-11T01:00:00Z', 'credit_rates': [], 'cost_quotes': [], 'complete': False}[key]
            with self.subTest(key=key), self.assertRaises(AccountFault): addon_snapshot(data)
        data = addon_fixture()
        data['addon']['sale'].update(credits='1', credit_units='1000000')
        with self.assertRaises(AccountFault): addon_snapshot(data)


class AddonCostWebTests(unittest.TestCase):
    def setUp(self):
        self.inputs = addon_fixture('capability')
        sales.SalesAdminTests.setUp(self)

    def rpc(self, request):
        name, args = request.url.path.rsplit('/', 1)[-1], json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_editorlm_admin_context': return httpx.Response(200, json={'mfa_required': self.mfa})
        if name == 'admin_get_editorlm_cost_estimate_inputs': return httpx.Response(200, json=self.inputs['addon'])
        if name == 'admin_get_editorlm_sales_prices':
            self.assertEqual(args['p_environment'], 'sandbox')
            return httpx.Response(200, json=dict(offset=args['p_offset'], limit=args['p_limit'], total=1, rows=[self.inputs['base']['sale']] if args['p_offset'] == 0 else []))
        self.assertEqual(name, 'admin_get_editorlm_addon_estimate_inputs')
        self.assertEqual(args, dict(p_price_id=self.inputs['addon']['sale']['id'], p_revision=1, p_base_id=OTHER, p_base_revision=1))
        return httpx.Response(200, json=self.inputs)

    def test_named_base_selection_and_combined_read_only_result(self):
        price_id = self.inputs['addon']['sale']['id']
        page = self.client.get(PATH + '?price=' + price_id + '&revision=1')
        self.assertEqual(page.status_code, 200, page.text)
        self.assertIn('Base subscription for this scenario', page.text)
        fields = dict(csrf=self.csrf, price=price_id, revision='1', base_price=OTHER + ':1', start='2027-01-31', tax_percent='20', azure_region='israelcentral',
            ocr_region='', os_disk='test-os', data_disk='test-data', payment_fee='test-fee', topup_deployment='', topup_machine='')
        result = self.client.post(PATH, data=fields, headers={'origin': self.origin})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIn('Base and addon together', result.text)
        self.assertIn('13 USD', result.text)
        self.assertIn('Synthetic addon', result.text)
        self.assertTrue(all(name.startswith('admin_get_') or name == 'get_editorlm_admin_context' for name, _ in self.calls))
        self.inputs['addon']['sale']['billing_cycle'] = 'year'
        result = self.client.post(PATH, data=fields, headers={'origin': self.origin})
        self.assertIn('same billing cycle', result.text)
        self.assertNotIn('Estimated contribution before other expenses', result.text)


class OfferCostTests(unittest.TestCase):
    def test_monthly_and_annual_share_credits_but_only_annual_has_twelve_grants(self):
        monthly = estimate(fixture(), **assumptions())
        annual = estimate(fixture('year'), **assumptions())
        self.assertEqual(monthly['usage_microusd'], 2000000)
        self.assertEqual(annual['usage_microusd'], 24000000)
        self.assertEqual(annual['fee_microusd'], 6500000)  # one fixed fee, not twelve
        self.assertEqual(annual['net_microusd'], 100000000)
        self.assertEqual(sum(c for _, c in annual['disks']), 126000000)
        self.assertEqual(annual['contribution_microusd'], -56500000)
        self.assertEqual(monthly['disks'][1][1], Fraction(8500000 * 672, 730))
        self.assertEqual(len(annual['evidence']), 5)
        self.assertEqual(annual['allocations'][0].components[0][0].credit_revision, 2)

    def test_month_caps_are_anchored_and_leap_year_is_not_twelve_thirty_day_months(self):
        self.assertEqual([n // 86400_000000 for n in periods(date(2028, 1, 31), 12)][:3], [29, 31, 30])
        self.assertEqual(sum(periods(date(2028, 1, 31), 12)), 366 * 86400_000000)
        data = fixture('year')
        data['sale'].update(credits='100000', credit_units='100000000000')
        data['cost_quotes'][0]['definition']['cost_microusd'] = '1000000'
        result = estimate(data, **assumptions())
        machines = [component for a in result['allocations'] for component in a.components if component[0].kind == 'machine']
        self.assertEqual(sum(component[2] for component in machines), 8760 * 1000000)

    def test_customer_infrastructure_has_no_editorlm_azure_cost(self):
        data = fixture(deployment='customer')
        data['cost_quotes'] = [q for q in data['cost_quotes'] if q['definition']['kind'] not in ('disk', 'machine')]
        result = estimate(data, **assumptions(os_disk='', data_disk='', azure_region=''))
        self.assertEqual(result['disks'], ())
        self.assertEqual({q['definition']['kind'] for q in result['evidence']}, {'embedding', 'paddle'})
        with self.assertRaises(ValueError): estimate(data, **assumptions())

    def test_net_fee_base_and_tax_never_use_binary_floats(self):
        data = fixture()
        data['cost_quotes'][-1]['definition']['fee_base'] = 'net'
        result = estimate(data, **assumptions())
        self.assertEqual(result['fee_microusd'], Fraction(2750000, 3))
        self.assertEqual(result['gross_microusd'] - result['tax_microusd'], result['net_microusd'])
        for tax in (None, True, 20.0, -1, 10001):
            with self.assertRaises(ValueError): estimate(data, **assumptions(tax_basis_points=tax))

    def test_missing_disabled_wrong_region_and_small_disk_never_become_zero(self):
        for change in ('missing', 'disabled', 'region', 'capacity', 'incomplete'):
            data = fixture()
            if change == 'missing': data['cost_quotes'].pop(1)
            if change == 'disabled': data['cost_quotes'][1]['definition']['enabled'] = False
            if change == 'region': data['cost_quotes'][0]['definition']['region'] = 'northeurope'
            if change == 'capacity': data['cost_quotes'][3]['definition']['capacity_gib'] = 8
            if change == 'incomplete': data['complete'] = False
            with self.subTest(change=change), self.assertRaises(EstimateUnavailable): estimate(data, **assumptions())
        data = fixture()
        data['plan']['revision'] = 2
        with self.assertRaises(AccountFault): snapshot(data)
        data = fixture()
        data['cost_quotes'][0]['effective_at'] = '2026-10-12T00:00:00Z'
        with self.assertRaises(AccountFault): snapshot(data)

    def test_ocr_supplier_price_is_independent_and_uses_exact_region(self):
        data = fixture()
        data['credit_rates'].append(dict(kind='ocr', resource='test-ocr', revision=1, credits='100', enabled=True, per='thousand_pages'))
        ocr = deepcopy(data['cost_quotes'][0]); ocr.update(quote_id=str(uuid4()))
        ocr['definition'] = quote('ocr', resource='test-ocr', region='northeurope', cost_microusd='10000')
        data['cost_quotes'].append(ocr)
        with self.assertRaises(EstimateUnavailable): estimate(data, **assumptions(ocr_region='israelcentral'))
        result = estimate(data, **assumptions(ocr_region='northeurope'))
        self.assertEqual(result['usage_microusd'], 10000000)
        self.assertEqual(result['allocations'][0].components[0][0].kind, 'ocr')

    def test_topup_has_no_disk_entitlement_or_invented_expiry_cap(self):
        data = fixture()
        data['sale'] = price(credits='100000', credit_units='100000000000'); data['plan'] = None
        data['cost_quotes'][0]['definition']['cost_microusd'] = '1000000'
        result = estimate(data, **assumptions(start=None, os_disk='', data_disk='', topup_deployment='cloud', topup_machine='test-vm'))
        self.assertTrue(result['incremental'])
        self.assertEqual(result['durations'], (None,))
        self.assertEqual(result['disks'], ())
        self.assertEqual(result['usage_microusd'], 10000 * 1000000)


class OfferCostWebTests(unittest.TestCase):
    def setUp(self):
        self.inputs = fixture()
        sales.SalesAdminTests.setUp(self)

    def rpc(self, request):
        name, args = request.url.path.rsplit('/', 1)[-1], json.loads(request.content)
        self.calls.append((name, args))
        if name == 'get_editorlm_admin_context': return httpx.Response(200, json={'mfa_required': self.mfa})
        self.assertEqual(name, 'admin_get_editorlm_cost_estimate_inputs')
        self.assertEqual(args, {'p_price_id': OTHER, 'p_revision': 1})
        return httpx.Response(200, json=self.inputs)

    def fields(self):
        return dict(csrf=self.csrf, price=OTHER, revision='1', base_price='', start='2027-01-31', tax_percent='20', azure_region='israelcentral',
                    ocr_region='', os_disk='test-os', data_disk='test-data', payment_fee='test-fee', topup_deployment='', topup_machine='')

    def test_real_route_displays_provenance_and_loss_without_writes(self):
        self.inputs['cost_quotes'][0]['definition']['source_reference'] = '<untrusted-source>'
        page = self.client.get(PATH + '?price=' + OTHER + '&revision=1')
        self.assertEqual(page.status_code, 200)
        response = self.client.post(PATH, data=self.fields(), headers={'origin': self.origin})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn('Estimated contribution before other expenses', response.text)
        self.assertIn('&lt;untrusted-source&gt;', response.text)
        self.assertIn('2026-01-01', response.text)
        self.assertIn('-4.', response.text)
        self.assertEqual({name for name, _ in self.calls}, {'get_editorlm_admin_context', 'admin_get_editorlm_cost_estimate_inputs'})

    def test_mfa_origin_csrf_and_missing_evidence_bound_the_read_only_route(self):
        self.assertEqual(self.client.post(PATH, data=self.fields(), headers={'origin': 'https://foreign.invalid'}).status_code, 403)
        self.assertEqual(self.client.post(PATH, data=self.fields() | {'csrf': 'bad'}, headers={'origin': self.origin}).status_code, 403)
        self.mfa = True
        self.assertEqual(self.client.get(PATH + '?price=' + OTHER + '&revision=1').headers['location'], '/admin/mfa')
        self.mfa = False
        self.inputs['cost_quotes'].pop(1)
        response = self.client.post(PATH, data=self.fields(), headers={'origin': self.origin})
        self.assertIn('Estimate unavailable', response.text)
        self.assertNotIn('Estimated contribution before other expenses', response.text)


if __name__ == '__main__': unittest.main()
